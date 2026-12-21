// Input controller: pointer events only (mouse, pen and touch share one path).
//   1 pointer on a model  -> drag that model (Shift, or a 450 ms long-press on touch, drags the whole unit)
//   1 pointer on empty board, or middle/right button -> pan
//   2 pointers            -> pinch zoom + pan
//   wheel                 -> zoom at cursor
// Hit testing is our own, in inches (pickModel), not the renderer's: identical for Pixi and SVG,
// and the future engine owns positions anyway.
import { pickModel, analyseDrag } from './scene.js';

const LONG_PRESS_MS = 450;

export class Controller {
  constructor(el, scene, camera, onChange) {
    this.el = el; this.scene = scene; this.cam = camera; this.onChange = onChange;
    this.pointers = new Map();
    this.mode = 'none';
    this.drag = null;      // { model, unitModels, starts, grab, wholeUnit }
    this.pinch = null;
    this.longPress = 0;
    this.overlay = null;   // what the renderer draws while dragging
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.up(e, true));
    el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  local(e) { const r = this.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  down(e) {
    this.el.setPointerCapture?.(e.pointerId);
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2) return this.startPinch();
    if (this.pointers.size > 2) return;
    const w = this.cam.toWorld(p.x, p.y);
    const hit = e.button === 0 ? pickModel(this.scene.models, w.x, w.y) : null;
    if (!hit) { this.mode = 'pan'; this.last = p; return; }
    this.startDrag(hit, w, e.shiftKey);
    if (e.pointerType === 'touch' && !e.shiftKey) {
      this.longPress = setTimeout(() => { if (this.mode === 'drag') this.startDrag(hit, this.drag.grab, true); }, LONG_PRESS_MS);
    }
  }

  startDrag(model, grab, wholeUnit) {
    const unitModels = wholeUnit ? this.scene.units[model.unitId].modelIds.map((id) => this.scene.models[id]) : [model];
    this.mode = 'drag';
    this.drag = { model, unitModels, starts: unitModels.map((m) => ({ x: m.x, y: m.y })), grab, wholeUnit };
    this.updateOverlay();
    this.onChange(unitModels);
  }

  startPinch() {
    clearTimeout(this.longPress);
    if (this.mode === 'drag') { // second finger cancels a drag: put the models back
      this.drag.unitModels.forEach((m, i) => { m.x = this.drag.starts[i].x; m.y = this.drag.starts[i].y; });
      this.onChange(this.drag.unitModels);
      this.drag = null; this.overlay = null;
    }
    const [a, b] = [...this.pointers.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.mode = 'pinch';
    this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: this.cam.scale, world: this.cam.toWorld(mid.x, mid.y) };
  }

  move(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    if (this.mode === 'drag') {
      const w = this.cam.toWorld(p.x, p.y);
      const dx = w.x - this.drag.grab.x, dy = w.y - this.drag.grab.y;
      if (Math.hypot(dx, dy) > 0.15) clearTimeout(this.longPress);
      this.drag.unitModels.forEach((m, i) => { m.x = this.drag.starts[i].x + dx; m.y = this.drag.starts[i].y + dy; });
      this.updateOverlay();
      this.onChange(this.drag.unitModels);
    } else if (this.mode === 'pan') {
      this.cam.x += p.x - this.last.x; this.cam.y += p.y - this.last.y; this.last = p;
      this.onChange(null);
    } else if (this.mode === 'pinch') {
      const [a, b] = [...this.pointers.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const s = this.pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / this.pinch.dist;
      this.cam.scale = Math.min(this.cam.maxScale, Math.max(this.cam.minScale, s));
      this.cam.x = mid.x - this.pinch.world.x * this.cam.scale;
      this.cam.y = mid.y - this.pinch.world.y * this.cam.scale;
      this.onChange(null);
    }
  }

  up(e) {
    if (!this.pointers.delete(e.pointerId)) return;
    clearTimeout(this.longPress);
    if (this.mode === 'drag') { this.drag = null; this.overlay = null; this.mode = 'none'; this.onChange(null); }
    if (this.mode === 'pinch' && this.pointers.size === 1) { this.mode = 'pan'; this.last = [...this.pointers.values()][0]; }
    if (this.pointers.size === 0) this.mode = 'none';
  }

  wheel(e) {
    e.preventDefault();
    const p = this.local(e);
    this.cam.zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
    this.onChange(null);
  }

  // Ruler from where the grabbed model started + 1" ring, coloured by coherency/engagement.
  updateOverlay() {
    const { model, starts, unitModels } = this.drag;
    const from = starts[unitModels.indexOf(model)];
    const { coherent, engaged } = analyseDrag(this.scene, model);
    const dist = Math.hypot(model.x - from.x, model.y - from.y);
    this.overlay = {
      model, from, to: { x: model.x, y: model.y },
      state: engaged ? 'engaged' : coherent ? 'ok' : 'broken',
      label: `${dist.toFixed(1)}"${engaged ? ` · ${engaged} in ER` : ''}${coherent ? '' : ' · out of coherency'}`,
    };
  }
}
