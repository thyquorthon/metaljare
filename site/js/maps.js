import { formatAbv, label } from './filters.js';
import { bucket, bucketLabels, summarize, THRESHOLDS } from './geo-stats.js';
import { $, fetchJson, flagImage, h, loadFlags, number } from './dom.js';
import { MapView } from './map-view.js';

// Quick zooms of the world map: union of the boxes of these map ids
const WORLD_PRESETS = [
  ['Mundo', null],
  ['Europa', ['pt', 'ie', 'no', 'fi', 'gr', 'cy']],
  ['América', ['ca', 'us', 'mx', 'br', 'ar', 'cl']],
  ['Asia', ['tr', 'in', 'cn', 'jp', 'id', 'kr']],
];

const PANELS = {
  world: {
    hash: '#mundo',
    file: 'data/maps/world.json',
    kind: 'country',
    title: 'Mapa del mundo con el número de cervezas por país',
    noun: ['país', 'países'],
    select: (posts) => posts,
    valueOf: (p) => p.beer.country,
    link: (values) => `./?${values.map((v) => `country=${encodeURIComponent(v)}`).join('&')}`,
    hint: 'Toca un país (o pasa el ratón por encima) para ver sus cervezas.',
  },
  spain: {
    hash: '#espana',
    file: 'data/maps/spain.json',
    kind: 'province',
    title: 'Mapa de España con el número de cervezas por provincia',
    noun: ['provincia', 'provincias'],
    select: (posts) => posts.filter((p) => p.beer.country === 'spain'),
    valueOf: (p) => p.beer.province,
    link: (values) => `./?country=spain&${values.map((v) => `province=${encodeURIComponent(v)}`).join('&')}`,
    hint: 'Toca una provincia (o pasa el ratón por encima) para ver sus cervezas.',
  },
};

let posts = [];
let flags = { country: new Set(), province: new Set() };
const panels = {};

const plural = (n, [one, many]) => `${number(n)} ${n === 1 ? one : many}`;
const beers = (n) => plural(n, ['cerveza', 'cervezas']);

async function init() {
  try {
    posts = await fetchJson('data/posts.json');
  } catch (err) {
    console.error(err);
    $('#load-error').hidden = false;
    return;
  }
  flags = await loadFlags();
  const countries = new Set(posts.map((p) => p.beer.country).filter(Boolean)).size;
  const provinces = new Set(posts.filter((p) => p.beer.country === 'spain').map((p) => p.beer.province).filter(Boolean)).size;
  $('#summary').textContent = `${beers(posts.length)} · ${plural(countries, PANELS.world.noun)} · ${plural(provinces, PANELS.spain.noun)}`;

  for (const tab of document.querySelectorAll('[role="tab"]')) {
    tab.addEventListener('click', (e) => {
      e.preventDefault();
      history.replaceState(null, '', tab.getAttribute('href'));
      showTab();
    });
  }
  window.addEventListener('hashchange', showTab);
  showTab();
}

