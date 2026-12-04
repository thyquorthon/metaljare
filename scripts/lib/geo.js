// Small, dependency-free geometry helpers used to turn map sources (GeoJSON and
// TopoJSON in longitude/latitude) into pre-projected SVG path strings.

const RAD = Math.PI / 180;

/** Features of one TopoJSON object, as GeoJSON-like { id, properties, geometry }. */
export function topoFeatures(topology, objectName) {
  const { scale, translate } = topology.transform ?? {};
  const arcs = topology.arcs.map((arc) => {
    if (!scale) return arc;
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]);
  });
  const arcPoints = (i) => (i < 0 ? arcs[~i].slice().reverse() : arcs[i]);
  const ring = (indexes) => indexes.flatMap((i, n) => (n ? arcPoints(i).slice(1) : arcPoints(i)));
  const polygon = (rings) => rings.map(ring);
  const geometry = (g) => {
    if (g.type === 'Polygon') return { type: 'Polygon', coordinates: polygon(g.arcs) };
    if (g.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: g.arcs.map(polygon) };
    return null;
  };
  return topology.objects[objectName].geometries
    .map((g) => ({ id: g.id, properties: g.properties ?? {}, geometry: geometry(g) }))
    .filter((f) => f.geometry);
}

/** Polygons of a Polygon/MultiPolygon geometry, as arrays of rings. */
export const polygonsOf = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);

/** Equal Earth projection (Šavrič, Patterson & Jenny 2018), unit sphere, y pointing down. */
export function equalEarth([lon, lat]) {
  const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796, M = Math.sqrt(3) / 2;
  const l = Math.asin(M * Math.sin(lat * RAD));
  const l2 = l * l;
  const l6 = l2 * l2 * l2;
  return [
    (lon * RAD * Math.cos(l)) / (M * (A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2))),
    -l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2)),
  ];
}

/** Web Mercator, unit sphere, y pointing down. */
export const mercator = ([lon, lat]) => [lon * RAD, -Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2))];

export const emptyBox = () => [Infinity, Infinity, -Infinity, -Infinity];

export function extendBox(box, [x, y]) {
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (x > box[2]) box[2] = x;
  if (y > box[3]) box[3] = y;
  return box;
}

export const unionBox = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** Bounding box of a geometry after projecting it. */
export function geometryBox(geometry, project) {
  const box = emptyBox();
  for (const polygon of polygonsOf(geometry)) for (const point of polygon[0]) extendBox(box, project(point));
  return box;
}

/**
 * Linear transform that fits `box` into `width` (keeping proportions), with `pad`
 * units of margin. Returns the transform and the resulting height.
 */
export function fitWidth(box, width, pad = 0) {
  const k = (width - 2 * pad) / (box[2] - box[0]);
  const height = Math.ceil((box[3] - box[1]) * k + 2 * pad);
  return { k, height, apply: ([x, y]) => [(x - box[0]) * k + pad, (y - box[1]) * k + pad] };
}

const joinNumbers = (numbers) => numbers.map((n, i) => (i && n >= 0 ? ` ${n}` : String(n))).join('');

/**
 * Compact SVG path for a geometry: integer coordinates, relative moves, and points
 * closer than `minDist` to the previous kept point dropped. Rings that collapse to
 * fewer than 3 points are skipped. Returns { d, box, main } where `main` is the box of
 * the largest polygon (used to place a marker on very small or scattered features).
 */
export function encodePath(geometry, project, { minDist = 1, keep = () => true } = {}) {
  const parts = [];
  const box = emptyBox();
  let main = null;
  let mainArea = -1;
  for (const polygon of polygonsOf(geometry)) {
    const outer = polygon[0].map(project);
    const polyBox = outer.reduce(extendBox, emptyBox());
    if (!keep(polyBox)) continue;
    for (const ring of polygon) {
      const points = [];
      for (const point of ring === polygon[0] ? outer : ring.map(project)) {
        const p = [Math.round(point[0]), Math.round(point[1])];
        const last = points[points.length - 1];
        if (last && Math.max(Math.abs(p[0] - last[0]), Math.abs(p[1] - last[1])) < minDist) continue;
        points.push(p);
      }
      if (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
      if (points.length < 3) continue;
      const deltas = [];
      for (let i = 1; i < points.length; i++) deltas.push(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      parts.push(`M${joinNumbers(points[0])}l${joinNumbers(deltas)}z`);
      if (ring === polygon[0]) {
        points.forEach((p) => extendBox(box, p));
        const area = (polyBox[2] - polyBox[0]) * (polyBox[3] - polyBox[1]);
        if (area > mainArea) [main, mainArea] = [polyBox, area];
      }
    }
  }
  return { d: parts.join(''), box, main };
}
