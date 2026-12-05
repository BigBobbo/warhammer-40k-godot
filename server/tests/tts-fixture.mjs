// Test fixtures for "My models" (tts.mjs, mymodels.mjs): a Tabletop Simulator save and the model files it names,
// all made here from boxes and cylinders (original test shapes, nothing taken from anyone's models), a BSON writer
// (the Steam Workshop's saves are BSON), a one-colour PNG and an ASCII STL. Used by tests/calc-tts.test.mjs and
// tests/e2e-calc-mymodels.mjs.
import { deflateSync } from 'zlib';

// ---- BSON writer (the types a Tabletop Simulator save has)
export function encodeBSON(obj) {
  const doc = (o, isArr) => {
    const body = [];
    for (const [k, v] of isArr ? o.map((x, i) => [String(i), x]) : Object.entries(o)) {
      const name = Buffer.concat([Buffer.from(k, 'utf8'), Buffer.from([0])]);
      if (typeof v === 'number') {
        if (Number.isInteger(v) && Math.abs(v) < 2 ** 31) { const b = Buffer.alloc(4); b.writeInt32LE(v); body.push(Buffer.from([0x10]), name, b); } else { const b = Buffer.alloc(8); b.writeDoubleLE(v); body.push(Buffer.from([0x01]), name, b); }
      } else if (typeof v === 'string') {
        const s = Buffer.from(v, 'utf8'), l = Buffer.alloc(4); l.writeInt32LE(s.length + 1);
        body.push(Buffer.from([0x02]), name, l, s, Buffer.from([0]));
      } else if (typeof v === 'boolean') body.push(Buffer.from([0x08]), name, Buffer.from([v ? 1 : 0]));
      else if (v == null) body.push(Buffer.from([0x0A]), name);
      else body.push(Buffer.from([Array.isArray(v) ? 0x04 : 0x03]), name, doc(v, Array.isArray(v)));
    }
    const inner = Buffer.concat(body), len = Buffer.alloc(4);
    len.writeInt32LE(inner.length + 5);
    return Buffer.concat([len, inner, Buffer.from([0])]);
  };
  return doc(obj, false);
}

// ---- meshes: boxes and cylinders, faces wound outwards, one uv (the middle of the texture: one colour)
function shapes(list) {
  const v = [], f = [];
  for (const s of list) {
    const b = v.length;
    if (s.box) {
      const [cx, cy, cz] = s.at, [sx, sy, sz] = s.box;
      for (let i = 0; i < 8; i++) v.push([cx + (i & 1 ? sx : -sx) / 2, cy + (i & 2 ? sy : -sy) / 2, cz + (i & 4 ? sz : -sz) / 2]);
      for (const q of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) f.push(q.map(i => b + i));
    } else {
      const [cx, cy, cz] = s.at, n = 24;
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; v.push([cx + s.r * Math.cos(a), cy, cz + s.r * Math.sin(a)], [cx + s.r * Math.cos(a), cy + s.h, cz + s.r * Math.sin(a)]); }
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; f.push([b + 2 * i, b + 2 * i + 1, b + 2 * j + 1, b + 2 * j]); }
      f.push([...Array(n).keys()].reverse().map(i => b + 2 * i + 1));   // top, facing up
      f.push([...Array(n).keys()].map(i => b + 2 * i));                 // bottom, facing down
    }
  }
  return { v, f };
}
/** A mesh as OBJ text (y up, inches). */
export function objText({ v, f }) {
  return `# test shape\no shape\n${v.map(p => `v ${p.map(x => x.toFixed(4)).join(' ')}`).join('\n')}\nvt 0.5 0.5\n${f.map(q => `f ${q.map(i => `${i + 1}/1`).join(' ')}`).join('\n')}\n`;
}
/** A mesh as ASCII STL, z up, in mm (as a 3D-printing file is): y up -> z up, front +z -> -y. */
export function stlText({ v, f }) {
  const p = v.map(([x, y, z]) => [x * 25.4, -z * 25.4, y * 25.4]);
  const tri = f.flatMap(q => q.slice(1, -1).map((_, i) => [q[0], q[i + 1], q[i + 2]]));
  return `solid shape\n${tri.map(t => `facet normal 0 0 0\n outer loop\n${t.map(i => `  vertex ${p[i].map(x => x.toFixed(3)).join(' ')}`).join('\n')}\n endloop\nendfacet`).join('\n')}\nendsolid shape\n`;
}
/**
 * A figure facing +z (a "nose" on that side of its head) holding a pole (in its right hand; a second pose: its left),
 * no base.
 */