function showTab() {
  const key = location.hash === PANELS.spain.hash ? 'spain' : 'world';
  for (const [name, config] of Object.entries(PANELS)) {
    const active = name === key;
    $(`#panel-${name}`).hidden = !active;
    const tab = $(`a[href="${config.hash}"]`);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  if (!panels[key]) panels[key] = setupPanel(key);
}

async function setupPanel(key) {
  const config = PANELS[key];
  const root = $(`#panel-${key}`);
  const host = $('.map-host', root);
  let map;
  try {
    map = await fetchJson(config.file);
  } catch (err) {
    console.error(err);
    host.replaceChildren(h('p', { class: 'empty' }, 'No se ha podido cargar el mapa.'));
    return null;
  }

  const subset = config.select(posts);
  const features = new Map(map.features.map((f) => [f.id, f]));
  // Slugs whose map id has no shape (e.g. "uk": the UK is drawn as its four nations) are listed apart
  const placed = Object.fromEntries(Object.entries(map.slugs).filter(([, id]) => features.has(id)));
  const groups = summarize(subset, config.valueOf, placed);
  const byId = new Map(groups.filter((g) => g.id).map((g) => [g.id, g]));
  const levels = new Map([...byId].map(([id, g]) => [id, bucket(g.count)]));
  const total = subset.length;
  const nameOf = (group) => label(group.values[0], config.kind);

  const panel = { config, groups, selected: null };
  const info = $('.geo-info', root);
  const ranking = $('.ranking', root);

  const showInfo = (group, feature) => {
    panel.selected = group ?? null;
    for (const item of ranking.querySelectorAll('button')) {
      item.setAttribute('aria-pressed', String(item.dataset.key === groupKey(group)));
    }
    if (!group && !feature) {
      info.replaceChildren(h('div', { class: 'info-card info-hint' },
        h('p', {}, config.hint),
        h('p', { class: 'muted' },
          `${beers(total)} en ${plural(groups.length, config.noun)}. Usa la rueda, pellizca o los botones + / − para hacer zoom.`)));
      return;
    }
    info.replaceChildren(group ? groupCard(group) : emptyCard(feature));
  };

  const groupKey = (group) => (group ? group.values.join('|') : '');

  const groupCard = (group) => {
    const close = h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Cerrar', onclick: () => select(null) }, '✕');
    const styles = group.styles.map(([style, n]) => `${label(style)} (${n})`).join(', ');
    const best = group.best;
    const actions = [h('a', { class: 'primary-button', href: config.link(group.values) }, `Ver ${group.count === 1 ? 'la cerveza' : `las ${number(group.count)} cervezas`} →`)];
    if (key === 'world' && group.values.includes('spain')) {
      actions.push(h('a', { class: 'nav-button', href: PANELS.spain.hash }, 'Ver por provincias'));
    }
    return h('article', { class: 'info-card' },
      h('div', { class: 'info-head' }, flagImage(flags, config.kind, group.values[0]), h('h3', {}, nameOf(group)), close),
      h('p', { class: 'info-count' },
        h('strong', {}, number(group.count)), ` ${group.count === 1 ? 'cerveza' : 'cervezas'}`,
        h('span', { class: 'muted' }, ` · ${number(Math.round((group.count / total) * 1000) / 10)} % del total`)),
      h('dl', { class: 'specs info-stats' },
        h('dt', {}, 'Valoración media'), h('dd', {}, `${number(Math.round(group.rating * 10) / 10)} jares`),
        h('dt', {}, 'ABV medio'), h('dd', {}, formatAbv(Math.round(group.abv * 10) / 10)),
        h('dt', {}, 'Cerveceras'), h('dd', {}, number(group.breweries)),
        styles && [h('dt', {}, 'Estilos'), h('dd', {}, styles)],
        best && [h('dt', {}, 'Mejor valorada'), h('dd', {},
          h('a', { href: `${config.link(group.values)}&post=${encodeURIComponent(best.id)}` }, label(best.beer.name) || 'Sin nombre'),
          ` · ${number(best.beer.rating)} jares`)]),
      h('div', { class: 'info-actions' }, actions));
  };

  const emptyCard = (feature) => h('article', { class: 'info-card' },
    h('div', { class: 'info-head' }, h('h3', {}, feature.name),
      h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Cerrar', onclick: () => select(null) }, '✕')),
    h('p', { class: 'muted' }, 'Todavía no hay cervezas de aquí.'));

  const select = (id, { zoom = false, group = id ? byId.get(id) : null } = {}) => {
    view.select(group?.id ?? id);
    if (zoom && (group?.id ?? id)) view.zoomTo(group?.id ?? id);
    showInfo(group, id ? features.get(id) : null);
  };

  const view = new MapView(host, map, {
    title: config.title,
    levels,
    describe: (id) => {
      const group = byId.get(id);
      // Places without beers still get a flag if one of their slugs has it (e.g. "austria")
      const slug = group?.values[0] ?? Object.keys(map.slugs).find((s) => map.slugs[s] === id && flags[config.kind].has(s));
      const flag = flagImage(flags, config.kind, slug);
      return group
        ? { flag, title: nameOf(group), text: beers(group.count) }
        : { flag, title: features.get(id)?.name ?? '', text: 'Sin cervezas' };
    },
    onSelect: (id) => select(id),
  });

  // Logarithmic bars: with one dominant area a linear scale leaves the rest invisible
  const max = groups[0]?.count ?? 1;
  const barWidth = (count) => (Math.log1p(count) / Math.log1p(max)) * 100;
  ranking.replaceChildren(...groups.map((group, i) => h('li', {},
    h('button', {
      type: 'button', class: 'rank-item', 'aria-pressed': 'false', dataset: { key: groupKey(group) },
      onclick: () => {
        select(group.id, { zoom: true, group });
        if (window.matchMedia('(max-width: 959.98px)').matches) root.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    },
    h('span', { class: 'rank-pos' }, String(i + 1)),
    flagImage(flags, config.kind, group.values[0]),
    h('span', { class: 'rank-name' }, nameOf(group), group.id ? null : h('span', { class: 'muted', title: 'No aparece en el mapa' }, ' *')),
    h('span', { class: 'rank-bar', 'aria-hidden': 'true' }, h('span', { class: `lvl-${bucket(group.count)}`, style: `width: ${barWidth(group.count)}%` })),
    h('span', { class: 'rank-count' }, number(group.count))))));
  if (groups.some((g) => !g.id)) {
    ranking.after(h('p', { class: 'muted small' }, '* Sin forma propia en el mapa.'));
  }

  const labels = bucketLabels();
  $('.legend', root).replaceChildren(
    h('span', { class: 'legend-item' }, h('i', { class: 'swatch lvl-0' }), '0'),
    ...THRESHOLDS.map((_, i) => h('span', { class: 'legend-item' }, h('i', { class: `swatch lvl-${i + 1}` }), labels[i])));

  const presets = $('.geo-presets', root);
  if (presets && key === 'world') {
    presets.replaceChildren(...WORLD_PRESETS.map(([name, ids]) => h('button', {
      type: 'button', class: 'chip',
      onclick: () => {
        const box = ids && view.boxOf(ids);
        if (box) view.zoomToBox(box, { fill: 0.95 });
        else view.showAll();
      },
    }, name)));
  }

  showInfo(null);
  panel.view = view;
  return panel;
}

init();
