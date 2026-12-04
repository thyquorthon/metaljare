// Interactive SVG choropleth: pan (drag), zoom (wheel, pinch, double click, buttons),
// hover tooltip for mouse users and tap/click selection for everyone.
import { h, s } from './dom.js';

const MAX_ZOOM = 24;
const DOT_PX = 5;
const TAP_SLOP = 6;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clampZoom = (k) => Math.min(MAX_ZOOM, Math.max(1, k));

export class MapView {
  /**
   * @param {HTMLElement} container element that receives the map
   * @param {object} map data from site/data/maps/<name>.json
   * @param {object} options
   *   title: accessible name
   *   levels: Map id → colour class (0 = no beers); describe(id) → { flag?, title, text } for the tooltip
   *   onSelect(id | null): called when the user picks an area (or clicks outside)
   */
  constructor(container, map, { title, levels, describe, onSelect }) {
    Object.assign(this, { map, levels, describe, onSelect });
    this.W = map.width;
    this.H = map.height;
    this.view = { k: 1, x: 0, y: 0 };
    this.pointers = new Map();
    this.gesture = null;
    this.selected = null;
    this.boxes = new Map(map.features.map((f) => [f.id, f.box]));
    this.shapes = new Map(map.features.map((f) => [f.id, f.d]));

    const areas = map.features.map((f) => s('path', {
      class: `area lvl-${levels.get(f.id) ?? 0}`, d: f.d, 'data-id': f.id,
    }));
    this.dots = map.features
      .filter((f) => f.dot && levels.get(f.id))
      .map((f) => s('circle', {
        class: `dot lvl-${levels.get(f.id)}`, cx: f.dot[0], cy: f.dot[1], r: 0, 'data-id': f.id,
      }));
    this.hoverPath = s('path', { class: 'area-hover' });
    this.selectedPath = s('path', { class: 'area-selected' });
    this.zoomLayer = s('g', {},
      map.context && s('path', { class: 'context', d: map.context }),
      map.inset && s('rect', {
        class: 'inset', x: map.inset[0], y: map.inset[1], width: map.inset[2] - map.inset[0], height: map.inset[3] - map.inset[1],
      }),
      s('g', { class: 'areas' }, areas),
      map.borders && s('path', { class: 'borders', d: map.borders }),
      this.selectedPath, this.hoverPath,
      s('g', { class: 'dots' }, this.dots));
    this.svg = s('svg', {
      class: 'map-svg', viewBox: `0 0 ${this.W} ${this.H}`, role: 'img', 'aria-label': title,
    }, this.zoomLayer);
    this.svg.style.setProperty('--ratio', `${this.W} / ${this.H}`);

    this.tooltip = h('div', { class: 'map-tooltip', role: 'presentation', hidden: true });
    const button = (label, text, action) => h('button', {
      type: 'button', class: 'map-button', 'aria-label': label, title: label, onclick: action,
    }, text);
    this.controls = h('div', { class: 'map-controls' },
      button('Acercar', '+', () => this.zoomBy(1.8)),
      button('Alejar', '−', () => this.zoomBy(1 / 1.8)),
      button('Vista inicial', '⟲', () => this.reset()));
    this.frame = h('div', { class: 'map-frame' }, this.svg, this.controls, this.tooltip);
    container.replaceChildren(this.frame);

    this.bind();
    this.apply();
  }

  /** Map coordinates (viewBox units) of a point on the screen. */
  toMap(clientX, clientY) {
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return [this.W / 2, this.H / 2];
    const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return [p.x, p.y];
  }

  unitsPerPixel() {
    const rect = this.svg.getBoundingClientRect();
    return rect.width ? Math.max(this.W / rect.width, this.H / rect.height) : 1;
  }

  /** Visible area in map units: wider or taller than the map when the frame has another shape. */
  visible() {
    const rect = this.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return [0, 0, this.W, this.H];
    const u = this.unitsPerPixel();
    const [w, h] = [rect.width * u, rect.height * u];
    return [(this.W - w) / 2, (this.H - h) / 2, (this.W + w) / 2, (this.H + h) / 2];
  }

