// Tabletop Simulator saves, for "My models" (mymodels.mjs): read a save (a Steam Workshop item's file is BSON; a
// save from the game's Saves or Mods/Workshop folder is JSON) and list the custom models in it, grouped by name, each
// as the parts to draw: mesh (an OBJ), texture, tint and where the part sits in its model. Then which datasheet of the
// board each one is (by name). Pure: no DOM, no WebGL (tests/calc-tts.test.mjs).
//
// In a save, a miniature is a Custom_Model: CustomMesh.MeshURL / DiffuseURL, a Transform, a ColorDiffuse tint, often
// with ChildObjects attached (a base, a base topper, the miniature itself: their Transform is local to their parent).
// Bags hold more objects in ContainedObjects. A Custom_Assetbundle is a Unity file: a browser cannot draw it, so a
// model that is only that is listed as such and not offered.
//
// Tabletop Simulator is Unity: left-handed (it mirrors an OBJ in x as it loads it). Here a mesh is drawn as its file
// has it (right-handed, as Three.js is), so a part's transform is mirrored in x too: position (-x, y, z), turns about
// y and z the other way. The top object stands at the origin, unturned: where it stands and which way it faces are
// the board's.

export const TTS_APP = 286160;   // Tabletop Simulator's Steam app id (a Workshop item for it)

/** A Steam Workshop item's id from a link (…/filedetails/?id=123…) or the id itself; null when there is none. */
export function workshopId(text) {
  const s = String(text ?? '').trim();
  const m = s.match(/[?&]id=(\d{5,20})(?!\d)/) ?? s.match(/^(\d{5,20})$/);
  return m ? m[1] : null;
}

// ---- BSON (the Workshop's saves): the element types a Tabletop Simulator save has, and the other plain ones
/** A BSON document (bytes) as an object. Throws on bytes that are not one. */
export function decodeBSON(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), td = new TextDecoder();
  const cstr = (i) => {
    let j = i;
    while (j < u8.length && u8[j] !== 0) j++;
    if (j >= u8.length) throw new Error('BSON: a name runs off the end');
    return [td.decode(u8.subarray(i, j)), j + 1];
  };
  const doc = (i, isArray, depth) => {
    if (depth > 64) throw new Error('BSON: nested too deep');
    if (i + 5 > u8.length) throw new Error('BSON: cut short');
    const len = dv.getInt32(i, true), end = i + len;
    if (len < 5 || end > u8.length || u8[end - 1] !== 0) throw new Error('BSON: not a document');
    const out = isArray ? [] : {};
    i += 4;
    while (i < end - 1) {
      const t = u8[i++];
      let name, v;
      [name, i] = cstr(i);
      switch (t) {
        case 0x01: v = dv.getFloat64(i, true); i += 8; break;                                   // double
        case 0x02: case 0x0D: case 0x0E: {                                                       // string, code, symbol
          const n = dv.getInt32(i, true);
          if (n < 1 || i + 4 + n > end) throw new Error('BSON: bad string');
          v = td.decode(u8.subarray(i + 4, i + 4 + n - 1)); i += 4 + n; break;
        }
        case 0x03: case 0x04: { const n = dv.getInt32(i, true); v = doc(i, t === 0x04, depth + 1); i += n; break; }
        case 0x05: { const n = dv.getInt32(i, true); v = u8.slice(i + 5, i + 5 + n); i += 5 + n; break; }   // binary
        case 0x06: case 0x0A: case 0x7F: case 0xFF: v = null; break;                             // undefined, null, max/min key
        case 0x07: v = Array.from(u8.subarray(i, i + 12), b => b.toString(16).padStart(2, '0')).join(''); i += 12; break;
        case 0x08: v = u8[i] !== 0; i += 1; break;
        case 0x09: case 0x11: case 0x12: v = Number(dv.getBigInt64(i, true)); i += 8; break;      // date, timestamp, int64
        case 0x0B: { let flags; [v, i] = cstr(i); [flags, i] = cstr(i); v = `/${v}/${flags}`; break; }
        case 0x10: v = dv.getInt32(i, true); i += 4; break;
        case 0x13: v = null; i += 16; break;                                                       // decimal128
        default: throw new Error(`BSON: element type 0x${t.toString(16)} is not read`);
      }
      if (isArray) out.push(v); else out[name] = v;
    }
    return out;
  };
  return doc(0, false, 0);
}

