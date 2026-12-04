// Locales page: searchable list of places + street map + "near me". No backend: the
// data is site/data/places.json and every calculation runs in the browser.
import { $, fetchJson, flagImage, h, loadFlags, number, s } from './dom.js';
import {
  PLACE_RADII, PLACE_TYPES, PLACE_TYPE_LABELS, activePlaceFilterCount, emptyPlaceState, filterPlaces, fold, formatKm,
  label, minRatingCounts, placeFacetCounts, placeStateFromParams, placeStateToParams, preparePlaces, visitLabel,
} from './filters.js';
import { createPlacesMap, webglAvailable } from './places-map.js';

const SPLIT = matchMedia('(min-width: 1200px)');
const MAX_THUMBS = 4;

let places = [];
let posts = new Map();
let flags = { country: new Set(), province: new Set() };
let state = emptyPlaceState();
let ref = null; // { lat, lng, source: 'gps' | 'map' }; never stored in the URL
let sortBeforeNear = null;
let selectedId = null;
let onlyVisible = false;
let bounds = null;
let mapApi = null;
let mapLoading = null;
let list = [];
const facetSearch = {};
const cityLabels = new Map();

const plural = (n, one, many) => `${number(n)} ${n === 1 ? one : many}`;
const isSplit = () => SPLIT.matches;

// ---------- Small pieces ----------

const MUG = 'M5 5h10v15H5z M15 8.5h2.5a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H15';

