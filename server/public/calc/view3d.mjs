// 3D Board (Board → 🧊 3D): the layout and a plan step drawn in 3D with Three.js, full screen, to turn around and
// zoom into. A view only: measuring, line of sight and the plan stay on the 2D board (the numbers come from there).
// What is drawn and how tall comes from scene3d.mjs; this file only builds the Three.js scene and the controls.
//
// Three.js (MIT, threejs.org) is vendored as one small bundle of the parts used here: /js/vendor/three-calc.mjs
// (built by server/tools/build-three-calc.mjs), so the view works offline like the rest of the app.
//
// Scene units are board inches: x across the 44" edge, z down the 60" edge (the 2D board's y), y up.

import { WebGLRenderer, Scene, PerspectiveCamera, Color, Fog, HemisphereLight, DirectionalLight, Mesh, Group, MeshStandardMaterial, MeshBasicMaterial, Shape, ExtrudeGeometry, ShapeGeometry, CylinderGeometry, SphereGeometry, BoxGeometry, RingGeometry, PlaneGeometry, CanvasTexture, RepeatWrapping, SRGBColorSpace, DoubleSide, Sprite, SpriteMaterial, Vector3, BufferGeometry, LineBasicMaterial, LineLoop, PCFSoftShadowMap, OrbitControls } from '/js/vendor/three-calc.mjs';
import { sceneSpec, specSummary, BASE_H, PLATE_H, CHAR_GOLD } from './scene3d.mjs';

const log = (...a) => console.log('[3d]', ...a);
const COL = { table: '#2b2621', mat: '#7d8a63', matEdge: '#3d3a33', plate: { dense: '#5a5448', light: '#6e6a58', exposed: '#77715f' }, wall: { dense: '#8f8a7e', light: '#a7a092' }, rubble: '#6d675b', obj: '#d9a521', base: '#26292d', gold: CHAR_GOLD };

