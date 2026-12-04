// Pure filtering, sorting and formatting logic. No DOM access, so it is shared by
// the page (app.js) and the unit tests (scripts/test/site.test.js).

export const LIST_FACETS = ['country', 'province', 'brewery', 'style'];
export const RANGE_KEYS = ['abvMin', 'abvMax', 'ratingMin', 'ratingMax'];
export const SORTS = ['newest', 'oldest', 'rating', 'abv', 'name'];
export const DEFAULT_SORT = 'newest';

const FACET_VALUES = {
  brewery: (p) => p.beer.brewery ?? [],
  style: (p) => p.beer.style ?? [],
  country: (p) => (p.beer.country ? [p.beer.country] : []),
  province: (p) => (p.beer.province ? [p.beer.province] : []),
};

export const facetValues = (post, facet) => FACET_VALUES[facet](post);

/** Lowercase, accent-insensitive form used for searching. */
export const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function emptyState() {
  return {
    q: '', country: [], province: [], brewery: [], style: [],
    from: '', to: '', abvMin: null, abvMax: null, ratingMin: null, ratingMax: null,
    sort: DEFAULT_SORT,
  };
}

export function stateFromParams(search) {
  const params = new URLSearchParams(search);
  const state = emptyState();
  state.q = params.get('q') ?? '';
  for (const facet of LIST_FACETS) state[facet] = [...new Set(params.getAll(facet).filter(Boolean))];
  for (const key of ['from', 'to']) {
    const value = params.get(key) ?? '';
    if (/^\d{4}-\d{2}$/.test(value)) state[key] = value;
  }
  for (const key of RANGE_KEYS) {
    const raw = params.get(key);
    if (raw !== null && raw.trim() !== '' && Number.isFinite(Number(raw))) state[key] = Number(raw);
  }
  if (SORTS.includes(params.get('sort'))) state.sort = params.get('sort');
  return state;
}

export function stateToParams(state) {
  const params = new URLSearchParams();
  if (state.q.trim()) params.set('q', state.q.trim());
  for (const facet of LIST_FACETS) for (const value of state[facet]) params.append(facet, value);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  for (const key of RANGE_KEYS) if (state[key] !== null) params.set(key, String(state[key]));
  if (state.sort !== DEFAULT_SORT) params.set('sort', state.sort);
  return params;
}

/** Number of active filters (sort is not a filter). */
export function activeFilterCount(state) {
  return LIST_FACETS.reduce((n, f) => n + state[f].length, 0)
    + (state.q.trim() ? 1 : 0) + (state.from ? 1 : 0) + (state.to ? 1 : 0)
    + RANGE_KEYS.filter((k) => state[k] !== null).length;
}

const readable = (slug) => String(slug ?? '').replace(/[_+]+/g, ' ');

/** Adds a precomputed search text (beer data and caption, not hashtags) to every post. */
export function prepare(posts) {
  for (const post of posts) {
    const { beer } = post;
    const beerText = [beer.name, ...(beer.brewery ?? []), ...(beer.style ?? []), beer.country, beer.province]
      .filter(Boolean)
      .flatMap((v) => [v, readable(v), label(v, 'country')]);
    post._search = fold([captionText(post.caption), ...beerText].join(' '));
  }
  return posts;
}

function matcher(state, skip) {
  const terms = fold(state.q).split(/\s+/).filter(Boolean);
  const facets = LIST_FACETS.filter((f) => f !== skip && state[f].length);
  const ratingMin = skip === 'rating' ? null : state.ratingMin;
  const ratingMax = skip === 'rating' ? null : state.ratingMax;
  return (post) => {
    const { beer } = post;
    if (terms.length && !terms.every((t) => post._search.includes(t))) return false;
    for (const facet of facets) {
      if (!facetValues(post, facet).some((v) => state[facet].includes(v))) return false;
    }
    if (state.from && post.month < state.from) return false;
    if (state.to && post.month > state.to) return false;
    if (state.abvMin !== null && !(beer.abv >= state.abvMin)) return false;
    if (state.abvMax !== null && !(beer.abv <= state.abvMax)) return false;
    if (ratingMin !== null && !(beer.rating >= ratingMin)) return false;
    if (ratingMax !== null && !(beer.rating <= ratingMax)) return false;
    return true;
  };
}

