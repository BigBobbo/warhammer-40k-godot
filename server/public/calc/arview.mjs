// Live AR on the table (Board → 🥽 AR): WebXR immersive-ar with ARCore on Chrome for Android, offline. You tap three
// table corners; the board is pinned to the real table (armath.registerBoard) and drawn over the camera view:
// deployment zones, objectives and their control range, terrain, your plan's units for a step as the 3D Board's
// models (view3d.mjs: real bases, miniatures from the model kits or stand-in bodies, each unit's colour, characters
// and sergeants marked, names); tools
// to measure base to base, show range rings from a spot, and read where the reticle is in board inches.
//
// Drawn with Three.js (its WebXR support runs the session's frames). The board's content is built in board inches
// (x across, z down the 60" edge, y up, as in the 3D Board) inside one group whose matrix is the pin from the
// tapped corners, so a model is in the same place on the table as on the Board map.
//
// Terrain (the Terrain button cycles): Outline (footprints, as before), 3D ruins (when there is no terrain on your
// table), On the table (real ruins: drawn into depth only, so they hide the planned models behind them; the
// footprints stay), Off. The choice is remembered.
//
// Accuracy: ARCore reads distances ~1-4% off (the 24 Nov test on the user's tablet: 0.51" average, worst 1.0" at
// 24"). Fitting the board to the tapped corners takes out the scale part over the table; what is left is shown as
// "about ±1"". For planning and seeing the board on the table, not for settling a measurement.

import { WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Color, DoubleSide, HemisphereLight, DirectionalLight, Vector3 } from '/js/vendor/three-calc.mjs';
import { registerBoard, triangulate, ribbon, ellipsePts, discTris, M_PER_IN } from './armath.mjs';
import { sceneSpec, specSummary } from './scene3d.mjs';
import { buildTerrain, buildUnits, nearLabels, clearGroup, disposeShared, withKits, NEAR_LABEL } from './view3d.mjs';

const MM = 1 / 25.4;
const RINGS = [3, 6, 9, 12, 18, 24];
const BASES = [0, 25, 32, 40, 50, 60];
const TERRAIN = [['outline', 'Outline'], ['3d', '3D ruins'], ['table', 'On the table'], ['off', 'Off']];
const TERRAIN_KEY = 'w40k_calc_ar_terrain_v1';
const log = (...a) => console.log('[ar]', ...a);
const hex = (h, a = 1) => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a]; };

export async function arSupported() {
  try { return !!navigator.xr && await navigator.xr.isSessionSupported('immersive-ar'); } catch { return false; }
}

