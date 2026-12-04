import { KNOWN_STATUSES, filterKnown, label } from './filters.js';
import { $, fetchJson, h, number } from './dom.js';

const STATUS = {
  posted: { chip: 'Publicadas', badge: 'Publicada', title: 'Ya publicada en Instagram' },
  wip: { chip: 'Foto lista (WIP)', badge: 'WIP', title: 'Foto hecha, falta publicarla' },
  missing: { chip: 'Sin publicar', badge: 'Sin publicar', title: 'Probada, todavía sin post' },
};

let items = [];
const state = { q: '', status: '' };

const plural = (n, one, many) => `${number(n)} ${n === 1 ? one : many}`;

function readUrl() {
  const params = new URLSearchParams(location.search);
  state.q = params.get('q') ?? '';
  state.status = KNOWN_STATUSES.includes(params.get('status')) ? params.get('status') : '';
}

function writeUrl() {
  const params = new URLSearchParams();
  if (state.q.trim()) params.set('q', state.q.trim());
  if (state.status) params.set('status', state.status);
  const qs = params.toString();
  history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
}

async function init() {
  try {
    items = await fetchJson('data/known.json');
  } catch (err) {
    console.error(err);
    $('#load-error').hidden = false;
    $('#summary').textContent = '';
    return;
  }
  // Beers only found on Instagram come as slugs ("st_bernardus"); list entries are already text
  for (const item of items) {
    if (!item.slugs) continue;
    item.brewery = item.brewery.split(' + ').map((b) => label(b)).join(' + ');
    item.name = label(item.name);
  }
  const posted = items.filter((i) => i.status === 'posted').length;
  $('#summary').textContent = `${plural(items.length, 'cerveza conocida', 'cervezas conocidas')} · ${number(posted)} publicadas`;

  readUrl();
  const search = $('#known-search');
  search.value = state.q;
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = search.value; update(); }, 150);
  });
  $('#known-status').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-status]');
    if (!chip) return;
    state.status = chip.dataset.status;
    update();
  });
  update();
}

function update() {
  renderChips();
  const list = filterKnown(items, state);
  $('#known-count').textContent = list.length === items.length
    ? plural(items.length, 'cerveza', 'cervezas')
    : `${number(list.length)} de ${plural(items.length, 'cerveza', 'cervezas')}`;
  $('#known-empty').hidden = list.length > 0;
  $('#known-list').replaceChildren(...list.map(row));
  writeUrl();
}

/** Status chips with the counts for the current text search. */
function renderChips() {
  const matching = filterKnown(items, { q: state.q });
  const count = (status) => matching.filter((i) => i.status === status).length;
  const chip = (status, text, n) => h('button', {
    type: 'button', class: `chip${status ? ` status-chip status-${status}` : ''}`,
    'aria-pressed': String(state.status === status), dataset: { status },
  }, text, h('span', { class: 'facet-count' }, number(n)));
  $('#known-status').replaceChildren(
    chip('', 'Todas', matching.length),
    ...KNOWN_STATUSES.map((s) => chip(s, STATUS[s].chip, count(s))));
}

function row(item) {
  const info = STATUS[item.status];
  const link = item.posts?.length
    ? h('a', {
      class: 'chip-link known-link', href: `./?post=${encodeURIComponent(item.posts[0])}`,
      title: item.posts.length > 1 ? `${item.posts.length} posts` : 'Ver el post',
    }, item.posts.length > 1 ? `Ver (${item.posts.length})` : 'Ver')
    : null;
  return h('li', { class: `known-item status-${item.status}` },
    h('span', { class: 'known-badge', title: info.title }, info.badge),
    h('span', { class: 'known-text' },
      item.brewery && item.brewery !== item.name ? h('span', { class: 'known-brewery' }, item.brewery) : null,
      h('span', { class: 'known-name' }, item.name)),
    link);
}

init();
