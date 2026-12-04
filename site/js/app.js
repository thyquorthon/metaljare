import {
  LIST_FACETS, activeFilterCount, applyFilters, captionText, emptyState, facetCounts, fold,
  formatAbv, label, monthLabel, prepare, ratingCounts, splitMentions, stateFromParams, stateToParams,
} from './filters.js';
import { $, fetchJson, flagImage, h, loadFlags, number } from './dom.js';

const BATCH = 36;
const FACET_LIMIT = { brewery: 60, style: 60 };
const FACET_NAMES = { country: 'País', province: 'Provincia', brewery: 'Cervecera', style: 'Estilo' };

let posts = [];
let meta = {};
let flags = { country: new Set(), province: new Set() };
let byId = new Map();
// Post id → place of the Locales page where that beer was drunk
let placeByPost = new Map();
let state = emptyState();
let filtered = [];
let rendered = 0;
const facetSearch = {};

const grid = $('#grid');
const viewer = $('#viewer');
let current = null;
let slide = 0;
let afterViewerClose = null;
let closing = false;
let dateFormat;

async function init() {
  try {
    [posts, meta] = await Promise.all([fetchJson('data/posts.json'), fetchJson('data/meta.json')]);
  } catch (err) {
    console.error(err);
    $('#load-error').hidden = false;
    $('#summary').textContent = '';
    return;
  }
  const [loadedFlags, places] = await Promise.all([loadFlags(), fetchJson('data/places.json').catch(() => [])]);
  flags = loadedFlags;
  placeByPost = new Map(places.flatMap((place) => (place.posts ?? []).map((id) => [id, place])));
  prepare(posts);
  byId = new Map(posts.map((p) => [p.id, p]));
  dateFormat = new Intl.DateTimeFormat('es-ES', { dateStyle: 'long', timeZone: meta.timeZone || 'Europe/Madrid' });

  setupStaticControls();
  bindEvents();
  // Read before update(), which rewrites the URL
  const initialPost = new URLSearchParams(location.search).get('post');
  state = stateFromParams(location.search);
  syncControls();
  update();

  if (initialPost && byId.has(initialPost)) openPost(initialPost, { push: false });
}

function setupStaticControls() {
  const beer = meta.facets?.beer ?? {};
  const summary = [
    `${posts.length} cervezas`,
    beer.breweries && `${beer.breweries.length} cerveceras`,
    beer.countries && `${beer.countries.length} países`,
  ].filter(Boolean);
  $('#summary').textContent = summary.join(' · ');
  if (meta.updatedAt) {
    const updated = new Intl.DateTimeFormat('es-ES', { dateStyle: 'long' }).format(new Date(meta.updatedAt));
    $('#updated').textContent = `Datos de Instagram · actualizado el ${updated}`;
  }

  const ratingOptions = (emptyText) => [
    h('option', { value: '' }, emptyText),
    ...Array.from({ length: 11 }, (_, i) => h('option', { value: String(i) }, String(i))),
  ];
  $('#ratingMin').append(...ratingOptions('0'));
  $('#ratingMax').append(...ratingOptions('10'));
  if (beer.abv) {
    $('#abvMin').placeholder = number(beer.abv.min);
    $('#abvMax').placeholder = number(beer.abv.max);
  }

  const months = Object.keys(meta.facets?.months ?? {}).sort();
  const monthOptions = (emptyText) => [
    h('option', { value: '' }, emptyText),
    ...months.map((m) => h('option', { value: m }, monthLabel(m))),
  ];
  $('#from').append(...monthOptions('El principio'));
  $('#to').append(...monthOptions('Hoy'));
  const years = [...new Set(months.map((m) => m.slice(0, 4)))].sort().reverse();
  $('#years').append(...years.map((y) => h('button', { type: 'button', class: 'chip', dataset: { year: y } }, y)));
}

/** Puts the state values into the form controls (after load, reset, back/forward). */
function syncControls() {
  $('#search').value = state.q;
  for (const select of document.querySelectorAll('[data-sort]')) select.value = state.sort;
  for (const key of ['ratingMin', 'ratingMax', 'abvMin', 'abvMax']) {
    $(`#${key}`).value = state[key] === null ? '' : String(state[key]);
  }
  for (const key of ['from', 'to']) {
    const select = $(`#${key}`);
    select.value = state[key];
    if (select.value !== state[key]) select.value = '';
  }
}

function update() {
  filtered = applyFilters(posts, state);
  renderGrid();
  renderActiveFilters();
  for (const facet of LIST_FACETS) renderFacet(facet);
  renderYears();
  renderRatingChart();
  writeUrl();
}