// ---------------------------------------------------------------------------------------------------------------
// Flat marks on the table: triangles in board inches (armath) -> a mesh lying at height y (inches)
function flat(tris, rgba, y = 0.02, order = 1) {
  const pos = new Float32Array((tris.length / 2) * 3);
  for (let i = 0, j = 0; i < tris.length; i += 2, j += 3) { pos[j] = tris[i]; pos[j + 1] = y; pos[j + 2] = tris[i + 1]; }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const m = new Mesh(g, new MeshBasicMaterial({ color: new Color(rgba[0], rgba[1], rgba[2]), transparent: rgba[3] < 1, opacity: rgba[3], side: DoubleSide, depthWrite: false }));
  m.renderOrder = order;
  return m;
}
/** Empty a group, freeing what was built for it (not the unit parts the 3D Board's builders share). */
function emptyGroup(g, { shared = false } = {}) {
  if (shared) { clearGroup(g); return; }
  for (const o of [...g.children]) {
    g.remove(o);
    o.traverse((n) => { n.geometry?.dispose?.(); for (const m of [].concat(n.material ?? [])) { m.map?.dispose(); m.dispose(); } });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The overlay (WebXR dom-overlay): instructions, readouts, layers and tools
function overlayHtml() {
  return `<div class="ar-top"><div id="ar-diag" class="ar-diag"></div><div class="ar-big" id="ar-big">Find the table…</div><div id="ar-msg">Move the tablet slowly over the table until the yellow ring sits on it.</div><div class="ar-q" id="ar-q"></div></div>
  <div class="ar-bot">
    <div class="ar-row" id="ar-layers"></div>
    <div class="ar-row" id="ar-tools"></div>
    <div class="ar-row" id="ar-tool-opts"></div>
    <div class="ar-row"><button id="ar-step-prev" aria-label="Previous step">◀</button><span id="ar-step" class="ar-step"></span><button id="ar-step-next" aria-label="Next step">▶</button>
      <span class="ar-grow"></span><button id="ar-redo">↺ Corners</button><button id="ar-end">End AR</button></div>
  </div>`;
}
const OV_CSS = `
#ar-ov { display: none; position: fixed; inset: 0; color: #fff; font: 16px/1.3 system-ui, sans-serif; pointer-events: none; z-index: 9999; }
#ar-ov .ar-top, #ar-ov .ar-bot { position: absolute; left: 0; right: 0; padding: 10px 12px; background: rgba(0,0,0,.55); pointer-events: auto; }
#ar-ov .ar-top { top: 0; } #ar-ov .ar-bot { bottom: 0; padding-bottom: calc(10px + env(safe-area-inset-bottom)); }
#ar-ov .ar-big { font-size: 30px; font-weight: 800; }
#ar-ov .ar-q { font-size: 13px; opacity: .85; margin-top: 2px; }
#ar-ov .ar-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 6px; }
#ar-ov .ar-grow { flex: 1; }
#ar-ov button { font: inherit; min-height: 44px; padding: 8px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,.5); background: rgba(255,255,255,.14); color: #fff; }
#ar-ov button.on { background: #f2c200; color: #111; border-color: #f2c200; font-weight: 700; }
#ar-ov .ar-step { min-width: 90px; text-align: center; font-weight: 700; }
body.ar-on #ar-ov { display: block; }
#ar-ov .ar-diag { float: right; margin-left: 8px; background: rgba(255,255,255,.85); border-radius: 8px; padding: 4px; }
#ar-ov .ar-diag:empty { display: none; }
body.ar-on > *:not(#ar-ov) { display: none !important; }
body.ar-on { background: transparent !important; }`;

// ---------------------------------------------------------------------------------------------------------------
/**
 * Start AR. data: boardview.arData(): { w, h, zones: [{ poly, color }], objectives: [{ x, y }], objRange,
 * pieces: [{ id, poly, cls, cat, h, parent }], steps: [{ name, units: [{ side, key, name, color, kw, models: [{ x, y,
 * fp, rot, label, leader, sgt }] }] }], cur, diagram }. -> the state (window.__ar, for tests); resolves after the
 * session starts or throws.
 */
export async function startAR(data) {
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'anchors'],
      domOverlay: { root: ensureOverlay() },
    });
  } catch (e) { document.getElementById('ar-ov')?.remove(); throw e; }
  const ov = document.getElementById('ar-ov');
  document.body.classList.add('ar-on');
  log(`session started: features ${[...(session.enabledFeatures ?? [])].join(',') || '?'}; ${data.steps.length} plan steps`);
  let terrain0 = 'outline';
  try { const t = localStorage.getItem(TERRAIN_KEY); if (TERRAIN.some(x => x[0] === t)) terrain0 = t; } catch { /* private mode */ }
  const S = {
    session, data, corners: [], reg: null, hit: null, layers: { zones: true, objectives: true, plan: true, names: true },
    terrain: terrain0, tool: 'where', meas: { a: null, b: null, mm: 32 }, ring: null, step: Math.min(data.cur ?? 0, Math.max(0, data.steps.length - 1)),
    fit: true, meshes: {}, dirty: true, builtTerrain: null, frames: 0,
  };
  // ---- Three.js: the renderer runs the XR session; the board's content sits in `root`, pinned by the corners
  let renderer, refSpace, hitSource;
  const scene = new Scene(), camera = new PerspectiveCamera(50, 1, 0.01, 50);
  scene.add(new HemisphereLight('#ffffff', '#5a5048', 2.2));
  const sun = new DirectionalLight('#fff4e0', 1.6); sun.position.set(0.4, 1, 0.3); scene.add(sun);
  const root = new Group(); root.matrixAutoUpdate = false; root.visible = false; scene.add(root);
  const groups = Object.fromEntries(['zones', 'objectives', 'terrain', 'plan', 'table', 'tool'].map(k => { const g = new Group(); g.name = k; root.add(g); return [k, g]; }));
  // marks before the board is pinned: the reticle where the table is found, a dot on each corner tapped (world)
  const markGroup = (tris, rgba) => { const g = new Group(); g.add(flat(tris, rgba, 0, 5)); g.scale.setScalar(M_PER_IN); g.visible = false; scene.add(g); return g; };
  const reticle = markGroup(ribbon(ellipsePts(0, 0, 0.9), 0.25, true), [0.95, 0.76, 0, 1]);
  const dots = [0, 1, 2].map(() => markGroup(discTris(0, 0, 0.5), [0.16, 0.47, 0.84, 1]));
  try {
    const canvas = document.createElement('canvas');
    canvas.id = 'ar-canvas';
    canvas.style.display = 'none';
    document.body.appendChild(canvas);
    // (an XR-compatible context from the start: Three.js then does not wait on makeXRCompatible)
    const gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true, antialias: true }) ?? canvas.getContext('webgl', { xrCompatible: true, alpha: true, antialias: true });
    renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
    // Three.js calls makeXRCompatible when the context does not say it is: as before, a failure there is logged and
    // AR carries on (it is what a browser without an XR device answers; a real ARCore device has an XR context)
    const mx = gl.makeXRCompatible?.bind(gl);
    gl.makeXRCompatible = async () => { try { await mx?.(); } catch (e) { log('makeXRCompatible failed (carrying on)', e?.name ?? e); } };
    renderer.setClearColor(0x000000, 0);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local');
    await renderer.xr.setSession(session);
    refSpace = renderer.xr.getReferenceSpace();
    hitSource = await session.requestHitTestSource({ space: await session.requestReferenceSpace('viewer') });
  } catch (e) {
    log('AR set-up failed', e);
    session.end();
    document.getElementById('ar-ov')?.remove();
    document.body.classList.remove('ar-on');
    throw e;
  }
  S.renderer = renderer;
  // the miniatures (the 3D Board's model kits): when their kit is in, the plan's units are drawn again as miniatures
  withKits(data, renderer, () => { S.dirty = true; log('miniatures in: the plan is drawn again'); }, () => !!S.session);

  // ---- UI
  for (const el of ov.querySelectorAll('.ar-top, .ar-bot')) el.addEventListener('beforexrselect', (e) => e.preventDefault());
  const $ = (id) => ov.querySelector(`#${id}`);
  const btn = (id, label, on) => `<button id="${id}" class="${on ? 'on' : ''}">${label}</button>`;
  const drawUi = () => {
    const reg = !!S.reg;
    $('ar-layers').innerHTML = reg ? [['zones', 'Zones'], ['objectives', 'Objectives']].map(([k, l]) => btn(`ar-l-${k}`, l, S.layers[k])).join('')
      + btn('ar-terrain', `Terrain: ${TERRAIN.find(t => t[0] === S.terrain)[1]}`, S.terrain !== 'off')
      + [['plan', 'Plan units'], ['names', 'Names']].map(([k, l]) => btn(`ar-l-${k}`, l, S.layers[k])).join('') + btn('ar-fit', S.fit ? 'Fit to corners' : 'True size', S.fit) : '';
    $('ar-tools').innerHTML = reg ? [['where', '⌖ Where'], ['measure', '📐 Measure'], ['rings', '◎ Rings']].map(([k, l]) => btn(`ar-t-${k}`, l, S.tool === k)).join('') : '';
    $('ar-tool-opts').innerHTML = reg && S.tool === 'measure' ? `<span>Bases</span>${BASES.map(v => btn(`ar-mm-${v}`, v ? `${v}` : 'Point', S.meas.mm === v)).join('')}` : '';
    $('ar-step').textContent = S.data.steps[S.step]?.name ?? '–';
    $('ar-step-prev').disabled = S.step <= 0; $('ar-step-next').disabled = S.step >= S.data.steps.length - 1;
  };
  ov.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const id = b.id;
    if (id === 'ar-end') return session.end();
    if (id === 'ar-redo') { S.corners = []; S.reg = null; S.meas = { a: null, b: null, mm: S.meas.mm }; S.ring = null; log('corners: start again'); }
    else if (id === 'ar-fit') { S.fit = !S.fit; log(`board ${S.fit ? 'fitted to the corners' : 'at true size'}`); }
    else if (id === 'ar-step-prev') S.step = Math.max(0, S.step - 1);
    else if (id === 'ar-step-next') S.step = Math.min(S.data.steps.length - 1, S.step + 1);
    else if (id === 'ar-terrain') {
      // Outline → 3D ruins → On the table → Off: no ruins on your table: 3D ruins; real ruins there: they hide the
      // planned models behind them
      const i = TERRAIN.findIndex(t => t[0] === S.terrain);
      S.terrain = TERRAIN[(i + 1) % TERRAIN.length][0];
      try { localStorage.setItem(TERRAIN_KEY, S.terrain); } catch { /* private mode */ }
      log(`terrain: ${S.terrain}`);
    }
    else if (id.startsWith('ar-l-')) { const k = id.slice(5); S.layers[k] = !S.layers[k]; }
    else if (id.startsWith('ar-t-')) { S.tool = id.slice(5); S.meas = { a: null, b: null, mm: S.meas.mm }; S.ring = null; }
    else if (id.startsWith('ar-mm-')) S.meas.mm = Number(id.slice(6));
    S.dirty = true;
    drawUi();
  });

  // ---- taps on the table
  session.addEventListener('select', async () => {
    const h = S.hit;
    if (!h) return;
    if (!S.reg) {
      const c = { pos: h.pos.slice(), anchor: null };
      try { if (h.result?.createAnchor) c.anchor = await h.result.createAnchor(); } catch (e) { log('anchor failed', e?.message ?? e); }
      S.corners.push(c);
      log(`corner ${S.corners.length}: ${c.pos.map(v => v.toFixed(3)).join(',')}${c.anchor ? ' (anchored)' : ''}`);
      if (S.corners.length === 3) { pin(); drawUi(); }
      S.dirty = true;
      return;
    }
    const [x, y] = S.reg.toBoard(h.pos);
    if (S.tool === 'measure') {
      if (!S.meas.a || S.meas.b) S.meas = { a: [x, y], b: null, mm: S.meas.mm };
      else { S.meas.b = [x, y]; log(`measure ${measured().toFixed(2)}" base to base (${S.meas.mm} mm)`); }
    } else if (S.tool === 'rings') { S.ring = [x, y]; log(`rings at ${x.toFixed(1)}, ${y.toFixed(1)}`); }
    S.dirty = true;
  });

  const pin = () => {
    const [a, b, c] = S.corners.map(k => k.pos);
    S.reg = registerBoard(a, b, c, { w: data.w, h: data.h, fit: S.fit });
    // board inches (x, height, y) -> world metres: x along the 44" edge, height up (true size), y down the 60" edge
    const r = S.reg, kx = M_PER_IN * r.sx, ky = M_PER_IN * r.sy, o = r.model.slice(12, 15);
    root.matrix.fromArray([r.ex[0] * kx, r.ex[1] * kx, r.ex[2] * kx, 0, 0, M_PER_IN, 0, 0, r.ey[0] * ky, r.ey[1] * ky, r.ey[2] * ky, 0, o[0], o[1], o[2], 1]);
    root.matrixWorldNeedsUpdate = true; root.visible = true;
    log(`board pinned: corners ${S.reg.edgeIn.toFixed(1)}" x ${S.reg.sideIn.toFixed(1)}" (table ${data.w} x ${data.h}), corner 2 off square ${S.reg.squareDeg.toFixed(1)}°`);
  };
  const measured = () => {
    const { a, b, mm } = S.meas;
    if (!a || !b) return null;
    return Math.max(0, Math.hypot(b[0] - a[0], b[1] - a[1]) - 2 * (mm * MM / 2));
  };

  // ---- what is on the table (board inches)
  const build = () => {
    const W = data.w, H = data.h;
    for (const k of ['zones', 'objectives', 'table', 'tool']) emptyGroup(groups[k]);
    groups.table.add(flat(ribbon([[0, 0], [W, 0], [W, H], [0, H]], 0.3, true), [1, 1, 1, 0.9], 0.03, 2));
    for (const z of data.zones) { groups.zones.add(flat(triangulate(z.poly), hex(z.color, 0.22), 0.01)); groups.zones.add(flat(ribbon(z.poly, 0.2, true), hex(z.color, 0.9), 0.02)); }
    for (const o of data.objectives) { groups.objectives.add(flat(discTris(o.x, o.y, 20 * MM), [0.1, 0.1, 0.1, 0.95], 0.03)); groups.objectives.add(flat(ribbon(ellipsePts(o.x, o.y, data.objRange), 0.15, true), [0.95, 0.76, 0, 0.95], 0.03)); }
    const spec = sceneSpec(data, S.step);
    // terrain: rebuilt only when the mode changes (the 3D ruins' textures are drawn once)
    if (S.builtTerrain !== S.terrain) {
      emptyGroup(groups.terrain);
      if (S.terrain === 'outline' || S.terrain === 'table') {
        for (const p of data.pieces) groups.terrain.add(p.cls === 'feature' ? flat(triangulate(p.poly), [0.37, 0.35, 0.29, 0.35], 0.015) : flat(ribbon(p.poly, 0.15, true), [0.95, 0.95, 0.9, 0.8], 0.025));
      }
      if (S.terrain === 'table') buildTerrain(groups.terrain, spec, { occluder: true });
      if (S.terrain === '3d') buildTerrain(groups.terrain, spec);
      S.builtTerrain = S.terrain;
      log(`terrain built: ${S.terrain}, ${groups.terrain.children.length} pieces`);
    }
    // the plan's units for this step: the 3D Board's models (names kept the same size on screen as on the Board)
    emptyGroup(groups.plan, { shared: true });
    buildUnits(groups.plan, spec, S.layers.names, { labelK: 1 / M_PER_IN });
    const tool = [];
    if (S.tool === 'measure' && S.meas.a) {
      const r = (S.meas.mm || 0) * MM / 2, pts = [S.meas.a, S.meas.b].filter(Boolean);
      for (const p of pts) tool.push(flat(r ? ribbon(ellipsePts(p[0], p[1], r), 0.1, true) : discTris(p[0], p[1], 0.25), [0.95, 0.76, 0, 1], 0.2, 3));
      if (S.meas.b) {
        const [a, b] = pts, d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / d, uy = (b[1] - a[1]) / d;
        tool.push(flat(ribbon([[a[0] + ux * r, a[1] + uy * r], [b[0] - ux * r, b[1] - uy * r]], 0.12), [1, 1, 1, 1], 0.2, 3));
      }
    }
    if (S.tool === 'rings' && S.ring) {
      RINGS.forEach((R, i) => tool.push(flat(ribbon(ellipsePts(S.ring[0], S.ring[1], R, R, 0, 72), 0.18, true), i % 2 ? [1, 1, 1, 0.9] : [0.95, 0.76, 0, 0.95], 0.2, 3)));
      tool.push(flat(discTris(S.ring[0], S.ring[1], 0.3), [0.95, 0.76, 0, 1], 0.2, 3));
    }
    for (const m of tool) groups.tool.add(m);
    S.meshes = Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, [...g.children]]));
    S.meshes.plan = groups.plan.children.filter(o => !o.isSprite);   // one per model
    S.meshes.occluders = groups.terrain.children.filter(o => o.userData.occluder);
    S.summary = specSummary(spec);
    S.dirty = false;
  };

  // ---- text
  const status = () => {
    const big = $('ar-big'), msg = $('ar-msg'), q = $('ar-q');
    $('ar-diag').innerHTML = !S.reg && S.data.diagram ? S.data.diagram(Math.min(S.corners.length, 2)) : '';
    if (!S.reg) {
      const n = S.corners.length;
      big.textContent = S.hit ? `Tap corner ${n + 1} of 3` : 'Find the table…';
      msg.textContent = !S.hit ? 'Move the tablet slowly over the table until the yellow ring sits on it.'
        : ['Corner 1 on the little map (match it by the zones and terrain).', 'Corner 2: along the 44" edge from corner 1.', 'Corner 3: down the 60" edge from corner 2.'][n];
      q.textContent = '';
      return;
    }
    const r = S.reg, off = Math.max(Math.abs(r.edgeIn / data.w - 1), Math.abs(r.sideIn / data.h - 1)) * 100;
    q.textContent = `Corners ${r.edgeIn.toFixed(1)}" × ${r.sideIn.toFixed(1)}" (table ${data.w}" × ${data.h}")${off > 2 ? ' — more than 2% out: tap the corners again?' : ''}${r.squareDeg > 3 ? ` · corner 2 is ${r.squareDeg.toFixed(0)}° off square` : ''} · ${S.fit ? 'board fitted to your corners' : 'board at true size'} · AR is about ±1"`;
    const at = S.hit ? S.reg.toBoard(S.hit.pos) : null;
    if (S.tool === 'measure') {
      const d = measured();
      big.textContent = d != null ? `${d.toFixed(1)}"` : S.meas.a && at ? `${Math.max(0, Math.hypot(at[0] - S.meas.a[0], at[1] - S.meas.a[1]) - (S.meas.mm || 0) * MM).toFixed(1)}"…` : 'Measure';
      msg.textContent = d != null ? `Base to base (${S.meas.mm ? `${S.meas.mm} mm bases` : 'points'}), about ±1". Tap again to start a new one.` : S.meas.a ? 'Tap the second base.' : 'Tap the first base (the middle of it).';
    } else if (S.tool === 'rings') {
      big.textContent = S.ring ? 'Rings 3" 6" 9" 12" 18" 24"' : 'Rings';
      msg.textContent = S.ring ? 'Yellow: 3", 9", 18"; white: 6", 12", 24". Tap to move them.' : 'Tap a spot (e.g. the edge of a base) for range rings around it.';
    } else {
      big.textContent = at ? `${at[0].toFixed(1)}" · ${at[1].toFixed(1)}"` : '–';
      msg.textContent = at ? 'Where the ring is: inches from the left (corner 1–4) edge and from the top (corner 1–2) edge, as on the Board map.' : 'Point at the table.';
    }
  };

  // ---- frames (Three.js calls this with the XR frame)
  let stepShown = -1, lastUi = 0;
  const camPos = new Vector3();
  renderer.setAnimationLoop((t, xf) => {
    if (!S.session || !xf) return;
    const hits = hitSource ? xf.getHitTestResults(hitSource) : [];
    if (hits.length) { const p = hits[0].getPose(refSpace).transform.position; S.hit = { pos: [p.x, p.y, p.z], result: hits[0] }; } else S.hit = null;
    // anchored corners follow ARCore's corrections; re-pin when they move
    let moved = false;
    for (const c of S.corners) {
      if (!c.anchor) continue;
      const p = xf.getPose(c.anchor.anchorSpace, refSpace)?.transform.position;
      if (p && Math.hypot(p.x - c.pos[0], p.y - c.pos[1], p.z - c.pos[2]) > 0.0005) { c.pos = [p.x, p.y, p.z]; moved = true; }
    }
    if (S.reg && (moved || S.reg.fitFlag !== S.fit)) { pin(); S.reg.fitFlag = S.fit; }
    if (!S.reg) root.visible = false;
    if (S.dirty || stepShown !== S.step) { build(); stepShown = S.step; }
    for (const k of ['zones', 'objectives', 'plan']) groups[k].visible = !!S.layers[k];
    groups.terrain.visible = S.terrain !== 'off';
    // marks
    S.corners.forEach((c, i) => { const g = dots[i]; if (!g) return; g.visible = !S.reg; g.position.set(c.pos[0], c.pos[1] + 0.002, c.pos[2]); });
    for (let i = S.corners.length; i < dots.length; i++) dots[i].visible = false;
    reticle.visible = !!S.hit;
    if (S.hit) reticle.position.set(S.hit.pos[0], S.hit.pos[1] + 0.002, S.hit.pos[2]);
    // characters' and sergeants' own names when the tablet is near them
    camPos.setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
    S.near = nearLabels(groups.plan, camPos, NEAR_LABEL * M_PER_IN);
    renderer.render(scene, camera);
    S.frames++;
    if (t - lastUi > 100) { status(); lastUi = t; }
  });
  session.addEventListener('end', () => {
    S.session = null;
    renderer.setAnimationLoop(null);
    for (const g of Object.values(groups)) emptyGroup(g, { shared: g === groups.plan });
    for (const g of [reticle, ...dots]) emptyGroup(g);
    disposeShared();
    renderer.dispose();
    document.body.classList.remove('ar-on');
    ov.remove();
    document.getElementById('ar-canvas')?.remove();
    log('session ended');
  });
  drawUi();
  status();
  window.__ar = S; // for tests
  return S;
}

function ensureOverlay() {
  let ov = document.getElementById('ar-ov');
  if (!ov) {
    if (!document.getElementById('ar-css')) { const st = document.createElement('style'); st.id = 'ar-css'; st.textContent = OV_CSS; document.head.appendChild(st); }
    ov = document.createElement('div');
    ov.id = 'ar-ov';
    ov.innerHTML = overlayHtml();
    document.body.appendChild(ov);
  }
  return ov;
}