function jar(filled) {
  return s('svg', { class: `jar${filled ? ' full' : ''}`, viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true', focusable: 'false' },
    s('path', { d: MUG, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
}

/** Five jars, the first `rating` filled. */
function jars(rating) {
  return h('span', { class: 'jars', role: 'img', 'aria-label': `${rating} de 5 jarras`, title: `${rating} de 5 jarras` },
    [1, 2, 3, 4, 5].map((n) => jar(n <= rating)));
}

const where = (p) => [p.city, p.country === 'spain' && p.province ? label(p.province, 'province') : label(p.country, 'country')]
  .filter((v, i, all) => v && fold(v) !== fold(all[i - 1] ?? '')).join(', ');

const mapsUrl = (p) => p.maps
  ?? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([p.name, p.address ?? p.city].join(', '))}`;
const directionsUrl = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
const hasPosition = (p) => typeof p.lat === 'number';

// ---------- Data ----------

async function init() {
  bindEvents();
  try {
    [places, flags] = await Promise.all([fetchJson('data/places.json'), loadFlags()]);
  } catch (err) {
    console.error(err);
    $('#load-error').hidden = false;
    $('#summary').textContent = '';
    return;
  }
  preparePlaces(places);
  for (const p of places) cityLabels.set(p._city, p.city);
  const cities = new Set(places.map((p) => `${p.country}|${p._city}`)).size;
  const countries = new Set(places.map((p) => p.country)).size;
  $('#summary').textContent = places.length
    ? `${plural(places.length, 'local', 'locales')} · ${plural(cities, 'ciudad', 'ciudades')} · ${plural(countries, 'país', 'países')}`
    : '';

  // Beers drunk there: thumbnails need the posts (only fetched when some place has them)
  if (places.some((p) => p.posts?.length)) {
    const all = await fetchJson('data/posts.json').catch(() => []);
    posts = new Map(all.map((p) => [p.id, p]));
  }

  const params = new URLSearchParams(location.search);
  state = placeStateFromParams(location.search);
  selectedId = places.some((p) => p.id === params.get('place')) ? params.get('place') : null;
  const wantsNear = state.near;
  state.near = false;
  if (state.sort === 'distance') state.sort = 'rating';
  syncControls();
  update();

  if (selectedId) showCard(selectedId, { focus: false });
  if (isSplit()) ensureMap();
  // "near=1" in a shared/reloaded link: ask again only if the permission is already granted
  if (wantsNear) {
    const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
    if (permission?.state === 'granted') locate();
    else nearStatus('Pulsa «Cerca de mí» para ordenar por distancia.');
  }
}

// ---------- Rendering ----------

function update() {
  const options = { ref: state.near ? ref : null };
  const forMap = filterPlaces(places, state, options);
  list = onlyVisible && bounds ? filterPlaces(places, state, { ...options, bounds }) : forMap;

  const total = places.length;
  $('#result-count').textContent = list.length === total
    ? plural(total, 'local', 'locales')
    : `${number(list.length)} de ${plural(total, 'local', 'locales')}`;
  $('#no-data').hidden = total > 0;
  $('#empty').hidden = list.length > 0 || total === 0;
  $('#places-list').replaceChildren(...list.map(card));
  if (selectedId) $(`.place-card[data-id="${CSS.escape(selectedId)}"]`)?.classList.add('selected');

  renderTypes();
  renderMinRating();
  for (const facet of ['country', 'city']) renderFacet(facet);
  renderRadius();
  renderActiveFilters();
  const active = activePlaceFilterCount(state) + (onlyVisible ? 1 : 0);
  $('#filter-count').hidden = active === 0;
  $('#filter-count').textContent = String(active);
  $('#near').setAttribute('aria-pressed', String(state.near));
  $('#only-visible').checked = onlyVisible;

  mapApi?.setPlaces(forMap);
  writeUrl();
}

function writeUrl() {
  const params = placeStateToParams(state);
  if (selectedId) params.set('place', selectedId);
  const qs = params.toString();
  history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
}

function card(p) {
  const thumbs = (p.posts ?? []).map((id) => posts.get(id)).filter(Boolean);
  const visit = [
    p.visited ? `Última visita: ${visitLabel(p.visited)}` : null,
    p.posts?.length ? plural(p.posts.length, 'cerveza publicada aquí', 'cervezas publicadas aquí') : null,
  ].filter(Boolean).join(' · ');
  return h('li', { class: 'place-card', dataset: { id: p.id }, id: `place-${p.id}`, tabindex: '-1' },
    h('div', { class: 'place-head' },
      h('h3', { class: 'place-name' }, p.name),
      p._km !== undefined && state.near ? h('span', { class: 'place-distance' }, `a ${formatKm(p._km)}`) : null),
    h('div', { class: 'place-meta' },
      jars(p.rating),
      h('span', { class: 'place-types' }, p.types.map((t) => h('span', { class: 'type-badge' }, PLACE_TYPE_LABELS[t])))),
    h('p', { class: 'place-where' }, flagImage(flags, 'country', p.country), h('span', {}, where(p)),
      p.address ? h('span', { class: 'place-address' }, p.address) : null),
    p.description ? h('p', { class: 'place-description' }, p.description) : null,
    p.tags?.length || p.taps ? h('ul', { class: 'place-tags' },
      p.taps ? h('li', {}, `${p.taps} grifos`) : null,
      (p.tags ?? []).map((t) => h('li', {}, t))) : null,
    visit ? h('p', { class: 'place-visit' }, visit) : null,
    thumbs.length ? h('ul', { class: 'place-beers', 'aria-label': 'Cervezas publicadas aquí' },
      thumbs.slice(0, MAX_THUMBS).map((post) => h('li', {},
        h('a', { href: `./?post=${encodeURIComponent(post.id)}`, title: `${label(post.beer.name)} · ${(post.beer.brewery ?? []).map((b) => label(b)).join(' + ')}` },
          h('img', { src: post.media[0].src, alt: label(post.beer.name), loading: 'lazy', decoding: 'async' })))),
      thumbs.length > MAX_THUMBS ? h('li', { class: 'more' }, `+${thumbs.length - MAX_THUMBS}`) : null) : null,
    h('div', { class: 'place-actions' },
      h('a', { class: 'chip-link', href: mapsUrl(p), target: '_blank', rel: 'noopener' }, 'Google Maps'),
      hasPosition(p) ? h('a', { class: 'chip-link', href: directionsUrl(p), target: '_blank', rel: 'noopener' }, 'Cómo llegar') : null,
      p.website ? h('a', { class: 'chip-link', href: p.website, target: '_blank', rel: 'noopener' }, 'Web') : null,
      p.instagram ? h('a', { class: 'chip-link', href: `https://www.instagram.com/${encodeURIComponent(p.instagram)}/`, target: '_blank', rel: 'noopener' }, `@${p.instagram}`) : null,
      hasPosition(p) ? h('button', { class: 'chip', type: 'button', dataset: { show: p.id } }, 'Ver en el mapa') : null));
}

