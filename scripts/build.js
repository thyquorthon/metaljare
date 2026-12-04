#!/usr/bin/env node
// Usage: node scripts/build.js [--export <zip>] [--out <dir>] [--prune] [--force] [--check] [--no-media]
//                              [--known <list.txt>] [--known-only] [--places <places.txt>] [--places-only] [--offline]
// Without --export, the newest *.zip in ./exports is used.
// --check only lists beer data rows with problems; nothing is written.
// Media files are copied to the parent of --out (site/media by default).
// The known beers list (default exports/beers_drinked.txt) is matched with the posts at
// the end of every run, then sorted in place (missing/wip lines with an exact post become
// posted; the previous file is kept as beers_drinked.bak.txt); --known-only does just that step.
// Then the places list (default content/places.txt) is checked, tidied and published as
// site/data/places.json; --places-only does just that, --offline skips position lookups.
import { readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, resolve, basename, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { extractFromExport } from './extract/from-export.js';
import { transformPosts, toPublished, mediaPath, DEFAULT_TIME_ZONE } from './transform.js';
import { mergePosts, buildFacets } from './merge.js';
import { syncMedia } from './media.js';
import { buildKnown, formatKnownReport } from './known.js';
import { buildPlaces, formatPlacesReport } from './places.js';

const ROOT = resolve(import.meta.dirname, '..');

const { values: args } = parseArgs({
  options: {
    export: { type: 'string' },
    out: { type: 'string', default: join(ROOT, 'site', 'data') },
    prune: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    'no-media': { type: 'boolean', default: false },
    known: { type: 'string', default: join(ROOT, 'exports', 'beers_drinked.txt') },
    'known-only': { type: 'boolean', default: false },
    places: { type: 'string', default: join(ROOT, 'content', 'places.txt') },
    'places-only': { type: 'boolean', default: false },
    offline: { type: 'boolean', default: false },
  },
});

/** Matches the known beers list with the published posts → known.json + report file. */
async function updateKnown() {
  const listPath = resolve(args.known);
  const postsPath = join(args.out, 'posts.json');
  if (!(await stat(listPath).catch(() => null))) {
    console.log(`Known beers: no list at ${relative(ROOT, listPath)} — skipped.`);
    return;
  }
  const backupPath = listPath.replace(/(\.[^.\\/]*)?$/, '.bak$1');
  const result = await buildKnown({ listPath, postsPath, outPath: join(args.out, 'known.json'), rewrite: true, backupPath });
  const reportPath = listPath.replace(/(\.[^.\\/]*)?$/, '.report.txt');
  await writeFile(reportPath, formatKnownReport(result));
  const { counts, report, issues, rewritten } = result;
  console.log(`Known beers: ${result.items.length} (${counts.posted} posted, ${counts.wip} wip, ${counts.missing} missing) → ${join(args.out, 'known.json')}`);
  if (rewritten.changed) {
    const posted = rewritten.posted.length ? `, ${rewritten.posted.length} set to posted` : '';
    console.log(`  ${relative(ROOT, listPath)} sorted${posted} (previous version: ${relative(ROOT, backupPath)})`);
  }
  const todo = [
    [issues.length, 'lines to fix'],
    [report.duplicates.length, 'duplicate lines'],
    [report.shared.length, 'posts matched by several lines'],
    [report.statusChanged.length, 'marked missing/wip but posted'],
    [report.possible.length, 'possible matches'],
    [report.notFound.length, 'marked posted but not on the website'],
    [report.onlyInstagram.length, 'posts not in the list'],
  ].filter(([n]) => n);
  if (todo.length) {
    console.log(`  ⚠ ${todo.map(([n, text]) => `${n} ${text}`).join(', ')} — see ${relative(ROOT, reportPath)}`);
  }
}

/** Places list → places.json + report; the list itself is tidied (backup kept). */
async function updatePlaces() {
  const listPath = resolve(args.places);
  if (!(await stat(listPath).catch(() => null))) {
    console.log(`Places: no list at ${relative(ROOT, listPath)} — skipped.`);
    return;
  }
  const flags = await readJson(join(ROOT, 'config', 'flags.json'), {});
  const geo = await readJson(join(ROOT, 'config', 'geo.json'), {});
  const timeZone = process.env.SITE_TZ ?? DEFAULT_TIME_ZONE;
  const result = await buildPlaces({
    listPath,
    postsPath: join(args.out, 'posts.json'),
    outPath: join(args.out, 'places.json'),
    backupPath: listPath.replace(/(\.[^.\\/]*)?$/, '.bak$1'),
    slugs: { country: new Set(Object.keys(flags.country ?? {})), province: new Set(Object.keys(geo.province ?? {})) },
    aliases: await readJson(join(ROOT, 'config', 'aliases.json'), {}),
    isoOf: (country) => flags.country?.[country] ?? '',
    timeZone,
    offline: args.offline,
    log: (text) => console.log(text),
  });
  const reportPath = listPath.replace(/(\.[^.\\/]*)?$/, '.report.txt');
  await writeFile(reportPath, formatPlacesReport(result, { timeZone }));
  const { items, places, positions, links, rewritten, blockedRewrite } = result;
  const linked = items.reduce((n, p) => n + (p.posts?.length ?? 0), 0);
  console.log(`Places: ${items.length} on the page, ${linked} linked posts → ${join(args.out, 'places.json')}`);
  if (rewritten) console.log(`  ${relative(ROOT, listPath)} tidied (previous version: ${relative(ROOT, listPath.replace(/(\.[^.\\/]*)?$/, '.bak$1'))})`);
  const todo = [
    [result.parseIssues.length, 'unreadable lines'],
    [places.filter((p) => !p.ok).length, 'places left out'],
    [result.issues.filter((i) => !i.error).length + result.checks.length, 'warnings'],
    [positions.found.length, 'positions filled in'],
    [positions.failed.length, 'without position'],
    [links.visits.length, 'last visits updated'],
    [links.unknownTags.length + links.leftOutTags.length, 'posts with an unknown place'],
    [links.beersNotFound.length, '"beers:" entries not found'],
  ].filter(([n]) => n);
  if (todo.length || blockedRewrite) {
    console.log(`  ⚠ ${todo.map(([n, text]) => `${n} ${text}`).join(', ')}${blockedRewrite ? ' (file not tidied)' : ''} — see ${relative(ROOT, reportPath)}`);
  }
}

/** Steps that only need posts.json: run at the end of every build, even when the ZIP is skipped. */
async function updateLists() {
  await updateKnown();
  await updatePlaces();
}

/** Prints one line per post whose § row needs a manual fix in Instagram. */
function printBeerIssues(warnings, timeZone) {
  if (!warnings.length) {
    console.log('✔ All beer data rows are complete.');
    return;
  }
  const byPost = new Map();
  for (const { post, row, message } of warnings) {
    const entry = byPost.get(post.id) ?? { post, row, problems: [] };
    entry.problems.push(message);
    byPost.set(post.id, entry);
  }
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  const rows = [...byPost.values()]
    .sort((a, b) => b.post.takenAt.localeCompare(a.post.takenAt))
    .map(({ post, row, problems }) => ({
    date: localDate.format(new Date(post.takenAt)),
    beer: post.beer.name ?? '?',
    brewery: post.beer.brewery?.join(' + ') ?? '?',
    problems: problems.join('; '),
    row,
  }));
  const width = (key, title) => Math.max(title.length, ...rows.map((r) => r[key].length));
  const w = { date: 10, beer: width('beer', 'Beer'), brewery: width('brewery', 'Brewery') };
  const line = (d, b, br, p) => `  ${d.padEnd(w.date)}  ${b.padEnd(w.beer)}  ${br.padEnd(w.brewery)}  ${p}`;

  console.log(`\n⚠ ${rows.length} post(s) with incomplete beer data rows — fix the caption in Instagram:`);
  console.log(line('Date', 'Beer', 'Brewery', 'Problem'));
  for (const r of rows) {
    console.log(line(r.date, r.beer, r.brewery, r.problems));
    console.log(`  ${' '.repeat(w.date)}  ${r.row}`);
  }
}

async function newestExport(dir) {
  const zips = (await readdir(dir).catch(() => [])).filter((f) => f.toLowerCase().endsWith('.zip'));
  if (!zips.length) return null;
  const withTime = await Promise.all(zips.map(async (f) => ({ f, t: (await stat(join(dir, f))).mtimeMs })));
  return join(dir, withTime.sort((a, b) => b.t - a.t)[0].f);
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function main() {
  if (args['known-only'] || args['places-only']) {
    if (args['known-only']) await updateKnown();
    if (args['places-only']) await updatePlaces();
    return;
  }
  const zipPath = args.export ? resolve(args.export) : await newestExport(join(ROOT, 'exports'));
  if (!zipPath) {
    console.log('No export ZIP found in ./exports — nothing to do.');
    await updateLists();
    return;
  }

  const postsPath = join(args.out, 'posts.json');
  const metaPath = join(args.out, 'meta.json');
  const existing = await readJson(postsPath, []);
  const meta = await readJson(metaPath, { sources: [] });
  // A ZIP replaced under the same name must be processed again, so size and date are part of the key
  const zipStat = await stat(zipPath);
  const source = `${basename(zipPath)} (${zipStat.size} bytes, ${zipStat.mtime.toISOString()})`;

  if (meta.sources.includes(source) && !args.force && !args.check) {
    console.log(`${basename(zipPath)} already processed — skipping (use --force to reprocess).`);
    await updateLists();
    return;
  }

  const timeZone = process.env.SITE_TZ ?? DEFAULT_TIME_ZONE;
  // Maps misspelled § values to a canonical one, per field: { "country": { "belgiun": "belgium" } }
  const aliases = await readJson(join(ROOT, 'config', 'aliases.json'), {});
  console.log(`Reading ${basename(zipPath)}…`);
  const { posts: raw, files } = await extractFromExport(zipPath);
  console.log(`  ${raw.length} raw posts from ${files.join(', ')}`);

  const warnings = [];
  const incoming = transformPosts(raw, { timeZone, aliases, onWarning: (w) => warnings.push(w) });
  console.log(`  ${incoming.filter((p) => p.beer).length} posts with beer data`);
  if (args.check) {
    printBeerIssues(warnings, timeZone);
    return;
  }

  const published = incoming.map(toPublished).filter(Boolean);
  const publishedIds = new Set(published.map((p) => p.id));
  // Posts in this export that do not qualify (no beer data / ABV / rating, or video only)
  const skippedIds = new Set(incoming.filter((p) => !publishedIds.has(p.id)).map((p) => p.id));
  console.log(`  ${published.length} posts published (beer data with ABV and rating, photos only), ${skippedIds.size} skipped`);

  const merged = mergePosts(existing, published, { prune: args.prune });
  // Also drops posts that stopped qualifying and data written before this rule existed
  const posts = merged.posts.filter((p) => !skippedIds.has(p.id)).map(toPublished).filter(Boolean);
  const stats = { ...merged.stats, removed: merged.stats.removed + merged.posts.length - posts.length };
  console.log(`  added ${stats.added}, updated ${stats.updated}, unchanged ${stats.unchanged}, removed ${stats.removed}`);

  const changed = stats.added || stats.updated || stats.removed || existing.length !== posts.length;
  const nextMeta = {
    updatedAt: changed || !meta.updatedAt ? new Date().toISOString() : meta.updatedAt,
    timeZone,
    sources: [...new Set([...meta.sources, source])],
    facets: buildFacets(posts),
  };

  await mkdir(args.out, { recursive: true });
  if (changed) await writeFile(postsPath, JSON.stringify(posts));
  console.log(`Wrote ${posts.length} posts → ${postsPath}${changed ? '' : ' (unchanged)'}`);

  if (!args['no-media']) {
    console.log('Copying original media…');
    const srcs = new Set(posts.flatMap((p) => p.media.map((m) => m.src)));
    const media = raw.flatMap((r) => r.media).filter((m) => srcs.has(mediaPath(m)));
    const result = await syncMedia({ zipPath, media, posts, siteDir: resolve(args.out, '..') });
    const m = result.stats;
    console.log(`  copied ${m.copied}, already present ${m.present}, removed ${m.removed} unused, missing ${m.missing}`);
    for (const w of result.warnings) console.warn(`  ⚠ ${w}`);
  }

  // Written last: if the media step fails, the export is not marked as processed
  await writeFile(metaPath, JSON.stringify(nextMeta, null, 1));
  printBeerIssues(warnings, timeZone);
  await updateLists();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
