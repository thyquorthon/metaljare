// "Locales": the places where MetalJare drinks beer, from a hand-kept text file
// (content/places.txt) → site/data/places.json + a report of what to review.
//
// File format: one block per place, "key: value" lines, a blank line between places,
// "#" lines are comments. A line without "key:" continues the previous value.
//   id, name, type, country, province, city, address, position, maps, rating,
//   visited, tags, taps, website, instagram, description, beers
// The build keeps the file tidy: blocks sorted by country → city → name, keys in a
// fixed order, missing ids and positions filled in and last visits updated from the
// posts tagged §local_<id>. See docs/locales-plan.md.
import { readFile, writeFile } from 'node:fs/promises';
import { norm, parseKnownList, score } from './known.js';

export const PLACE_TYPES = {
  bar: 'Bar', cerveceria: 'Cervecería', taproom: 'Taproom', brewpub: 'Brewpub', fabrica: 'Fábrica', restaurante: 'Restaurante',
};
export const PLACE_KEYS = [
  'id', 'name', 'type', 'country', 'province', 'city', 'address', 'position', 'maps', 'rating',
  'visited', 'tags', 'taps', 'website', 'instagram', 'description', 'beers',
];
const MAX_DESCRIPTION = 280;
const FAR_FROM_CITY_KM = 50;
const SAME_SPOT_M = 20;

const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
const TYPE_BY_KEY = new Map(Object.entries(PLACE_TYPES).flatMap(([slug, label]) => [[norm(slug), slug], [norm(label), slug]]));

/** "La Tape" → "la_tape" */
export const placeId = (name) => String(name ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * Splits the text into blocks. Returns { header, blocks, issues }: header = the first run
 * of comment lines; each block = { line, comments, fields: [{ key, value, line }] }, where
 * comments are the "#" lines right before or inside the block (they move with it).
 */
export function parsePlacesText(text) {
  const header = [];
  const blocks = [];
  const issues = [];
  let block = null;
  let pending = [];
  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((rawLine, i) => {
    const line = i + 1;
    const raw = rawLine.trim();
    if (!raw) {
      block = null;
      if (!blocks.length && !header.length) header.push(...pending.splice(0));
      return;
    }
    if (raw.startsWith('#')) {
      if (block) block.comments.push(raw);
      else pending.push(raw);
      return;
    }
    const field = raw.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    // "https://…" on a wrapped line is not a "https" field
    const isField = field && !field[2].startsWith('//');
    if (!isField && block?.fields.length) {
      const last = block.fields.at(-1);
      last.value = clean(`${last.value} ${raw}`);
      return;
    }
    if (!isField) {
      issues.push({ line, message: `not a "key: value" line: ${raw}` });
      return;
    }
    if (!block) {
      if (!blocks.length && !header.length) header.push(...pending.splice(0));
      block = { line, comments: pending.splice(0), fields: [] };
      blocks.push(block);
    }
    block.fields.push({ key: field[1].toLowerCase(), value: clean(field[2]), line });
  });
  // Comments after the last place stay at the end of it
  if (pending.length) (blocks.length ? blocks.at(-1).comments : header).push(...pending);
  return { header, blocks, issues };
}

/** "40.42651, -3.70648" (also "40.42651 -3.70648") → { lat, lng } rounded to 5 decimals, or null. */
export function parsePosition(text) {
  const m = String(text ?? '').trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const [lat, lng] = [Number(m[1]), Number(m[2])];
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat: round5(lat), lng: round5(lng) };
}
const round5 = (n) => Math.round(n * 1e5) / 1e5;
export const formatPosition = ({ lat, lng }) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/**
 * Coordinates written in a Google Maps URL: the place pin (!3d…!4d…) first, then a
 * "query=lat,lng" parameter, then the map centre (@lat,lng). Short links have none.
 */