/** A save from its bytes (JSON or BSON). Throws when it is not a Tabletop Simulator save. */
export function readSave(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let i = 0;
  while (i < u8.length && (u8[i] <= 0x20 || u8[i] === 0xEF || u8[i] === 0xBB || u8[i] === 0xBF)) i++;
  let save = null;
  if (u8[i] === 0x7B) { try { save = JSON.parse(new TextDecoder().decode(u8)); } catch { save = null; } }
  if (!save) { try { save = decodeBSON(u8); } catch (e) { throw new Error(`not a Tabletop Simulator save (${e.message})`); } }
  if (!save || !Array.isArray(save.ObjectStates)) throw new Error('not a Tabletop Simulator save (it has no objects)');
  return save;
}

// ---- transforms: column-major 4x4 (Three.js Matrix4.elements)
const RAD = Math.PI / 180;
/** Translation, turn (Euler radians, Three.js order 'YXZ': Unity's z, then x, then y) and scale as a matrix. */
export function compose(p, r, s) {
  const a = Math.cos(r[0]), b = Math.sin(r[0]), c = Math.cos(r[1]), d = Math.sin(r[1]), e = Math.cos(r[2]), f = Math.sin(r[2]);
  const ce = c * e, cf = c * f, de = d * e, df = d * f;
  const m = [ce + df * b, a * f, cf * b - de, 0, de * b - cf, a * e, df + ce * b, 0, a * d, -b, a * c, 0, p[0], p[1], p[2], 1];
  for (let i = 0; i < 3; i++) { m[i] *= s[0]; m[4 + i] *= s[1]; m[8 + i] *= s[2]; }
  return m.map(v => (v === 0 ? 0 : v));   // (no -0)
}
/** a × b (column-major). */
export function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let v = 0; for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = v; }
  return o;
}
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
/**
 * A Tabletop Simulator Transform as a matrix in Three.js's (right-handed) frame: mirrored in x. `only: 'scale'` keeps
 * its scale alone (the top object of a model).
 */
export function partMatrix(t, only = null) {
  const s = [num(t?.scaleX, 1), num(t?.scaleY, 1), num(t?.scaleZ, 1)];
  if (only === 'scale') return compose([0, 0, 0], [0, 0, 0], s);
  return compose([-num(t?.posX, 0), num(t?.posY, 0), num(t?.posZ, 0)], [num(t?.rotX, 0) * RAD, -num(t?.rotY, 0) * RAD, -num(t?.rotZ, 0) * RAD], s);
}