function renderTypes() {
  const counts = new Map(placeFacetCounts(places, state, 'type', { ref: state.near ? ref : null }));
  $('#types').replaceChildren(...PLACE_TYPES.map((t) => {
    const pressed = state.type.includes(t);
    const n = counts.get(t) ?? 0;
    return h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(pressed), disabled: n === 0 && !pressed, dataset: { type: t },
    }, PLACE_TYPE_LABELS[t], h('span', { class: 'facet-count' }, number(n)));
  }));
}

function renderMinRating() {
  const counts = new Map(minRatingCounts(places, state, { ref: state.near ? ref : null }));
  const chip = (min, text, n) => h('button', {
    type: 'button', class: 'chip rating-chip', 'aria-pressed': String(state.min === min), dataset: { min: String(min) },
    'aria-label': min ? `${text} jarras: ${n}` : `Todas: ${n}`,
  }, min ? jar(true) : null, text, h('span', { class: 'facet-count' }, number(n)));
  $('#min-rating').replaceChildren(
    chip(0, 'Todas', counts.get(1) ?? 0),
    ...[2, 3, 4].map((n) => chip(n, `${n}+`, counts.get(n) ?? 0)),
    chip(5, '5', counts.get(5) ?? 0));
}

const FACET_TITLES = { country: 'País', city: 'Ciudad' };
const facetLabel = (facet, value) => (facet === 'country' ? label(value, 'country') : cityLabels.get(value) ?? value);

function renderFacet(facet) {
  const details = $(`details[data-facet="${facet}"]`);
  const counts = new Map(placeFacetCounts(places, state, facet, { ref: state.near ? ref : null }));
  const selected = state[facet];
  const term = fold(facetSearch[facet] ?? '');
  let options = [...counts].filter(([value]) => !selected.includes(value));
  if (term) options = options.filter(([value]) => fold(facetLabel(facet, value)).includes(term));
  const items = [...selected.map((v) => [v, counts.get(v) ?? 0, true]), ...options.map(([v, n]) => [v, n, false])];
  const focused = document.activeElement?.dataset?.facet === facet ? document.activeElement.value : null;
  const listEl = $('.facet-list', details);
  listEl.replaceChildren(...items.map(([value, count, checked]) => h('li', {},
    h('label', { class: 'facet-option' },
      h('input', { type: 'checkbox', value, checked, dataset: { facet } }),
      facet === 'country' ? flagImage(flags, 'country', value) : null,
      h('span', { class: 'facet-label' }, facetLabel(facet, value)),
      h('span', { class: 'facet-count' }, String(count))))));
  if (!items.length) listEl.append(h('li', { class: 'facet-note' }, term ? 'Sin coincidencias' : 'Sin opciones'));
  if (focused !== null) listEl.querySelector(`input[value="${CSS.escape(focused)}"]`)?.focus();
  $('summary', details).textContent = selected.length ? `${FACET_TITLES[facet]} (${selected.length})` : FACET_TITLES[facet];
}

function renderRadius() {
  const box = $('#radius');
  box.hidden = !state.near;
  if (!state.near) return;
  const chip = (km, text) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(state.radius === km), dataset: { radius: String(km) },
  }, text);
  box.replaceChildren(chip(0, 'Todo'), ...PLACE_RADII.map((km) => chip(km, `${km} km`)));
}

