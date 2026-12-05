// 3D Board (Board → 🧊 3D): the layout and a plan step drawn in 3D with Three.js, full screen, to turn around and
// zoom into. A view only: measuring, line of sight and the plan stay on the 2D board (the numbers come from there).
// What is drawn and how tall comes from scene3d.mjs; this file only builds the Three.js scene and the controls.
// The miniatures of the datasheets a model kit has (the Adeptus Custodes) come from models3d.mjs: they replace the
// stand-in bodies when the kit has loaded (the view redraws its units then).
//
// Three.js (MIT, threejs.org) is vendored as one small bundle of the parts used here: /js/vendor/three-calc.mjs
// (built by server/tools/build-three-calc.mjs), so the view works offline like the rest of the app.
//
// Scene units are board inches: x across the 44" edge, z down the 60" edge (the 2D board's y), y up.

import { WebGLRenderer, Scene, PerspectiveCamera, Color, Fog, Raycaster, Vector2, HemisphereLight, DirectionalLight, Mesh, Group, MeshStandardMaterial, MeshBasicMaterial, Shape, ExtrudeGeometry, ShapeGeometry, CylinderGeometry, SphereGeometry, BoxGeometry, RingGeometry, PlaneGeometry, CanvasTexture, RepeatWrapping, SRGBColorSpace, DoubleSide, Sprite, SpriteMaterial, Vector3, BufferGeometry, LineBasicMaterial, LineLoop, PCFSoftShadowMap, OrbitControls } from '/js/vendor/three-calc.mjs';
import { sceneSpec, specSummary, usesKits, usesMine, BASE_H, PLATE_H, CHAR_GOLD, SGT_SILVER } from './scene3d.mjs';
import { loadKits, kitReady, kitModel, kitEnv, kitStatus, disposeKitShared, loadMine, mineStatus } from './models3d.mjs';
import { openMine } from './mymodels.mjs';
import { communityRows } from './community.mjs';

const log = (...a) => console.log('[3d]', ...a);
const escHtml = (t) => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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
function buildStatic(scene, spec) {   // the 3D view's board: table, mat, zones, objectives, terrain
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
  buildTerrain(scene, spec);
}

/**
 * The terrain into `group`: area plates, ruin walls (windows, broken tops), rubble. occluder: instead, the walls
 * as plain solid blocks drawn into depth only (no colour): in AR, where the real ruins stand on the table, they
 * hide the planned models behind them without being drawn over the camera view.
 */
export function buildTerrain(group, spec, { occluder = false } = {}) {
  const scene = group;
  if (occluder) {
    const hide = new MeshBasicMaterial({ colorWrite: false });
    for (const wl of spec.terrain.walls) {
      const m = new Mesh(prism(wl.poly, 0, PLATE_H + wl.h), hide);
      m.renderOrder = -1; m.userData.terrain = wl.id; m.userData.occluder = true; group.add(m);
    }
    return;
  }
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
    top.castShadow = true; top.userData.terrain = wl.id; scene.add(top);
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
/** Silver on a dark accent, dark steel on a light one: a sergeant's crest and ring stand out from its head. */
const crestOf = (accent) => { const c = new Color(accent); return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) > 0.45 ? '#3a4048' : SGT_SILVER; };
/**
 * One model: its base (real size and shape) with a rim in its unit's accent, and a stand-in body (scene3d.bodyOf)
 * in the army's colour with a head in the accent. A character: a gold rim, a banner pole with a pennant in the
 * accent (its body is already a little taller: scene3d). A sergeant: a crest on its head and a ring inside its rim,
 * silver (dark steel on a light accent).
 * A model whose datasheet is in a loaded model kit stands as its miniature instead of the stand-in body: cloak in
 * the army's colour, plume in the unit's accent (a sergeant's: silver), facing the enemy (scene3d m.face).
 */