export function statue(pose = 0) {
  return shapes([
    { at: [0, 0.75, 0], box: [0.5, 1.2, 0.35] },                 // body
    { at: [0, 1.5, 0], box: [0.3, 0.3, 0.3] },                   // head
    { at: [0, 1.5, 0.2], box: [0.1, 0.1, 0.14] },                // nose: the front
    { at: [pose ? 0.32 : -0.32, 0.15, 0], r: 0.03, h: 2.45 },    // pole
  ]);
}
/** A round base (37 mm across, as Tabletop Simulator models' often are) */
export const baseDisc = () => shapes([{ at: [0, 0, 0], r: 0.73, h: 0.15 }]);
/** A figure on its own base (one mesh), for a model file. */
export const statueOnBase = () => shapes([{ at: [0, 0, 0], r: 0.73, h: 0.15 }, ...[{ at: [0, 0.9, 0], box: [0.5, 1.2, 0.35] }, { at: [0, 1.65, 0], box: [0.3, 0.3, 0.3] }, { at: [0, 1.65, 0.2], box: [0.1, 0.1, 0.14] }]]);
/** A tank hull, front +z: 7.2" long, 4.4" wide, a turret and a gun on top (no base). */
export const hull = () => shapes([
  { at: [0, 1.1, 0], box: [4.4, 2.2, 7.2] },
  { at: [0, 2.5, -0.6], box: [2.0, 0.6, 2.4] },
  { at: [0, 2.5, 1.6], box: [0.25, 0.25, 2.2] },
]);

// ---- a one-colour PNG
function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (const byte of buf) { let c = (crc ^ byte) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
export function pngSolid(w, h, [r, g, b]) {
  const row = w * 3 + 1, raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * row + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---- a save: two poses of a guard (base + figure, the second in a bag), a hull, an asset bundle, a tool
const T = (p = [0, 0, 0], ry = 0, s = 1) => ({ posX: p[0], posY: p[1], posZ: p[2], rotX: 0, rotY: ry, rotZ: 0, scaleX: s, scaleY: s, scaleZ: s });
const part = (nick, url, tex, t, color = { r: 1, g: 1, b: 1 }, kids = []) => ({ Name: 'Custom_Model', Nickname: nick, Transform: t, ColorDiffuse: color, CustomMesh: { MeshURL: url, DiffuseURL: tex ?? '', NormalURL: '', TypeIndex: 1, MaterialIndex: 0 }, ChildObjects: kids });
/** The save, its files at `base` (…/base.obj, statue.obj, statue2.obj, hull.obj, gold.png). */
export function fixtureSave(base) {
  const dark = { r: 0.12, g: 0.12, b: 0.12 };
  const guard = (fig, at) => part('Custodian Guard', `${base}/base.obj`, null, T(at, 180), dark, [part('', `${base}/${fig}`, `${base}/gold.png`, T([0, 0.15, 0]))]);
  return {
    SaveName: 'Test shapes (My models)',
    ObjectStates: [
      { Name: 'HandTrigger', Nickname: '', Transform: T([0, -7, -34]) },
      guard('statue.obj', [5, 1, 5]),
      guard('statue.obj', [7, 1, 5]),
      { Name: 'Bag', Nickname: 'More guards', Transform: T(), ContainedObjects: [guard('statue2.obj', [0, 0, 0])] },
      part('Venerable Land Raider', `${base}/hull.obj`, `${base}/gold.png`, T([0, 1, 20], 180)),
      { Name: 'Custom_Assetbundle', Nickname: 'Prosecutor', Transform: T(), CustomAssetbundle: { AssetbundleURL: `${base}/x.unity3d` } },
      part('Text Tool', `${base}/base.obj`, null, T()),
    ],
  };
}