function renderActiveFilters() {
  const chips = [];
  const add = (text, remove) => chips.push(h('button', {
    type: 'button', class: 'chip removable', 'aria-label': `Quitar filtro ${text}`,
    onclick: () => { remove(); syncControls(); update(); },
  }, text, h('span', { 'aria-hidden': 'true' }, ' ✕')));
  if (state.q.trim()) add(`“${state.q.trim()}”`, () => { state.q = ''; });
  for (const t of state.type) add(PLACE_TYPE_LABELS[t], () => { state.type = state.type.filter((v) => v !== t); });
  if (state.min) add(state.min === 5 ? '5 jarras' : `${state.min}+ jarras`, () => { state.min = 0; });
  for (const facet of ['country', 'city']) {
    for (const value of state[facet]) add(facetLabel(facet, value), () => { state[facet] = state[facet].filter((v) => v !== value); });
  }
  if (state.near && state.radius) add(`Hasta ${state.radius} km`, () => { state.radius = 0; mapApi?.setReference(ref, 0); });
  if (onlyVisible) add('Visibles en el mapa', () => { onlyVisible = false; });
  if (chips.length > 1) chips.push(h('button', { type: 'button', class: 'link-button', onclick: resetFilters }, 'Borrar todo'));
  $('#active-filters').replaceChildren(...chips);
}

function syncControls() {
  $('#search').value = state.q;
  for (const select of document.querySelectorAll('[data-sort]')) {
    select.value = state.sort;
    // "Más cercanos" needs a reference point
    select.querySelector('option[value="distance"]').disabled = !state.near;
  }
}

function resetFilters() {
  const { sort, near, radius } = state;
  state = { ...emptyPlaceState(), sort, near, radius };
  onlyVisible = false;
  for (const input of document.querySelectorAll('.facet-search')) input.value = '';
  for (const key of Object.keys(facetSearch)) delete facetSearch[key];
  syncControls();
  update();
}

// ---------- List ↔ map ----------

function setView(view) {
  $('#places-split').dataset.view = view;
  for (const tab of document.querySelectorAll('#view-toggle [data-view]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.view === view));
  }
  if (view === 'map') ensureMap().then(refreshMap);
}

const mapVisible = () => isSplit() || $('#places-split').dataset.view === 'map';
// A new reference point while the map was hidden: framed when the map is shown
let pendingFit = false;

function refreshMap(api) {
  if (!api) return;
  api.resize();
  if (pendingFit && ref) api.fit(nearest(), ref);
  pendingFit = false;
}

function highlight(id) {
  selectedId = id;
  for (const el of document.querySelectorAll('.place-card.selected')) el.classList.remove('selected');
  if (id) $(`.place-card[data-id="${CSS.escape(id)}"]`)?.classList.add('selected');
  writeUrl();
}

/** Selects a place and scrolls its card into view (switching to the list on small screens). */
function showCard(id, { focus = true } = {}) {
  highlight(id);
  if (!isSplit()) setView('list');
  const el = $(`.place-card[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ block: isSplit() ? 'nearest' : 'center', behavior: 'smooth' });
  if (focus) el.focus({ preventScroll: true });
}

async function showOnMap(id) {
  highlight(id);
  if (!isSplit()) setView('map');
  const api = await ensureMap();
  api?.select(id, { fly: true, popup: true });
}

function popup(p) {
  return h('div', { class: 'map-popup' },
    h('strong', {}, p.name),
    jars(p.rating),
    h('span', { class: 'map-popup-where' }, `${p.types.map((t) => PLACE_TYPE_LABELS[t]).join(', ')} · ${p.city}`),
    p._km !== undefined && state.near ? h('span', { class: 'map-popup-where' }, `a ${formatKm(p._km)}`) : null,
    h('span', { class: 'map-popup-actions' },
      h('button', { type: 'button', class: 'chip', onclick: () => showCard(p.id) }, 'Ver ficha'),
      h('a', { class: 'chip-link', href: directionsUrl(p), target: '_blank', rel: 'noopener' }, 'Cómo llegar')));
}

function mapMessage(text) {
  $('#map-message').hidden = !text;
  $('#map-message').textContent = text ?? '';
}

function ensureMap() {
  if (mapApi) return Promise.resolve(mapApi);
  if (mapLoading) return mapLoading;
  if (!webglAvailable()) {
    mapMessage('Este navegador no puede mostrar el mapa (WebGL no disponible). La lista y los filtros funcionan igual.');
    return Promise.resolve(null);
  }
  mapLoading = createPlacesMap($('#map'), {
    onSelect: (id) => { highlight(id); if (isSplit()) $(`.place-card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); },
    onMove: (b) => { bounds = b; if (onlyVisible) update(); },
    onPick: (point) => setReference({ ...point, source: 'map' }),
    popup,
  }).then((api) => {
    mapApi = api;
    bounds = api.bounds();
    api.setPlaces(filterPlaces(places, state, { ref: state.near ? ref : null }));
    if (ref) api.setReference(ref, state.near ? state.radius : 0);
    if (selectedId) api.select(selectedId, { fly: true, popup: true });
    else if (ref) api.fit(nearest(), ref);
    else api.fit(list);
    return api;
  }).catch((err) => {
    console.error(err);
    mapLoading = null;
    mapMessage('No se ha podido cargar el mapa. Comprueba la conexión; la lista funciona igual.');
    return null;
  });
  return mapLoading;
}

