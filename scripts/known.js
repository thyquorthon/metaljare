// "Known beers" list: every beer MetalJare has drunk, from a plain text file kept by
// hand, matched with the Instagram posts so the site can show which ones are
// already posted, which have a photo ready (wip) and which are still missing.
//
// File format, one beer per line:  brewery,beer name,status
//   status: posted | missing | wip   (case-insensitive)
//   "Brewery.Beer,status" (a dot instead of the first comma) is accepted too.
//   Lines with more fields are collaborations ("brewery,brewery,beer,status")
//   or names with commas; both readings are tried when matching.
// The build keeps the file sorted by brewery and beer, so new beers can be added at the end.
import { readFile, writeFile } from 'node:fs/promises';

export const STATUSES = ['posted', 'wip', 'missing'];

/** Compact comparison key: lowercase, no accents, only letters and digits. */
export const norm = (text) => String(text ?? '')
  .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * Parses the list. Returns { entries, issues } where each entry is
 * { line, raw, brewery, name, status, readings: [{ breweries: [...], name }] }.
 */
export function parseKnownList(text) {
  const entries = [];
  const issues = [];
  String(text).split(/\r?\n/).forEach((rawLine, i) => {
    const raw = rawLine.trim();
    if (!raw || raw.startsWith('#')) return;
    const line = i + 1;
    let fields = raw.split(',').map(clean);
    let status = fields.at(-1).toLowerCase();
    // The line without its status field, to write a new status back
    let body = raw;
    if (STATUSES.includes(status) || fields.length >= 3) body = raw.slice(0, raw.lastIndexOf(',')).trim();
    if (STATUSES.includes(status)) fields = fields.slice(0, -1);
    else if (fields.length >= 3) {
      issues.push({ line, raw, message: `unknown status "${fields.at(-1)}" (use posted, missing or wip); taken as missing` });
      fields = fields.slice(0, -1);
      status = 'missing';
    } else {
      issues.push({ line, raw, message: 'no status (posted, missing or wip); taken as missing' });
      status = 'missing';
    }
    fields = fields.filter(Boolean);
    if (!fields.length) {
      issues.push({ line, raw, message: 'no beer name' });
      return;
    }

    let brewery;
    let name;
    const readings = [];
    if (fields.length === 1) {
      const [text] = fields;
      const dot = text.indexOf('.');
      if (dot > 0 && dot < text.length - 1) {
        brewery = clean(text.slice(0, dot));
        name = clean(text.slice(dot + 1));
        readings.push({ breweries: [brewery], name });
      } else {
        // Only one text: a brewery's main beer ("Alhambra") or "brewery beer" without separator
        brewery = '';
        name = text;
        readings.push({ breweries: [text], name: text }, { joined: text });
        issues.push({ line, raw, message: 'only one field: use "brewery,beer,status"' });
      }
    } else if (fields.length === 2) {
      [brewery, name] = fields;
      readings.push({ breweries: [brewery], name });
    } else {
      brewery = fields[0];
      name = fields.slice(1).join(', ');
      readings.push(
        { breweries: fields.slice(0, -1), name: fields.at(-1) },
        { breweries: [fields[0]], name: fields.slice(1).join(' ') },
        { breweries: [fields[0]], name: fields[1] },
      );
    }
    entries.push({ line, raw, body, brewery, name, status, readings });
  });
  return { entries, issues };
}

const similar = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a)));