const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
const newest = (a, b) => b.takenAt.localeCompare(a.takenAt);
const COMPARE = {
  newest,
  oldest: (a, b) => a.takenAt.localeCompare(b.takenAt),
  rating: (a, b) => b.beer.rating - a.beer.rating || newest(a, b),
  abv: (a, b) => b.beer.abv - a.beer.abv || newest(a, b),
  name: (a, b) => collator.compare(label(a.beer.name), label(b.beer.name)) || newest(a, b),
};

/** Posts matching every filter, sorted. Values within one facet are OR-ed; facets are AND-ed. */
export function applyFilters(posts, state) {
  return posts.filter(matcher(state)).sort(COMPARE[state.sort] ?? COMPARE[DEFAULT_SORT]);
}

/**
 * Counts per value of `facet` among posts matching all the *other* filters, so the
 * numbers say how many results each option would give. Sorted by count, then label.
 */
export function facetCounts(posts, state, facet) {
  const match = matcher(state, facet);
  const counts = new Map();
  for (const post of posts) {
    if (!match(post)) continue;
    for (const value of new Set(facetValues(post, facet))) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || collator.compare(label(a[0], facet), label(b[0], facet)));
}

/**
 * Beers per rating value among posts matching all filters except the rating range:
 * [[rating, count], …] for every whole value 0–10 plus any other value in the data.
 */
export function ratingCounts(posts, state) {
  const match = matcher(state, 'rating');
  const counts = new Map(Array.from({ length: 11 }, (_, i) => [i, 0]));
  for (const post of posts) {
    if (!counts.has(post.beer.rating)) counts.set(post.beer.rating, 0);
    if (match(post)) counts.set(post.beer.rating, counts.get(post.beer.rating) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]);
}

const ACRONYMS = new Set(['ipa', 'dipa', 'neipa', 'apa', 'ddh', 'tipa', 'iipa', 'ris', 'esb', 'usa', 'uk', 'bba', 'xpa']);

const COUNTRIES = {
  andorra: 'Andorra', argentina: 'Argentina', armenia: 'Armenia', austria: 'Austria', belgium: 'Bélgica',
  bolivia: 'Bolivia', brazil: 'Brasil', canada: 'Canadá', chile: 'Chile', china: 'China', croatia: 'Croacia',
  czech_republic: 'República Checa', denmark: 'Dinamarca', england: 'Inglaterra', estonia: 'Estonia',
  finland: 'Finlandia', france: 'Francia', germany: 'Alemania', greece: 'Grecia', hungary: 'Hungría',
  ireland: 'Irlanda', italy: 'Italia', japan: 'Japón', korea: 'Corea del Sur', latvia: 'Letonia',
  lithuania: 'Lituania', mexico: 'México', nederland: 'Países Bajos', netherlands: 'Países Bajos',
  norway: 'Noruega', peru: 'Perú', poland: 'Polonia', portugal: 'Portugal', russia: 'Rusia',
  scotland: 'Escocia', singapore: 'Singapur', slovakia: 'Eslovaquia', spain: 'España', sweden: 'Suecia',
  switzerland: 'Suiza', thailand: 'Tailandia', uk: 'Reino Unido', ukraine: 'Ucrania', usa: 'Estados Unidos',
  venezuela: 'Venezuela', vietnam: 'Vietnam', wales: 'Gales',
};

// Spanish provinces whose name is not just the capitalised slug (accents, articles)
const PROVINCES = {
  a_coruña: 'A Coruña', alava: 'Álava', almeria: 'Almería', avila: 'Ávila', caceres: 'Cáceres', cadiz: 'Cádiz',
  castellon: 'Castellón', cordoba: 'Córdoba', guipuzcoa: 'Guipúzcoa', jaen: 'Jaén', la_rioja: 'La Rioja',
  las_palmas: 'Las Palmas', leon: 'León', malaga: 'Málaga', santa_cruz_de_tenerife: 'Santa Cruz de Tenerife',
};