function modelMesh(m, color, accent) {
  const g = geoms(), grp = new Group();
  const { fp, body } = m, dark = shade(color, 0.55).getStyle(), main = color, ch = m.character, sg = !!m.sergeant;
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
    let inner = rw;
    if (sg) { grp.add(part(g.disc, mat(crestOf(accent)), Math.max(0.05, hx - rw), B * 1.02, Math.max(0.05, hy - rw), 0, B * 0.51, 0)); inner = rw + 0.07; }
    grp.add(part(g.disc, mat(COL.base), Math.max(0.05, hx - inner), B * 1.04, Math.max(0.05, hy - inner), 0, B * 0.52, 0));
  }
  let headTop = B + H, head = null;     // head: { x, y, r } (for a sergeant's crest)
  const mini = m.kit ? kitModel(m.kit.id, { cloak: color, plume: sg ? crestOf(accent) : accent }) : null;
  if (mini) {
    // (a model of mine with a base of its own stands in the board's base's place: the bottom of its base on the table)
    mini.scale.set(...m.kit.scale); mini.position.set(m.kit.dx ?? 0, m.kit.own ? 0 : fp.shape === 'rect' ? B * 0.6 : B, 0);
    grp.add(mini);
  } else switch (body.kind) {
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
      headTop = B + legH + H * 0.45 + hr * 1.6; head = { x: r * 0.15, y: B + legH + H * 0.45 + hr * 0.6, r: hr };
      break;
    }
    case 'rider': {
      const hr = hy * 0.2;
      grp.add(part(g.box, mat(dark), hx * 1.5, H * 0.35, hy * 0.75, 0, B + H * 0.3, 0));
      grp.add(part(g.body, mat(main), hy * 0.32, H * 0.45, hy * 0.32, -hx * 0.1, B + H * 0.7, 0));
      grp.add(part(g.ball, mat(accent), hr, hr, hr, -hx * 0.1, B + H * 0.92 + hr * 0.5, 0));
      headTop = B + H * 0.92 + hr * 1.5; head = { x: -hx * 0.1, y: B + H * 0.92 + hr * 0.5, r: hr };
      break;
    }
    default: {
      const bodyH = H * 0.72;
      grp.add(part(g.body, mat(main), r * 0.5, bodyH, r * 0.45, 0, B + bodyH / 2, 0));
      const hd = Math.max(0.16, r * 0.3);
      grp.add(part(g.ball, mat(accent), hd, hd, hd, 0, B + bodyH + hd * 0.85, 0));
      headTop = B + bodyH + hd * 1.85; head = { x: 0, y: B + bodyH + hd * 0.85, r: hd };
    }
  }
  if (sg && head && !mini) {
    // a crest from front to back over the head, like a sergeant's helmet crest
    const cr = head.r;
    grp.add(part(g.box, mat(crestOf(accent)), cr * 1.9, cr * 0.9, Math.max(0.06, cr * 0.32), head.x, head.y + cr * 0.95, 0));
    headTop = Math.max(headTop, head.y + cr * 1.45);
  }
  if (ch && body.kind !== 'hull') {
    // a banner: a gold pole behind the model, a pennant in the unit's accent (behind a miniature's back end: a jetbike
    // reaches far back on its base)
    const poleH = Math.max(H * 0.75, 1.0), px = mini ? Math.min(-r * 0.55, m.kit.back - 0.08) : -r * 0.55, top = headTop + poleH * 0.35;
    const pole = part(g.disc, mat(COL.gold), 0.045, top - B, 0.045, px, B + (top - B) / 2, 0);
    pole.userData.pole = true; grp.add(pole);
    grp.add(part(g.box, mat(accent), 0.04, Math.max(0.35, H * 0.22), Math.max(0.45, r * 0.7), px, top - Math.max(0.35, H * 0.22) / 2, Math.max(0.45, r * 0.7) / 2));
    headTop = top;
  }
  grp.position.set(m.x, 0, m.y);
  // the 2D board turns clockwise with y down; a miniature faces the enemy (its base is round, or turned end for end)
  grp.rotation.y = -((mini ? m.face : null) ?? m.rot ?? 0) * Math.PI / 180;
  grp.userData.top = headTop;
  grp.userData.kit = mini ? m.kit.id : null;
  return grp;
}
/**
 * A name over the board: dark pill, border in the army's colour, a dot in the unit's accent. kind 'char' / 'sgt':
 * a character's or a sergeant's own name (smaller, gold or silver border).
 */
