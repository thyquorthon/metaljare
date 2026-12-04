// Street map of the Locales page: MapLibre GL JS (stored in site/vendor) drawing the
// OpenFreeMap vector tiles with our tuned style. Everything runs in the browser:
// markers, clustering, popups, the reference point and its radius.
import { h } from './dom.js';

const LIBRARY = '../vendor/maplibre/maplibre-gl.mjs';
const STYLE = 'data/maps/locales-style.json';
const SPAIN = { center: [-3.7, 40.2], zoom: 4.6 };
// Marker colour by rating (1–5 jars): darker amber → bright amber
const RATING_COLOURS = ['#6b5531', '#8a6a35', '#b1823a', '#d99a3c', '#ffc266'];

export function webglAvailable() {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

// Inserted before the site's stylesheet so the site's dark overrides
// (popup, controls) win over the library defaults.
function loadCss(href) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = h('link', { rel: 'stylesheet', href });
  const site = document.querySelector('link[rel="stylesheet"]');
  if (site) site.before(link);
  else document.head.append(link);
}

const toFeature = (p) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
  properties: { id: p.id, rating: p.rating },
});

/** Polygon approximating a circle of `km` around { lat, lng } (for the radius). */
function circle({ lat, lng }, km, steps = 72) {
  const coords = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    const dLat = (km / 111.32) * Math.sin(a);
    const dLng = (km / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.cos(a);
    coords.push([lng + dLng, lat + dLat]);
  }
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [coords] }, properties: {} };
}

const empty = { type: 'FeatureCollection', features: [] };

/**
 * Creates the map. Callbacks: onSelect(id) when a marker is clicked, onMove(bounds)
 * after every move, onPick({ lat, lng }) on right-click / long-press (reference point),
 * popup(place) → DOM node for the marker popup.
 */
export async function createPlacesMap(container, { onSelect, onMove, onPick, popup }) {
  loadCss('vendor/maplibre/maplibre-gl.css');
  const maplibregl = await import(LIBRARY);
  const map = new maplibregl.Map({
    container, style: STYLE, ...SPAIN, maxZoom: 18,
    attributionControl: { compact: true },
    dragRotate: false, pitchWithRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

  let places = new Map();
  let selected = null;
  let openPopup = null;
  const ready = new Promise((resolve) => map.on('load', resolve));

  await ready;
  map.addSource('places', { type: 'geojson', data: empty, cluster: true, clusterRadius: 42, clusterMaxZoom: 14 });
  map.addSource('ref', { type: 'geojson', data: empty });
  map.addLayer({
    id: 'ref-radius', type: 'fill', source: 'ref', filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#4a90d9', 'fill-opacity': 0.08 },
  });
  map.addLayer({
    id: 'ref-radius-line', type: 'line', source: 'ref', filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'line-color': '#4a90d9', 'line-width': 1.5, 'line-dasharray': [3, 2] },
  });
  map.addLayer({
    id: 'clusters', type: 'circle', source: 'places', filter: ['has', 'point_count'],
    paint: {
      'circle-color': '#29251f', 'circle-stroke-color': '#f2a93b', 'circle-stroke-width': 2,
      'circle-radius': ['step', ['get', 'point_count'], 15, 10, 19, 50, 24],
    },
  });
  map.addLayer({
    id: 'cluster-count', type: 'symbol', source: 'places', filter: ['has', 'point_count'],
    layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-allow-overlap': true },
    paint: { 'text-color': '#ffc266' },
  });
  const unclustered = ['!', ['has', 'point_count']];
  map.addLayer({
    id: 'place-selected', type: 'circle', source: 'places', filter: ['==', ['get', 'id'], ''],
    paint: { 'circle-radius': 17, 'circle-color': 'rgba(255,194,102,0.25)', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 },
  });
  map.addLayer({
    id: 'place-points', type: 'circle', source: 'places', filter: unclustered,
    paint: {
      'circle-radius': 11, 'circle-stroke-color': '#141210', 'circle-stroke-width': 2,
      'circle-color': ['match', ['get', 'rating'], 1, RATING_COLOURS[0], 2, RATING_COLOURS[1], 3, RATING_COLOURS[2], 4, RATING_COLOURS[3], RATING_COLOURS[4]],
    },
  });
  map.addLayer({
    id: 'place-rating', type: 'symbol', source: 'places', filter: unclustered,
    layout: { 'text-field': ['to-string', ['get', 'rating']], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-allow-overlap': true },
    paint: { 'text-color': '#1a1206' },
  });
  map.addLayer({
    id: 'ref-point', type: 'circle', source: 'ref', filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 7, 'circle-color': '#4a90d9', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 },
  });

  for (const layer of ['clusters', 'place-points']) {
    map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
  }
  map.on('click', 'clusters', async (e) => {
    const feature = e.features[0];
    const zoom = await map.getSource('places').getClusterExpansionZoom(feature.properties.cluster_id);
    map.easeTo({ center: feature.geometry.coordinates, zoom });
  });
  map.on('click', 'place-points', (e) => {
    const { id } = e.features[0].properties;
    onSelect?.(id);
    api.select(id, { popup: true });
  });
  map.on('contextmenu', (e) => onPick?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
  map.on('moveend', () => onMove?.(api.bounds()));

  const api = {
    map,
    /** Shows these places (already filtered). */
    setPlaces(list) {
      places = new Map(list.map((p) => [p.id, p]));
      const located = list.filter((p) => typeof p.lat === 'number');
      map.getSource('places').setData({ type: 'FeatureCollection', features: located.map(toFeature) });
      if (selected && !places.has(selected)) api.select(null);
    },
    select(id, { popup: withPopup = false, fly = false } = {}) {
      selected = id;
      map.setFilter('place-selected', ['==', ['get', 'id'], id ?? '']);
      openPopup?.remove();
      openPopup = null;
      const place = id && places.get(id);
      if (!place || typeof place.lat !== 'number') return;
      if (fly) map.flyTo({ center: [place.lng, place.lat], zoom: Math.max(map.getZoom(), 15), essential: true });
      if (withPopup && popup) {
        openPopup = new maplibregl.Popup({ offset: 14, maxWidth: '260px', closeButton: true })
          .setLngLat([place.lng, place.lat]).setDOMContent(popup(place)).addTo(map);
      }
    },
    /** Reference point (blue dot) and radius circle; null removes them. */
    setReference(ref, radiusKm) {
      const features = ref ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [ref.lng, ref.lat] }, properties: {} }] : [];
      if (ref && radiusKm) features.unshift(circle(ref, radiusKm));
      map.getSource('ref').setData({ type: 'FeatureCollection', features });
    },
    /** Zooms to show these points (and the reference point, if any). */
    fit(list, ref) {
      const points = list.filter((p) => typeof p.lat === 'number').map((p) => [p.lng, p.lat]);
      if (ref) points.push([ref.lng, ref.lat]);
      if (!points.length) return;
      if (points.length === 1) {
        map.easeTo({ center: points[0], zoom: 14 });
        return;
      }
      const bounds = new maplibregl.LngLatBounds(points[0], points[0]);
      for (const point of points) bounds.extend(point);
      map.fitBounds(bounds, { padding: 50, maxZoom: 15, duration: 600 });
    },
    centre() {
      const { lat, lng } = map.getCenter();
      return { lat, lng };
    },
    bounds() {
      const b = map.getBounds();
      return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
    },
    resize: () => map.resize(),
  };
  return api;
}
