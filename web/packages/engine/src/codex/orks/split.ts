// Codex: Orks (11e) Kommandos "Taktikal Know-wotz": the 5 + 5 split before
// deployment, as the engine action ORK11E_SPLIT_UNIT (Deployment phase).
//
// Godot has no action for it: DeploymentController._maybe_offer_combat_squad_split
// (DeploymentController.gd:511-552) offers a "Split Unit?" dialog when the
// active player starts deploying an eligible unit, and its "Split" button
// calls GameState.split_unit_at_deployment (GameState.gd:1122-1219) straight
// on the live state (_on_combat_squad_split_confirmed :555-566). Here the
// dialog's checks and the split's own checks are the validation, and the
// split's in-place writes are diffs that leave the state exactly as Godot's
// (values and key order; parity: test/ork-split-unit.test.ts on
// tools/parity/export_ork_split_goldens.gd). The 10e "Combat Squads" branch of
// the same Godot function is out of scope (11e only): such a unit is refused.

import { cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { UnitStatus } from '../../state/schema.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const ORK11E_SPLIT_UNIT = 'ORK11E_SPLIT_UNIT';
const TK_FLAG = 'ork11e_ab_tk_split';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** GameState._is_taktikal_know_wotz: "Taktikal Know-wotz" (typographic or plain apostrophe). */
export function isTaktikalKnowWotz(abName: string): boolean {
  return abName.toLowerCase().replaceAll('\u2019', "'").trim() === 'taktikal know-wotz';
}

function abilityName(ab: unknown): string {
  if (typeof ab === 'string') return ab;
  if (isDict(ab)) return String(ab.name ?? '');
  return '';
}

function hasTaktikal(u: Dict): boolean {
  const abilities = isDict(u.meta) ? u.meta.abilities : undefined;
  if (!Array.isArray(abilities)) return false;
  return abilities.some((ab) => isTaktikalKnowWotz(abilityName(ab)));
}

function aliveCount(u: Dict): number {
  let n = 0;
  for (const m of Array.isArray(u.models) ? u.models : []) if (!isDict(m) || (m.alive ?? true) !== false) n += 1;
  return n;
}

/**
 * Why `unitId` cannot be split by `player` now ('' = it can): the dialog's
 * conditions (an undeployed unit of the deploying player, not already a half,
 * exactly 10 alive models, Taktikal Know-wotz) and split_unit_at_deployment's.
 */
export function splitBlockReason(state: Dict, unitId: string, player: number, deployingPlayer: number): string {
  const u = isDict(state.units) ? state.units[unitId] : undefined;
  if (unitId === '' || !isDict(u)) return `split_unit_at_deployment: unit ${unitId} not found`;
  if (Math.trunc(Number(u.owner ?? 0)) !== player || player !== deployingPlayer) return `${unitId} is not a unit of the deploying player`;
  if (u.split_from_combat_squads === true) return `${unitId} is already a split half`;
  if (!hasTaktikal(u)) return `split_unit_at_deployment: ${unitId} lacks Combat Squads / Taktikal Know-wotz ability`;
  const status = Math.trunc(Number(u.status ?? 0));
  if (status !== UnitStatus.UNDEPLOYED) return `split_unit_at_deployment: ${unitId} status is not UNDEPLOYED (got ${String(u.status)})`;
  const alive = aliveCount(u);
  if (alive !== 10) return `split_unit_at_deployment: ${unitId} has ${alive} alive models, must be exactly 10`;
  return '';
}

/** GameState.split_unit_at_deployment's writes as diffs: the source keeps models 0-4, a new sibling takes 5-9. */
export function splitDiffs(state: Dict, unitId: string): { diffs: Change[]; siblingId: string; log: string } {
  const units = state.units as Dict;
  const source = units[unitId] as Dict;
  let siblingId = `${unitId}_SPLIT`;
  let idx = 1;
  while (has(units, siblingId)) siblingId = `${unitId}_SPLIT${idx++}`;
  const models = (Array.isArray(source.models) ? source.models : []) as unknown[];
  // var sibling = _deep_copy_dict(source): taken before any write to the source.
  const sibling = cloneValue(source) as Dict;
  sibling.id = siblingId;
  sibling.squad_id = siblingId;
  const siblingModels: unknown[] = [];
  let i = 0;
  for (const m of models.slice(5, 10)) {
    i += 1;
    const nm = isDict(m) ? (cloneValue(m) as Dict) : m;
    if (isDict(nm)) nm.id = `m${i}`;
    siblingModels.push(nm);
  }
  sibling.models = siblingModels;
  sibling.split_from_combat_squads = true;
  sibling.split_sibling_of = unitId;
  const baseName = isDict(source.meta) && has(source.meta, 'name') ? source.meta.name : unitId;
  if (!isDict(sibling.meta)) sibling.meta = {};
  sibling.meta.display_name = `${String(baseName)} (Combat Squad B)`;
  if (!has(sibling, 'flags')) sibling.flags = {};
  sibling.flags[TK_FLAG] = 'found_em';
  sibling.meta.display_name = `${String(baseName)} (Found 'Em!)`;
  const diffs: Change[] = [
    { op: 'set', path: `units.${unitId}.models`, value: models.slice(0, 5).map((m) => cloneValue(m)) },
    { op: 'set', path: `units.${unitId}.split_from_combat_squads`, value: true },
    { op: 'set', path: `units.${unitId}.split_sibling_id`, value: siblingId },
    { op: 'set', path: `units.${unitId}.meta.display_name`, value: `${String(baseName)} (Combat Squad A)` },
  ];
  if (!has(source, 'flags')) diffs.push({ op: 'set', path: `units.${unitId}.flags`, value: {} });
  diffs.push({ op: 'set', path: `units.${unitId}.flags.${TK_FLAG}`, value: 'bomb_squig' });
  diffs.push({ op: 'set', path: `units.${unitId}.meta.display_name`, value: `${String(baseName)} (Bomb Squig)` });
  diffs.push({ op: 'set', path: `units.${siblingId}`, value: sibling });
  const log = `GameState: T-026 split ${unitId} into ${unitId} + ${siblingId} (5+5 models) — Taktikal Know-wotz: ${unitId} has Bomb Squig, ${siblingId} has Found 'Em!`;
  return { diffs, siblingId, log };
}

/** ORK11E_SPLIT_UNIT {unit_id, player}: the units the deploying player can split now (for the prompt). */
export function splitCandidates(state: Dict, deployingPlayer: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(isDict(state.units) ? state.units : {})) if (splitBlockReason(state, uid, deployingPlayer, deployingPlayer) === '') out.push(uid);
  return out;
}