/** Display text for a stored slug, e.g. "imperial_stout" → "Imperial Stout", "spain" → "España". */
export function label(value, kind) {
  if (!value) return '';
  if (kind === 'country' && COUNTRIES[value]) return COUNTRIES[value];
  if (kind === 'province' && PROVINCES[value]) return PROVINCES[value];
  return readable(value)
    .split(' ')
    .filter(Boolean)
    .map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

const monthFormat = new Intl.DateTimeFormat('es-ES', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "2026-07" → "jul 2026" */
export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return monthFormat.format(new Date(Date.UTC(y, m - 1, 1))).replace('.', '');
}

export const formatAbv = (abv) => `${abv.toLocaleString('es-ES', { maximumFractionDigits: 2 })} %`;

const TAG_TOKEN = /^[#§]\S|^\+$/;
const DATA_ITEM = /(?:^|\s)[#§](?:abv_?\d|\d+(?:_\d+)?jares?(?=\s|$))/i;

/**
 * Caption text for reading: drops lines made only of #/§ items (the beer data row
 * and the hashtag block) and strips data items that share a line with prose.
 */
export function captionText(caption) {
  const lines = [];
  for (const raw of String(caption ?? '').split(/\r?\n/)) {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (tokens.length && tokens.every((t) => TAG_TOKEN.test(t))) continue;
    lines.push(DATA_ITEM.test(raw) ? tokens.filter((t) => !TAG_TOKEN.test(t)).join(' ') : raw.trim());
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Splits text into plain text and @mention parts, for linking mentions safely. */
export function splitMentions(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(/@([A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?)/g)) {
    if (m.index > last) parts.push({ type: 'text', value: text.slice(last, m.index) });
    parts.push({ type: 'mention', value: m[0], user: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}

export const KNOWN_STATUSES = ['posted', 'wip', 'missing'];

/** Known beers list: text search over brewery and name (all words) and one status. */
export function filterKnown(items, { q = '', status = '' } = {}) {
  const terms = fold(q).split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (status && item.status !== status) return false;
    if (!terms.length) return true;
    item._search ??= fold(`${item.brewery} ${item.name} ${readable(item.brewery)} ${readable(item.name)}`);
    return terms.every((t) => item._search.includes(t));
  });
}

// ---------- Locales (places) ----------

export const PLACE_TYPES = ['bar', 'cerveceria', 'taproom', 'brewpub', 'fabrica', 'restaurante'];
export const PLACE_TYPE_LABELS = {
  bar: 'Bar', cerveceria: 'Cervecería', taproom: 'Taproom', brewpub: 'Brewpub', fabrica: 'Fábrica', restaurante: 'Restaurante',
};
export const PLACE_SORTS = ['rating', 'visited', 'name', 'city', 'distance'];
export const PLACE_RADII = [1, 5, 25, 100];
const PLACE_FACETS = ['type', 'country', 'city'];

export function emptyPlaceState() {
  return { q: '', type: [], country: [], city: [], min: 0, sort: 'rating', near: false, radius: 0 };
}

export function placeStateFromParams(search) {
  const params = new URLSearchParams(search);
  const state = emptyPlaceState();
  state.q = params.get('q') ?? '';
  for (const facet of PLACE_FACETS) state[facet] = [...new Set(params.getAll(facet).filter(Boolean))];
  state.type = state.type.filter((t) => PLACE_TYPES.includes(t));
  const min = Number(params.get('min'));
  if (Number.isInteger(min) && min >= 1 && min <= 5) state.min = min;
  if (PLACE_SORTS.includes(params.get('sort'))) state.sort = params.get('sort');
  // Only "near me is on" is kept: the visitor's position never goes into the URL
  state.near = params.get('near') === '1';
  const radius = Number(params.get('r'));
  if (PLACE_RADII.includes(radius)) state.radius = radius;
  return state;
}

export function placeStateToParams(state) {
  const params = new URLSearchParams();
  if (state.q.trim()) params.set('q', state.q.trim());
  for (const facet of PLACE_FACETS) for (const value of state[facet]) params.append(facet, value);
  if (state.min) params.set('min', String(state.min));
  if (state.sort !== 'rating') params.set('sort', state.sort);
  if (state.near) params.set('near', '1');
  if (state.radius) params.set('r', String(state.radius));
  return params;
}

export const activePlaceFilterCount = (state) => PLACE_FACETS.reduce((n, f) => n + state[f].length, 0)
  + (state.q.trim() ? 1 : 0) + (state.min ? 1 : 0) + (state.near && state.radius ? 1 : 0);

/** "A Coruña" → "a_coruna": the city value used in filters and URLs. */
export const citySlug = (city) => fold(city).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Adds the city slug and a search text (name, city, address, description, tags, types…). */
export function preparePlaces(places) {
  for (const p of places) {
    p._city = citySlug(p.city);
    p._search = fold([
      p.name, p.city, p.address, p.description, ...(p.tags ?? []), ...p.types.map((t) => PLACE_TYPE_LABELS[t]),
      label(p.country, 'country'), p.province && label(p.province, 'province'),
    ].filter(Boolean).join(' '));
  }
  return places;
}

/** Great-circle distance in km between two { lat, lng }. */
export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const hasPosition = (p) => typeof p.lat === 'number' && typeof p.lng === 'number';
const PLACE_VALUES = { type: (p) => p.types, country: (p) => [p.country], city: (p) => [p._city] };
const wrapLng = (x) => ((((x + 180) % 360) + 360) % 360) - 180;

/** Is `lng` between the map's west and east edges? MapLibre may give edges beyond ±180. */
function inLongitude(lng, west, east) {
  if (east - west >= 360) return true;
  const [w, e] = [wrapLng(west), wrapLng(east)];
  return w <= e ? lng >= w && lng <= e : lng >= w || lng <= e;
}

/**
 * Filter for places. `ref` = reference point for the radius, `bounds` = { west, south,
 * east, north } to keep only what is visible on the map, `skip` = a facet to ignore
 * (for its own counts).
 */
function placeMatcher(state, { ref, bounds, skip } = {}) {
  const terms = fold(state.q).split(/\s+/).filter(Boolean);
  const facets = PLACE_FACETS.filter((f) => f !== skip && state[f].length);
  const radius = ref && state.near ? state.radius : 0;
  return (p) => {
    if (terms.length && !terms.every((t) => p._search.includes(t))) return false;
    for (const facet of facets) if (!PLACE_VALUES[facet](p).some((v) => state[facet].includes(v))) return false;
    if (skip !== 'min' && state.min && !(p.rating >= state.min)) return false;
    if (radius && !(hasPosition(p) && distanceKm(ref, p) <= radius)) return false;
    if (bounds && !(hasPosition(p) && p.lat >= bounds.south && p.lat <= bounds.north
      && inLongitude(p.lng, bounds.west, bounds.east))) return false;
    return true;
  };
}

const byName = (a, b) => collator.compare(a.name, b.name);
const PLACE_COMPARE = {
  rating: (a, b) => b.rating - a.rating || byName(a, b),
  visited: (a, b) => (b.visited ?? '').localeCompare(a.visited ?? '') || byName(a, b),
  name: byName,
  city: (a, b) => collator.compare(a.city, b.city) || byName(a, b),
  distance: (a, b) => (a._km ?? Infinity) - (b._km ?? Infinity) || byName(a, b),
};

/** Filtered and sorted places; with `ref`, each place gets `_km` (distance from it). */
export function filterPlaces(places, state, { ref, bounds } = {}) {
  for (const p of places) p._km = ref && hasPosition(p) ? distanceKm(ref, p) : undefined;
  const sort = state.sort === 'distance' && !ref ? 'rating' : state.sort;
  return places.filter(placeMatcher(state, { ref, bounds })).sort(PLACE_COMPARE[sort]);
}

/** [value, count] for a facet (type, country, city) with the other filters applied, most used first. */
export function placeFacetCounts(places, state, facet, options = {}) {
  const counts = new Map();
  for (const p of places.filter(placeMatcher(state, { ...options, skip: facet }))) {
    for (const v of PLACE_VALUES[facet](p)) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || collator.compare(String(a[0]), String(b[0])));
}

/** Places with at least 1…5 jars, with the other filters applied: [[1, n], …, [5, n]]. */
export function minRatingCounts(places, state, options = {}) {
  const list = places.filter(placeMatcher(state, { ...options, skip: 'min' }));
  return [1, 2, 3, 4, 5].map((n) => [n, list.filter((p) => p.rating >= n).length]);
}

/** 0.85 → "850 m", 1.234 → "1,2 km", 35.4 → "35 km" */
export function formatKm(km) {
  if (km < 1) return `${Math.max(10, Math.round(km * 100) * 10)} m`;
  return `${km.toLocaleString('es-ES', { maximumFractionDigits: km < 10 ? 1 : 0 })} km`;
}

const dayFormat = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "2026-11-28" → "28 nov 2026", "2026-11" → "nov 2026", "2026" → "2026" */
export function visitLabel(date) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [y, m, d] = date.split('-').map(Number);
    return dayFormat.format(new Date(Date.UTC(y, m - 1, d))).replace('.', '');
  }
  return /^\d{4}-\d{2}$/.test(date) ? monthLabel(date) : date;
}