// ---- the models of a save
/** A Steam file link as the CDN serves it today (old cloud-3 links; Tabletop Simulator's {verifycache} prefix). */
export function cleanUrl(u) {
  return String(u ?? '').trim().replace(/^\{[a-z]+\}/i, '')
    .replace(/^https?:\/\/cloud-3\.steamusercontent\.com\/ugc\//i, 'https://steamusercontent-a.akamaihd.net/ugc/')
    .replace(/^http:\/\/(steamusercontent-a\.akamaihd\.net|cdn\.steamusercontent\.com)\//i, 'https://$1/');
}
const colorOf = (c) => (c && typeof c === 'object' ? [num(c.r, 1), num(c.g, 1), num(c.b, 1)].map(v => Math.max(0, Math.min(1, v))) : [1, 1, 1]);
const isBag = (o) => /bag/i.test(String(o?.Name ?? ''));
// objects that are tools, not miniatures
const TOOL = /\b(text tool|measur\w*|ruler|range finder|template|dice|token)\b/i;
// Tabletop Simulator's BBCode in a name: colours ([ff0000]…[-]), [b] [i] [u] [s] [sub] [sup] and their ends
const BBCODE = /\[(?:[0-9a-f]{6}|-|\/?(?:b|i|u|s|sub|sup))\]/gi;
const clean = (s) => String(s ?? '').replace(BBCODE, '').replace(/\s+/g, ' ').trim();

/**
 * The custom models of a save, grouped by name, in the save's order: [{ name, count (objects of that name), variants:
 * [{ parts: [{ mesh, tex, color: [r, g, b], matrix }], bundles }], bundles (objects of it with a Unity asset bundle in
 * them, which is not drawn here) }]. Identical copies of an object are one variant; a group whose objects are only
 * asset bundles has no variants.
 */
export function saveModels(save) {
  const groups = new Map();
  const collect = (o, parent, acc, depth) => {
    const m = depth === 0 ? partMatrix(o.Transform, 'scale') : mul(parent, partMatrix(o.Transform));
    if (o.Name === 'Custom_Assetbundle' || o.CustomAssetbundle) acc.bundles++;
    const cm = o.CustomMesh;
    if (cm?.MeshURL) acc.parts.push({ mesh: cleanUrl(cm.MeshURL), tex: cm.DiffuseURL ? cleanUrl(cm.DiffuseURL) : null, color: colorOf(o.ColorDiffuse), matrix: m });
    if (depth < 6) for (const c of o.ChildObjects ?? []) collect(c, m, acc, depth + 1);
  };
  const add = (o) => {
    const name = clean(o.Nickname) || clean((o.ChildObjects ?? []).find(c => clean(c.Nickname))?.Nickname) || 'Unnamed model';
    if (TOOL.test(name)) return;
    const acc = { parts: [], bundles: 0 };
    collect(o, null, acc, 0);
    if (!acc.parts.length && !acc.bundles) return;
    const k = name.toLowerCase();
    let g = groups.get(k);
    if (!g) groups.set(k, g = { name, count: 0, variants: [], bundles: 0 });
    g.count++;
    if (acc.bundles) g.bundles++;
    if (!acc.parts.length) return;
    const key = JSON.stringify(acc.parts.map(p => [p.mesh, p.tex, p.matrix.map(v => Math.round(v * 1000))]));
    if (!g.variants.some(v => v.key === key)) g.variants.push({ key, parts: acc.parts, bundles: acc.bundles });
  };
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (isBag(o)) { for (const c of o.ContainedObjects ?? []) visit(c, depth + 1); return; }
    if (o.Name === 'Custom_Model' || o.Name === 'Custom_Assetbundle') add(o);
  };
  for (const o of save?.ObjectStates ?? []) visit(o, 0);
  return [...groups.values()].map(g => ({ ...g, variants: g.variants.map(({ key, ...v }) => v) }));
}

// ---- which datasheet a model is, by name
const STOP = new Set(['with', 'and', 'the', 'of', 'on', 'in', 'an', 'for', 'squad', 'unit', 'sodality', 'team', 'band', 'mob', 'pack',
  'new', 'old', 'photoscan', 'photoscans', 'scan', 'scans', 'model', 'models', 'mini', 'minis', 'not', 'by', 'me', 'version', 'parts', 'part', 'texture',
  'loadout', 'loadouts', 'rebased', 'rebase', 'based', 'base', 'proxy', 'wip', 'updated', 'painted', 'unpainted', 'custom', 'kitbash', 'conversion', 'magnetic']);
const SYN = { jetbike: 'bike', armour: 'armor', custodes: 'custodian', dreadnaught: 'dreadnought', wolve: 'wolf', sgt: 'sergeant' };
// wargear: a model's name says what it holds ("Custodian Guard w/Spear") or wears ("Allarus Terminator": the datasheet
// is Allarus Custodians); not counted against a datasheet that does not
const GEAR = new Set(['spear', 'axe', 'sword', 'blade', 'glaive', 'halberd', 'lance', 'bolter', 'bolt', 'cannon', 'gun', 'rifle', 'pistol', 'fist',
  'hammer', 'claw', 'banner', 'vexilla', 'vexillu', 'praesidium', 'misericordia', 'shield', 'salvo', 'launcher', 'melta', 'plasma', 'flamer',
  'weapon', 'magnetized', 'magnetised', 'standard', 'icon', 'assault', 'terminator', 'armor', 'sergeant', 'flail', 'whip', 'knife', 'mace',
  'maul', 'scythe', 'stave', 'staff', 'blaster', 'carbine', 'catapult', 'missile', 'grenade', 'shoota', 'choppa', 'slugga', 'klaw', 'kannon',
  'launcha', 'agoniser']);
// (a word made of one: "Meltagun", "Plasmacannon", "Stormbolter", "Powerfist")
const isGear = (t) => [...GEAR].some(g => sameWord(g, t) || (t.length > g.length && ((g.length >= 4 && t.startsWith(g)) || t.endsWith(g))));
// names of two or more words whose words count only together: an army's (or chapter's) name in a model's name ("Dark
// Angels Rhino", "World Eaters Rhino", "Primaris Lieutenant") says little of which datasheet: a datasheet without it
// loses little for it (1/4 a word, not more the rarer its words are), one with it ("Necron Warriors", "Blood Angels
// Captain") gains as for any words, and one with only a word of it ("Blood Claws") neither; in a datasheet's name, it
// counts little against a model without it ("Veterans" for Deathwatch Veterans); a weapon's name ("Assault
// Cannon", "Heavy Bolter", "Gauss Flayer") is wargear: it counts for a datasheet with that weapon's name ("Eradicator
// Squad with Heavy Bolters") and is not counted against another ("Terminator w/ Assault Cannon" is no Terminator
// Assault Squad)
const ARMY_NAMES = ['Space Marines', 'Adeptus Astartes', 'Primaris', 'Ultramarines', 'Dark Angels', 'Blood Angels', 'Space Wolves',
  'Black Templars', 'Imperial Fists', 'Crimson Fists', 'Iron Hands', 'Raven Guard', 'Salamanders', 'White Scars', 'Deathwatch', 'Grey Knights',
  'Adeptus Custodes', 'Adepta Sororitas', 'Sisters of Battle', 'Adeptus Mechanicus', 'Astra Militarum', 'Imperial Guard', 'Imperial Knights',
  'Agents of the Imperium', 'Imperial Agents', 'Chaos Space Marines', 'Heretic Astartes', 'Death Guard', 'Thousand Sons', 'World Eaters',
  "Emperor's Children", 'Chaos Daemons', 'Chaos Knights', 'Necrons', 'Ork', 'Orks', 'Tyranids', 'Genestealer Cults', 'Aeldari', 'Eldar',
  'Craftworlds', 'Drukhari', 'Dark Eldar', "T'au Empire", "T'au", 'Tau', 'Leagues of Votann', 'Votann'];
const WEAPON_NAMES = ['Assault Cannon', 'Assault Bolter', 'Storm Bolter', 'Heavy Bolter', 'Storm Shield', 'Thunder Hammer', 'Power Sword',
  'Power Fist', 'Power Axe', 'Power Maul', 'Power Lance', 'Power Weapon', 'Power Klaw', 'Lightning Claw', 'Chain Sword', 'Chain Fist',
  'Plasma Cannon', 'Plasma Pistol', 'Plasma Gun', 'Plasma Rifle', 'Plasma Incinerator', 'Heavy Plasma', 'Melta Gun', 'Melta Rifle', 'Multi Melta',
  'Heavy Melta', 'Inferno Pistol', 'Bolt Rifle', 'Bolt Pistol', 'Bolt Carbine', 'Bolt Sniper', 'Heavy Flamer', 'Hand Flamer', 'Las Cannon',
  'Auto Cannon', 'Grav Gun', 'Grav Cannon', 'Grav Pistol', 'Combi Plasma', 'Combi Melta', 'Combi Bolter', 'Combi Weapon', 'Missile Launcher',
  'Grenade Launcher', 'Heavy Stubber', 'Sniper Rifle', 'Relic Blade', 'Force Sword', 'Force Axe', 'Force Stave', 'Force Halberd',
  'Guardian Spear', 'Castellan Axe', 'Sentinel Blade', 'Gauss Flayer', 'Gauss Blaster', 'Gauss Cannon', 'Gauss Reaper', 'Tesla Carbine',
  'Tesla Cannon', 'Big Shoota', 'Kustom Shoota', 'Rokkit Launcha', 'Pulse Rifle', 'Pulse Carbine', 'Burst Cannon', 'Missile Pod',
  'Fusion Blaster', 'Fusion Gun', 'Rail Rifle', 'Shuriken Catapult', 'Shuriken Cannon', 'Shuriken Pistol', 'Bright Lance', 'Scatter Laser',
  'Star Cannon', 'Dark Lance', 'Splinter Rifle', 'Splinter Cannon'];
const ARMY_WEIGHT = 0.25;
let PHRASES = null;   // [{ words, army }], read the way names are (made when first needed: nameTokens is below)
const SHEET_ARMY = new Map();   // a datasheet's name -> the words of an army's name in it
const sheetArmy = (sheet, st) => {
  if (!SHEET_ARMY.has(sheet)) SHEET_ARMY.set(sheet, new Set(phrases(st).filter(p => p.army).flatMap(p => p.words)));
  return SHEET_ARMY.get(sheet);
};
/** The army names and weapon names a name's words `nt` have (each one's words, in a row). */
function phrases(nt) {
  PHRASES ??= [...ARMY_NAMES.map(n => ({ words: nameTokens(n), army: true })), ...WEAPON_NAMES.map(n => ({ words: nameTokens(n), army: false }))]
    .filter(p => p.words.length);
  return PHRASES.filter(p => nt.some((_, i) => p.words.every((t, k) => nt[i + k] === t)));
}
/** `a`'s words with each two in a row that are one word of `b` made one ("Storm Raven" for a "Stormraven", "Land Raider" for a "Landraider"). */
function joined(a, b) {
  const out = [];
  for (let i = 0; i < a.length; i++) {
    if (i + 1 < a.length && b.includes(a[i] + a[i + 1])) { out.push(a[i] + a[i + 1]); i++; } else out.push(a[i]);
  }
  return out;
}
/** The words of a name that tell datasheets apart: lower case, no plural s, no filler. */
export function nameTokens(s) {
  const out = [];
  for (let t of String(s ?? '').replace(BBCODE, ' ').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/['’`]/g, '').split(/[^a-z0-9]+/)) {
    if (!t) continue;
    t = SYN[t] ?? t;
    if (t.length > 5 && /(ch|sh|x)es$/.test(t)) t = t.slice(0, -2);   // Wyches: a Wych
    else if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
    t = SYN[t] ?? t;
    if (t.length < 3 || STOP.has(t) || /^\d+x?$/.test(t) || /^v\d+$/.test(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}
function lev1(a, b) {   // at most one letter added, dropped or changed
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
/**
 * The same word: equal, one letter apart (6+ letters, the first the same), or one cut short of the other by a few letters ("Praesi…",
 * "Guard"ian, "Melta"gun), not a word that begins another ("Death" is not "Deathwatch", "Storm" not "Stormraven").
 */
export function sameWord(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length), more = Math.max(a.length, b.length) - n;
  if (n >= 6 && a[0] === b[0] && lev1(a, b)) return true;   // a slip of the pen, not another name (Gorkanaut, Morkanaut)
  return ((n >= 6 && more <= 4) || (n === 5 && more <= 3)) && (a.startsWith(b) || b.startsWith(a));
}

/**
 * matchSheet with a community item's fixes (community.mjs): { "<model name>": "<datasheet>" | "" }. A model named there
 * is that datasheet (by that name in `sheets`, or the nearest), or none of them ("" or not in `sheets`): never the
 * matcher's own guess.
 */
export function matchFixed(name, sheets, fix) {
  if (!fix || !Object.hasOwn(fix, name)) return matchSheet(name, sheets);
  const f = fix[name];
  if (!f) return null;
  const sheet = sheets?.includes(f) ? f : matchSheet(f, sheets)?.sheet;
  return sheet ? { sheet, score: 1 } : null;
}
const STEAM_CDN = /^https:\/\/([a-z0-9-]+\.)?(steamusercontent\.com|steamusercontent-a\.akamaihd\.net)\//i;
/** Every file of a model group on Steam's own servers (which browsers may download from: other hosts may not). */
export const steamHosted = (g) => (g?.variants ?? []).every(v => v.parts.every(p => [p.mesh, p.tex].filter(Boolean).every(u => STEAM_CDN.test(u))));

/**
 * The datasheet (of `sheets`: names) a model called `name` is: { sheet, score } or null. Words weigh more the fewer
 * datasheets have them ("Sagittarum" tells more than "Custodian"); wargear in the model's name does not count against
 * a datasheet without it, and a word only the datasheet has counts half (a model's name is often the short one:
 * "Sagittarum" for Sagittarum Custodians); an army's name weighs little ("Dark Angels Rhino" is a Rhino), a weapon's
 * name counts only for a datasheet named with it ("Terminator w/ Assault Cannon" is a Terminator Squad), and two words
 * of one name may be one of the other ("Storm Raven", "Stormraven"). A score of at least 0.5 is a match; of two as
 * good, the one with more of the model's words ("Assault Intercessors": Assault Intercessor Squad, not Intercessor
 * Squad).
 */
export function matchSheet(name, sheets) {
  const nt0 = nameTokens(name);
  if (!nt0.length || !sheets?.length) return null;
  const st = sheets.map(s => nameTokens(s));
  const ph = phrases(nt0), inPh = new Set(ph.flatMap(p => p.words));
  const armyName = new Set(ph.filter(p => p.army).flatMap(p => p.words));
  if (nt0.every(t => armyName.has(t))) return null;   // an army's name alone ("Blood Angels") is no datasheet
  const wc = new Map();
  const w = (t) => {   // a word's weight: more the fewer datasheets have it
    if (!wc.has(t)) wc.set(t, 1 + Math.log(1 + sheets.length / (1 + st.reduce((a, ts) => a + (ts.some(x => sameWord(x, t)) ? 1 : 0), 0))));
    return wc.get(t);
  };
  let best = null;
  sheets.forEach((sheet, i) => {
    if (!st[i].length) return;
    const nt = joined(nt0, st[i]), s = joined(st[i], nt0);
    const has = (t) => s.some(x => sameWord(x, t));
    // the model's words that count for this datasheet: its other words, and the army or weapon names the datasheet has too
    const used = new Set(nt.filter(t => !inPh.has(t)));
    for (const p of ph) if (p.words.every(has)) p.words.forEach(t => used.add(t));
    let hit = 0, all = 0;
    for (const t of used) {
      if (has(t)) { hit += w(t); all += w(t); } else if (!isGear(t)) all += w(t);
    }
    // an army's name it does not have: a little against
    for (const t of armyName) if (!used.has(t)) all += ARMY_WEIGHT;
    // a word only the datasheet has: half, and an army's name in the datasheet's name ("Deathwatch Veterans") little
    const sArmy = sheetArmy(sheet, st[i]);
    for (const t of s) if (![...used].some(x => sameWord(x, t))) all += sArmy.has(t) ? ARMY_WEIGHT / 2 : w(t) / 2;
    const score = all ? hit / all : 0;
    if (score >= 0.5 && (!best || score > best.raw + 1e-9 || (score > best.raw - 1e-9 && hit > best.hit + 1e-9))) best = { sheet, raw: score, hit };
  });
  return best && { sheet: best.sheet, score: Math.round(best.raw * 1000) / 1000 };
}