function labelSprite(text, color, accent, kind = 'unit') {
  const small = kind !== 'unit';
  const c = document.createElement('canvas'), g = c.getContext('2d'), fs = small ? 34 : 40, dot = fs * 0.62;
  g.font = `700 ${fs}px system-ui, sans-serif`;
  const tw = Math.ceil(g.measureText(text).width), w = tw + 36 + (dot + 12), h = fs + 24;
  c.width = w; c.height = h;
  g.font = `700 ${fs}px system-ui, sans-serif`;
  g.fillStyle = 'rgba(20,22,26,0.85)'; g.strokeStyle = kind === 'char' ? COL.gold : kind === 'sgt' ? SGT_SILVER : color; g.lineWidth = 5;
  g.beginPath(); g.roundRect(3, 3, w - 6, h - 6, 14); g.fill(); g.stroke();
  g.fillStyle = accent; g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 2;
  g.beginPath(); g.arc(18 + dot / 2, h / 2, dot / 2, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = kind === 'char' ? '#f6e3b0' : '#fff'; g.textBaseline = 'middle'; g.fillText(text, 18 + dot + 12, h / 2 + 2);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
  // the same size on screen however near the camera is (sizeAttenuation off: scale is a share of the view height)
  const s = new Sprite(new SpriteMaterial({ map: t, depthTest: false, transparent: true, sizeAttenuation: false }));
  const k = (small ? 0.018 : 0.021) / h; s.scale.set(w * k, h * k, 1); s.renderOrder = small ? 9 : 10;
  s.center.set(0.5, 0);   // anchored by its bottom edge: it sits on top of what it names, not over the model behind
  return s;
}
const NEAR_LABEL = 26;   // a character's or sergeant's own name shows when the camera is closer than this (inches)
/** The units of `spec` into `group`; labelK scales the names (AR: the group is in metres, the names are not). */
export function buildUnits(group, spec, labels, { labelK = 1 } = {}) {
  let models = 0;
  group.userData.kitModels = 0;
  for (const u of spec.units) {
    for (const m of u.models) {
      const mesh = modelMesh(m, u.color, u.accent);
      mesh.userData.unitKey = u.key;
      if (mesh.userData.kit) group.userData.kitModels++;
      group.add(mesh); models++;
      // in a unit of more than one model, a character or a sergeant has its own name (shown close up, so the board
      // stays readable)
      const kind = m.character ? 'char' : m.sergeant ? 'sgt' : null;
      if (labels && kind && u.models.length > 1 && m.label) {
        const s = labelSprite(m.label, u.color, u.accent, kind); s.scale.multiplyScalar(labelK);
        s.position.set(m.x, mesh.userData.top + 0.1, m.y); s.userData.near = kind; s.userData.unitKey = u.key; s.visible = false; group.add(s);
      }
    }
    // (an attached unit's name can be long: cut, the full name is on the 2D board)
    if (labels) { const s = labelSprite(u.name.length > 26 ? `${u.name.slice(0, 25).trim()}…` : u.name, u.color, u.accent); s.scale.multiplyScalar(labelK); s.position.set(u.cx, u.top + 0.6, u.cy); s.userData.label = u.name; s.userData.unitKey = u.key; group.add(s); }
  }
  return models;
}
/**
 * Characters' and sergeants' own names: on when the camera is near them. camPos: the camera in world space; near:
 * the distance in world units (default NEAR_LABEL inches; AR passes metres). { char, sgt }: how many are on.
 */
const _wp = new Vector3();
export function nearLabels(group, camPos, near = NEAR_LABEL) {
  const n = { char: 0, sgt: 0 };
  for (const o of group.children) if (o.userData.near) { o.visible = o.getWorldPosition(_wp).distanceTo(camPos) < near; if (o.visible) n[o.userData.near]++; }
  return n;
}
export { NEAR_LABEL };

// ---- the selected unit: a pulsing halo round each of its bases, every other unit faded
const HALO = '#fff7c2';
const dimCache = new Map();
function dimOf(m) {
  // (by its reflections too: a kit material's are made again after a lost WebGL context, the faded copy with them)
  const k = `${m.uuid}|${m.envMap?.uuid ?? ''}`;
  if (!dimCache.has(k)) { const d = m.clone(); d.transparent = true; d.opacity = 0.22; d.depthWrite = false; dimCache.set(k, d); }
  return dimCache.get(k);
}
/** Mark `key`'s unit (null: none). Returns the halo meshes, to pulse. */
function highlight(group, haloGroup, spec, key) {
  for (const o of [...haloGroup.children]) { haloGroup.remove(o); o.geometry.dispose(); }
  const halos = [];
  for (const o of group.children) {
    const mine = key == null || o.userData.unitKey === key;
    if (o.isSprite) { o.material.opacity = mine ? 1 : 0.25; continue; }
    o.traverse((n) => {
      if (!n.isMesh) return;
      n.userData.mat0 ??= n.material;
      n.material = mine ? n.userData.mat0 : dimOf(n.userData.mat0);
      n.castShadow = mine;
    });
  }
  const u = key == null ? null : spec.units.find(x => x.key === key);
  if (u) {
    const hm = new MeshBasicMaterial({ color: HALO, transparent: true, opacity: 0.8, side: DoubleSide, depthWrite: false });
    for (const m of u.models) {
      const fp = m.fp, hx = fp.r ?? fp.rx ?? fp.hw * 1.15, hy = fp.r ?? fp.ry ?? fp.hh * 1.15;
      const ring = new Mesh(new RingGeometry(1.06, 1.06 + 0.3 / Math.max(0.3, Math.min(hx, hy)), 40), hm);
      ring.rotation.x = -Math.PI / 2; ring.scale.set(hx, hy, 1); ring.position.set(m.x, 0.03, m.y);
      haloGroup.add(ring); halos.push(ring);
    }
  }
  return halos;
}
/** Free the geometry and materials shared by the unit and terrain builders (when the 3D view or AR closes). */
export function disposeShared() {
  for (const g of Object.values(G ?? {})) g.dispose();
  for (const m of matCache.values()) m.dispose();
  for (const d of dimCache.values()) d.dispose();
  G = null; matCache.clear(); dimCache.clear();
  disposeKitShared();
}
/**
 * Load the model kits for a view of `d` (boardview.arData()) drawn by `renderer`, if its plan has a datasheet that a
 * kit has (else no kit is fetched), and my models (mymodels.mjs: the player's own, kept on this device): when they
 * are in (at once if they already are), give their metal its reflections for this renderer and call `redraw` (the
 * units are drawn again, as miniatures: the caller works the scene out again, my models change it).
 */
export function withKits(d, renderer, redraw, isOpen = () => true) {
  const kits = usesKits(d);
  if (!kits) log('models: no datasheet of this plan is in a model kit');
  // a lost and restored WebGL context (a phone taking the GPU back, a GPU reset) takes the reflections with it (they
  // live on the GPU only): made again, or the miniatures' metal draws black. (Three.js has restored its own state by
  // then: its listener was added first.)
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    if (!(kitReady() || mineStatus().models) || !isOpen()) return;
    kitEnv(renderer, true); redraw();
    log('models: the WebGL context was restored, the reflections are made again');
  });
  const mine0 = usesMine(d);
  const jobs = [kits && !kitReady() ? loadKits() : null, loadMine()];
  if ((kits && kitReady()) || mine0) kitEnv(renderer);
  Promise.all(jobs).then(([kitOk]) => {
    if (!isOpen()) return;
    const mine = usesMine(d);
    if (!kitOk && !mine && !mine0) return;   // nothing new to draw
    kitEnv(renderer); redraw();
    if (mine) log(`my models: ${mineStatus().models} drawn for this plan's datasheets`);
  });
}
export { kitStatus };
export function clearGroup(group) {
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
      <select id="v3d-find" class="v3d-find" aria-label="Find a unit"></select>
      <button class="chip on" id="v3d-labels" aria-pressed="true">Names</button>
      <button class="chip" id="v3d-top" title="Look straight down">⬇ Top</button>
      <button class="chip" id="v3d-reset" title="Back to the first view">⟲ View</button>
      <button class="chip" id="v3d-mine" title="My models: your own 3D models for your units (Tabletop Simulator Workshop, model files), kept on this device">🧩 Models</button>
    </div>
    <div class="v3d-sel" id="v3d-sel" hidden></div>
    <div class="v3d-note">Tap a model or a name to pick out its unit · drag to turn · pinch or scroll to zoom · two fingers or right-drag to pan. Each unit has its own rim and head colour (the dot on its name; a miniature's plume); gold rim and banner: a character; silver crest: a sergeant. Adeptus Custodes stand as miniatures (cloaks in the army's colour), other armies as stand-in shapes; 🧩 Models: your own models, or the Tabletop Simulator community's, instead. A view only: measure on the 2D board.</div>`;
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
  const haloGroup = new Group(); scene.add(haloGroup);

  const camera = new PerspectiveCamera(42, 1, 0.5, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.12;
  controls.maxPolarAngle = Math.PI / 2 - 0.06; controls.minDistance = 4; controls.maxDistance = 160;
  // the first view: from my end of the table, far enough back for the whole board to fit (further on a tall phone screen)
  const home = () => { const k = Math.max(1, 0.95 / camera.aspect); camera.position.set(w / 2, 48 * k, h / 2 + 2 + 58 * k); controls.target.set(w / 2, 0, h / 2 + 2); controls.update(); };

  const state = { labels: true, step: spec.step, frames: 0, models: 0, kitModels: 0, charLabels: 0, sgtLabels: 0, selected: null };
  let halos = [];
  const selBox = host.querySelector('#v3d-sel'), find = host.querySelector('#v3d-find');
  /** Pick out a unit (null: none): halo, the rest faded, the panel naming it, its sergeants and characters. */
  const select = (key, why = 'tap') => {
    const u = key == null ? null : spec.units.find(x => x.key === key);
    state.selected = u ? u.key : null;
    halos = highlight(unitsGroup, haloGroup, spec, state.selected);
    find.value = state.selected ?? '';
    if (!u) { selBox.hidden = true; selBox.innerHTML = ''; } else {
      const names = (pick) => [...u.models.filter(pick).reduce((mm, m) => mm.set(m.label, (mm.get(m.label) ?? 0) + 1), new Map())].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(', ');
      const chars = names(m => m.character), sgts = names(m => m.sergeant);
      selBox.innerHTML = `<span class="v3d-dot" style="background:${u.accent};border-color:${u.color}"></span><b>${escHtml(u.name)}</b>
        <span class="v3d-sub">${u.side === 'A' ? 'Army A' : 'Army B'} · ${u.models.length} model${u.models.length === 1 ? '' : 's'}${chars ? ` · <span class="v3d-char">★ ${escHtml(chars)}</span>` : ''}${sgts ? ` · <span class="v3d-sgt">▲ ${escHtml(sgts)}</span>` : ''}</span>
        <button class="chip" id="v3d-sel-clear" aria-label="Clear the selection">✕</button>`;
      selBox.hidden = false;
      selBox.querySelector('#v3d-sel-clear').onclick = () => select(null, 'clear');
    }
    log(`select (${why}): ${u ? `${u.key} "${u.name}" ${u.models.length} models, ${u.characters} characters, ${u.sergeants} sergeants` : 'none'}`);
  };
  const fillFind = () => {
    const opt = (u) => `<option value="${escHtml(u.key)}">${escHtml(u.name)}</option>`;
    find.innerHTML = `<option value="">Find a unit…</option>${['A', 'B'].map(X => { const us = spec.units.filter(u => u.side === X); return us.length ? `<optgroup label="Army ${X}">${us.map(opt).join('')}</optgroup>` : ''; }).join('')}`;
    find.value = state.selected ?? '';
  };
  const drawUnits = () => {
    clearGroup(unitsGroup);
    state.models = buildUnits(unitsGroup, spec, state.labels);
    state.kitModels = unitsGroup.userData.kitModels ?? 0;
    host.querySelector('#v3d-step').textContent = spec.steps[spec.step] ?? 'No plan';
    host.querySelector('#v3d-prev').disabled = spec.step <= 0;
    host.querySelector('#v3d-next').disabled = spec.step >= spec.steps.length - 1;
    fillFind();
    // the selection stays from step to step while the unit is on the board
    select(spec.units.some(u => u.key === state.selected) ? state.selected : null, 'redraw');
  };
  // the miniatures: drawn now if their kit is in, else when it has loaded (the stand-ins show until then); my models
  // change the scene (which datasheets have one, their sizes): worked out again
  const again = () => { spec = sceneSpec(d, spec.step); drawUnits(); };
  withKits(d, renderer, () => { again(); log(`miniatures in: ${state.kitModels} of ${state.models} models (${kitStatus().ms} ms to load)`); }, () => open?.renderer === renderer);
  drawUnits();
  // My models: the datasheets on the board (over every step of the plan), to give a model of your own to
  const boardSheets = () => {
    const out = new Map();
    for (const st of d.steps ?? []) for (const u of st.units ?? []) for (const m of u.models ?? []) if (m.label && !out.has(m.label)) out.set(m.label, { name: m.label, side: u.side, fp: m.fp });
    return [...out.values()].sort((a, b) => a.side.localeCompare(b.side) || a.name.localeCompare(b.name));
  };
  // community models for an army on the board (community.mjs) while none of mine is kept: a dot on 🧩 Models
  const community = communityRows(d.armies ?? []);
  const mineBtn = host.querySelector('#v3d-mine');
  const dot = () => {
    const on = community.length > 0 && !mineStatus().models;
    mineBtn.classList.toggle('v3d-dot', on);
    mineBtn.title = `My models: your own 3D models for your units (Tabletop Simulator Workshop, model files), kept on this device${community.length ? `; community models for ${[...new Set(community.map(c => c.army))].join(' and ')}` : ''}`;
  };
  dot();
  loadMine().then(() => { if (open?.renderer === renderer) dot(); }, () => {});
  if (community.length) log(`community models for this board: ${community.map(c => `${c.army} ${c.item.id}`).join(', ')}`);
  mineBtn.onclick = () => openMine(host, {
    sheets: boardSheets(), armies: d.armies ?? [],
    onChange: async () => {
      await loadMine();
      if (open?.renderer !== renderer) return;
      kitEnv(renderer); again(); dot();
      log(`my models changed: ${mineStatus().models} models, ${state.kitModels} of ${state.models} on the board drawn as miniatures`);
    },
  });

  const resize = () => {
    const cw = host.clientWidth, ch = host.clientHeight;
    renderer.setSize(cw, ch, false); camera.aspect = cw / Math.max(1, ch); camera.updateProjectionMatrix();
  };
  resize();
  const ro = new ResizeObserver(resize); ro.observe(host);
  home();
  renderer.setAnimationLoop((t) => {
    controls.update();
    const nl = nearLabels(unitsGroup, camera.position); state.charLabels = nl.char; state.sgtLabels = nl.sgt;
    if (halos.length) halos[0].material.opacity = 0.55 + 0.4 * Math.sin((t ?? 0) / 220);
    renderer.render(scene, camera); state.frames++;
  });

  // ---- tap to pick out a unit: a short tap without a drag (a drag turns the camera)
  const ray = new Raycaster(), ndc = new Vector2();
  /** What is under a point of the screen: { key (its unit, or null), what: 'name' | 'miniature' | 'model' | 'nothing' }. */
  const pickAt = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    // names first (drawn over everything), then the nearest model; terrain in front of a model hides it
    const labelsHit = ray.intersectObjects(unitsGroup.children.filter(o => o.isSprite && o.visible), false);
    if (labelsHit.length) return { key: labelsHit[0].object.userData.unitKey, what: 'name' };
    const hit = ray.intersectObjects(scene.children.filter(o => o !== haloGroup), true).find(h => h.object.isMesh && h.object.material?.visible !== false);
    let o = hit?.object, mini = false;
    while (o && o.userData.unitKey === undefined && o.parent) { if (o.userData.kit) mini = true; o = o.parent; }
    const key = o?.userData.unitKey ?? null;
    return { key, what: key == null ? 'nothing' : mini ? 'miniature' : 'model' };
  };
  const keyAt = (clientX, clientY) => pickAt(clientX, clientY).key;
  const downs = new Map();
  const onDown = (e) => { downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), multi: downs.size > 0 }); if (downs.size > 1) for (const d of downs.values()) d.multi = true; };
  const onUp = (e) => {
    const d = downs.get(e.pointerId); downs.delete(e.pointerId);
    if (!d || d.multi || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 450) return;
    select(keyAt(e.clientX, e.clientY), 'tap');
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', (e) => downs.delete(e.pointerId));
  // the list: pick out a unit and bring the camera round to it (from the side the camera is on, a little closer)
  find.onchange = () => {
    const u = spec.units.find(x => x.key === find.value);
    select(u ? u.key : null, 'list');
    if (!u) return;
    const off = camera.position.clone().sub(controls.target);
    off.setLength(Math.min(off.length(), 24));
    controls.target.set(u.cx, 0, u.cy); camera.position.copy(controls.target).add(off); controls.update();
  };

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
    get state() { return { ...state, kit: kitStatus(), mine: mineStatus(), community: community.map(c => c.item.id), dot: mineBtn.classList.contains('v3d-dot'), step: spec.step, steps: spec.steps, units: spec.units.map(u => ({ key: u.key, name: u.name, side: u.side, cx: u.cx, cy: u.cy, accent: u.accent, characters: u.characters, characterNames: u.models.filter(m => m.character).map(m => m.label), sergeants: u.sergeants, sergeantNames: u.models.filter(m => m.sergeant).map(m => m.sergeant), sergeantAt: u.models.filter(m => m.sergeant).map(m => [m.x, m.y]), models: u.models.length, kinds: [...new Set(u.models.map(m => m.body.kind))], kits: [...new Set(u.models.filter(m => m.kit).map(m => m.kit.id))], mine: u.models.filter(m => m.kit?.mine).length, face: u.models.find(m => m.kit)?.face ?? null, at: u.models.map(m => [m.x, m.y]), minis: drawnMinis(unitsGroup, u.key) })), walls: spec.terrain.walls.length, plates: spec.terrain.plates.length, objectives: spec.objectives.length, meshes: countMeshes(scene) }; },
    camera, controls, pickAt, scene,
    /** Where on screen (client px) a unit's model nearest its centre is, to tap it in a test (at `k` of its height). */
    screenOf(key, k = 0.5) {
      const u = spec.units.find(x => x.key === key);
      if (!u) return null;
      const m = u.models.reduce((a, b) => (Math.hypot(b.x - u.cx, b.y - u.cy) < Math.hypot(a.x - u.cx, a.y - u.cy) ? b : a));
      const v = new Vector3(m.x, BASE_H + m.body.h * k, m.y).project(camera), r = canvas.getBoundingClientRect();
      return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
    },
  };
  log(`ready in ${Math.round(performance.now() - t0)} ms: ${state.models} models, ${countMeshes(scene)} meshes`);
  return globalThis.__v3d;
}
function countMeshes(scene) { let n = 0; scene.traverse(o => { if (o.isMesh) n++; }); return n; }
/**
 * The miniatures of unit `key` as drawn (for tests): where each stands, the way its front (+x of the miniature: a
 * kit's mesh data, a model of mine as stood up) points on the board (read from its world matrix; degrees, the 2D
 * board's: 0 = +x, 90 = +y), its drawn size in its own frame ({ back, front, side, top }: inches from where it stands,
 * x forward, up from the table), for a character where its banner pole stands (x, its own frame), and how high its
 * feet are (foot: 0 for a model of mine on its own base, the board's base's top otherwise).
 */
