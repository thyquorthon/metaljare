// DOM helpers shared by the pages.

export const $ = (selector, root = document) => root.querySelector(selector);

/** Small element builder. Text is always added as text nodes, never parsed as HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (typeof value === 'boolean') el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Same as h() for SVG elements. */
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null && value !== false) el.setAttribute(key, value);
  }
  el.append(...children.flat(Infinity).filter(Boolean));
  return el;
}

export async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

/** Flag image for a country/province slug, or null when there is no flag for it. */
export function flagImage(flags, kind, value) {
  if (!value || !flags[kind]?.has(value)) return null;
  return h('img', {
    class: `flag flag-${kind}`, src: `flags/${kind}/${encodeURIComponent(value)}.png`,
    alt: '', loading: 'lazy', decoding: 'async',
  });
}

export async function loadFlags() {
  // Flags are optional decoration: the pages work without them
  const index = await fetchJson('flags/index.json').catch(() => ({}));
  return { country: new Set(index.country ?? []), province: new Set(index.province ?? []) };
}

export const number = (n) => n.toLocaleString('es-ES', { maximumFractionDigits: 2 });
