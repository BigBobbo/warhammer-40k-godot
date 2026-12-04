// The 3D Board's miniatures (Board → 🧊 3D, and live AR): model kits built in Blender from primitives
// (server/tools/blender/*_kit.py, built by server/tools/build-models.mjs: original shapes, no scans or copies of
// any manufacturer's sculpts), one GLB per army with a node per model, meshopt-compressed.
//
// A kit is loaded once, when the 3D view (or AR) first opens; until it is in (or if it cannot be loaded) the models
// keep their stand-in bodies. Each model on the board is a clone of its kit node: the geometry and the materials are
// shared, two materials are recoloured: `cloak` (cloaks, tabards, robes) takes the army's colour, `plume` (crests,
// topknots) the unit's accent — a sergeant's is silver. The metal parts reflect a small room environment (PMREM),
// made once per renderer.
//
// Which datasheet has which model, and how big each is, is the kit's manifest (models/<kit>-kit.mjs), read by
// scene3d.mjs (no WebGL).

import { GLTFLoader, MeshoptDecoder, PMREMGenerator, RoomEnvironment, Color, Group } from '/js/vendor/three-calc.mjs';
import { KITS } from './scene3d.mjs';
import { CALC_VERSION } from './version.mjs';

const log = (...a) => console.log('[3d] models:', ...a);
const ENV_INTENSITY = 0.9;

const K = { status: 'idle', nodes: new Map(), mats: new Set(), error: null, ms: 0, promise: null };

/** Where the kits are: { status: 'idle' | 'loading' | 'ready' | 'failed', models, error, ms }. */
export function kitStatus() { return { status: K.status, models: K.nodes.size, error: K.error, ms: K.ms }; }
export const kitReady = () => K.status === 'ready';

/** Load every kit (once: later calls get the same promise). Resolves true when they are in, false if not. */
export function loadKits() {
  if (K.promise) return K.promise;
  K.status = 'loading'; K.error = null;
  const t0 = performance.now();
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  K.promise = Promise.all(KITS.map(async (kit) => {
    const url = new URL(`./models/${kit.file}?v=${CALC_VERSION}`, import.meta.url).href;
    const g = await loader.loadAsync(url);
    let n = 0;
    for (const node of g.scene.children) {
      node.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        for (const m of [].concat(o.material)) K.mats.add(m);
      });
      K.nodes.set(node.name, node); n++;
    }
    const missing = Object.keys(kit.models).filter(id => !K.nodes.has(id));
    log(`${kit.id}: ${n} models from ${kit.file}${missing.length ? `, MISSING ${missing.join(', ')}` : ''}`);
  })).then(() => {
    K.status = 'ready'; K.ms = Math.round(performance.now() - t0);
    log(`ready in ${K.ms} ms: ${K.nodes.size} models, ${K.mats.size} materials`);
    return true;
  }).catch((e) => {
    K.status = 'failed'; K.error = String(e?.message ?? e); K.promise = null;   // the next opening tries again
    console.warn('[3d] models: the model kits could not be loaded, the stand-in bodies stay:', K.error);
    return false;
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
 * A model of the kit (by its id), for one model on the board: a clone of the kit node, its cloak in `cloak` (the
 * army's colour), its plume in `plume`, in a group of its own to place and size (the node's own transform undoes
 * the meshopt quantisation: it stays as it is). null when the kits are not loaded or have no such model.
 */
export function kitModel(id, { cloak = null, plume = null } = {}) {
  const src = K.status === 'ready' ? K.nodes.get(id) : null;
  if (!src) return null;
  const o = src.clone(true);
  o.traverse((n) => {
    if (!n.isMesh) return;
    const name = n.material?.name;
    if (name === 'cloak' && cloak) n.material = tinted(n.material, cloak);
    else if (name === 'plume' && plume) n.material = tinted(n.material, plume);
  });
  const g = new Group();
  g.add(o); g.userData.kit = id;
  return g;
}

// ---- the metal's reflections: a small room environment, made with the renderer that draws it
let env = null;   // { renderer, tex }
/** Give the kits' materials reflections made for `renderer` (the 3D view's or AR's). */
export function kitEnv(renderer) {
  if (env?.renderer === renderer) return;
  releaseKitEnv();
  let tex;
  try {
    const pm = new PMREMGenerator(renderer), room = new RoomEnvironment();
    tex = pm.fromScene(room, 0.04).texture;
    pm.dispose(); room.dispose?.();
  } catch (e) {
    // (the metal then only has the lights: duller, still drawn)
    console.warn('[3d] models: no reflections on this renderer:', String(e?.message ?? e));
    return;
  }
  env = { renderer, tex };
  for (const m of [...K.mats, ...tints.values()]) { m.envMap = tex; m.envMapIntensity = ENV_INTENSITY; m.needsUpdate = true; }
  log('environment made for the renderer');
}
export function releaseKitEnv() {
  if (!env) return;
  for (const m of [...K.mats, ...tints.values()]) { m.envMap = null; m.needsUpdate = true; }
  env.tex.dispose(); env = null;
}
/** When the 3D view or AR closes: the recoloured materials and the reflections (the loaded kits stay, for next time). */
export function disposeKitShared() {
  releaseKitEnv();
  for (const t of tints.values()) t.dispose();
  tints.clear();
}
