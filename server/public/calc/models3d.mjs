// The 3D Board's miniatures (Board → 🧊 3D, and live AR): model kits built in Blender from primitives
// (server/tools/blender/*_kit.py, built by server/tools/build-models.mjs: original shapes, no scans or copies of
// any manufacturer's sculpts), one GLB per army with a node per model, meshopt-compressed.
//
// A kit is loaded once, when the 3D view (or AR) first opens; until it is in (or if it cannot be loaded) the models
// keep their stand-in bodies. Each model on the board is a clone of its kit node: the geometry and the materials are
// shared, three materials are recoloured: `cloak` (cloaks, tabards, robes) and `livery` (painted panels on vehicles,
// walkers and jetbikes) take the army's colour, `plume` (crests, topknots) the unit's accent — a sergeant's is
// silver. The metal parts reflect a small room environment (PMREM), made once per renderer.
//
// Which datasheet has which model, and how big each is, is the kit's manifest (models/<kit>-kit.mjs), read by
// scene3d.mjs (no WebGL).
//
// My models (mymodels.mjs): the player's own models, kept on this device (Tabletop Simulator Workshop models, model
// files). loadMine() reads them (again when they changed), stands each on its base (its front to +x, the bottom of its
// own base at its foot) and tells scene3d their sizes (setMine): they are drawn as a kit's are, clones of one node.

import { GLTFLoader, MeshoptDecoder, PMREMGenerator, RoomEnvironment, Color, Group, OBJLoader, STLLoader, Mesh, MeshStandardMaterial, Matrix4, Vector3, Texture, SRGBColorSpace } from '/js/vendor/three-calc.mjs';
import { KITS, setMine } from './scene3d.mjs';
import { listMine, getFile, mineRev } from './mymodels.mjs';
import { CALC_VERSION } from './version.mjs';

const log = (...a) => console.log('[3d] models:', ...a);
const ENV_INTENSITY = 0.7;   // (with the kits' metal at roughness 0.4: a flat roof does not mirror the room's lights white)

// nodes: kit node by model id; mats / geos: the loaded kits' materials and geometry (shared by every clone);
// loaded: the ids of the kits that are in
const K = { status: 'idle', nodes: new Map(), mats: new Set(), geos: new Set(), loaded: new Set(), error: null, ms: 0, promise: null };

/** Where the kits are: { status: 'idle' | 'loading' | 'ready' | 'failed', models, kits, error, ms }. */
export function kitStatus() { return { status: K.status, models: K.nodes.size, kits: [...K.loaded], error: K.error, ms: K.ms }; }
export const kitReady = () => K.status === 'ready';

/**
 * Load the kits (once: later calls get the same promise). Each kit on its own: one that cannot be loaded leaves its
 * models as stand-ins and the others in. Resolves true when any kit is in, false when none is (the next call tries
 * again then).
 */
export function loadKits() {
  if (K.promise) return K.promise;
  K.status = 'loading'; K.error = null;
  const t0 = performance.now();
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const todo = KITS.filter(kit => !K.loaded.has(kit.id));
  K.promise = Promise.allSettled(todo.map(async (kit) => {
    const url = new URL(`./models/${kit.file}?v=${CALC_VERSION}`, import.meta.url).href;
    const g = await loader.loadAsync(url);
    let n = 0;
    for (const node of g.scene.children) {
      node.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        for (const m of [].concat(o.material)) K.mats.add(m);
        K.geos.add(o.geometry);
      });
      K.nodes.set(node.name, node); n++;
    }
    K.loaded.add(kit.id);
    const missing = Object.keys(kit.models).filter(id => !K.nodes.has(id));
    log(`${kit.id}: ${n} models from ${kit.file}${missing.length ? `, MISSING ${missing.join(', ')}` : ''}`);
  })).then((rs) => {
    K.ms = Math.round(performance.now() - t0);
    const bad = rs.flatMap((r, i) => (r.status === 'rejected' ? [`${todo[i].id}: ${String(r.reason?.message ?? r.reason)}`] : []));
    if (bad.length) console.warn('[3d] models: a model kit could not be loaded, its models keep their stand-in bodies:', bad.join('; '));
    K.error = bad.length ? bad.join('; ') : null;
    if (!K.loaded.size) { K.status = 'failed'; K.promise = null; return false; }   // (the next opening tries again)
    K.status = 'ready';
    log(`ready in ${K.ms} ms: ${K.loaded.size} of ${KITS.length} kits, ${K.nodes.size} models, ${K.mats.size} materials`);
    return true;
  });
  return K.promise;
}

