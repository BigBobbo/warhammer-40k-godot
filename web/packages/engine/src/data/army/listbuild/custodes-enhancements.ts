// CustodesEnhancements.gd list-build half (40k/scripts/codex/custodes/CustodesEnhancements.gd:32-140,
// 202-230, 350-411): Eagle's Eye +1 W, Shroud of the Hidden Blade abilities,
// Emperor's Light / Auriferous Orb weapons.
import { toLower } from '../../godot-string.ts';
import { deepCopy, enhKey, enhancementNames, gdInt, gdStr, get, has, isArr, isDict, isStr } from '../godot.ts';
import type { Obj } from '../godot.ts';

/** ENHANCEMENTS (:84): key -> {detachment, name}. */
export const ENHANCEMENTS: { readonly [k: string]: { readonly detachment: string; readonly name: string } } = {
  'bane of abominations': { detachment: 'guardians of the throne', name: 'Bane of Abominations' },
  "emperor's light": { detachment: 'guardians of the throne', name: "Emperor's Light" },
  "castellan's mark": { detachment: 'guardians of the throne', name: "Castellan's Mark" },
  "eagle's eye": { detachment: 'guardians of the throne', name: "Eagle's Eye" },
  'not a shell wasted': { detachment: 'aquilan shield', name: 'Not a Shell Wasted' },
  "pareldor's caducatrix": { detachment: 'aquilan shield', name: "Pareldor's Caducatrix" },
  'flawless bladework': { detachment: 'dread host', name: 'Flawless Bladework' },
  'auric exemplar': { detachment: 'dread host', name: 'Auric Exemplar' },
  'from the hall of armouries': { detachment: "emperor's chosen", name: 'From the Hall of Armouries' },
  'radiant mantle': { detachment: "emperor's chosen", name: 'Radiant Mantle' },
  'edge of the blade': { detachment: 'emissaries imperatus', name: 'Edge of the Blade' },
  'auriferous orb': { detachment: 'emissaries imperatus', name: 'Auriferous Orb' },
  'unstoppable destroyer': { detachment: 'shadowkeepers', name: 'Unstoppable Destroyer' },
  'genalchemic warding': { detachment: 'shadowkeepers', name: 'Genalchemic Warding' },
  'sally forth': { detachment: 'solar watch', name: 'Sally Forth' },
  'auric eagle': { detachment: 'solar watch', name: 'Auric Eagle' },
  'arae-shrike': { detachment: 'honoured companions', name: 'Arae-Shrike' },
  'celeritous sentries': { detachment: 'honoured companions', name: 'Celeritous Sentries' },
  'shroud of the hidden blade': { detachment: 'auric champions', name: 'Shroud of the Hidden Blade' },
  'superior creation': { detachment: 'auric champions', name: 'Superior Creation' },
  'inspirational exemplar': { detachment: 'auric champions', name: 'Inspirational Exemplar' },
  'lightning descent': { detachment: 'lions of the emperor', name: 'Lightning Descent' },
  'leonine ferocity': { detachment: 'lions of the emperor', name: 'Leonine Ferocity' },
  'memento moritoi': { detachment: 'might of the moritoi', name: 'Memento Moritoi' },
  'augury uplink': { detachment: 'might of the moritoi', name: 'Augury Uplink' },
  'anti-gravitic mobility': { detachment: 'grav-assault force', name: 'Anti-gravitic Mobility' },
  'combat deployment': { detachment: 'grav-assault force', name: 'Combat Deployment' },
  'oblivion knight': { detachment: 'null maiden vigil', name: 'Oblivion Knight' },
  "huntress' eye": { detachment: 'null maiden vigil', name: "Huntress' Eye" },
};