export function positionFromMapsLink(url) {
  let text = String(url ?? '');
  try {
    text = decodeURIComponent(text);
  } catch {
    // A stray "%" in the link: read it as it is
  }
  const pins = [...text.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)];
  const query = text.match(/[?&](?:q|query|ll|destination|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  const centre = text.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  const found = pins.at(-1) ?? query ?? centre;
  return found ? parsePosition(`${found[1]}, ${found[2]}`) : null;
}

/** Great-circle distance in km. */
export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const firstDay = (date) => (date.length === 4 ? `${date}-01-01` : date.length === 7 ? `${date}-01` : date);
export const localDate = (iso, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

/**
 * Turns the blocks into places. Returns { places, issues }: every block yields a place
 * (with its block), `ok: false` when it must be left out of the site.
 * `slugs` = { country: Set, province: Set }, `aliases` as in config/aliases.json.
 */
export function readPlaces(blocks, { slugs = {}, aliases = {} } = {}) {
  const issues = [];
  const ids = new Map();
  // Ids written in the file are reserved first, so a generated one never takes them
  const taken = new Set(blocks.map((b) => b.fields.find((f) => f.key === 'id')?.value).filter(Boolean));
  const freeId = (name, city) => {
    const base = placeId(name);
    const candidates = [base, `${base}_${placeId(city)}`, ...Array.from({ length: 98 }, (_, i) => `${base}_${i + 2}`)];
    const id = candidates.find((c) => c && !c.endsWith('_') && !taken.has(c));
    taken.add(id);
    return id;
  };
  const places = blocks.map((block) => {
    const seen = new Set();
    const value = (key) => block.fields.find((f) => f.key === key)?.value ?? '';
    const lineOf = (key) => block.fields.find((f) => f.key === key)?.line ?? block.line;
    const name = value('name');
    const place = { block, ok: true, name, updates: {} };
    const report = (key, message, error = false) => {
      issues.push({ line: lineOf(key), place: name || `(line ${block.line})`, message, error });
      if (error) place.ok = false;
    };
    for (const f of block.fields) {
      if (!PLACE_KEYS.includes(f.key)) report(f.key, `unknown field "${f.key}" (kept, but not used)`);
      else if (seen.has(f.key)) report(f.key, `"${f.key}" written twice: the first one is used`);
      seen.add(f.key);
    }

    if (!name) report('name', 'no name', true);
    let id = value('id');
    if (!id && name) {
      id = freeId(name, value('city'));
      place.updates.id = id;
    }
    if (id && !/^[a-z0-9_]+$/.test(id)) report('id', `id "${id}" may only use a-z, 0-9 and _`, true);
    else if (id && ids.has(id)) report('id', `id "${id}" already used by ${ids.get(id)}`, true);
    else if (id) ids.set(id, name);
    place.id = id;

    const typeText = value('type');
    place.types = [];
    for (const t of typeText.split(',').map(clean).filter(Boolean)) {
      const slug = TYPE_BY_KEY.get(norm(t));
      if (slug) place.types.push(slug);
      else report('type', `unknown type "${t}" (use ${Object.values(PLACE_TYPES).join(', ')})`, true);
    }
    place.types = [...new Set(place.types)];
    if (!typeText) report('type', 'no type', true);

    const slugOf = (key) => {
      const raw = value(key).toLowerCase().replace(/\s+/g, '_');
      return aliases[key]?.[raw] ?? raw;
    };
    place.country = slugOf('country');
    if (!place.country) report('country', 'no country', true);
    else if (slugs.country && !slugs.country.has(place.country)) report('country', `country "${place.country}" has no flag/label (config/flags.json)`);
    place.province = slugOf('province') || undefined;
    if (place.province && slugs.province && !slugs.province.has(place.province)) report('province', `province "${place.province}" is not in config/geo.json`);
    if (place.country === 'spain' && !place.province) report('country', 'Spanish place without province');

    place.city = value('city');
    if (!place.city) report('city', 'no city', true);

    const rating = value('rating');
    if (!/^[1-5]$/.test(rating)) report('rating', rating ? `rating "${rating}" must be 1 to 5 jars` : 'no rating (1 to 5 jars)', true);
    else place.rating = Number(rating);

    const position = value('position');
    if (position) {
      place.position = parsePosition(position);
      if (!place.position) report('position', `position "${position}" is not "latitude, longitude"`);
      else if (formatPosition(place.position) !== position) place.updates.position = formatPosition(place.position);
    }

    const visited = value('visited');
    if (visited && !/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/.test(visited)) {
      report('visited', `visited "${visited}" must be YYYY, YYYY-MM or YYYY-MM-DD`);
    } else if (visited) place.visited = visited;

    const taps = value('taps');
    if (taps && !/^\d+$/.test(taps)) report('taps', `taps "${taps}" is not a number`);
    else if (taps) place.taps = Number(taps);

    const description = value('description');
    if (description.length > MAX_DESCRIPTION) report('description', `description is ${description.length} characters (max ${MAX_DESCRIPTION})`);
    const maps = value('maps');
    if (maps && !/^https?:\/\//i.test(maps)) report('maps', 'maps must be a link (https://…)');
    Object.assign(place, {
      address: value('address') || undefined,
      maps: /^https?:\/\//i.test(maps) ? maps : undefined,
      description: description || undefined,
      tags: value('tags').split(',').map(clean).filter(Boolean),
      website: value('website') ? (/^https?:\/\//i.test(value('website')) ? value('website') : `https://${value('website')}`) : undefined,
      instagram: value('instagram').replace(/^.*instagram\.com\//i, '').replace(/^@/, '').replace(/[/?].*$/, '') || undefined,
      beers: value('beers').split('|').map(clean).filter(Boolean),
    });
    return place;
  });
  return { places, issues };
}

const USER_AGENT = 'MetalJareBeers-site-build/1.0 (static personal site; places geocoding)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Follows the redirects of a short Google Maps link (maps.app.goo.gl) without loading the page. */
async function expandLink(url, fetchFn) {
  let current = url;
  for (let i = 0; i < 6; i++) {
    const res = await fetchFn(current, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT } });
    const next = res.headers.get('location');
    if (!next || res.status < 300 || res.status >= 400) return current;
    current = new URL(next, current).href;
    if (positionFromMapsLink(current)) return current;
  }
  return current;
}

/**
 * Fills in missing positions: from the Google Maps link (expanding short links) and
 * then from the address with Nominatim (OpenStreetMap), ≤ 1 request per second.
 * Network errors are reported, never thrown. Returns the list of what was found.
 */
export async function resolvePositions(places, { fetchFn = fetch, offline = false, isoOf = () => '', log = () => {} } = {}) {
  const found = [];
  const failed = [];
  let lastNominatim = 0;
  for (const place of places) {
    if (!place.ok || place.position) continue;
    let position = place.maps ? positionFromMapsLink(place.maps) : null;
    let source = position && 'Google Maps link';
    try {
      if (!position && place.maps && !offline) {
        position = positionFromMapsLink(await expandLink(place.maps, fetchFn));
        source = position && 'Google Maps link (expanded)';
      }
      if (!position && place.address && !offline) {
        await sleep(Math.max(0, lastNominatim + 1100 - Date.now()));
        lastNominatim = Date.now();
        const params = new URLSearchParams({ format: 'jsonv2', limit: '1', q: `${place.address}, ${place.city}` });
        const iso = isoOf(place.country);
        if (iso) params.set('countrycodes', iso);
        log(`  Looking up the address of ${place.name}…`);
        const res = await fetchFn(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'es' } });
        if (!res.ok) throw new Error(`Nominatim answered ${res.status}`);
        const [hit] = await res.json();
        position = hit ? parsePosition(`${hit.lat}, ${hit.lon}`) : null;
        source = position && `address (OpenStreetMap: ${hit.display_name})`;
      }
    } catch (err) {
      failed.push({ place, message: `lookup failed: ${err.message}` });
      continue;
    }
    if (position) {
      place.position = position;
      place.updates.position = formatPosition(position);
      found.push({ place, source });
    } else {
      failed.push({ place, message: offline ? 'no position (offline: link/address not looked up)' : 'no position found: paste "position: lat, lng" from Google Maps' });
    }
  }
  return { found, failed };
}

/**
 * Links posts to places: posts tagged §local_<id> (post.place) and the "beers:" pairs
 * matched exactly like the known beers list. Updates `visited` from the newest tagged
 * post. Returns the report lists.
 */
export function linkPosts(places, posts, { timeZone = 'Europe/Madrid' } = {}) {
  const byId = new Map(places.filter((p) => p.id).map((p) => [p.id, p]));
  const unknownTags = [];
  const leftOutTags = [];
  const beersNotFound = [];
  const visits = [];
  for (const place of places) place.postIds = new Set();
  for (const post of posts) {
    if (!post.place) continue;
    const place = byId.get(post.place);
    if (!place) unknownTags.push(post);
    else if (!place.ok) leftOutTags.push({ post, place });
    else place.postIds.add(post.id);
  }
  for (const place of places) {
    if (!place.ok) continue;
    const tagged = posts.filter((p) => place.postIds.has(p.id));
    for (const pair of place.beers) {
      const entry = parseKnownList(`${pair},posted`).entries[0];
      let matches = [];
      for (const reading of entry?.readings ?? []) {
        // A post tagged §local_<id> belongs to the place in its caption, not to this list
        matches = posts.filter((post) => post.beer && !post.place && score(reading, post) === 2);
        if (matches.length) break;
      }
      if (matches.length) matches.forEach((p) => place.postIds.add(p.id));
      else beersNotFound.push({ place, pair });
    }
    const newest = tagged.map((p) => p.takenAt).sort().at(-1);
    if (!newest) continue;
    const date = localDate(newest, timeZone);
    const current = place.visited;
    // A more precise date from a post replaces a partial one of the same period
    if (!current || firstDay(date) > firstDay(current) || (current.length < 10 && date.startsWith(current))) {
      if (date !== current) {
        visits.push({ place, from: current, to: date });
        place.visited = date;
        place.updates.visited = date;
      }
    }
  }
  const takenAt = new Map(posts.map((p) => [p.id, p.takenAt]));
  for (const place of places) {
    place.posts = [...place.postIds].sort((a, b) => takenAt.get(b).localeCompare(takenAt.get(a)) || a.localeCompare(b));
  }
  return { unknownTags, leftOutTags, beersNotFound, visits };
}

/** Same city written in several ways, places far from the rest of their city, duplicates. */
export function checkPlaces(places) {
  const issues = [];
  const valid = places.filter((p) => p.ok);
  const byCity = new Map();
  for (const p of valid) {
    const key = `${p.country}|${norm(p.city)}`;
    byCity.set(key, [...(byCity.get(key) ?? []), p]);
  }
  for (const group of byCity.values()) {
    const spellings = [...new Set(group.map((p) => p.city))];
    if (spellings.length > 1) issues.push({ place: group[0].name, message: `city written as ${spellings.map((s) => `"${s}"`).join(' and ')}` });
    // The most used spelling is shown on the page, so the filter has one entry per city
    const counts = spellings.map((s) => [s, group.filter((p) => p.city === s).length]).sort((a, b) => b[1] - a[1]);
    for (const p of group) p.cityLabel = counts[0][0];
    const located = group.filter((p) => p.position);
    if (located.length < 2) continue;
    const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const centre = { lat: median(located.map((p) => p.position.lat)), lng: median(located.map((p) => p.position.lng)) };
    for (const p of located) {
      const km = distanceKm(p.position, centre);
      if (km > FAR_FROM_CITY_KM) issues.push({ place: p.name, message: `position is ${Math.round(km)} km away from the other places in ${p.city} (swapped numbers or wrong link?)` });
    }
  }
  const seen = new Map();
  for (const p of valid) {
    const key = `${norm(p.name)}|${norm(p.city)}`;
    if (seen.has(key)) issues.push({ place: p.name, message: `same name and city as ${seen.get(key).id}` });
    else seen.set(key, p);
  }
  const located = valid.filter((p) => p.position);
  for (let i = 0; i < located.length; i++) {
    for (let j = i + 1; j < located.length; j++) {
      if (distanceKm(located[i].position, located[j].position) * 1000 < SAME_SPOT_M) {
        issues.push({ place: located[j].name, message: `less than ${SAME_SPOT_M} m from ${located[i].name}: duplicate?` });
      }
    }
  }
  return issues;
}

const sortKey = (p) => [p.country ?? '', norm(p.city), p.name];
const compareBlocks = (a, b) => {
  const [x, y] = [sortKey(a), sortKey(b)];
  return collator.compare(x[0], y[0]) || collator.compare(x[1], y[1]) || collator.compare(x[2], y[2]);
};

/** The tidy text of the file: header, then blocks sorted, keys in PLACE_KEYS order, updates applied. */
export function formatPlacesText(header, places, eol = '\n') {
  const blockText = (place) => {
    const fields = place.block.fields.map((f) => ({ ...f }));
    for (const [key, value] of Object.entries(place.updates)) {
      const field = fields.find((f) => f.key === key);
      if (field) field.value = value;
      else fields.push({ key, value });
    }
    const rank = (key) => (PLACE_KEYS.includes(key) ? PLACE_KEYS.indexOf(key) : PLACE_KEYS.length);
    const ordered = fields.map((f, i) => ({ ...f, i })).sort((a, b) => rank(a.key) - rank(b.key) || a.i - b.i);
    return [...place.block.comments, ...ordered.map((f) => `${f.key}: ${f.value}`)].join(eol);
  };
  const blocks = [...places].sort(compareBlocks).map(blockText);
  return [header.join(eol), ...blocks].filter(Boolean).join(eol + eol) + eol;
}

/** What the page needs, without empty fields. */
export function toSiteJson(places) {
  return places.filter((p) => p.ok).sort(compareBlocks).map((p) => {
    const item = {
      id: p.id, name: p.name, types: p.types, country: p.country, province: p.province,
      city: p.cityLabel ?? p.city, address: p.address, lat: p.position?.lat, lng: p.position?.lng,
      rating: p.rating, visited: p.visited, tags: p.tags.length ? p.tags : undefined, taps: p.taps,
      website: p.website, instagram: p.instagram, description: p.description, maps: p.maps,
      posts: p.posts?.length ? p.posts : undefined,
    };
    return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined));
  });
}

