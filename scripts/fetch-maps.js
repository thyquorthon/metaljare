#!/usr/bin/env node
// Builds the map shapes used by the geography page (site/mapas.html).
// Usage: npm run maps [-- --force]
//   world: Natural Earth 1:50m countries (public domain), with the UK split into its
//          four nations (map units) because beers are tagged #england, #scotland…
//   spain: es-atlas provinces and autonomous communities (© Instituto Geográfico
//          Nacional, CC BY 4.0), with the Canary Islands moved into an inset.
// Sources are downloaded once into .work/maps (use --force to refresh). Writes
// site/data/maps/world.json and spain.json with pre-projected SVG paths, plus the
// slug → map id tables from config/flags.json (countries) and config/geo.json (provinces).
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  encodePath, equalEarth, fitWidth, geometryBox, mercator, emptyBox, topoFeatures, unionBox,
} from './lib/geo.js';

const ROOT = resolve(import.meta.dirname, '..');
const CACHE = join(ROOT, '.work', 'maps');
const OUT = join(ROOT, 'site', 'data', 'maps');
const WIDTH = 10000;
const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson';
const SOURCES = {
  countries: `${NE}/ne_50m_admin_0_countries.geojson`,
  units: `${NE}/ne_50m_admin_0_map_units.geojson`,
  spain: 'https://cdn.jsdelivr.net/npm/es-atlas@0.6.0/es/provinces.json',
};
const UK_UNITS = { ENG: 'gb-eng', SCT: 'gb-sct', WLS: 'gb-wls', NIR: 'gb-nir' };
const SPAIN_CONTEXT = ['PRT', 'FRA', 'AND', 'MAR', 'DZA'];
const DOT_SIZE = 0.006; // features smaller than this share of the width get a clickable dot

const { values: args } = parseArgs({ options: { force: { type: 'boolean', default: false } } });
const exists = (path) => stat(path).then(() => true, () => false);
const round = (box) => box.map(Math.round);

