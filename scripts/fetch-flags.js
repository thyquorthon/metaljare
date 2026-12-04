#!/usr/bin/env node
// Downloads the small flag images shown next to country/province names.
// Usage: npm run flags [-- --force]
//   countries: flagcdn.com PNGs (public-domain flags), by ISO code from config/flags.json
//   provinces: Wikimedia Commons thumbnails of the files named in config/flags.json
// Writes site/flags/{country,province}/<slug>.png, site/flags/index.json (which flags
// exist, read by the page) and site/flags/credits.html (licences and authors).
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'site', 'flags');
const WIDTH = 80;
const HEADERS = { 'User-Agent': 'MetalJareBeers/1.0 (static personal site; flag download)' };
const { values: args } = parseArgs({ options: { force: { type: 'boolean', default: false } } });

const exists = (path) => stat(path).then(() => true, () => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const stripTags = (html) => String(html ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

async function download(url, path) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  await writeFile(path, Buffer.from(await res.arrayBuffer()));
}

/** Image info for Commons files, 50 titles per request (API limit). */
async function commonsInfo(files) {
  const info = new Map();
  for (let i = 0; i < files.length; i += 50) {
    const titles = files.slice(i, i + 50).map((f) => `File:${f}`).join('|');
    const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo'
      + `&iiprop=url|extmetadata&iiextmetadatafilter=LicenseShortName|Artist&iiurlwidth=${WIDTH}`
      + `&titles=${encodeURIComponent(titles)}`;
    const json = await (await fetch(url, { headers: HEADERS })).json();
    const normalized = new Map((json.query.normalized ?? []).map((n) => [n.to, n.from]));
    for (const page of Object.values(json.query.pages)) {
      const file = (normalized.get(page.title) ?? page.title).replace(/^File:/, '');
      const ii = page.imageinfo?.[0];
      info.set(file, ii && {
        thumb: ii.thumburl,
        page: ii.descriptionurl,
        license: ii.extmetadata?.LicenseShortName?.value ?? 'unknown',
        artist: stripTags(ii.extmetadata?.Artist?.value) || 'unknown',
      });
    }
  }
  return info;
}

async function main() {
  const config = JSON.parse(await readFile(join(ROOT, 'config', 'flags.json'), 'utf8'));
  const index = { country: [], province: [] };
  const credits = [];
  const failures = [];

  await mkdir(join(OUT, 'country'), { recursive: true });
  for (const [slug, code] of Object.entries(config.country)) {
    const path = join(OUT, 'country', `${slug}.png`);
    try {
      if (args.force || !(await exists(path))) await download(`https://flagcdn.com/w${WIDTH}/${code}.png`, path);
      index.country.push(slug);
    } catch (err) {
      failures.push(`country ${slug}: ${err.message}`);
    }
  }

  await mkdir(join(OUT, 'province'), { recursive: true });
  const info = await commonsInfo([...new Set(Object.values(config.province))]);
  for (const [slug, file] of Object.entries(config.province)) {
    const meta = info.get(file);
    if (!meta?.thumb) {
      failures.push(`province ${slug}: "${file}" not found on Wikimedia Commons`);
      continue;
    }
    const path = join(OUT, 'province', `${slug}.png`);
    try {
      if (args.force || !(await exists(path))) {
        await download(meta.thumb, path);
        await sleep(300); // be gentle with upload.wikimedia.org
      }
      index.province.push(slug);
      credits.push({ slug, file, ...meta });
    } catch (err) {
      failures.push(`province ${slug}: ${err.message}`);
    }
  }

  await writeFile(join(OUT, 'index.json'), JSON.stringify(index));
  const rows = credits.map((c) => `<tr><td>${escapeHtml(c.slug.replace(/_/g, ' '))}</td>`
    + `<td><a href="${escapeHtml(c.page)}">${escapeHtml(c.file)}</a></td>`
    + `<td>${escapeHtml(c.artist)}</td><td>${escapeHtml(c.license)}</td></tr>`).join('\n');
  await writeFile(join(OUT, 'credits.html'), `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Créditos de las banderas · MetalJare Beers</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#141210;color:#f3ede4;margin:2rem auto;max-width:960px;padding:0 1rem}
a{color:#f2a93b}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #3a342c;padding:.4rem;text-align:left;vertical-align:top}</style>
</head><body>
<h1>Créditos de las banderas</h1>
<p>Banderas de países: <a href="https://flagcdn.com">flagcdn.com</a> (dominio público).</p>
<p>Banderas de provincias: <a href="https://commons.wikimedia.org">Wikimedia Commons</a>. Las provincias sin bandera propia usan la de su comunidad autónoma.</p>
<table><thead><tr><th>Provincia</th><th>Archivo</th><th>Autor</th><th>Licencia</th></tr></thead>
<tbody>
${rows}
</tbody></table>
<p><a href="./../">← Volver</a></p>
</body></html>
`);

  console.log(`Flags: ${index.country.length} countries, ${index.province.length} provinces → ${OUT}`);
  for (const f of failures) console.warn(`  ⚠ ${f}`);
  if (failures.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