function urlFor(postId) {
  const params = stateToParams(state);
  if (postId) params.set('post', postId);
  const qs = params.toString();
  return qs ? `?${qs}` : location.pathname;
}

function writeUrl() {
  history.replaceState(history.state, '', urlFor(viewer.open ? current?.id : null));
}

// ---------- Grid ----------

function renderGrid() {
  grid.replaceChildren();
  rendered = 0;
  renderMore();
  $('#empty').hidden = filtered.length > 0;

  const total = posts.length;
  $('#result-count').textContent = filtered.length === total
    ? `${total} cervezas`
    : `${filtered.length} de ${total} cervezas`;
  $('#show-results').textContent = `Ver ${filtered.length} cervezas`;
  const active = activeFilterCount(state);
  $('#filter-count').hidden = active === 0;
  $('#filter-count').textContent = String(active);
}

function renderMore() {
  const next = filtered.slice(rendered, rendered + BATCH);
  grid.append(...next.map(card));
  rendered += next.length;
}

/** Keeps adding cards while the end of the list is near the viewport. */
function fillViewport() {
  while (rendered < filtered.length && $('#sentinel').getBoundingClientRect().top < innerHeight + 1200) {
    renderMore();
  }
}

/** Small decorative flag image, or nothing if there is no flag for that value. */
const flag = (kind, value) => flagImage(flags, kind, value);

function card(post) {
  const { beer } = post;
  const name = label(beer.name) || 'Sin nombre';
  const brewery = (beer.brewery ?? []).map((b) => label(b)).join(' + ');
  const place = [
    beer.country && h('span', { class: 'place' }, flag('country', beer.country), label(beer.country, 'country')),
    beer.province && h('span', { class: 'place' }, flag('province', beer.province), label(beer.province, 'province')),
  ].filter(Boolean);
  return h('li', { class: 'card' },
    h('a', { class: 'card-link', href: urlFor(post.id), dataset: { id: post.id } },
      h('div', { class: 'thumb' },
        h('img', { src: post.media[0].src, alt: `${name}, de ${brewery}`, loading: 'lazy', decoding: 'async' }),
        h('span', { class: 'badge abv-badge', title: 'Alcohol' }, formatAbv(beer.abv)),
        h('span', { class: 'badge rating-badge', title: `${number(beer.rating)} jares` }, `🍺 ${number(beer.rating)}`),
        post.media.length > 1 && h('span', { class: 'badge multi-badge', title: `${post.media.length} fotos` }, `⧉ ${post.media.length}`),
      ),
      h('div', { class: 'card-body' },
        h('h3', { class: 'card-title' }, name),
        h('p', { class: 'card-brewery' }, brewery),
        h('p', { class: 'card-style' }, (beer.style ?? []).map((s) => label(s)).join(' · ')),
        place.length > 0 && h('p', { class: 'card-place' }, place),
      ),
    ),
  );
}

// ---------- Filters ----------

function renderFacet(facet) {
  const details = $(`details[data-facet="${facet}"]`);
  const list = $('.facet-list', details);
  const counts = new Map(facetCounts(posts, state, facet));
  const selected = state[facet];
  const term = fold(facetSearch[facet] ?? '');

  let options = [...counts].filter(([value]) => !selected.includes(value));
  if (term) options = options.filter(([value]) => fold(label(value, facet)).includes(term));
  const limit = FACET_LIMIT[facet] ?? Infinity;
  const items = [
    ...selected.map((value) => [value, counts.get(value) ?? 0, true]),
    ...options.slice(0, limit).map(([value, count]) => [value, count, false]),
  ];

  const focused = document.activeElement?.dataset?.facet === facet ? document.activeElement.value : null;
  list.replaceChildren(...items.map(([value, count, checked]) => h('li', {},
    h('label', { class: 'facet-option' },
      h('input', { type: 'checkbox', value, checked, dataset: { facet } }),
      flag(facet, value),
      h('span', { class: 'facet-label' }, label(value, facet)),
      h('span', { class: 'facet-count' }, String(count)),
    ),
  )));
  if (options.length > limit) list.append(h('li', { class: 'facet-note' }, `y ${options.length - limit} más: usa la búsqueda`));
  if (!items.length) list.append(h('li', { class: 'facet-note' }, term ? 'Sin coincidencias' : 'Sin opciones'));
  if (focused !== null) list.querySelector(`input[value="${CSS.escape(focused)}"]`)?.focus();

  const name = FACET_TITLES[facet];
  $('summary', details).textContent = selected.length ? `${name} (${selected.length})` : name;
}