async function source(name) {
  const path = join(CACHE, `${name}.json`);
  if (args.force || !(await exists(path))) {
    const res = await fetch(SOURCES[name]);
    if (!res.ok) throw new Error(`${res.status} ${SOURCES[name]}`);
    await mkdir(CACHE, { recursive: true });
    await writeFile(path, Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(await readFile(path, 'utf8'));
}

function feature({ id, name, geometry }, project, opts) {
  const { d, main } = encodePath(geometry, project, opts);
  if (!d) return null;
  const out = { id, name, d, box: round(main) };
  if (Math.max(main[2] - main[0], main[3] - main[1]) < WIDTH * DOT_SIZE) {
    out.dot = [Math.round((main[0] + main[2]) / 2), Math.round((main[1] + main[3]) / 2)];
  }
  return out;
}

async function buildWorld(slugs) {
  const [countries, units] = await Promise.all([source('countries'), source('units')]);
  const shapes = countries.features
    .filter((f) => !['ATA', 'GBR'].includes(f.properties.ADM0_A3))
    .concat(units.features.filter((f) => UK_UNITS[f.properties.GU_A3]))
    .map((f) => {
      const p = f.properties;
      const iso = UK_UNITS[p.GU_A3] ?? (p.ISO_A2_EH && p.ISO_A2_EH !== '-99' ? p.ISO_A2_EH.toLowerCase() : null);
      return { id: iso, name: p.NAME_ES || p.NAME, geometry: f.geometry };
    });

  const box = shapes.reduce((acc, s) => unionBox(acc, geometryBox(s.geometry, equalEarth)), emptyBox());
  const fit = fitWidth(box, WIDTH, 40);
  const project = (p) => fit.apply(equalEarth(p));
  const features = [];
  const context = [];
  for (const shape of shapes) {
    const f = feature(shape, project);
    if (!f) continue;
    if (f.id) features.push(f);
    else context.push(f.d);
  }
  features.sort((a, b) => a.id.localeCompare(b.id));
  return { width: WIDTH, height: fit.height, features, context: context.join(''), slugs };
}

async function buildSpain(slugs) {
  const [topo, countries] = await Promise.all([source('spain'), source('countries')]);
  const provinces = topoFeatures(topo, 'provinces').map((f) => ({ id: f.id, name: f.properties.name, geometry: f.geometry }));
  const regions = topoFeatures(topo, 'autonomous_regions');
  const lonLatBox = (geometry) => geometryBox(geometry, (p) => p);
  const isCanary = (geometry) => lonLatBox(geometry)[3] < 30;

  // Canary Islands inset: moved next to the south-west of the peninsula, below Cádiz.
  const canaryBox = provinces.filter((p) => isCanary(p.geometry))
    .reduce((acc, p) => unionBox(acc, geometryBox(p.geometry, mercator)), emptyBox());
  const margin = 0.006;
  const [anchorX, anchorY] = mercator([-6.4, 35.75]);
  const shift = [anchorX - margin - canaryBox[2], anchorY + margin - canaryBox[1]];
  const canary = (p) => {
    const [x, y] = mercator(p);
    return [x + shift[0], y + shift[1]];
  };
  const rawFor = (geometry) => (isCanary(geometry) ? canary : mercator);
  const insetRaw = [canaryBox[0] + shift[0] - margin, canaryBox[1] + shift[1] - margin, canaryBox[2] + shift[0] + margin, canaryBox[3] + shift[1] + margin];

  const box = provinces.reduce((acc, p) => unionBox(acc, geometryBox(p.geometry, rawFor(p.geometry))), insetRaw);
  const fit = fitWidth(box, WIDTH, 80);
  const projectFor = (geometry) => {
    const raw = rawFor(geometry);
    return (p) => fit.apply(raw(p));
  };

  const features = [];
  const context = [];
  for (const province of provinces) {
    const f = feature(province, projectFor(province.geometry));
    if (!f) continue;
    // 54 = Gibraltar, drawn as context only
    if (province.id === '54') context.push(f.d);
    else features.push(f);
  }
  const view = [0, 0, WIDTH, fit.height];
  const overlaps = (b) => b[0] < view[2] + 500 && b[2] > view[0] - 500 && b[1] < view[3] + 500 && b[3] > view[1] - 500;
  for (const country of countries.features.filter((f) => SPAIN_CONTEXT.includes(f.properties.ADM0_A3))) {
    const { d } = encodePath(country.geometry, (p) => fit.apply(mercator(p)), { minDist: 2, keep: overlaps });
    if (d) context.push(d);
  }
  const borders = regions.map((r) => encodePath(r.geometry, projectFor(r.geometry)).d).join('');
  const insetBox = round([...fit.apply(insetRaw.slice(0, 2)), ...fit.apply(insetRaw.slice(2))]);

  features.sort((a, b) => a.id.localeCompare(b.id));
  return {
    width: WIDTH, height: fit.height, features, context: context.join(''), borders, inset: insetBox, slugs,
  };
}

async function main() {
  const flags = JSON.parse(await readFile(join(ROOT, 'config', 'flags.json'), 'utf8'));
  const geo = JSON.parse(await readFile(join(ROOT, 'config', 'geo.json'), 'utf8'));
  await mkdir(OUT, { recursive: true });
  const maps = { world: await buildWorld(flags.country), spain: await buildSpain(geo.province) };
  for (const [name, map] of Object.entries(maps)) {
    const json = JSON.stringify(map);
    await writeFile(join(OUT, `${name}.json`), json);
    const ids = new Set(map.features.map((f) => f.id));
    const unplaced = Object.entries(map.slugs).filter(([, id]) => !ids.has(id)).map(([slug]) => slug);
    console.log(`Map ${name}: ${map.features.length} shapes, ${(json.length / 1024).toFixed(0)} KB`
      + (unplaced.length ? ` (not drawn: ${unplaced.join(', ')})` : ''));
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