// ---- recolouring: a material per (kit material, colour), shared by every model that has it
const tints = new Map();
function tinted(mat, color) {
  const k = `${mat.uuid}|${color}`;
  let t = tints.get(k);
  if (!t) {
    t = mat.clone(); t.color = new Color(color);
    if (env) { t.envMap = env.tex; t.envMapIntensity = ENV_INTENSITY; }
    tints.set(k, t);
  }
  return t;
}

/**
 * A model of the kit (by its id), for one model on the board: a clone of the kit node, its cloak and livery in
 * `cloak` (the army's colour), its plume in `plume`, in a group of its own to place and size (the node's own transform
 * undoes the meshopt quantisation: it stays as it is). null when the kits are not loaded or have no such model.
 */
export function kitModel(id, { cloak = null, plume = null } = {}) {
  const src = String(id).startsWith('mine:') ? MY.nodes.get(id) : K.status === 'ready' ? K.nodes.get(id) : null;
  if (!src) return null;
  const o = src.clone(true);
  o.traverse((n) => {
    if (!n.isMesh) return;
    const name = n.material?.name;
    if ((name === 'cloak' || name === 'livery') && cloak) n.material = tinted(n.material, cloak);
    else if (name === 'plume' && plume) n.material = tinted(n.material, plume);
  });
  const g = new Group();
  g.add(o); g.userData.kit = id;
  return g;
}

// ---- the metal's reflections: a small room environment, made with the renderer that draws it
let env = null;   // { renderer, rt (the render target the room is drawn into: on the GPU only), tex }
/**
 * Give the kits' materials reflections made for `renderer` (the 3D view's or AR's). `again`: make them again for the
 * same renderer (its WebGL context was lost and restored: the old ones are gone with it).
 */
export function kitEnv(renderer, again = false) {
  if (env?.renderer === renderer && !again) return;
  releaseKitEnv();
  let rt;
  try {
    const pm = new PMREMGenerator(renderer), room = new RoomEnvironment();
    rt = pm.fromScene(room, 0.04);
    pm.dispose(); room.dispose?.();
  } catch (e) {
    // (the metal then only has the lights: duller, still drawn)
    console.warn('[3d] models: no reflections on this renderer:', String(e?.message ?? e));
    return;
  }
  env = { renderer, rt, tex: rt.texture };
  for (const m of [...K.mats, ...MY.mats, ...tints.values()]) { m.envMap = env.tex; m.envMapIntensity = ENV_INTENSITY; m.needsUpdate = true; }
  log('environment made for the renderer');
}
export function releaseKitEnv() {
  if (!env) return;
  for (const m of [...K.mats, ...MY.mats, ...tints.values()]) { m.envMap = null; m.needsUpdate = true; }
  env.rt.dispose(); env = null;
}
/**
 * When the 3D view or AR closes: the recoloured materials and the reflections go; the kits' own materials and
 * geometry let go of that renderer (its shader programs and buffers: they hold it, and its WebGL context, alive) but
 * stay loaded, for next time (the next renderer uploads them again).
 */