const FACET_TITLES = { country: 'País', province: 'Provincia', brewery: 'Cervecera', style: 'Estilo' };

function renderYears() {
  for (const chip of $('#years').children) {
    const y = chip.dataset.year;
    chip.setAttribute('aria-pressed', String(state.from === `${y}-01` && state.to === `${y}-12`));
  }
}

/** Column per rating value with its number of beers (other filters applied); click filters to it. */
function renderRatingChart() {
  const counts = ratingCounts(posts, state);
  const max = Math.max(1, ...counts.map(([, n]) => n));
  const ranged = state.ratingMin !== null || state.ratingMax !== null;
  const inRange = (v) => ranged && (state.ratingMin === null || v >= state.ratingMin) && (state.ratingMax === null || v <= state.ratingMax);
  $('#rating-chart').replaceChildren(...counts.map(([value, count]) => {
    const pressed = inRange(value);
    return h('button', {
      type: 'button', class: 'rating-col', dataset: { rating: String(value) },
      'aria-pressed': String(pressed), disabled: count === 0 && !pressed,
      'aria-label': `${number(value)} jares: ${count} ${count === 1 ? 'cerveza' : 'cervezas'}`,
      title: `${number(value)} jares: ${count} ${count === 1 ? 'cerveza' : 'cervezas'} (Mayús + clic amplía el rango)`,
    },
    h('span', { class: 'rating-col-count' }, String(count)),
    h('span', { class: 'rating-col-track' }, h('span', { class: 'rating-col-bar', style: `height: ${(count / max) * 100}%` })),
    h('span', { class: 'rating-col-value' }, number(value)));
  }));
}

function rangeText(min, max, unit = '') {
  if (min !== null && min === max) return `${number(min)}${unit}`;
  if (min !== null && max !== null) return `${number(min)}–${number(max)}${unit}`;
  return min !== null ? `≥ ${number(min)}${unit}` : `≤ ${number(max)}${unit}`;
}

function renderActiveFilters() {
  const chips = [];
  const add = (text, remove) => chips.push(h('button', {
    type: 'button', class: 'chip removable', 'aria-label': `Quitar filtro ${text}`,
    onclick: () => { remove(); syncControls(); update(); },
  }, text, h('span', { 'aria-hidden': 'true' }, ' ✕')));

  if (state.q.trim()) add(`“${state.q.trim()}”`, () => { state.q = ''; });
  if (state.ratingMin !== null || state.ratingMax !== null) {
    const text = state.ratingMin !== null && state.ratingMin === state.ratingMax
      ? `${number(state.ratingMin)} jares` : `Jares ${rangeText(state.ratingMin, state.ratingMax)}`;
    add(text, () => { state.ratingMin = null; state.ratingMax = null; });
  }
  if (state.abvMin !== null || state.abvMax !== null) {
    add(`ABV ${rangeText(state.abvMin, state.abvMax, ' %')}`, () => { state.abvMin = null; state.abvMax = null; });
  }
  if (state.from) add(`Desde ${monthLabel(state.from)}`, () => { state.from = ''; });
  if (state.to) add(`Hasta ${monthLabel(state.to)}`, () => { state.to = ''; });
  for (const facet of LIST_FACETS) {
    for (const value of state[facet]) {
      add(`${FACET_NAMES[facet]}: ${label(value, facet)}`, () => { state[facet] = state[facet].filter((v) => v !== value); });
    }
  }
  if (chips.length > 1) {
    chips.push(h('button', { type: 'button', class: 'link-button', onclick: resetFilters }, 'Borrar todo'));
  }
  $('#active-filters').replaceChildren(...chips);
}

function resetFilters() {
  state = { ...emptyState(), sort: state.sort };
  for (const input of document.querySelectorAll('.facet-search')) input.value = '';
  for (const key of Object.keys(facetSearch)) delete facetSearch[key];
  syncControls();
  update();
}

function addFacetValue(facet, value) {
  if (!state[facet].includes(value)) state[facet] = [...state[facet], value];
}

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

// ---------- Viewer ----------

function openPost(id, { push = true } = {}) {
  current = byId.get(id);
  if (!current) return;
  slide = 0;
  renderViewer();
  if (!viewer.open) viewer.showModal();
  if (push && !history.state?.viewer) history.pushState({ viewer: true }, '', urlFor(id));
  else history.replaceState(history.state, '', urlFor(id));
}

