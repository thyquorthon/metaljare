// RawPost[] -> Post[] (the public data model consumed by the site)
//
// Post = {
//   id, type: 'image'|'video'|'carousel'|'reel', takenAt (ISO UTC), month ('YYYY-MM', site TZ),
//   caption, hashtags: string[],
//   beer?: { brewery: string[], name?, style?: string[], abv?: number, rating?: number, country?, province? },
//   place?: id of content/places.txt from a "§local_<id>" item,
//   media: [{ kind: 'image'|'video', src }]
// }
// Text values are lowercase slugs as written in the caption (e.g. "imperial_stout").
// Media paths point at the original files copied by the media step (scripts/media.js).

const VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/i;
const HASHTAG = /#([\p{L}\p{N}_]+)/gu;
const ABV_TAG = /^abv_?(\d+)(?:_(\d+))?$/;
const RATING_TAG = /^(\d+)(?:_(\d+))?jares?$/;
// "§local_la_tape": the place where the beer was drunk (an id of content/places.txt)
const PLACE_TAG = /^local_(.+)$/;
// Older posts use "#" for the data items, newer ones "§". A "#" line is only a data
// row if it holds an ABV or rating item; otherwise it is a normal hashtag line.
const DATA_ITEM = /(?:^|\s)[#§](?:abv_?\d|\d+(?:_\d+)?jares?(?=\s|$))/i;
const ITEM_PREFIX = /^[#§]/;
const TEXT_FIELDS = ['brewery', 'name', 'style'];
const BEER_FIELDS = [...TEXT_FIELDS, 'abv', 'rating', 'country', 'province'];

export const DEFAULT_TIME_ZONE = 'Europe/Madrid';

const unique = (arr) => [...new Set(arr)];
const normTag = (t) => t.normalize('NFC').toLowerCase().replace(/[._-]+$/, '');
const slug = (t) => t.normalize('NFC').toLowerCase().replace(ITEM_PREFIX, '').replace(/[^\p{L}\p{N}]+$/u, '');
const toNumber = (int, frac) => Number(frac ? `${int}.${frac}` : int);

export function extractHashtags(caption) {
  return unique([...caption.matchAll(HASHTAG)].map((m) => normTag(m[1])));
}

/**
 * Finds the "brewery name style abv_X_Y Njares country province" data row, written with
 * "§" (newer posts) or "#" (older posts). Returns the row text and the caption line
 * indexes it spans, or undefined.
 */
export function findBeerRow(caption) {
  const lines = caption.split(/\r?\n/).map((line) => line.trim());
  const end = lines.findIndex((line) => line.startsWith('§') || DATA_ITEM.test(line));
  if (end < 0) return undefined;

  // Row split over two lines, e.g. "#brewery #name #style" / "#abv_X #Njares #country"
  // or "#brewery #name #style" / "#style2 #abv_X …". Joined when the ABV line has fewer
  // than two items before the ABV (a single item needs a previous line made only of items).
  let start = end;
  const itemsBeforeAbv = lines[end].replace(/\s*\+\s*/g, '+').split(/\s+/)
    .filter((t) => ITEM_PREFIX.test(t))
    .findIndex((t) => /^[#§]abv/i.test(t));
  if (itemsBeforeAbv === 0 || itemsBeforeAbv === 1) {
    let prev = end - 1;
    while (prev >= 0 && !lines[prev]) prev--;
    const prevTokens = prev >= 0 ? lines[prev].split(/\s+/) : [];
    const joinable = itemsBeforeAbv === 0
      ? prevTokens.some((t) => /^[#§]\S/.test(t))
      : prevTokens.every((t) => /^[#§]\S/.test(t) || t === '+');
    if (joinable) start = prev;
  }
  return { row: lines.slice(start, end + 1).join(' '), lines: [start, end] };
}

/**
 * Parses a data row. The first items are positional (brewery, name, then one or more
 * styles); ABV and the "jares" rating are recognised by format, so a missing item does
 * not shift the following fields. Breweries joined with "+" become a list. Words that
 * are not "#"/"§" items (e.g. a sentence before the tags) are ignored. Items after the
 * country (or province, for Spain) are returned in `extra` as regular hashtags.
 */
export function parseBeerRow(row, aliases = {}) {
  const alias = (field, value) => aliases[field]?.[value] ?? value;
  const tokens = row
    .replace(/([#§]abv_?\d+)\s+_(\d+)/gi, '$1_$2') // "#abv_6 _3" typo
    .replace(/\s*\+\s*/g, '+')
    .split(/\s+/)
    .filter((t) => ITEM_PREFIX.test(t))
    .map((t) => t.split('+').map(slug).filter(Boolean))
    .filter((parts) => parts.length);
  const join = (parts) => parts.join('+');
  const isAbv = (parts) => parts.length === 1 && ABV_TAG.test(parts[0]);
  const isRating = (parts) => parts.length === 1 && RATING_TAG.test(parts[0]);
  const isPlace = (parts) => parts.length === 1 && PLACE_TAG.test(parts[0]);

  const beer = {};
  const warnings = [];
  // The place item can be anywhere: taken out first so it never shifts the other fields
  const places = tokens.filter(isPlace).map((parts) => parts[0].match(PLACE_TAG)[1]);
  if (places.length > 1) warnings.push(`several place items (§local_…): ${places.join(', ')}; the first is used`);
  for (let i = tokens.length - 1; i >= 0; i--) if (isPlace(tokens[i])) tokens.splice(i, 1);
  let abvAt = tokens.findIndex(isAbv);
  const ratingAt = tokens.findIndex(isRating);
  let malformedAbv = false;
  if (abvAt < 0) {
    // Malformed ABV ("#4_8", "#and_6_3"): the numeric item right before the rating, or the 4th item
    const candidate = ratingAt > 0 ? ratingAt - 1 : 3;
    if (candidate >= 1 && candidate !== ratingAt && tokens[candidate]
      && /\d+(?:_\d+)?$/.test(join(tokens[candidate]))) {
      abvAt = candidate;
      malformedAbv = true;
    }
  }

  // The rating is recognised by its format wherever it is, then taken out of the positional items
  if (ratingAt >= 0) {
    const [, int, frac] = tokens[ratingAt][0].match(RATING_TAG);
    beer.rating = toNumber(int, frac);
    if (beer.rating > 10) warnings.push(`rating ${beer.rating} is above 10`);
    if (abvAt >= 0 && ratingAt !== abvAt + 1) warnings.push('rating (Njares) is not right after the ABV');
    tokens.splice(ratingAt, 1);
    if (ratingAt < abvAt) abvAt--;
  }

  const text = abvAt < 0 ? tokens.slice(0, 3) : tokens.slice(0, abvAt);
  const rest = abvAt < 0 ? tokens.slice(3) : tokens.slice(abvAt + 1);

  if (text[0]) beer.brewery = text[0].map((b) => alias('brewery', b));
  if (text[1]) beer.name = alias('name', join(text[1]));
  // "§brewery §beer §abv…": the beer name doubles as its style
  const styles = text.length === 2 ? [text[1]] : text.slice(2);
  if (styles.length) beer.style = unique(styles.map((s) => alias('style', join(s))));
  if (text.length < 2) warnings.push(`missing ${TEXT_FIELDS.slice(text.length).join(', ')}`);

  if (malformedAbv) {
    const value = join(tokens[abvAt]);
    const [, int, frac] = value.match(/(\d+)(?:_(\d+))?$/);
    beer.abv = toNumber(int, frac);
    warnings.push(`malformed ABV "${value}" (expected abv_X_Y)`);
  } else if (abvAt >= 0) {
    const [, int, frac] = tokens[abvAt][0].match(ABV_TAG);
    beer.abv = toNumber(int, frac);
  } else {
    warnings.push('missing ABV');
  }
  if (beer.abv > 20) warnings.push(`ABV ${beer.abv} looks too high`);
  if (ratingAt < 0) warnings.push('missing rating (Njares)');

  let extraFrom = 1;
  if (rest[0]) beer.country = alias('country', join(rest[0]));
  else warnings.push('missing country');
  if (beer.country === 'spain' && rest[1]) {
    beer.province = alias('province', join(rest[1]));
    extraFrom = 2;
  }
  const extra = rest.slice(extraFrom).flat();

  // Fixed key order keeps posts.json stable between runs
  const ordered = Object.fromEntries(BEER_FIELDS.filter((k) => beer[k] !== undefined).map((k) => [k, beer[k]]));
  return { beer: ordered, warnings, extra, ...(places.length ? { place: places[0] } : {}) };
}

export function detectType(raw) {
  if (raw.kind === 'reel') return 'reel';
  if (raw.media.length > 1) return 'carousel';
  return VIDEO_EXT.test(raw.media[0].uri) ? 'video' : 'image';
}

export function monthOf(date, timeZone = DEFAULT_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}`;
}

/**
 * Site path of an original media file. Instagram exports name some photos .heic or
 * .webp although they are JPEG data, so every still image is published as .jpg
 * (scripts/media.js checks the real format). Files are never resized.
 */
export function mediaPath(m) {
  const ext = VIDEO_EXT.test(m.uri) ? m.uri.slice(m.uri.lastIndexOf('.')).toLowerCase() : '.jpg';
  return `media/${m.id}${ext}`;
}

function toMedia(m) {
  return { kind: VIDEO_EXT.test(m.uri) ? 'video' : 'image', src: mediaPath(m) };
}

/**
 * The site only shows beer posts with ABV and rating, and only their photos
 * (reels and videos inside carousels are left out). Returns null if not published.
 */
export function toPublished(post) {
  if (post.beer?.abv === undefined || post.beer?.rating === undefined) return null;
  const media = post.media.filter((m) => m.kind === 'image');
  if (!media.length) return null;
  return { ...post, type: media.length > 1 ? 'carousel' : 'image', media };
}

export function transformPost(raw, { timeZone = DEFAULT_TIME_ZONE, aliases, onWarning } = {}) {
  const date = new Date(raw.timestamp * 1000);
  const caption = raw.caption.normalize('NFC').trim();
  const found = findBeerRow(caption);
  // Data-row items (#spain, #7jares…) are not regular hashtags
  const hashtagText = found
    ? caption.split(/\r?\n/).filter((_, i) => i < found.lines[0] || i > found.lines[1]).join('\n')
    : caption;
  const post = {
    id: raw.media[0].id,
    type: detectType(raw),
    takenAt: date.toISOString(),
    month: monthOf(date, timeZone),
    caption,
    hashtags: extractHashtags(hashtagText),
    media: raw.media.map(toMedia),
  };
  if (found) {
    const { beer, warnings, extra, place } = parseBeerRow(found.row, aliases);
    post.beer = beer;
    if (place) post.place = place;
    post.hashtags = unique([...post.hashtags, ...extra]);
    for (const message of warnings) onWarning?.({ post, row: found.row, message });
  }
  return post;
}

export const byNewest = (a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id);

export function transformPosts(rawPosts, options = {}) {
  const map = new Map();
  for (const raw of rawPosts) {
    const post = transformPost(raw, options);
    map.set(post.id, post);
  }
  const posts = [...map.values()].sort(byNewest);
  if (options.onWarning) checkPlaceFields(posts, options.onWarning);
  return posts;
}

/**
 * Flags country/province values used in the wrong field, judged by how the value is
 * used across all posts (e.g. "#cantabria" as country when "#spain" was forgotten).
 */
export function checkPlaceFields(posts, onWarning) {
  const asCountry = {};
  const asProvince = {};
  for (const { beer } of posts) {
    if (beer?.country) asCountry[beer.country] = (asCountry[beer.country] ?? 0) + 1;
    if (beer?.province) asProvince[beer.province] = (asProvince[beer.province] ?? 0) + 1;
  }
  const warn = (post, message) => onWarning({ post, row: findBeerRow(post.caption).row, message });
  for (const post of posts) {
    const { country, province } = post.beer ?? {};
    if (country && (asProvince[country] ?? 0) > asCountry[country]) {
      warn(post, `country "${country}" looks like a province (missing spain?)`);
    }
    if (province && (asCountry[province] ?? 0) >= asProvince[province]) {
      warn(post, `province "${province}" looks like a country`);
    }
  }
}