const _c = new Vector3();
function drawnMinis(group, key) {
  const out = [];
  for (const o of group.children) {
    if (o.userData.unitKey !== key || !o.userData.kit) continue;
    const meshes = [], mini = o.children.find(c => c.userData.kit);
    mini?.traverse((n) => { if (n.isMesh) meshes.push(n); });
    if (!meshes.length) continue;
    o.updateWorldMatrix(true, true);
    // (its front: +x of the miniature as placed: a kit's mesh, and a model of mine stood up to face +x)
    const e = mini.matrixWorld.elements, h = Math.atan2(e[2], e[0]), ch = Math.cos(h), sh = Math.sin(h);
    const b = { back: Infinity, front: -Infinity, side: 0, top: 0 };
    for (const n of meshes) {
      if (!n.geometry.boundingBox) n.geometry.computeBoundingBox();
      const { min, max } = n.geometry.boundingBox;
      for (let i = 0; i < 8; i++) {
        _c.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(n.matrixWorld);
        const dx = _c.x - o.position.x, dz = _c.z - o.position.z, f = dx * ch + dz * sh, sd = -dx * sh + dz * ch;
        b.back = Math.min(b.back, f); b.front = Math.max(b.front, f); b.side = Math.max(b.side, Math.abs(sd)); b.top = Math.max(b.top, _c.y);
      }
    }
    const pole = o.children.find(c => c.userData.pole);
    out.push({ x: o.position.x, y: o.position.z, kit: o.userData.kit, drawn: h * 180 / Math.PI, size: b, pole: pole ? pole.position.x : null, foot: mini.position.y });
  }
  return out;
}

export function close3d() {
  if (!open) return;
  const { host, renderer, controls, ro, onKey, scene } = open;
  renderer.setAnimationLoop(null);
  ro.disconnect(); controls.dispose(); document.removeEventListener('keydown', onKey);
  scene.traverse((o) => { if (o.isMesh || o.isSprite || o.isLine) { o.geometry?.dispose?.(); for (const m of [].concat(o.material ?? [])) { m.map?.dispose(); m.dispose(); } } });
  disposeShared();
  renderer.dispose(); renderer.forceContextLoss();
  host.remove(); document.body.classList.remove('v3d-on');
  open = null; globalThis.__v3d = null;
  log('closed');
}
