// Plain DOM/SVG baseline, same layers and per-frame work as the Pixi renderer.
// World coordinates are inches; the camera is one transform on <g id="world">.
// Optional ?cull=1: hide tokens/labels whose box is off screen (display:none) after camera moves.
import { ARMY_COLORS, effRadius } from './scene.js';
import { glInfo } from './shell.js';

const NS = 'http://www.w3.org/2000/svg';
const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
const STATE_COLORS = { ok: '#5fd17a', broken: '#ffb020', engaged: '#ff4d6d' };

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

export function createSvgRenderer() {
  let svg, world, scene, ovG, ovLine, ovStart, ovRing, ovText, cullOn, vw = 0, vh = 0;
  const tokens = [], labels = [], hidden = [];

  function placeLabel(u) {
    let minY = Infinity, sx = 0;
    for (const id of u.modelIds) { const m = scene.models[id]; sx += m.x; minY = Math.min(minY, m.y - m.h / 2); }
    labels[u.id].setAttribute('x', (sx / u.modelIds.length).toFixed(3));
    labels[u.id].setAttribute('y', (minY - 0.25).toFixed(3));
  }
  const placeToken = (m) => tokens[m.id].setAttribute('transform', `translate(${m.x.toFixed(3)} ${m.y.toFixed(3)}) rotate(${(m.rot * 180 / Math.PI).toFixed(1)})`);

  function cull(camera) {
    for (const m of scene.models) {
      const p = camera.toScreen(m.x, m.y), r = Math.max(m.w, m.h) * camera.scale;
      const off = p.x + r < 0 || p.y + r < 0 || p.x - r > vw || p.y - r > vh;
      if (off !== !!hidden[m.id]) { hidden[m.id] = off; tokens[m.id].style.display = off ? 'none' : ''; }
    }
  }

  return {
    name: 'svg',
    async init(host, sc, params) {
      scene = sc;
      cullOn = params.has('cull');
      if (cullOn) this.name = 'svg-cull';
      svg = el('svg', { width: '100%', height: '100%', style: 'display:block;background:#1d2126' }, host);
      world = el('g', {}, svg);
      const ground = el('g', {}, world);
      el('rect', { x: 0, y: 0, width: scene.board.w, height: scene.board.h, fill: '#4d5a3c' }, ground);
      for (const z of scene.zones) el('rect', { x: z.x, y: z.y, width: z.w, height: z.h, fill: hex(ARMY_COLORS[z.army].zone), 'fill-opacity': 0.18 }, ground);
      let d = '';
      for (let x = 6; x < scene.board.w; x += 6) d += `M${x} 0V${scene.board.h}`;
      for (let y = 6; y < scene.board.h; y += 6) d += `M0 ${y}H${scene.board.w}`;
      el('path', { d, stroke: '#000', 'stroke-opacity': 0.18, 'stroke-width': 0.03 }, ground);
      el('rect', { x: 0, y: 0, width: scene.board.w, height: scene.board.h, fill: 'none', stroke: '#111', 'stroke-width': 0.12 }, ground);

      const terrain = el('g', { fill: '#8a8174', 'fill-opacity': 0.85, stroke: '#3d3830', 'stroke-width': 0.1 }, world);
      for (const t of scene.terrain) el('polygon', { points: t.points.map((p) => p.join(',')).join(' ') }, terrain);
      const objectives = el('g', {}, world);
      for (const o of scene.objectives) {
        el('circle', { cx: o.x, cy: o.y, r: o.controlR, fill: '#ffe08a', 'fill-opacity': 0.12, stroke: '#ffe08a', 'stroke-opacity': 0.7, 'stroke-width': 0.06 }, objectives);
        el('circle', { cx: o.x, cy: o.y, r: o.r, fill: '#ffcc33', stroke: '#3a2a00', 'stroke-width': 0.06 }, objectives);
      }

      const tokenLayer = el('g', {}, world);
      for (const m of scene.models) {
        const c = ARMY_COLORS[m.army];
        const g = el('g', {}, tokenLayer);
        const style = { fill: hex(c.fill), stroke: hex(c.stroke), 'stroke-width': 0.07 };
        if (m.shape === 'circle') el('circle', { r: m.w / 2, ...style }, g);
        else if (m.shape === 'oval') el('ellipse', { rx: m.w / 2, ry: m.h / 2, ...style }, g);
        else el('rect', { x: -m.w / 2, y: -m.h / 2, width: m.w, height: m.h, rx: 0.4, ...style }, g);
        el('path', { d: `M0 0H${(m.w / 2 * 0.8).toFixed(3)}`, stroke: hex(c.stroke), 'stroke-opacity': 0.6, 'stroke-width': 0.05 }, g);
        if (m.wounds < m.maxWounds) {
          el('circle', { cx: m.w * 0.35, cy: -m.h * 0.35, r: 0.17, fill: m.wounds * 2 <= m.maxWounds ? '#ff3b3b' : '#ffd23f', stroke: '#222', 'stroke-width': 0.04 }, g);
        }
        tokens[m.id] = g;
        placeToken(m);
      }
      const labelLayer = el('g', { 'font-family': 'system-ui, sans-serif', 'font-size': 0.5, 'font-weight': 600, 'text-anchor': 'middle', stroke: '#000', 'stroke-width': 0.12, 'stroke-linejoin': 'round', 'paint-order': 'stroke' }, world);
      for (const u of scene.units) {
        labels[u.id] = el('text', { fill: hex(ARMY_COLORS[u.army].label) }, labelLayer);
        labels[u.id].textContent = u.name;
        placeLabel(u);
      }
      ovG = el('g', { style: 'display:none' }, world);
      ovLine = el('line', { stroke: '#fff', 'stroke-opacity': 0.9, 'stroke-width': 0.08 }, ovG);
      ovStart = el('circle', { r: 0.12, fill: '#fff' }, ovG);
      ovRing = el('path', { 'fill-opacity': 0.12, 'stroke-width': 0.07 }, ovG);
      ovText = el('text', { fill: '#fff', stroke: '#000', 'paint-order': 'stroke', 'font-family': 'system-ui, sans-serif', 'font-weight': 700 }, ovG);
    },

    resize(w, h) { vw = w; vh = h; },

    flush({ camera, cameraChanged, dirtyModels, overlay: ov }) {
      if (cameraChanged) world.setAttribute('transform', `matrix(${camera.scale} 0 0 ${camera.scale} ${camera.x} ${camera.y})`);
      const units = new Set();
      for (const m of dirtyModels) { placeToken(m); units.add(m.unitId); }
      for (const uid of units) placeLabel(scene.units[uid]);
      if (ov !== undefined) {
        ovG.style.display = ov ? '' : 'none';
        if (ov) {
          const m = ov.model, col = STATE_COLORS[ov.state];
          ovLine.setAttribute('x1', ov.from.x); ovLine.setAttribute('y1', ov.from.y);
          ovLine.setAttribute('x2', ov.to.x); ovLine.setAttribute('y2', ov.to.y);
          ovStart.setAttribute('cx', ov.from.x); ovStart.setAttribute('cy', ov.from.y);
          let d;
          if (m.shape === 'rect') {
            const w = m.w + 2, h = m.h + 2;
            d = `M${m.x - w / 2 + 1} ${m.y - h / 2}h${w - 2}a1 1 0 0 1 1 1v${h - 2}a1 1 0 0 1 -1 1h${-(w - 2)}a1 1 0 0 1 -1 -1v${-(h - 2)}a1 1 0 0 1 1 -1z`;
          } else {
            const rx = m.shape === 'circle' ? effRadius(m) + 1 : m.w / 2 + 1, ry = m.shape === 'circle' ? rx : m.h / 2 + 1;
            d = `M${m.x - rx} ${m.y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`;
          }
          ovRing.setAttribute('d', d);
          ovRing.setAttribute('fill', col); ovRing.setAttribute('stroke', col);
          ovText.textContent = ov.label;
          ovText.setAttribute('x', m.x + effRadius(m) + 0.4); ovText.setAttribute('y', m.y - 0.4);
        }
      }
      if (ov || (cameraChanged && ovG.style.display !== 'none')) { // constant 15 CSS px label
        ovText.setAttribute('font-size', 15 / camera.scale);
        ovText.setAttribute('stroke-width', 4 / camera.scale);
      }
      if (cullOn && (cameraChanged || dirtyModels.size)) cull(camera);
    },

    info() {
      const gl = document.createElement('canvas').getContext('webgl');
      return { renderer: this.name, culling: cullOn, ...glInfo(gl) };
    },
  };
}