/**
 * The whole step: read the list and posts, resolve positions, link posts, write the
 * tidy list back (keeping a backup), places.json and the report text.
 */
export async function buildPlaces({
  listPath, postsPath, outPath, backupPath, slugs, aliases, isoOf, timeZone, fetchFn, offline, log,
}) {
  const original = await readFile(listPath, 'utf8');
  const posts = await readFile(postsPath, 'utf8').then(JSON.parse).catch(() => []);
  const { header, blocks, issues: parseIssues } = parsePlacesText(original);
  const { places, issues } = readPlaces(blocks, { slugs, aliases });
  const positions = await resolvePositions(places, { fetchFn, offline, isoOf, log });
  const links = linkPosts(places, posts, { timeZone });
  const checks = checkPlaces(places);

  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const tidy = formatPlacesText(header, places, eol);
  const changed = tidy !== original.replace(/^\uFEFF/, '');
  if (changed && parseIssues.length === 0) {
    if (backupPath) await writeFile(backupPath, original);
    await writeFile(listPath, tidy);
  }
  const items = toSiteJson(places);
  await writeFile(outPath, JSON.stringify(items));
  return {
    items, places, parseIssues, issues, positions, links, checks, posts,
    // A line that could not be read would be lost: then the file is not rewritten
    rewritten: changed && parseIssues.length === 0, blockedRewrite: changed && parseIssues.length > 0,
  };
}

