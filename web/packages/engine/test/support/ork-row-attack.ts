// Shared wiring for the test/ork-row-*.test.ts files (W12-3: the Ork datasheet
// abilities the parity audit lists as "Present, untested", rows 27-33 of
// .llm/orks-custodes-parity-audit.md). Same fixture and attack-pipeline entry
// points as test/ork-detachments-11e.test.ts (resolveShoot = the auto-resolve
// copy, resolveShootUntilWounds = the interactive staged copy,
// resolveMeleeAttacks), with every codex module registered as a game does.
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../../src/core/index.ts';
import { loadSave } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';
import { registerCodexModules } from '../../src/codex/index.ts';
import type { HookEnv } from '../../src/codex/hooks.ts';
import { createAttackEnv } from '../../src/attack/env.ts';
import type { AttackEnv } from '../../src/attack/env.ts';
import { resolveShoot, resolveShootUntilWounds } from '../../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../../src/attack/melee.ts';
import { GodotRng, SeedSource } from '../../src/rng/index.ts';
import { getUnitMeleeWeapons, getUnitWeapons, getWeaponProfile } from '../../src/weapons/index.ts';
import { loadoutCtx, legacy } from './targeting-deps.ts';
import { DATA } from './stratagem-goldens.ts';

export type Dict = { [k: string]: any };

export const PHASE_SHOOTING = 8;
export const PHASE_CHARGE = 9;
export const PHASE_FIGHT = 10;
export const PX = 40.0;

const FIXTURE = new URL('../../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url);

export const LOG: string[] = [];
const logger = { debug: (m: string) => void LOG.push(m), info: (m: string) => void LOG.push(m), warn: () => {}, error: () => {} };
export const codex = registerCodexModules();
export const ctx = createContext({ registry: new PhaseRegistry([]), data: DATA, codex, logger, seeds: new SeedSource({ testModeSeed: 4242 }) });
export const loadout = loadoutCtx();

/** The o34 board (War Horde Orks P1 vs Lions of the Emperor Custodes P2), P1's Shooting phase of round 2. */
export function reload(): Dict {
  const r = loadSave(readFileSync(FIXTURE.pathname), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  const s = r.state as unknown as Dict;
  setTurn(s, 2, 1, PHASE_SHOOTING);
  return s;
}

export const env = (s: Dict): HookEnv => ({ ctx, state: s });
export const aenv = (board: Dict): AttackEnv => createAttackEnv(ctx, board, loadout);
export const u = (s: Dict, id: string): Dict => s.units[id] ?? {};
export function flags(s: Dict, id: string): Dict {
  const x = u(s, id);
  if (!x.flags) x.flags = {};
  return x.flags;
}
export function setTurn(s: Dict, round: number, active: number, phase: number): void {
  s.meta.battle_round = round;
  s.meta.active_player = active;
  s.meta.phase = phase;
}
/** Models of `uid` in a row centred on (x, y) inches, `spacing` inches apart. */
export function placeUnit(s: Dict, uid: string, x: number, y: number, spacing = 1.6): void {
  const models: Dict[] = u(s, uid).models ?? [];
  const n = models.length;
  for (let i = 0; i < n; i++) models[i].position = { x: Math.fround((x + (i - (n - 1) / 2) * spacing) * PX), y: Math.fround(y * PX) };
}
export const abilityNames = (s: Dict, uid: string): string[] => ((u(s, uid).meta?.abilities ?? []) as unknown[]).map((a) => (typeof a === 'string' ? a : String((a as Dict)?.name ?? '')));
export function addAbility(s: Dict, uid: string, name: string): void {
  const m = u(s, uid).meta;
  m.abilities = [...(m.abilities ?? []), { name, type: 'Datasheet' }];
}
export function removeAbility(s: Dict, uid: string, name: string): void {
  const m = u(s, uid).meta;
  m.abilities = ((m.abilities ?? []) as unknown[]).filter((a) => (typeof a === 'string' ? a : String((a as Dict)?.name ?? '')) !== name);
}
export function rangedWeapon(s: Dict, uid: string, part = ''): string {
  const w = getUnitWeapons(uid, s, loadout);
  for (const mid of Object.keys(w)) for (const wid of w[mid]) if (part === '' || String(wid).toLowerCase().includes(part.toLowerCase())) return String(wid);
  return '';
}
export function meleeWeapon(s: Dict, uid: string, part = ''): string {
  const w = getUnitMeleeWeapons(uid, s, loadout);
  for (const mid of Object.keys(w)) for (const wn of w[mid]) if (part === '' || String(wn).toLowerCase().includes(part.toLowerCase())) return String(wn);
  return '';
}
export const profile = (s: Dict, wid: string): Dict => getWeaponProfile(wid, s, { legacy }) as Dict;
export function assign(board: Dict, uid: string, wid: string, tid: string): Dict {
  const modelIds: string[] = [];
  const w = getUnitWeapons(uid, board, loadout);
  for (const mid of Object.keys(w)) if (w[mid].includes(wid)) modelIds.push(String(mid));
  return { weapon_id: wid, target_unit_id: tid, model_ids: modelIds };
}
export const auto = (board: Dict, uid: string, a: Dict, seed: number): Dict => resolveShoot(aenv(board), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [a] } }, board, new GodotRng(BigInt(seed))) as unknown as Dict;
export const interactive = (board: Dict, uid: string, a: Dict, seed: number): Dict =>
  resolveShootUntilWounds(aenv(board), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [a] } }, board, new GodotRng(BigInt(seed))) as unknown as Dict;
export const melee = (board: Dict, uid: string, tid: string, weapon: string, seed: number): Dict => {
  const rng = new SeedSource({ testModeSeed: seed }).newRng();
  return resolveMeleeAttacks(aenv(board), { type: 'FIGHT', actor_unit_id: uid, payload: { assignments: [{ attacker: uid, target: tid, weapon }] } }, board, rng) as unknown as Dict;
};
export function block(res: Dict, name: string): Dict {
  for (const d of res.dice ?? []) if (String(d.context ?? '') === name) return d;
  return {};
}
export function blocks(res: Dict, names: string[]): Dict[] {
  return ((res.dice ?? []) as Dict[]).filter((d) => names.includes(String(d.context ?? '')));
}
export const ledgerHas = (blk: Dict, needle: string): boolean => (blk.modifier_ledger ?? []).some((e: unknown) => JSON.stringify(e).includes(needle));
export const ledgerEntry = (blk: Dict, needle: string): Dict | undefined => (blk.modifier_ledger ?? []).find((e: unknown) => JSON.stringify(e).includes(needle)) as Dict | undefined;