/** Levenshtein distance, stopping early once it exceeds `max`. */
export function distance(a, b, max = Infinity) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, row[j]);
    }
    if (rowMin > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

/** Typo tolerance: 1 edit up to 8 letters, 2 up to 15, then 3. Short words must match. */
const typo = (a, b) => {
  const len = Math.min(a.length, b.length);
  if (len < 4) return a === b;
  const max = len <= 8 ? 1 : len <= 15 ? 2 : 3;
  return similar(a, b) || distance(a, b, max) <= max;
};

/** Last resort for leftovers: brewery and name each equal, contained or 1–3 typos apart. */
function fuzzy(reading, post) {
  if (reading.joined) return false;
  const breweries = (post.beer.brewery ?? []).map(norm);
  const wanted = reading.breweries.map(norm).filter(Boolean);
  return breweries.some((b) => wanted.some((w) => typo(b, w))) && typo(norm(post.beer.name), norm(reading.name));
}

/** 2 = exact brewery and name, 1 = close (one contains the other), 0 = no match. */
export function score(reading, post) {
  const breweries = (post.beer.brewery ?? []).map(norm);
  const name = norm(post.beer.name);
  if (reading.joined) {
    const text = norm(reading.joined);
    return breweries.some((b) => b + name === text) ? 2 : 0;
  }
  const wanted = reading.breweries.map(norm).filter(Boolean);
  const wantedName = norm(reading.name);
  const breweryExact = breweries.some((b) => wanted.includes(b));
  const breweryClose = breweryExact || breweries.some((b) => wanted.some((w) => similar(b, w)));
  if (breweryExact && name === wantedName) return 2;
  if (breweryClose && similar(name, wantedName)) return 1;
  return 0;
}

/** Letters of the post's breweries and name that appear in the list line. */
function coverage(reading, post) {
  const text = norm(reading.joined ?? [...reading.breweries, reading.name].join(' '));
  return [...(post.beer.brewery ?? []), post.beer.name].map(norm)
    .filter((part) => part && text.includes(part))
    .reduce((sum, part) => sum + part.length, 0);
}

/**
 * Matches list entries with published posts. Each entry gets the posts that match
 * best (exact before close); a post already matched exactly by another entry is not
 * reused for a close match. Returns { items, report }:
 *   items: what the page shows, sorted by brewery and name
 *   report: lines to fix in the list (status differs, no post found, posts not in the list)
 */
export function matchKnown(entries, posts) {
  // Readings are tried in order within each tier, so "Brewery,Trooper,666" matches the
  // collaboration "Trooper 666" and not also the beer called "Trooper"
  const best = entries.map((entry) => {
    for (const tier of [2, 1]) {
      for (const reading of entry.readings) {
        let matches = posts.filter((post) => score(reading, post) === tier);
        // Several close posts: keep those that cover most of the line's text
        // ("Trooper Fear of the Dark" → trooper + fear_of_the_dark, not the beer "Trooper")
        if (tier === 1 && matches.length > 1) {
          const covered = matches.map((post) => coverage(reading, post));
          const max = Math.max(...covered);
          matches = matches.filter((_, i) => covered[i] === max);
        }
        if (matches.length) return { entry, top: tier, matches };
      }
    }
    return { entry, top: 0, matches: [] };
  });
  const exactIds = new Set(best.filter((b) => b.top === 2).flatMap((b) => b.matches.map((p) => p.id)));
  for (const b of best) {
    if (b.top === 1) b.matches = b.matches.filter((p) => !exactIds.has(p.id));
  }
  // Typo tier: unmatched entries against still unused posts, one to one
  const taken = new Set(best.flatMap((b) => b.matches.map((p) => p.id)));
  for (const b of best) {
    if (b.matches.length) continue;
    const post = posts.find((p) => !taken.has(p.id) && b.entry.readings.some((r) => fuzzy(r, p)));
    if (!post) continue;
    taken.add(post.id);
    Object.assign(b, { top: 1, matches: [post] });
  }

  const used = new Set();
  const items = [];
  const report = {
    duplicates: [], shared: [], notFound: [], statusChanged: [], possible: [], closeMatches: [], onlyInstagram: [],
  };
  const firstLine = new Map();
  for (const entry of entries) {
    const key = `${norm(entry.brewery)}|${norm(entry.name)}`;
    if (firstLine.has(key)) report.duplicates.push({ entry, first: firstLine.get(key) });
    else firstLine.set(key, entry.line);
  }
  const linesByPost = new Map();
  for (const { entry, top, matches } of best) {
    const newest = [...matches].sort((a, b) => b.takenAt.localeCompare(a.takenAt));
    const item = { brewery: entry.brewery, name: entry.name, status: entry.status };
    items.push(item);
    // Only an exact match may overrule a "missing"/"wip" status written in the list
    if (newest.length && top === 1 && entry.status !== 'posted') {
      report.possible.push({ entry, post: newest[0] });
      continue;
    }
    newest.forEach((p) => {
      used.add(p.id);
      linesByPost.set(p.id, [...(linesByPost.get(p.id) ?? []), entry]);
    });
    if (newest.length) {
      item.status = 'posted';
      item.posts = newest.map((p) => p.id);
      if (entry.status !== 'posted') report.statusChanged.push({ entry, post: newest[0] });
      if (top === 1) report.closeMatches.push({ entry, post: newest[0] });
    } else if (entry.status === 'posted') {
      report.notFound.push({ entry });
    }
  }
  const duplicateLines = new Set(report.duplicates.map((d) => d.entry.line));
  for (const [id, lines] of linesByPost) {
    const distinct = lines.filter((e) => !duplicateLines.has(e.line));
    if (distinct.length > 1) report.shared.push({ post: posts.find((p) => p.id === id), entries: distinct });
  }
  for (const post of posts) {
    if (used.has(post.id)) continue;
    report.onlyInstagram.push({ post });
    items.push({
      brewery: (post.beer.brewery ?? []).join(' + '), name: post.beer.name ?? '', status: 'posted',
      posts: [post.id], slugs: true,
    });
  }
  items.sort((a, b) => collator.compare(sortKey(a), sortKey(b)));
  return { items, report };
}

// Same order on the page and in the list file: brewery, then beer (accents and case ignored)
const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
const sortKey = (item) => `${item.brewery || item.name}\u0000${item.name}`;

/**
 * The list text sorted by brewery and beer, with the lines in `posted` (line numbers)
 * set to "posted". Comment lines stay on top, blank lines are dropped, the text of
 * each line is kept as typed. Line endings and a final newline are preserved.
 */
export function rewriteKnownList(text, posted = new Set()) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const { entries } = parseKnownList(text);
  const byLine = new Map(entries.map((e) => [e.line, e]));
  const comments = [];
  const rows = [];
  text.split(/\r?\n/).forEach((rawLine, i) => {
    const raw = rawLine.trim();
    if (!raw) return;
    if (raw.startsWith('#')) return comments.push(raw);
    const entry = byLine.get(i + 1);
    rows.push({
      text: entry && posted.has(entry.line) ? `${entry.body},posted` : raw,
      key: entry ? `${sortKey(entry)}\u0000${raw}` : raw,
    });
  });
  rows.sort((a, b) => collator.compare(a.key, b.key));
  const out = [...comments, ...rows.map((r) => r.text)].join(eol);
  return /\r?\n\s*$/.test(text) ? out + eol : out;
}

