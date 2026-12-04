#!/usr/bin/env node
// Downloads the map assets of the Locales page into the repo, so the site serves them
// itself (no CDN at runtime):
//   site/vendor/maplibre/  MapLibre GL JS (pinned release, SHA-256 checked) + licence
//   site/data/maps/locales-style.json  OpenFreeMap "dark" style tuned to the site colours
// Usage: npm run vendor   (only needed again to upgrade MapLibre or refresh the style)
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { ZipReader } from './lib/zip.js';

const ROOT = resolve(import.meta.dirname, '..');
const MAPLIBRE = {
  version: '6.20.0',
  sha256: '2dd1a8d17266d6a2e4217244eb3ca3f6cde26212e7b344770d7070d96b8c8b5c',
  files: ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css'],
};
const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';

async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'MetalJareBeers-site-build/1.0' } });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function vendorMapLibre() {
  const { version, sha256, files } = MAPLIBRE;
  const cache = join(ROOT, '.work', 'vendor', `maplibre-${version}.zip`);
  let zip = await readFile(cache).catch(() => null);
  if (!zip) {
    console.log(`Downloading MapLibre GL JS ${version}…`);
    zip = await download(`https://github.com/maplibre/maplibre-gl-js/releases/download/v${version}/dist.zip`);
    await mkdir(join(ROOT, '.work', 'vendor'), { recursive: true });
    await writeFile(cache, zip);
  }
  const hash = createHash('sha256').update(zip).digest('hex');
  if (hash !== sha256) throw new Error(`MapLibre dist.zip checksum mismatch: ${hash}`);

  const outDir = join(ROOT, 'site', 'vendor', 'maplibre');
  await mkdir(outDir, { recursive: true });
  const reader = await ZipReader.open(cache);
  try {
    for (const file of files) {
      const text = (await reader.readBuffer(`dist/${file}`)).toString('utf8')
        // Source maps are not shipped
        .replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, '\n');
      await writeFile(join(outDir, file), text);
    }
  } finally {
    await reader.close();
  }
  await writeFile(join(outDir, 'LICENSE.txt'), await download(`https://raw.githubusercontent.com/maplibre/maplibre-gl-js/v${version}/LICENSE.txt`));
  console.log(`  ${files.join(', ')}, LICENSE.txt → site/vendor/maplibre/`);
}

// Site palette (styles.css): warm dark browns, amber accent, blue-grey sea as on the Mapas page
const COLOURS = {
  background: '#15120f',
  landcover_ice_shelf: '#1b1815', landcover_glacier: '#1b1815',
  landuse_residential: '#1a1714', landcover_wood: '#1a1d16', landuse_park: '#1a1d16',
  water: '#111a21', waterway: '#111a21',
  building: '#221d18',
  'aeroway-taxiway': '#2b2620', 'aeroway-runway-casing': 'rgba(80,70,58,0.8)', 'aeroway-area': '#1e1a16', 'aeroway-runway': '#1e1a16',
  road_area_pier: '#15120f', road_pier: '#15120f',
  highway_path: '#2b2620', highway_minor: '#2b2620',
  highway_major_casing: 'rgba(80,70,58,0.8)', highway_major_inner: '#3a3229', highway_major_subtle: '#3a3229',
  highway_motorway_casing: 'rgba(96,82,64,0.8)', highway_motorway_inner: '#4a3d2c', highway_motorway_subtle: '#3a3229',
  railway_transit: '#2e2924', railway_minor: '#2e2924', railway: '#2e2924',
  railway_transit_dashline: '#15120f', railway_minor_dashline: '#15120f', railway_dashline: '#15120f',
  boundary_state: '#4a4136', 'boundary_country_z0-4': '#6b5d4c', 'boundary_country_z5-': '#6b5d4c',
};
const PAINT_KEY = { background: 'background-color', fill: 'fill-color', line: 'line-color' };
// Spanish names where OpenStreetMap has them
const SPANISH_NAME = ['coalesce', ['get', 'name:es'], ['get', 'name:latin'], ['get', 'name']];

/**
 * OpenFreeMap "dark" → the Locales style: site colours, Spanish place names, unused
 * sources removed and references to icons missing from the sprite (`icons`) dropped.
 */
export function tuneStyle(style, icons) {
  const used = new Set(style.layers.map((l) => l.source).filter(Boolean));
  for (const name of Object.keys(style.sources)) if (!used.has(name)) delete style.sources[name];
  for (const layer of style.layers) {
    const colour = COLOURS[layer.id];
    if (colour && PAINT_KEY[layer.type]) layer.paint = { ...layer.paint, [PAINT_KEY[layer.type]]: colour };
    for (const [group, key] of [['paint', 'fill-pattern'], ['paint', 'line-pattern'], ['layout', 'icon-image']]) {
      const value = layer[group]?.[key];
      if (value === undefined || !icons) continue;
      const names = JSON.stringify(value).match(/"[^"]+"/g)?.map((n) => n.slice(1, -1)) ?? [];
      // Expression words ("step", "zoom"…) are not icons; any other unknown name means a missing image
      const missing = names.filter((n) => !icons.has(n) && !['step', 'zoom', 'get', 'match', 'case', 'literal', ''].includes(n));
      if (missing.length) delete layer[group][key];
    }
    if (layer.type !== 'symbol' || !layer.layout?.['text-field']) continue;
    if (layer.id.startsWith('place_') || layer.id === 'water_name') layer.layout['text-field'] = SPANISH_NAME;
    if (layer.id.startsWith('place_')) {
      layer.paint = { ...layer.paint, 'text-color': '#b3a998', 'text-halo-color': 'rgba(20,18,16,0.85)' };
    } else if (layer.id === 'water_name') {
      layer.paint = { ...layer.paint, 'text-color': '#5d7280', 'text-halo-color': 'rgba(17,26,33,0.8)' };
    } else if (layer.id.startsWith('highway_name')) {
      layer.paint = { ...layer.paint, 'text-color': '#8a8073', 'text-halo-color': '#15120f' };
    }
  }
  style.name = 'MetalJare Beers — Locales (OpenFreeMap dark)';
  return style;
}

async function vendorStyle() {
  console.log(`Downloading ${STYLE_URL}…`);
  const style = JSON.parse((await download(STYLE_URL)).toString('utf8'));
  const sprite = JSON.parse((await download(`${style.sprite}.json`)).toString('utf8'));
  const outDir = join(ROOT, 'site', 'data', 'maps');
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'locales-style.json'), JSON.stringify(tuneStyle(style, new Set(Object.keys(sprite)))));
  console.log('  → site/data/maps/locales-style.json');
}

if (import.meta.main) {
  try {
    await vendorMapLibre();
    await vendorStyle();
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
}