// ---------- Near me ----------

function nearStatus(text) {
  $('#near-status').hidden = !text;
  $('#near-status').textContent = text ?? '';
}

/** The closest results (at least 5, even outside the radius) to frame the map. */
function nearest() {
  if (!ref) return list;
  const inRadius = list.filter(hasPosition);
  if (inRadius.length >= 5) return inRadius;
  const all = filterPlaces(places, { ...state, radius: 0 }, { ref }).filter(hasPosition);
  return all.slice(0, Math.max(5, inRadius.length));
}

function setReference(point) {
  ref = point;
  if (!state.near) sortBeforeNear = state.sort;
  state.near = true;
  state.sort = 'distance';
  $('#use-centre').hidden = true;
  nearStatus(point.source === 'gps'
    ? 'Ordenado por distancia desde tu ubicación.'
    : 'Ordenado por distancia desde el punto elegido en el mapa.');
  syncControls();
  update();
  mapApi?.setReference(ref, state.radius);
  if (mapVisible()) {
    ensureMap().then((api) => {
      api?.setReference(ref, state.radius);
      api?.fit(nearest(), ref);
    });
  } else {
    pendingFit = true;
  }
}

function clearReference() {
  ref = null;
  state.near = false;
  state.radius = 0;
  if (state.sort === 'distance') state.sort = sortBeforeNear ?? 'rating';
  nearStatus('');
  $('#use-centre').hidden = true;
  mapApi?.setReference(null);
  syncControls();
  update();
}