/** Closes the viewer, going back in history if it was opened with pushState. */
function closeViewer(after) {
  if (closing || !viewer.open) return;
  closing = true;
  afterViewerClose = after ?? null;
  if (history.state?.viewer) {
    history.back(); // the popstate handler closes the dialog
  } else {
    viewer.close();
    finishViewerClose();
  }
}

function finishViewerClose() {
  closing = false;
  const action = afterViewerClose;
  afterViewerClose = null;
  if (action) {
    action();
    syncControls();
    update();
    $('#main').scrollIntoView({ block: 'start' });
  } else {
    writeUrl();
  }
}

function stepPost(direction) {
  const index = filtered.indexOf(current);
  const next = index >= 0 ? filtered[index + direction] : undefined;
  if (next) openPost(next.id, { push: false });
}

/** Arrow keys and swipes move through the photos of a carousel, then to the next post. */
function step(direction) {
  const target = slide + direction;
  if (target >= 0 && target < current.media.length) {
    slide = target;
    showSlide();
  } else {
    stepPost(direction);
  }
}

function filterButton(facet, value) {
  return h('button', {
    type: 'button', class: 'chip-link', title: `Ver todas: ${label(value, facet)}`,
    onclick: () => closeViewer(() => addFacetValue(facet, value)),
  }, flag(facet, value), label(value, facet));
}

function renderViewer() {
  const post = current;
  const { beer } = post;
  const name = label(beer.name) || 'Sin nombre';
  const count = post.media.length;

  $('#slides').replaceChildren(...post.media.map((m, i) => h('img', {
    src: m.src, alt: count > 1 ? `${name} (foto ${i + 1} de ${count})` : name,
    decoding: 'async', loading: i === 0 ? 'eager' : 'lazy',
  })));
  $('#dots').replaceChildren(...(count > 1 ? post.media.map((_, i) => h('button', {
    type: 'button', class: 'dot', 'aria-label': `Foto ${i + 1}`, onclick: () => { slide = i; showSlide(); },
  })) : []));
  showSlide();

  $('#viewer-title').textContent = name;
  $('#viewer-brewery').replaceChildren(...(beer.brewery ?? []).flatMap((b, i) => [i ? ' + ' : '', filterButton('brewery', b)]));

  const rating = Math.round(beer.rating);
  $('#viewer-rating').replaceChildren(
    h('span', { class: 'mugs', 'aria-hidden': 'true' },
      Array.from({ length: 10 }, (_, i) => h('span', { class: i < rating ? 'mug on' : 'mug' }, '🍺'))),
    h('span', { class: 'rating-text' }, `${number(beer.rating)}/10 jares`),
  );
  $('#viewer-rating').setAttribute('aria-label', `Valoración: ${number(beer.rating)} de 10 jares`);

  const spec = (term, ...value) => [h('dt', {}, term), h('dd', {}, ...value)];
  const place = placeByPost.get(post.id);
  $('#viewer-specs').replaceChildren(
    ...spec('Estilo', ...(beer.style ?? []).map((s) => filterButton('style', s))),
    ...spec('Alcohol', formatAbv(beer.abv)),
    ...(beer.country ? spec('País', filterButton('country', beer.country)) : []),
    ...(beer.province ? spec('Provincia', filterButton('province', beer.province)) : []),
    ...(place ? spec('Local', h('a', { class: 'place-link', href: `locales.html?place=${encodeURIComponent(place.id)}` }, `📍 ${place.name}`), ` · ${place.city}`) : []),
    ...spec('Fecha', dateFormat.format(new Date(post.takenAt))),
  );

  const paragraphs = captionText(post.caption).split(/\n{2,}/).filter(Boolean);
  $('#viewer-caption').replaceChildren(...paragraphs.map((text) => h('p', {},
    splitMentions(text).map((part) => (part.type === 'mention'
      ? h('a', { href: `https://www.instagram.com/${encodeURIComponent(part.user)}/`, target: '_blank', rel: 'noopener noreferrer' }, part.value)
      : part.value)),
  )));

  const index = filtered.indexOf(post);
  $('#post-position').textContent = index >= 0 ? `${index + 1} / ${filtered.length}` : '';
  $('#post-prev').disabled = index <= 0;
  $('#post-next').disabled = index < 0 || index >= filtered.length - 1;
  $('.viewer-info', viewer).scrollTop = 0;
}