/** GRANTED_WEAPONS (:119). */
export const GRANTED_WEAPONS: { readonly [k: string]: Obj } = {
  "emperor's light": {
    name: "Emperor's Light", type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '2',
    strength: '5', ap: '-2', damage: '2', special_rules: 'extra attacks',
    abilities: [{ id: 'extra_attacks' }],
  },
  'auriferous orb': {
    name: 'Auriferous Orb', type: 'Ranged', range: '12', attacks: '3', ballistic_skill: '2',
    strength: '1', ap: '0', damage: '1', special_rules: 'anti-non-monster/vehicle 2+, blinding light, devastating wounds',
    abilities: [{ id: 'devastating_wounds' }],
  },
};

/** GRANTED_ABILITIES (:130). */
export const GRANTED_ABILITIES: { readonly [k: string]: readonly string[] } = { 'shroud of the hidden blade': ['Stealth', 'Lone Operative'] };

/** STAT_BONUSES (:135). */
export const STAT_BONUSES: { readonly [k: string]: { readonly stat: string; readonly bonus: number } } = { "eagle's eye": { stat: 'wounds', bonus: 1 } };

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** display_name (:212). */
export const displayName = (key: string): string => (own(ENHANCEMENTS, key) ? ENHANCEMENTS[key].name : key);

/** unit_enhancements (:220). */
export const unitEnhancements = (u: Obj): string[] => enhancementNames(u).map(enhKey);

/** apply_list_build (:350). Returns the log lines. */
export function applyListBuild(unitId: string, unit: Obj): string[] {
  const lines: string[] = [];
  if (!has(unit, 'meta')) return lines;
  const meta: Obj = unit.meta;
  const flags: Obj = get(unit, 'flags', {});
  for (const key of unitEnhancements(unit)) {
    if (!own(ENHANCEMENTS, key)) continue;
    const doneFlag = 'cus11e_listbuild_' + key.replaceAll(' ', '_').replaceAll("'", '');
    if (Boolean(get(flags, doneFlag, false))) continue;
    if (own(STAT_BONUSES, key)) {
      const { stat, bonus } = STAT_BONUSES[key];
      if (has(meta, 'stats') && has(meta.stats, stat)) meta.stats[stat] = gdInt(meta.stats[stat]) + bonus;
      if (stat === 'wounds') {
        for (const m of get(unit, 'models', [])) {
          const oldW = gdInt(get(m, 'wounds', 1));
          const full = gdInt(get(m, 'current_wounds', oldW)) >= oldW;
          m.wounds = oldW + bonus;
          if (full) m.current_wounds = m.wounds;
        }
      }
      lines.push(`${displayName(key)} on ${unitId}: ${stat} +${bonus}`);
    }
    for (const ab of own(GRANTED_ABILITIES, key) ? GRANTED_ABILITIES[key] : []) {
      if (!has(meta, 'abilities') || !isArr(meta.abilities)) meta.abilities = [];
      let haveIt = false;
      for (const a of meta.abilities) {
        const an = isStr(a) ? a : isDict(a) ? gdStr(get(a, 'name', '')) : '';
        if (toLower(an) === toLower(ab)) haveIt = true;
      }
      if (!haveIt) {
        meta.abilities.push({ name: ab, type: 'Enhancement', description: `Granted by ${displayName(key)}.` });
        lines.push(`${displayName(key)} on ${unitId}: grants ${ab}`);
      }
    }
    if (own(GRANTED_WEAPONS, key)) {
      if (!has(meta, 'weapons') || !isArr(meta.weapons)) meta.weapons = [];
      const w = deepCopy(GRANTED_WEAPONS[key]);
      w.granted_by = displayName(key);
      let exists = false;
      for (const ow of meta.weapons) if (gdStr(get(ow, 'name', '')) === gdStr(w.name)) exists = true;
      if (!exists) {
        meta.weapons.push(w);
        lines.push(`${displayName(key)} on ${unitId}: gains the ${w.name} weapon`);
      }
    }
    if (!has(unit, 'flags')) unit.flags = {};
    unit.flags[doneFlag] = true;
  }
  return lines;
}