// ---- textures, drawn once on a canvas (no image files to fetch)
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; t.anisotropy = 4;
  return t;
}
/** The board mat: a little mottled, so the eye reads distance and slope. */
function matTexture() {
  const t = canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = COL.mat; g.fillRect(0, 0, w, h);
    let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${r() < 0.5 ? '40,48,30' : '170,180,140'},${0.05 + r() * 0.08})`; const x = r() * w, y = r() * h, q = 2 + r() * 10; g.fillRect(x, y, q, q); }
  });
  t.wrapS = t.wrapT = RepeatWrapping; t.repeat.set(4, 5.5);
  return t;
}
/**
 * A ruin wall's face: stone courses with window openings and a broken top. Transparent where there is no wall
 * (the windows and above the break), drawn with alphaTest so you can see through the windows.
 * One tile is 4" of wall along and the wall's full height up.
 */
function wallTexture(hIn, color) {
  const W = 256, H = Math.round(64 * hIn);
  return canvasTex(W, H, (g) => {
    const px = W / 4;                      // pixels per inch
    g.fillStyle = color; g.fillRect(0, 0, W, H);
    // stone courses
    g.strokeStyle = 'rgba(0,0,0,0.22)'; g.lineWidth = 1.5;
    for (let y = H; y > 0; y -= px * 0.45) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    for (let row = 0, y = H; y > 0; row++, y -= px * 0.45) for (let x = (row % 2) * px * 0.4; x < W; x += px * 0.8) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - px * 0.45); g.stroke(); }
    // grime at the foot
    const gr = g.createLinearGradient(0, H, 0, H - px * 1.2); gr.addColorStop(0, 'rgba(40,34,26,0.45)'); gr.addColorStop(1, 'rgba(40,34,26,0)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = '#000';                  // erase fully (the fill alpha is what is taken away)
    // windows: one per 2" of wall on each storey of 2.5" (the ground floor's are doorways on tall walls)
    const storey = px * 2.5;
    for (let s = 0; s * storey + storey * 0.9 < H + 1; s++) {
      const yb = H - s * storey - (s === 0 && hIn >= 4 ? 0 : px * 0.7), wh = s === 0 && hIn >= 4 ? px * 1.5 : px * 1.0;
      if (yb - wh < px * 0.6) continue;
      for (let k = 0; k < 2; k++) {
        const xc = px * (1 + 2 * k), ww = px * 0.7;
        g.beginPath(); g.moveTo(xc - ww / 2, yb); g.lineTo(xc - ww / 2, yb - wh + ww / 2); g.arc(xc, yb - wh + ww / 2, ww / 2, Math.PI, 0); g.lineTo(xc + ww / 2, yb); g.closePath(); g.fill();
      }
    }
    // the broken top: a jagged line in the top fifth of the wall
    let s2 = Math.round(hIn * 1000) + 3; const r = () => ((s2 = (s2 * 16807) % 2147483647) / 2147483647);
    g.beginPath(); g.moveTo(0, 0);
    const band = Math.min(H * 0.22, px * 1.1);
    for (let x = 0; x <= W; x += W / 10) g.lineTo(x, (x === 0 || x >= W) ? band * 0.15 : r() * band);
    g.lineTo(W, 0); g.closePath(); g.fill();
    g.globalCompositeOperation = 'source-over';
  });
}

// ---- geometry helpers
/** A Three.js Shape from a board polygon (board x, y → shape x, y). */
function shapeOf(poly) {
  const s = new Shape();
  poly.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  return s;
}
/** Extrude a board polygon up from height z0 by dz: the prism stands on the board (x, y → scene x, z). */
function prism(poly, z0, dz) {
  const g = new ExtrudeGeometry(shapeOf(poly), { depth: dz, bevelEnabled: false });
  g.rotateX(Math.PI / 2);               // shape y → scene z, extrusion depth → down
  g.translate(0, z0 + dz, 0);           // so it spans z0..z0+dz
  return g;
}
function flat(poly, y) {
  const g = new ShapeGeometry(shapeOf(poly));
  g.rotateX(Math.PI / 2); g.translate(0, y, 0);
  return g;
}
function outline(poly, y, color, opacity = 1) {
  const g = new BufferGeometry().setFromPoints(poly.map(([x, z]) => new Vector3(x, y, z)));
  return new LineLoop(g, new LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
}
const shade = (hex, k) => {
  const c = new Color(hex); c.multiplyScalar(k); return c;
};

// ---- the scene
function buildStatic(scene, spec) {
  const { w, h } = spec.board;
  // table and mat
  const table = new Mesh(new BoxGeometry(w + 16, 1, h + 16), new MeshStandardMaterial({ color: COL.table, roughness: 0.9 }));
  table.position.set(w / 2, -0.55, h / 2); table.receiveShadow = true; scene.add(table);
  const mat = new Mesh(new PlaneGeometry(w, h), new MeshStandardMaterial({ map: matTexture(), roughness: 0.95 }));
  mat.rotation.x = -Math.PI / 2; mat.position.set(w / 2, 0, h / 2); mat.receiveShadow = true; scene.add(mat);
  scene.add(outline([[0, 0], [w, 0], [w, h], [0, h]], 0.02, COL.matEdge));
  // deployment zones: a wash of the side's colour and its edge
  for (const z of spec.zones) {
    const m = new Mesh(flat(z.poly, 0.015), new MeshBasicMaterial({ color: z.color, transparent: true, opacity: 0.2, depthWrite: false, side: DoubleSide }));
    scene.add(m); scene.add(outline(z.poly, 0.03, z.color, 0.9));
  }
  // objectives: a 40mm marker and its control range
  for (const o of spec.objectives) {
    const mk = new Mesh(new CylinderGeometry(o.r, o.r, 0.12, 32), new MeshStandardMaterial({ color: COL.obj, metalness: 0.4, roughness: 0.4 }));
    mk.position.set(o.x, 0.06, o.y); mk.castShadow = true; scene.add(mk);
    const ring = new Mesh(new RingGeometry(o.range - 0.06, o.range + 0.06, 64), new MeshBasicMaterial({ color: COL.obj, transparent: true, opacity: 0.75, side: DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(o.x, 0.025, o.y); scene.add(ring);
  }
  // terrain: area plates, ruin walls, rubble
  for (const p of spec.terrain.plates) {
    const m = new Mesh(prism(p.poly, 0, PLATE_H), new MeshStandardMaterial({ color: COL.plate[p.cat] ?? COL.plate.light, roughness: 1 }));
    m.receiveShadow = true; m.castShadow = true; scene.add(m);
    scene.add(outline(p.poly, PLATE_H + 0.01, '#2e2a22', 0.7));
  }
  const sideMats = new Map();
  const sideMat = (hh, cat) => {
    const k = `${hh}|${cat}`;
    if (!sideMats.has(k)) {
      const t = wallTexture(hh, COL.wall[cat] ?? COL.wall.light);
      t.wrapS = t.wrapT = RepeatWrapping;
      // ExtrudeGeometry's wall UVs are (along, 1 - depth): one tile = 4" along, the full height up
      t.repeat.set(1 / 4, 1 / hh); t.offset.set(0, (hh - 1) / hh);
      sideMats.set(k, new MeshStandardMaterial({ map: t, alphaTest: 0.5, side: DoubleSide, roughness: 0.95 }));
    }
    return sideMats.get(k);
  };
  for (const wl of spec.terrain.walls) {
    const base = PLATE_H;
    const g = prism(wl.poly, base, wl.h);
    // the caps are left out (the top is broken, drawn by the texture): a floor of the ruin a little below the break
    const m = new Mesh(g, [new MeshBasicMaterial({ visible: false }), sideMat(wl.h, wl.cat)]);
    m.castShadow = true; m.receiveShadow = true; m.userData.terrain = wl.id; scene.add(m);
    const top = new Mesh(flat(wl.poly, base + wl.h * 0.78), new MeshStandardMaterial({ color: shade(COL.wall[wl.cat] ?? COL.wall.light, 0.7), side: DoubleSide }));
    top.castShadow = true; scene.add(top);
  }
  const rubMat = new MeshStandardMaterial({ color: COL.rubble, roughness: 1 });
  for (const r of spec.terrain.rubble) {
    const m = new Mesh(new BoxGeometry(r.w, r.h, r.d), rubMat);
    m.position.set(r.x, PLATE_H + r.h / 2, r.y); m.rotation.y = r.rot * Math.PI / 180; m.castShadow = true; m.receiveShadow = true;
    scene.add(m);
  }
}

// shared unit geometry (unit sizes, scaled per model)
let G = null;
function geoms() {
  return G ??= {
    disc: new CylinderGeometry(1, 1, 1, 28), box: new BoxGeometry(1, 1, 1), ball: new SphereGeometry(1, 16, 12), body: new CylinderGeometry(0.75, 1, 1, 14),
  };
}
const matCache = new Map();
function mat(color, opts = {}) {
  const k = `${color}|${JSON.stringify(opts)}`;
  if (!matCache.has(k)) matCache.set(k, new MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15, ...opts }));
  return matCache.get(k);
}
function part(geo, material, sx, sy, sz, x, y, z) {
  const m = new Mesh(geo, material);
  m.scale.set(sx, sy, sz); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
  return m;
}
/**
 * One model: its base (real size and shape) with a rim in its unit's accent, and a stand-in body (scene3d.bodyOf)
 * in the army's colour with a head in the accent. A character: a gold rim, a banner pole with a pennant in the
 * accent (its body is already a little taller: scene3d).
 */
function modelMesh(m, color, accent) {
  const g = geoms(), grp = new Group();
  const { fp, body } = m, dark = shade(color, 0.55).getStyle(), main = color, ch = m.character;
  const hx = fp.shape === 'round' ? fp.r : fp.shape === 'oval' ? fp.rx : fp.hw, hy = fp.shape === 'round' ? fp.r : fp.shape === 'oval' ? fp.ry : fp.hh;
  const B = BASE_H, H = body.h, r = Math.min(hx, hy);
  const rim = ch ? COL.gold : accent, rw = ch ? 0.13 : 0.08;        // rim width, inches
  if (fp.shape === 'rect') {
    // a hull: a band of the accent round its foot
    grp.add(part(g.box, mat(rim), hx * 2, B * 0.6, hy * 2, 0, B * 0.3, 0));
    grp.add(part(g.box, mat(COL.base), hx * 2 - rw * 2, B * 0.62, hy * 2 - rw * 2, 0, B * 0.31, 0));
  } else {
    // the rim: the base in the accent, its top in base colour a little inside the edge
    grp.add(part(g.disc, mat(rim), hx, B, hy, 0, B / 2, 0));
    grp.add(part(g.disc, mat(COL.base), Math.max(0.05, hx - rw), B * 1.04, Math.max(0.05, hy - rw), 0, B * 0.52, 0));
  }
  let headTop = B + H;
  switch (body.kind) {
    case 'hull': {
      grp.add(part(g.box, mat(main), hx * 1.9, H * 0.62, hy * 1.85, 0, B + H * 0.31, 0));
      grp.add(part(g.box, mat(dark), hx * 1.95, H * 0.22, hy * 2.0, 0, B + H * 0.11, 0));         // tracks / skirts
      grp.add(part(g.box, mat(main), r * 1.0, H * 0.32, r * 0.9, -hx * 0.1, B + H * 0.78, 0));   // turret
      grp.add(part(g.box, mat(accent), r * 0.6, 0.06, r * 0.55, -hx * 0.1, B + H * 0.94 + 0.03, 0)); // hatch, in the accent
      grp.add(part(g.box, mat(dark), hx * 1.0, 0.18, 0.18, hx * 0.55, B + H * 0.8, 0));          // gun, facing +x
      break;
    }
    case 'walker': case 'monster': {
      const legH = H * (body.kind === 'walker' ? 0.45 : 0.35), hr = r * 0.24;
      for (const s of [-1, 1]) grp.add(part(g.body, mat(dark), r * 0.22, legH, r * 0.22, 0, B + legH / 2, s * r * 0.35));
      grp.add(part(g.body, mat(main), r * 0.6, H * 0.45, r * 0.55, 0, B + legH + H * 0.22, 0));
      grp.add(part(g.ball, mat(accent), hr, hr, hr, r * 0.15, B + legH + H * 0.45 + hr * 0.6, 0));
      headTop = B + legH + H * 0.45 + hr * 1.6;
      break;
    }
    case 'rider': {
      const hr = hy * 0.2;
      grp.add(part(g.box, mat(dark), hx * 1.5, H * 0.35, hy * 0.75, 0, B + H * 0.3, 0));
      grp.add(part(g.body, mat(main), hy * 0.32, H * 0.45, hy * 0.32, -hx * 0.1, B + H * 0.7, 0));
      grp.add(part(g.ball, mat(accent), hr, hr, hr, -hx * 0.1, B + H * 0.92 + hr * 0.5, 0));
      headTop = B + H * 0.92 + hr * 1.5;
      break;
    }
    default: {
      const bodyH = H * 0.72, head = Math.max(0.16, r * 0.3);
      grp.add(part(g.body, mat(main), r * 0.5, bodyH, r * 0.45, 0, B + bodyH / 2, 0));
      grp.add(part(g.ball, mat(accent), head, head, head, 0, B + bodyH + head * 0.85, 0));
      headTop = B + bodyH + head * 1.85;
    }
  }
  if (ch && body.kind !== 'hull') {
    // a banner: a gold pole behind the model, a pennant in the unit's accent
    const poleH = Math.max(H * 0.75, 1.0), px = -r * 0.55, top = headTop + poleH * 0.35;
    grp.add(part(g.disc, mat(COL.gold), 0.045, top - B, 0.045, px, B + (top - B) / 2, 0));
    grp.add(part(g.box, mat(accent), 0.04, Math.max(0.35, H * 0.22), Math.max(0.45, r * 0.7), px, top - Math.max(0.35, H * 0.22) / 2, Math.max(0.45, r * 0.7) / 2));
    headTop = top;
  }
  grp.position.set(m.x, 0, m.y);
  grp.rotation.y = -(m.rot ?? 0) * Math.PI / 180;      // the 2D board turns clockwise with y down
  grp.userData.top = headTop;
  return grp;
}
/** A name over the board: dark pill, border in the army's colour, a dot in the unit's accent. small: a character's. */
function labelSprite(text, color, accent, small = false) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), fs = small ? 34 : 40, dot = fs * 0.62;
  g.font = `700 ${fs}px system-ui, sans-serif`;
  const tw = Math.ceil(g.measureText(text).width), w = tw + 36 + (dot + 12), h = fs + 24;
  c.width = w; c.height = h;
  g.font = `700 ${fs}px system-ui, sans-serif`;
  g.fillStyle = 'rgba(20,22,26,0.85)'; g.strokeStyle = small ? COL.gold : color; g.lineWidth = 5;
  g.beginPath(); g.roundRect(3, 3, w - 6, h - 6, 14); g.fill(); g.stroke();
  g.fillStyle = accent; g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 2;
  g.beginPath(); g.arc(18 + dot / 2, h / 2, dot / 2, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = small ? '#f6e3b0' : '#fff'; g.textBaseline = 'middle'; g.fillText(text, 18 + dot + 12, h / 2 + 2);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
  // the same size on screen however near the camera is (sizeAttenuation off: scale is a share of the view height)
  const s = new Sprite(new SpriteMaterial({ map: t, depthTest: false, transparent: true, sizeAttenuation: false }));
  const k = (small ? 0.018 : 0.021) / h; s.scale.set(w * k, h * k, 1); s.renderOrder = small ? 9 : 10;
  s.center.set(0.5, 0);   // anchored by its bottom edge: it sits on top of what it names, not over the model behind
  return s;
}
const CHAR_LABEL_NEAR = 26;   // a character's own name shows when the camera is closer than this (inches)
function buildUnits(group, spec, labels) {
  let models = 0;
  for (const u of spec.units) {
    for (const m of u.models) {
      const mesh = modelMesh(m, u.color, u.accent);
      group.add(mesh); models++;
      // in a unit of more than one model, a character has its own name (shown close up, so the board stays readable)
      if (labels && m.character && u.models.length > 1 && m.label) {
        const s = labelSprite(m.label, u.color, u.accent, true);
        s.position.set(m.x, mesh.userData.top + 0.1, m.y); s.userData.charLabel = m.label; s.visible = false; group.add(s);
      }
    }
    // (an attached unit's name can be long: cut, the full name is on the 2D board)
    if (labels) { const s = labelSprite(u.name.length > 26 ? `${u.name.slice(0, 25).trim()}…` : u.name, u.color, u.accent); s.position.set(u.cx, u.top + 0.6, u.cy); s.userData.label = u.name; group.add(s); }
  }
  return models;
}
/** Characters' names: on when the camera is near them. */
function charLabelsNear(group, camera) {
  let n = 0;
  for (const o of group.children) if (o.userData.charLabel) { o.visible = o.position.distanceTo(camera.position) < CHAR_LABEL_NEAR; if (o.visible) n++; }
  return n;
}
function clearGroup(group) {
  for (const o of [...group.children]) {
    group.remove(o);
    o.traverse?.((n) => { if (n.isSprite) { n.material.map?.dispose(); n.material.dispose(); } });
  }
}

// ---- the overlay
let open = null;

/** Open the 3D view on `d` (boardview.arData()). */
export function start3d(d) {
  if (open) close3d();
  const t0 = performance.now();
  let spec = sceneSpec(d);
  log(`open: layout ${d.layout}, ${specSummary(spec)}`);
  const host = document.createElement('div');
  host.id = 'v3d'; host.className = 'v3d';
  host.innerHTML = `<canvas id="v3d-canvas"></canvas>
    <div class="v3d-bar">
      <button class="chip" id="v3d-close" title="Back to the board">✕ Close</button>
      <span class="v3d-steps"><button class="chip" id="v3d-prev" aria-label="Previous step">‹</button><b id="v3d-step"></b><button class="chip" id="v3d-next" aria-label="Next step">›</button></span>
      <span class="grow"></span>
      <button class="chip on" id="v3d-labels" aria-pressed="true">Names</button>
      <button class="chip" id="v3d-top" title="Look straight down">⬇ Top</button>
      <button class="chip" id="v3d-reset" title="Back to the first view">⟲ View</button>
    </div>
    <div class="v3d-note">Drag to turn · pinch or scroll to zoom · two fingers or right-drag to pan. Each unit has its own rim and head colour (the dot on its name); a gold rim and a banner mark a character. A view only: measure on the 2D board.</div>`;
  document.body.appendChild(host);
  document.body.classList.add('v3d-on');
  const canvas = host.querySelector('#v3d-canvas');

  const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFSoftShadowMap;
  const scene = new Scene();
  scene.background = new Color('#1d2126');
  scene.fog = new Fog('#1d2126', 120, 220);
  const { w, h } = spec.board;
  scene.add(new HemisphereLight('#dfe8ff', '#3a3226', 1.1));
  const sun = new DirectionalLight('#fff4e0', 2.2);
  sun.position.set(w / 2 - 25, 55, h / 2 - 20); sun.target.position.set(w / 2, 0, h / 2);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 160 });
  sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  buildStatic(scene, spec);
  const unitsGroup = new Group(); scene.add(unitsGroup);

  const camera = new PerspectiveCamera(42, 1, 0.5, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.12;
  controls.maxPolarAngle = Math.PI / 2 - 0.06; controls.minDistance = 4; controls.maxDistance = 160;
  // the first view: from my end of the table, far enough back for the whole board to fit (further on a tall phone screen)
  const home = () => { const k = Math.max(1, 0.95 / camera.aspect); camera.position.set(w / 2, 48 * k, h / 2 + 2 + 58 * k); controls.target.set(w / 2, 0, h / 2 + 2); controls.update(); };

  const state = { labels: true, step: spec.step, frames: 0, models: 0, charLabels: 0 };
  const drawUnits = () => {
    clearGroup(unitsGroup);
    state.models = buildUnits(unitsGroup, spec, state.labels);
    host.querySelector('#v3d-step').textContent = spec.steps[spec.step] ?? 'No plan';
    host.querySelector('#v3d-prev').disabled = spec.step <= 0;
    host.querySelector('#v3d-next').disabled = spec.step >= spec.steps.length - 1;
  };
  drawUnits();

  const resize = () => {
    const cw = host.clientWidth, ch = host.clientHeight;
    renderer.setSize(cw, ch, false); camera.aspect = cw / Math.max(1, ch); camera.updateProjectionMatrix();
  };
  resize();
  const ro = new ResizeObserver(resize); ro.observe(host);
  home();
  renderer.setAnimationLoop(() => { controls.update(); state.charLabels = charLabelsNear(unitsGroup, camera); renderer.render(scene, camera); state.frames++; });

  const goStep = (k) => {
    const n = Math.max(0, Math.min(spec.steps.length - 1, spec.step + k));
    if (n === spec.step) return;
    spec = sceneSpec(d, n); state.step = n; drawUnits();
    log(`step: ${specSummary(spec)}`);
  };
  const onKey = (e) => { if (e.key === 'Escape') close3d(); else if (e.key === 'ArrowLeft') goStep(-1); else if (e.key === 'ArrowRight') goStep(1); };
  document.addEventListener('keydown', onKey);
  host.querySelector('#v3d-close').onclick = () => close3d();
  host.querySelector('#v3d-prev').onclick = () => goStep(-1);
  host.querySelector('#v3d-next').onclick = () => goStep(1);
  host.querySelector('#v3d-top').onclick = () => { camera.position.set(w / 2, 82, h / 2 + 0.01); controls.target.set(w / 2, 0, h / 2); controls.update(); };
  host.querySelector('#v3d-reset').onclick = home;
  host.querySelector('#v3d-labels').onclick = (e) => {
    state.labels = !state.labels; e.currentTarget.classList.toggle('on', state.labels); e.currentTarget.setAttribute('aria-pressed', String(state.labels));
    drawUnits();
  };

  open = { host, renderer, controls, ro, onKey, scene };
  // for tests and debugging: what is on screen
  globalThis.__v3d = {
    get state() { return { ...state, step: spec.step, steps: spec.steps, units: spec.units.map(u => ({ name: u.name, side: u.side, cx: u.cx, cy: u.cy, accent: u.accent, characters: u.characters, characterNames: u.models.filter(m => m.character).map(m => m.label), models: u.models.length, kinds: [...new Set(u.models.map(m => m.body.kind))] })), walls: spec.terrain.walls.length, plates: spec.terrain.plates.length, objectives: spec.objectives.length, meshes: countMeshes(scene) }; },
    camera, controls,
  };
  log(`ready in ${Math.round(performance.now() - t0)} ms: ${state.models} models, ${countMeshes(scene)} meshes`);
  return globalThis.__v3d;
}
function countMeshes(scene) { let n = 0; scene.traverse(o => { if (o.isMesh) n++; }); return n; }

export function close3d() {
  if (!open) return;
  const { host, renderer, controls, ro, onKey, scene } = open;
  renderer.setAnimationLoop(null);
  ro.disconnect(); controls.dispose(); document.removeEventListener('keydown', onKey);
  scene.traverse((o) => { if (o.isMesh || o.isSprite || o.isLine) { o.geometry?.dispose?.(); for (const m of [].concat(o.material ?? [])) { m.map?.dispose(); m.dispose(); } } });
  G = null; matCache.clear();
  renderer.dispose(); renderer.forceContextLoss();
  host.remove(); document.body.classList.remove('v3d-on');
  open = null; globalThis.__v3d = null;
  log('closed');
}
