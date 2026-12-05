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

import { GLTFLoader, MeshoptDecoder, PMREMGenerator, RoomEnvironment, Color, Group } from '/js/vendor/three-calc.mjs';
import { KITS } from './scene3d.mjs';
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
  const src = K.status === 'ready' ? K.nodes.get(id) : null;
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
  for (const m of [...K.mats, ...tints.values()]) { m.envMap = env.tex; m.envMapIntensity = ENV_INTENSITY; m.needsUpdate = true; }
  log('environment made for the renderer');
}
export function releaseKitEnv() {
  if (!env) return;
  for (const m of [...K.mats, ...tints.values()]) { m.envMap = null; m.needsUpdate = true; }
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
}