export function disposeKitShared() {
  releaseKitEnv();
  for (const t of tints.values()) t.dispose();
  tints.clear();
  for (const m of K.mats) m.dispose();
  for (const g of K.geos) g.dispose();
  // my models: the same (their textures too: drawn again from the image they keep)
  for (const m of MY.mats) m.dispose();
  for (const t of MY.tex.values()) t?.dispose();
  for (const o of MY.tpl.values()) o.traverse((n) => n.geometry?.dispose());
}

// ---- My models
// nodes: the node of each model (by id 'mine:<model>:<pose>'); mats: their materials; tpl: each file read (its
// geometry, shared by every model that uses it); tex: each texture
const MY = { rev: -1, promise: null, nodes: new Map(), mats: new Set(), tpl: new Map(), tex: new Map(), count: 0, sheets: 0, ms: 0, error: null };
/** { models, sheets, ms, error }: how many of my models are drawn, for how many datasheets. */
export function mineStatus() { return { models: MY.count, sheets: MY.sheets, ms: MY.ms, error: MY.error }; }
/**
 * Load my models (again when they changed since: mymodels.mineRev): resolves with how many there are. Until then
 * (and if they cannot be read) the board draws its own models.
 */
export function loadMine() {
  const rev = mineRev();
  if (MY.promise && MY.rev === rev) return MY.promise;
  MY.rev = rev;
  MY.promise = buildMine(rev).catch((e) => {
    MY.error = String(e?.message ?? e);
    console.warn('[3d] my models: could not be loaded, the board keeps its own models:', MY.error);
    return 0;
  });
  return MY.promise;
}
async function buildMine(rev) {
  const t0 = performance.now();
  const recs = await listMine();
  const nodes = new Map(), mats = new Set(), used = new Set(), entries = [];
  for (const rec of recs) {
    if (!rec.sheet) continue;
    const e = { sheet: rec.sheet, ids: [], models: {} };
    for (let vi = 0; vi < (rec.variants ?? []).length; vi++) {
      try {
        const g = new Group();
        for (const p of rec.variants[vi].parts) g.add(await partObject(p, mats, used));
        const st = standUp(g, rec);
        if (!st) { console.warn(`[3d] my models: ${rec.name} (pose ${vi + 1}) has nothing to draw`); continue; }
        const id = `mine:${rec.id}:${vi}`;
        st.node.name = id; nodes.set(id, st.node); e.ids.push(id); e.models[id] = st.entry;
      } catch (err) {
        console.warn(`[3d] my models: ${rec.name} (pose ${vi + 1}) could not be drawn:`, String(err?.message ?? err));
      }
    }
    if (e.ids.length) entries.push(e);
  }
  if (MY.rev !== rev) return MY.promise;   // they changed while these were read: the newer load counts
  for (const m of MY.mats) if (!mats.has(m)) m.dispose();
  for (const [k, o] of MY.tpl) if (!used.has(k)) { o.traverse((n) => n.geometry?.dispose()); MY.tpl.delete(k); }
  for (const [k, t] of MY.tex) if (!used.has(k)) { t?.dispose(); MY.tex.delete(k); }
  Object.assign(MY, { nodes, mats, count: nodes.size, sheets: entries.length, ms: Math.round(performance.now() - t0), error: null });
  setMine(entries);
  if (env) for (const m of mats) { m.envMap = env.tex; m.envMapIntensity = ENV_INTENSITY; m.needsUpdate = true; }
  log(`my models: ${nodes.size} (${entries.map(x => `${x.sheet} ×${x.ids.length}`).join(', ') || 'none'}) in ${MY.ms} ms`);
  return nodes.size;
}
/** A file read once (OBJ, STL, GLB): its object, geometry shared by every clone. */
async function template(key, format) {
  if (MY.tpl.has(key)) return MY.tpl.get(key);
  const f = await getFile(key);
  if (!f) throw new Error('its file is missing');
  let obj;
  if (format === 'obj') obj = new OBJLoader().parse(await f.data.text());
  else if (format === 'stl') obj = new Mesh(new STLLoader().parse(await f.data.arrayBuffer()));
  else if (format === 'glb') {
    const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
    obj = (await loader.parseAsync(await f.data.arrayBuffer(), '')).scene;
  } else throw new Error(`a ${format} file is not read`);
  obj.traverse((o) => { if (o.isMesh) normalsOf(o.geometry); });
  MY.tpl.set(key, obj);
  return obj;
}
/**
 * Normals a file has not got, or has as 0 0 0 (STL files often do: "the reader works them out"; a mesh lit with them
 * draws black): worked out from its faces then.
 */