/**
 * Reads the list and the published posts, writes known.json and returns the report.
 * With `rewrite`, the list file itself is sorted and the lines an exact post match
 * proves posted are set to "posted" (the previous version is kept in `backupPath`).
 */
export async function buildKnown({ listPath, postsPath, outPath, rewrite = false, backupPath }) {
  const [original, posts] = await Promise.all([readFile(listPath, 'utf8'), readFile(postsPath, 'utf8').then(JSON.parse)]);
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  let text = original.slice(bom.length);
  let { entries, issues } = parseKnownList(text);
  let { items, report } = matchKnown(entries, posts);
  const rewritten = { changed: false, posted: [] };
  if (rewrite) {
    const posted = report.statusChanged;
    const sorted = rewriteKnownList(text, new Set(posted.map((s) => s.entry.line)));
    if (sorted !== text) {
      if (backupPath) await writeFile(backupPath, original);
      await writeFile(listPath, bom + sorted);
      Object.assign(rewritten, { changed: true, posted });
      // Match again so the report's line numbers point into the sorted file
      text = sorted;
      ({ entries, issues } = parseKnownList(text));
      ({ items, report } = matchKnown(entries, posts));
    }
  }
  await writeFile(outPath, JSON.stringify(items));
  const counts = Object.fromEntries(STATUSES.map((s) => [s, items.filter((i) => i.status === s).length]));
  return { entries, issues, items, report, counts, rewritten };
}

const postText = (post) => `${post.takenAt.slice(0, 10)}  ${(post.beer.brewery ?? []).join(' + ')} / ${post.beer.name ?? '?'}`;

/** Plain-text report of what to review in the list (written next to it). */
export function formatKnownReport({ issues, report, counts, items, rewritten }) {
  const out = [
    'Known beers report — generated by npm run build / npm run known',
    `${items.length} beers on the page: ${counts.posted} posted, ${counts.wip} wip, ${counts.missing} missing`,
  ];
  if (rewritten?.changed) out.push('The list file was sorted (line numbers below refer to the sorted file).');
  out.push('');
  const section = (title, rows) => {
    if (!rows.length) return;
    out.push(`## ${title} (${rows.length})`, ...rows.map((r) => `  ${r}`), '');
  };
  section('Set to posted in the list file by this run (an exact post was found)',
    (rewritten?.posted ?? []).map(({ entry, post }) => `${entry.raw}  →  ${postText(post)}`));
  section('Lines to fix in the list', issues.map((i) => `line ${i.line}: ${i.raw}  →  ${i.message}`));
  section('Duplicate lines: delete one of them',
    report.duplicates.map(({ entry, first }) => `line ${entry.line}: ${entry.raw}  (same as line ${first})`));
  section('Several lines match the same post: make the names more specific (e.g. "brewery,collaborator,beer,status")',
    report.shared.map(({ post, entries }) => `${postText(post)}  ←  ${entries.map((e) => `line ${e.line}: ${e.raw}`).join('  |  ')}`));
  section('Marked missing/wip but posted on Instagram: shown as posted, update the list',
    report.statusChanged.map(({ entry, post }) => `line ${entry.line}: ${entry.raw}  →  ${postText(post)}`));
  section('Marked missing/wip, a similar post exists: if it is the same beer, mark it posted',
    report.possible.map(({ entry, post }) => `line ${entry.line}: ${entry.raw}  ~  ${postText(post)}`));
  section('Marked posted but not found on the website (post without ABV/rating, or different spelling)',
    report.notFound.map(({ entry }) => `line ${entry.line}: ${entry.raw}`));
  section('On the website but not in the list: shown anyway, add them to the list',
    report.onlyInstagram.map(({ post }) => postText(post)));
  section('Matched despite spelling differences (for information)',
    report.closeMatches.map(({ entry, post }) => `line ${entry.line}: ${entry.raw}  ≈  ${postText(post)}`));
  return out.join('\n');
}