function locate() {
  const fallback = (reason) => {
    nearStatus(`${reason} Elige un punto en el mapa (clic derecho o pulsación larga) o usa el centro del mapa.`);
    $('#use-centre').hidden = false;
    if (!isSplit()) setView('map');
    else ensureMap();
  };
  if (!('geolocation' in navigator)) {
    fallback('Este navegador no da la ubicación.');
    return;
  }
  nearStatus('Buscando tu ubicación…');
  navigator.geolocation.getCurrentPosition(
    (pos) => setReference({ lat: pos.coords.latitude, lng: pos.coords.longitude, source: 'gps' }),
    (err) => fallback(err.code === err.PERMISSION_DENIED
      ? 'No has dado permiso para usar tu ubicación.'
      : 'No se ha podido obtener tu ubicación.'),
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
}

// ---------- Events ----------

function openFilters() {
  document.body.classList.add('filters-open');
  $('#filters-backdrop').hidden = false;
  $('#open-filters').setAttribute('aria-expanded', 'true');
  $('#close-filters').focus();
}

function closeFilters() {
  if (!document.body.classList.contains('filters-open')) return;
  document.body.classList.remove('filters-open');
  $('#filters-backdrop').hidden = true;
  $('#open-filters').setAttribute('aria-expanded', 'false');
  $('#open-filters').focus();
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function bindEvents() {
  const setStickyTop = () => document.documentElement.style.setProperty('--sticky-top', `${$('.site-header').offsetHeight}px`);
  setStickyTop();
  window.addEventListener('resize', debounce(setStickyTop, 100));
  SPLIT.addEventListener('change', () => {
    if (isSplit()) ensureMap().then(refreshMap);
  });

  $('#search').addEventListener('input', debounce((e) => { state.q = e.target.value; update(); }, 200));
  for (const select of document.querySelectorAll('[data-sort]')) {
    select.addEventListener('change', (e) => { state.sort = e.target.value; syncControls(); update(); });
  }
  $('#types').addEventListener('click', (e) => {
    const t = e.target.closest('[data-type]')?.dataset.type;
    if (!t) return;
    state.type = state.type.includes(t) ? state.type.filter((v) => v !== t) : [...state.type, t];
    update();
  });
  $('#min-rating').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-min]');
    if (!chip) return;
    state.min = Number(chip.dataset.min);
    update();
  });
  const filters = $('#filters');
  filters.addEventListener('change', (e) => {
    const { facet } = e.target.dataset;
    if (!facet) return;
    state[facet] = e.target.checked ? [...state[facet], e.target.value] : state[facet].filter((v) => v !== e.target.value);
    // A city of a country that is no longer selected would hide everything
    if (facet === 'country' && state.country.length) {
      const allowed = new Set(places.filter((p) => state.country.includes(p.country)).map((p) => p._city));
      state.city = state.city.filter((c) => allowed.has(c));
    }
    update();
  });
  filters.addEventListener('input', (e) => {
    if (!e.target.classList.contains('facet-search')) return;
    const { facet } = e.target.closest('details').dataset;
    facetSearch[facet] = e.target.value;
    renderFacet(facet);
  });
  $('#reset').addEventListener('click', resetFilters);
  $('#empty-reset').addEventListener('click', resetFilters);
  $('#open-filters').addEventListener('click', openFilters);
  $('#close-filters').addEventListener('click', closeFilters);
  $('#show-results').addEventListener('click', closeFilters);
  $('#filters-backdrop').addEventListener('click', closeFilters);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFilters(); });

  $('#near').addEventListener('click', () => (state.near ? clearReference() : locate()));
  $('#radius').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-radius]');
    if (!chip) return;
    state.radius = Number(chip.dataset.radius);
    update();
    mapApi?.setReference(ref, state.radius);
    if (mapVisible()) mapApi?.fit(nearest(), ref);
    else pendingFit = true;
  });
  $('#use-centre').addEventListener('click', () => {
    if (mapApi) setReference({ ...mapApi.centre(), source: 'map' });
  });
  $('#only-visible').addEventListener('change', (e) => {
    onlyVisible = e.target.checked;
    if (onlyVisible) bounds = mapApi?.bounds() ?? bounds;
    update();
  });
  $('#view-toggle').addEventListener('click', (e) => {
    const view = e.target.closest('[data-view]')?.dataset.view;
    if (view) setView(view);
  });
  $('#places-list').addEventListener('click', (e) => {
    const show = e.target.closest('[data-show]');
    if (show) {
      showOnMap(show.dataset.show);
      return;
    }
    const cardEl = e.target.closest('.place-card');
    if (cardEl && !e.target.closest('a, button')) {
      highlight(cardEl.dataset.id);
      mapApi?.select(cardEl.dataset.id, { popup: isSplit() });
    }
  });
}

init();