function normalsOf(geo) {
  const n = geo.attributes.normal;
  if (n) {
    let ok = n.count > 0;
    for (let i = 0; i < n.count && ok; i++) { const x = n.getX(i), y = n.getY(i), z = n.getZ(i); if (!(x * x + y * y + z * z > 1e-12)) ok = false; }
    if (ok) return;
    log(`a mesh's normals are missing or 0 0 0 (${n.count}): worked out from its faces`);
  }
  geo.computeVertexNormals();
}
/** A texture (an image kept), no bigger than 2048 px (1024 on a touch screen: a phone's memory). */
async function texture(key) {
  if (MY.tex.has(key)) return MY.tex.get(key);
  const f = await getFile(key);
  let t = null;
  if (f) {
    const url = URL.createObjectURL(f.data);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const max = globalThis.matchMedia?.('(pointer: coarse)').matches ? 1024 : 2048;
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      t = new Texture(c); t.colorSpace = SRGBColorSpace; t.anisotropy = 4; t.needsUpdate = true;
    } catch (e) {
      console.warn('[3d] my models: a texture could not be read, the model is drawn without it:', String(e?.message ?? e));
    } finally { URL.revokeObjectURL(url); }
  }
  MY.tex.set(key, t);
  return t;
}
/** One part of a model: its file, its material (its texture; else its tint; else the army's colour), where it sits. */
async function partObject(p, mats, used) {
  used.add(p.file); if (p.tex) used.add(p.tex);
  const obj = (await template(p.file, p.format)).clone(true);
  const map = p.tex ? await texture(p.tex) : null;
  let mat = null;
  if (p.format !== 'glb' || map) {
    // a photoscan's texture has its paint and shading in it: no shine of its own. A file with neither texture nor
    // tint is plain plastic, in the army's colour ('livery': kitModel recolours it)
    // (a Tabletop Simulator tint is as a colour picker gives it: sRGB)
    mat = new MeshStandardMaterial({ map, color: p.color ? new Color().setRGB(p.color[0], p.color[1], p.color[2], SRGBColorSpace) : new Color('#b9bec6'), roughness: map ? 0.8 : 0.55, metalness: map ? 0 : 0.12 });
    mat.name = map || p.color ? 'mine' : 'livery';
    mats.add(mat);
  }
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true;
    if (mat) o.material = mat; else for (const m of [].concat(o.material)) mats.add(m);
  });
  if (p.format === 'stl') obj.rotation.x = -Math.PI / 2;   // an STL file is z up
  if (!p.matrix) return obj;
  const w = new Group(); w.add(obj); w.applyMatrix4(new Matrix4().fromArray(p.matrix));
  return w;
}
const _v = new Vector3();
/**
 * A model stood up as the kits' are: its front (+z, Tabletop Simulator's and glTF's) turned to +x, then the player's
 * turn; the middle of its base at the origin, the bottom of its base at 0 (it stands on the board's base in its place:
 * own). Its size in inches: a Tabletop Simulator model is (its units are inches); a model file's units (inches, mm, cm,
 * m) are the ones that make it the size of its datasheet's base (or its hull). Returns { node, entry (its size, as a
 * kit manifest's: x forward, y left, z up) } or null when it has nothing to draw.
 */