/** Plain-text report written next to the list. */
export function formatPlacesReport(result, { timeZone = 'Europe/Madrid' } = {}) {
  const { items, places, parseIssues, issues, positions, links, checks, rewritten, blockedRewrite } = result;
  const leftOut = places.filter((p) => !p.ok);
  const out = [
    'Places report — generated by npm run build / npm run places',
    `${items.length} places on the page${leftOut.length ? `, ${leftOut.length} left out (errors below)` : ''}`,
  ];
  if (rewritten) out.push('The list file was tidied (sorted, keys in order, values filled in).');
  if (blockedRewrite) out.push('The list file was NOT rewritten because some lines could not be read: fix them first.');
  out.push('');
  const section = (title, rows) => {
    if (!rows.length) return;
    out.push(`## ${title} (${rows.length})`, ...rows.map((r) => `  ${r}`), '');
  };
  const postText = (post) => `${localDate(post.takenAt, timeZone)}  ${(post.beer?.brewery ?? []).join(' + ')} / ${post.beer?.name ?? '?'}`;
  section('Lines that could not be read (the file is not rewritten until fixed)', parseIssues.map((i) => `line ${i.line}: ${i.message}`));
  section('Errors: these places are left out of the site', issues.filter((i) => i.error).map((i) => `line ${i.line}  ${i.place}: ${i.message}`));
  section('Warnings', [...issues.filter((i) => !i.error).map((i) => `line ${i.line}  ${i.place}: ${i.message}`), ...checks.map((c) => `${c.place}: ${c.message}`)]);
  section('Places without a position (not shown on the map)', positions.failed.map(({ place, message }) => `${place.name}: ${message}`));
  section('Positions filled in by this run (check them on the map)', positions.found.map(({ place, source }) => `${place.name}: ${formatPosition(place.position)}  ← ${source}`));
  section('Last visit updated from posts tagged §local_<id>', links.visits.map(({ place, from, to }) => `${place.name}: ${from ?? '—'} → ${to}`));
  section('Posts tagged with a place id that is not in the list', links.unknownTags.map((p) => `${postText(p)}  §local_${p.place}`));
  section('Posts tagged with a place that is left out (fix its errors)', links.leftOutTags.map(({ post, place }) => `${postText(post)}  → ${place.name}`));
  section('"beers:" entries without an exact post (write "brewery,beer" as in the post)', links.beersNotFound.map(({ place, pair }) => `${place.name}: ${pair}`));
  return out.join('\n');
}
