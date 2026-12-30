// What a NEW web game changes in the state it was built with: the rules fixes this build has (defects.ts) and army data that
// gives a unit a rule its datasheet does not print. The army files and the converter are shared with Godot and stay as they
// are; a game carries its corrected units in its own state, so loads, resumes and replays never drift.
import { rulesProfileChange } from './defects.ts';

type Dict = Record<string, unknown>;

/**
 * Adeptus Custodes datasheets WITHOUT "Martial Ka'tah" (Wahapedia wh40k11ed, checked 2026-12-30): every ANATHEMA PSYKANA
 * unit, and these vehicles. Army rule: only "friendly ADEPTUS CUSTODES units with this ability are readied".
 * The converter puts a faction's army rule on all its units.
 */
const NO_KATAH = new Set(['venerable land raider', 'caladius grav-tank', 'caladius annihilator grav-tank', 'coronus grav-carrier', 'pallas grav-attack', 'orion assault dropship', 'ares gunship']);

const nameOf = (a: unknown): string => String(typeof a === 'object' && a !== null ? (a as Dict).name : a).replace(/’/g, "'");

function unprintedAbilities(state: unknown): { op: 'set'; path: string; value: unknown }[] {
  const out: { op: 'set'; path: string; value: unknown }[] = [];
  for (const [id, u] of Object.entries(((state as Dict).units ?? {}) as Record<string, Dict>)) {
    const meta = (u.meta ?? {}) as Dict;
    const words = ((meta.keywords ?? []) as unknown[]).map((k) => String(k).toUpperCase());
    if (!words.includes('ANATHEMA PSYKANA') && !(words.includes('ADEPTUS CUSTODES') && NO_KATAH.has(String(meta.name).toLowerCase()))) continue;
    const abilities = (meta.abilities ?? []) as unknown[];
    const printed = abilities.filter((a) => nameOf(a) !== "Martial Ka'tah");
    if (printed.length < abilities.length) out.push({ op: 'set', path: `units.${id}.meta.abilities`, value: printed });
  }
  return out;
}

/** The changes to apply to the state of a new web game (buildNewGame) before it starts. */
export function newGameChanges(state: unknown): { op: 'set'; path: string; value: unknown }[] {
  return [...rulesProfileChange(), ...unprintedAbilities(state)];
}