function standUp(g, rec) {
  const root = new Group(); root.add(g);
  g.rotation.y = Math.PI / 2 + ((Number(rec.turn) || 0) * Math.PI) / 180;
  root.updateMatrixWorld(true);
  const meshes = [];
  g.traverse((o) => { if (o.isMesh && o.geometry?.attributes.position) meshes.push(o); });
  const B = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  const each = (fn) => { for (const o of meshes) { const pos = o.geometry.attributes.position; for (let i = 0; i < pos.count; i++) fn(_v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)); } };
  each((v) => { B[0] = Math.min(B[0], v.x); B[1] = Math.max(B[1], v.x); B[2] = Math.min(B[2], v.y); B[3] = Math.max(B[3], v.y); B[4] = Math.min(B[4], v.z); B[5] = Math.max(B[5], v.z); });
  const H = B[3] - B[2];
  if (!(H > 0) || !Number.isFinite(H)) return null;
  // its base: what is in the bottom 15% of its height (a base, a base topper, a flying stand's foot)
  const S = [Infinity, -Infinity, Infinity, -Infinity], cut = B[2] + H * 0.15;
  each((v) => { if (v.y <= cut) { S[0] = Math.min(S[0], v.x); S[1] = Math.max(S[1], v.x); S[2] = Math.min(S[2], v.z); S[3] = Math.max(S[3], v.z); } });
  const bw = S[1] - S[0], bd = S[3] - S[2], ow = B[1] - B[0], od = B[5] - B[4];
  const hull = rec.fp?.shape === 'rect';
  // a Tabletop Simulator miniature stands on its base (in its mesh, or a part of its own); a model file has one when
  // its bottom is a wide, flat plate (not just two feet)
  const based = !hull && bw > 0 && bd > 0 && (rec.source === 'tts' || (bw * bd >= 0.45 * ow * od && Math.max(bw, bd) <= 2.2 * Math.min(bw, bd)));
  const k = rec.source === 'tts' ? 1 : unitsOf(rec.fp, { H, base: based ? Math.max(bw, bd) : null, L: Math.max(ow, od) });
  const cx = based ? (S[0] + S[1]) / 2 : (B[0] + B[1]) / 2, cz = based ? (S[2] + S[3]) / 2 : (B[4] + B[5]) / 2;
  const inner = new Group(); inner.add(g);
  inner.scale.setScalar(k); inner.position.set(-cx * k, -B[2] * k, -cz * k);
  const node = new Group(); node.add(inner);
  // the base as the board fits it: a little smaller than the board's (its rim in the unit's colour shows round it)
  const mmOf = (v) => (v * k * 25.4) / 0.94;
  const base = hull ? null : based ? (Math.abs(bw - bd) / Math.max(bw, bd) < 0.1 ? mmOf(Math.max(bw, bd)) : [mmOf(bw), mmOf(bd)]) : undefined;
  const Ht = H * k;
  const entry = {
    min: [(B[0] - cx) * k, -(B[5] - cz) * k, 0], max: [(B[1] - cx) * k, -(B[4] - cz) * k, Ht], h: Ht, head: [0, 0, Ht * 0.86],
    base, fit: hull ? 'hull' : based ? 'base' : 'native', own: based, mul: Number(rec.size) || 1,
  };
  return { node, entry };
}
/** The units of a model file: those (of inches, mm, cm, m) that make it the size of its datasheet's base or hull. */
function unitsOf(fp, { H, base, L }) {
  let target, have;
  const r = fp ? Math.max(fp.r ?? 0, fp.rx ?? 0, fp.ry ?? 0, fp.hw ?? 0, fp.hh ?? 0) : 0;
  if (fp?.shape === 'rect') { target = r * 2; have = L; } else if (r && base) { target = r * 2; have = base; } else { target = r ? r * 2 * 1.4 : 2; have = H; }
  if (!(have > 0) || !(target > 0)) return 1;
  return [1, 1 / 25.4, 1 / 2.54, 39.37].reduce((b, k) => (Math.abs(Math.log((have * k) / target)) < Math.abs(Math.log((have * b) / target)) ? k : b), 1);
}