  /** Keeps the map covering the frame (or centred along an axis where it is smaller). */
  clamp(view) {
    const k = clampZoom(view.k);
    const [x0, y0, x1, y1] = this.visible();
    const axis = (t, size, a, b) => (size >= b - a ? Math.min(a, Math.max(b - size, t)) : (a + b - size) / 2);
    return { k, x: axis(view.x, this.W * k, x0, x1), y: axis(view.y, this.H * k, y0, y1) };
  }

  /** Initial view: the whole map, zoomed in just enough to fill the frame. */
  homeView() {
    const [x0, y0, x1, y1] = this.visible();
    const k = clampZoom(Math.max((x1 - x0) / this.W, (y1 - y0) / this.H));
    return { k, x: (this.W - this.W * k) / 2, y: (this.H - this.H * k) / 2 };
  }

  apply() {
    const { k, x, y } = this.view;
    this.zoomLayer.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${k.toFixed(4)})`);
    const r = (DOT_PX * this.unitsPerPixel()) / k;
    for (const dot of this.dots) dot.setAttribute('r', r.toFixed(1));
    this.frame.classList.toggle('is-zoomed', k > 1.001);
  }

  setView(view) {
    this.view = this.clamp(view);
    this.apply();
  }

  /** Zooms by `factor` keeping the map point `at` (default: the centre) in place. */
  zoomAt(at, factor, animate = false) {
    const { k, x, y } = this.view;
    const k2 = clampZoom(k * factor);
    const target = { k: k2, x: at[0] - ((at[0] - x) * k2) / k, y: at[1] - ((at[1] - y) * k2) / k };
    if (animate) this.animateTo(target);
    else this.setView(target);
  }

  zoomBy(factor) {
    this.zoomAt([this.W / 2, this.H / 2], factor, true);
  }

  reset() {
    this.animateTo(this.homeView());
  }

  /** The whole map, without filling the frame. */
  showAll() {
    this.animateTo({ k: 1, x: 0, y: 0 });
  }

  /** Zooms to fit a box [x0, y0, x1, y1] in map units. */
  zoomToBox(box, { maxZoom = 8, fill = 0.7 } = {}) {
    const [x0, y0, x1, y1] = box;
    const [v0, w0, v1, w1] = this.visible();
    const k = clampZoom(Math.min(maxZoom, fill * Math.min((v1 - v0) / Math.max(x1 - x0, 1), (w1 - w0) / Math.max(y1 - y0, 1))));
    this.animateTo({ k, x: this.W / 2 - ((x0 + x1) / 2) * k, y: this.H / 2 - ((y0 + y1) / 2) * k });
  }

  zoomTo(id) {
    const box = this.boxes.get(id);
    if (box) this.zoomToBox(box);
  }

  /** Union of the boxes of the given ids (unknown ids are ignored). */
  boxOf(ids) {
    const boxes = ids.map((id) => this.boxes.get(id)).filter(Boolean);
    if (!boxes.length) return null;
    return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
  }

  animateTo(target) {
    cancelAnimationFrame(this.frameRequest);
    const to = this.clamp(target);
    if (reducedMotion()) {
      this.setView(to);
      return;
    }
    const from = this.view;
    const centre = (v) => [(this.W / 2 - v.x) / v.k, (this.H / 2 - v.y) / v.k];
    const [c0, c1] = [centre(from), centre(to)];
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / 350);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const k = Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e);
      const cx = c0[0] + (c1[0] - c0[0]) * e;
      const cy = c0[1] + (c1[1] - c0[1]) * e;
      this.setView({ k, x: this.W / 2 - cx * k, y: this.H / 2 - cy * k });
      if (t < 1) this.frameRequest = requestAnimationFrame(step);
    };
    this.frameRequest = requestAnimationFrame(step);
  }

  /** Highlights an area (null clears). Does not call onSelect. */
  select(id) {
    this.selected = id;
    this.selectedPath.setAttribute('d', (id && this.shapes.get(id)) || '');
  }

  hover(id, event) {
    if (!id) {
      this.hoverPath.setAttribute('d', '');
      this.tooltip.hidden = true;
      this.hoverId = null;
      return;
    }
    this.hoverPath.setAttribute('d', this.shapes.get(id) ?? '');
    if (id !== this.hoverId) {
      const { flag, title, text } = this.describe(id);
      this.tooltip.replaceChildren(h('strong', {}, flag, h('span', {}, title)), h('span', {}, text));
    }
    this.hoverId = id;
    this.tooltip.hidden = false;
    const frame = this.frame.getBoundingClientRect();
    const x = event.clientX - frame.left;
    const y = event.clientY - frame.top;
    const flip = x > frame.width - this.tooltip.offsetWidth - 24;
    this.tooltip.style.left = `${flip ? x - this.tooltip.offsetWidth - 14 : x + 14}px`;
    this.tooltip.style.top = `${Math.max(4, y - this.tooltip.offsetHeight - 10)}px`;
  }

  bind() {
    const svg = this.svg;
    const idOf = (target) => target?.closest?.('[data-id]')?.dataset.id ?? null;

    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
      this.zoomAt(this.toMap(e.clientX, e.clientY), factor);
    }, { passive: false });

    svg.addEventListener('dblclick', (e) => {
      e.preventDefault();
      this.zoomAt(this.toMap(e.clientX, e.clientY), 2, true);
    });

    svg.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      cancelAnimationFrame(this.frameRequest);
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (this.pointers.size === 1) {
        this.gesture = { start: [e.clientX, e.clientY], view: { ...this.view }, moved: false, multi: false, target: idOf(e.target) };
      } else if (this.pointers.size === 2) {
        this.startPinch();
      }
      try {
        svg.setPointerCapture(e.pointerId);
      } catch {
        // Pointer already gone (or synthetic): capture is only a nicety
      }
    });

    svg.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) {
        if (e.pointerType === 'mouse') this.hover(idOf(e.target), e);
        return;
      }
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      const g = this.gesture;
      if (!g) return;
      if (this.pointers.size >= 2 && g.pinch) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const mid = this.toMap((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        const k = clampZoom(g.view.k * (dist / g.pinch.dist));
        this.setView({ k, x: mid[0] - g.pinch.anchor[0] * k, y: mid[1] - g.pinch.anchor[1] * k });
        return;
      }
      const dx = e.clientX - g.start[0];
      const dy = e.clientY - g.start[1];
      if (!g.moved && Math.hypot(dx, dy) < TAP_SLOP) return;
      g.moved = true;
      this.hover(null);
      const u = this.unitsPerPixel();
      this.setView({ k: g.view.k, x: g.view.x + dx * u, y: g.view.y + dy * u });
    });

    const end = (e) => {
      if (!this.pointers.delete(e.pointerId)) return;
      const g = this.gesture;
      if (!g) return;
      if (this.pointers.size === 1) {
        // Pinch finished with one finger still down: continue as a pan from here
        const [p] = this.pointers.values();
        this.gesture = { ...g, start: p, view: { ...this.view }, pinch: null };
      } else if (this.pointers.size === 0) {
        this.gesture = null;
        if (e.type === 'pointerup' && !g.moved && !g.multi) {
          this.select(g.target);
          this.onSelect?.(g.target);
        }
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.pointers.size) this.hover(null);
    });

    new ResizeObserver(() => {
      // Hidden maps (inactive tab) have no size yet: start from the home view once visible
      if (!this.shown && this.svg.getBoundingClientRect().width) {
        this.shown = true;
        this.view = this.homeView();
      }
      this.setView(this.view);
    }).observe(svg);
  }

  startPinch() {
    const [a, b] = [...this.pointers.values()];
    const mid = this.toMap((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    const { k, x, y } = this.view;
    this.gesture = {
      ...this.gesture,
      multi: true,
      moved: true,
      view: { ...this.view },
      pinch: { dist: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), anchor: [(mid[0] - x) / k, (mid[1] - y) / k] },
    };
  }
}