function showSlide() {
  const images = $('#slides').children;
  for (let i = 0; i < images.length; i++) images[i].hidden = i !== slide;
  const dots = $('#dots').children;
  for (let i = 0; i < dots.length; i++) dots[i].setAttribute('aria-current', String(i === slide));
  const single = images.length < 2;
  $('#slide-prev').hidden = single || slide === 0;
  $('#slide-next').hidden = single || slide === images.length - 1;
  // A hidden button loses focus; keep it inside the viewer so the keyboard keeps working
  if (viewer.open && (document.activeElement === document.body || document.activeElement?.hidden)) {
    $('.viewer-media', viewer).focus();
  }
}

// ---------- Events ----------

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

  $('#search').addEventListener('input', debounce((e) => { state.q = e.target.value; update(); }, 200));
  for (const select of document.querySelectorAll('[data-sort]')) {
    select.addEventListener('change', (e) => { state.sort = e.target.value; syncControls(); update(); });
  }

  const filters = $('#filters');
  filters.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.facet) {
      const { facet } = el.dataset;
      state[facet] = el.checked ? [...state[facet], el.value] : state[facet].filter((v) => v !== el.value);
    } else if (el.dataset.range) {
      const value = el.value.trim() === '' ? null : Number(el.value.replace(',', '.'));
      state[el.dataset.range] = Number.isFinite(value) ? value : null;
    } else if (el.dataset.month) {
      state[el.dataset.month] = el.value;
    } else {
      return;
    }
    update();
  });
  filters.addEventListener('input', (e) => {
    if (!e.target.classList.contains('facet-search')) return;
    const { facet } = e.target.closest('details').dataset;
    facetSearch[facet] = e.target.value;
    renderFacet(facet);
  });
  $('#years').addEventListener('click', (e) => {
    const year = e.target.closest('[data-year]')?.dataset.year;
    if (!year) return;
    const selected = state.from === `${year}-01` && state.to === `${year}-12`;
    state.from = selected ? '' : `${year}-01`;
    state.to = selected ? '' : `${year}-12`;
    syncControls();
    update();
  });
  $('#rating-chart').addEventListener('click', (e) => {
    const col = e.target.closest('[data-rating]');
    if (!col) return;
    const value = Number(col.dataset.rating);
    if (e.shiftKey && (state.ratingMin !== null || state.ratingMax !== null)) {
      state.ratingMin = Math.min(state.ratingMin ?? value, value);
      state.ratingMax = Math.max(state.ratingMax ?? value, value);
    } else {
      const only = state.ratingMin === value && state.ratingMax === value;
      state.ratingMin = only ? null : value;
      state.ratingMax = only ? null : value;
    }
    syncControls();
    update();
  });
  $('#reset').addEventListener('click', resetFilters);
  $('#empty-reset').addEventListener('click', resetFilters);

  $('#open-filters').addEventListener('click', openFilters);
  $('#close-filters').addEventListener('click', closeFilters);
  $('#show-results').addEventListener('click', closeFilters);
  $('#filters-backdrop').addEventListener('click', closeFilters);
  document.addEventListener('keydown', (e) => {
    if (viewer.open) {
      if (e.target.closest?.('input, select, textarea')) return;
      if (e.key === 'Escape') { e.preventDefault(); closeViewer(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    } else if (e.key === 'Escape') {
      closeFilters();
    }
  });

  grid.addEventListener('click', (e) => {
    const link = e.target.closest('a.card-link');
    if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openPost(link.dataset.id);
  });
  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) fillViewport();
  }, { rootMargin: '1200px 0px' }).observe($('#sentinel'));

  $('#viewer-close').addEventListener('click', () => closeViewer());
  viewer.addEventListener('cancel', (e) => { e.preventDefault(); closeViewer(); });
  viewer.addEventListener('click', (e) => { if (e.target === viewer) closeViewer(); });
  $('#post-prev').addEventListener('click', () => stepPost(-1));
  $('#post-next').addEventListener('click', () => stepPost(1));
  $('#slide-prev').addEventListener('click', () => step(-1));
  $('#slide-next').addEventListener('click', () => step(1));
  let startX = null;
  $('#slides').addEventListener('pointerdown', (e) => { startX = e.clientX; });
  $('#slides').addEventListener('pointerup', (e) => {
    if (startX === null) return;
    const dx = e.clientX - startX;
    startX = null;
    if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
  });

  window.addEventListener('popstate', () => {
    const before = stateToParams(state).toString();
    state = stateFromParams(location.search);
    const id = new URLSearchParams(location.search).get('post');
    if (id && byId.has(id)) {
      openPost(id, { push: false });
    } else if (viewer.open) {
      viewer.close();
    }
    if (closing && !viewer.open) {
      finishViewerClose();
    } else if (stateToParams(state).toString() !== before) {
      syncControls();
      update();
    }
  });
}

init();
