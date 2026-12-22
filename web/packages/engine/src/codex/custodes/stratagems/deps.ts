// Engine queries the Custodes codex stratagems (CustodesCodex11e.gd + its four
// group scripts) reach in Godot through late-bound autoloads: RulesEngine
// (weapons, targeting, LoS, engagement), the live FightPhase instance
// (sequencer_11e, _ork11e_group_selected_to_fight, confirmed_attacks),
// UnitAbilityManager, MissionManager and StratagemManager.
//
// Every query has a default built from the ported modules. The weapon and
// targeting queries need the loadout resolver (a LoadoutContext): the default
// reads `ctx.data.loadout`; without it they throw UnportedRuleError (the
// engine never guesses a loadout). Tests and tools can override any query per
// context with setCustodesStratagemDeps(ctx, {...}) (a WeakMap keyed by the
// context: no module global state, one entry per engine context).

import { createAttackEnv } from '../../../attack/env.ts';
import type { EngineContext } from '../../../engine/context.ts';
import type { LoadoutContext } from '../../../data/loadout/stamping.ts';
import { getUnitWeapons } from '../../../data/loadout/stamping.ts';
import { unported } from '../../../phases/unported.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../../../rules/engagement.ts';
import { groupEligibleToFight } from '../../../rules/fight-sequencer.ts';
import type { FightSequencerState } from '../../../rules/fight-sequencer.ts';
import { unitsInEngagementRangeForFight } from '../../../rules/fight.ts';
import { getEligibleTargets } from '../../../rules/targeting.ts';
import { engagementDeps } from '../../../rules/targeting-deps.ts';
import { createTargetingMemo, hasLosToTargetUnit } from '../../../rules/visibility.ts';
import { getUnitMeleeWeapons, getWeaponProfile } from '../../../weapons/catalog.ts';
import { isTorrentWeapon } from '../../../weapons/keywords.ts';
import type { HookEnv } from '../../hooks.ts';
import type { Dict } from '../../common.ts';

export interface CustodesStratagemDeps {
  /** RulesEngine.check_units_in_engagement_range(unit1, unit2, board). */
  check_units_in_engagement_range(env: HookEnv, u1: Dict, u2: Dict, board: Dict): boolean;
  /** RulesEngine.is_unit_engaged(unit_id, board). */
  is_unit_engaged(env: HookEnv, unitId: string, board: Dict): boolean;
  /** RulesEngine.units_in_engagement_range(unit1, unit2) (static; alive models, shape-aware). */
  units_in_engagement_range(env: HookEnv, u1: Dict, u2: Dict): boolean;
  /** RulesEngine._has_los_to_target_unit(actor_id, target_id, board). */
  has_los_to_target_unit(env: HookEnv, actorId: string, targetId: string, board: Dict): boolean;
  /** RulesEngine.get_unit_weapons(unit_id, board): model id -> weapon ids. */
  get_unit_weapons(env: HookEnv, unitId: string, board: Dict): { [modelId: string]: string[] };
  /** RulesEngine.get_unit_melee_weapons(unit_id, board). */
  get_unit_melee_weapons(env: HookEnv, unitId: string, board: Dict): { [modelKey: string]: unknown[] };
  /** RulesEngine.is_torrent_weapon(weapon_id, board). */
  is_torrent_weapon(env: HookEnv, weaponId: string, board: Dict): boolean;
  /** RulesEngine.get_weapon_profile(weapon_id, board). */
  get_weapon_profile(env: HookEnv, weaponId: string, board: Dict): Dict;
  /** RulesEngine.get_eligible_targets(unit_id, board): target id -> {weapons_in_range, …}. */
  get_eligible_targets(env: HookEnv, unitId: string, board: Dict): Dict;
  /** FightPhase.sequencer_11e.group_eligible_to_fight(unit_id, state) (false when the current phase is not the Fight phase). */
  group_eligible_to_fight(env: HookEnv, unitId: string): boolean;
  /** FightPhase._ork11e_group_selected_to_fight(unit_id) (false outside the Fight phase). */
  group_selected_to_fight(env: HookEnv, unitId: string): boolean;
  /** FightPhase.confirmed_attacks (null outside the Fight phase). */
  fight_confirmed_attacks(env: HookEnv): Dict[] | null;
}

const PH_FIGHT = 10;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The live FightPhase's local state (`phase_state.fight`), or null when the current phase is not the Fight phase (Godot: `_fight_phase()` == null). */
export function fightLocal(state: Dict): Dict | null {
  if (Math.trunc(Number(state?.meta?.phase ?? -1)) !== PH_FIGHT) return null;
  const ps = state?.phase_state;
  const f = isDict(ps) ? ps.fight : undefined;
  return isDict(f) ? f : null;
}

function loadoutOf(env: HookEnv, what: string): LoadoutContext {
  const l = env.ctx.data.loadout as LoadoutContext | undefined;
  if (l === undefined || l === null) return unported('3.3 Custodes stratagems', what, 'no loadout resolver in ctx.data.loadout (or a setCustodesStratagemDeps override)');
  return l;
}

function vis(env: HookEnv) {
  return { memo: createTargetingMemo(), env };
}

/** FightPhase._fight_group_ids(unit_id): the unit plus ITS attached characters (no head lookup; FightPhase.gd:3950-3976). */
function fightGroupIds(state: Dict, unitId: string): string[] {
  if (unitId === '') return [];
  const units = isDict(state.units) ? state.units : {};
  const out: string[] = [unitId];
  const u = units[unitId];
  const ad = isDict(u) && isDict(u.attachment_data) ? u.attachment_data : {};
  for (const c of (Array.isArray(ad.attached_characters) ? ad.attached_characters : []) as unknown[]) {
    const cid = String(c);
    if (isDict(units[cid]) && Object.keys(units[cid]).length > 0) out.push(cid);
  }
  return out;
}

export const DEFAULT_CUSTODES_STRATAGEM_DEPS: CustodesStratagemDeps = Object.freeze({
  check_units_in_engagement_range: (_env: HookEnv, u1: Dict, u2: Dict, board: Dict) => checkUnitsInEngagementRange(u1, u2, board),
  is_unit_engaged: (_env: HookEnv, unitId: string, board: Dict) => isUnitEngaged(unitId, board),
  units_in_engagement_range: (_env: HookEnv, u1: Dict, u2: Dict) => unitsInEngagementRangeForFight(u1, u2),
  has_los_to_target_unit: (env: HookEnv, a: string, t: string, board: Dict) => hasLosToTargetUnit(a, t, board, vis(env)),
  get_unit_weapons: (env: HookEnv, unitId: string, board: Dict) => getUnitWeapons(unitId, board, loadoutOf(env, 'RulesEngine.get_unit_weapons')),
  get_unit_melee_weapons: (env: HookEnv, unitId: string, board: Dict) => getUnitMeleeWeapons(unitId, board, loadoutOf(env, 'RulesEngine.get_unit_melee_weapons')),
  is_torrent_weapon: (env: HookEnv, weaponId: string, board: Dict) => isTorrentWeapon(weaponId, board, { legacy: loadoutOf(env, 'RulesEngine.is_torrent_weapon').legacy }),
  get_weapon_profile: (env: HookEnv, weaponId: string, board: Dict) => getWeaponProfile(weaponId, board, { legacy: loadoutOf(env, 'RulesEngine.get_weapon_profile').legacy }) as Dict,
  get_eligible_targets: (env: HookEnv, unitId: string, board: Dict) => {
    const ae = createAttackEnv(env.ctx, env.state, loadoutOf(env, 'RulesEngine.get_eligible_targets'));
    return getEligibleTargets(unitId, board, ae.targeting) as Dict;
  },
  group_eligible_to_fight: (env: HookEnv, unitId: string) => {
    const f = fightLocal(env.state);
    if (f === null || !isDict(f.sequencer_11e)) return false;
    return groupEligibleToFight({ ctx: env.ctx, state: env.state, eng: engagementDeps(vis(env)) }, f.sequencer_11e as FightSequencerState, unitId, env.state);
  },
  group_selected_to_fight: (env: HookEnv, unitId: string) => {
    const f = fightLocal(env.state);
    if (f === null) return false;
    const sel = isDict(f._ork11e_selected_to_fight) ? f._ork11e_selected_to_fight : {};
    const fought: unknown[] = Array.isArray(f.units_that_fought) ? f.units_that_fought : [];
    for (const gid of fightGroupIds(env.state, unitId)) if (Object.hasOwn(sel, gid) || fought.map(String).includes(gid)) return true;
    return false;
  },
  fight_confirmed_attacks: (env: HookEnv) => {
    const f = fightLocal(env.state);
    if (f === null) return null;
    return Array.isArray(f.confirmed_attacks) ? (f.confirmed_attacks as Dict[]) : [];
  },
});

const OVERRIDES = new WeakMap<EngineContext, Partial<CustodesStratagemDeps>>();

/** Override some queries for one engine context (tests, tools, a phase that owns a richer answer). */
export function setCustodesStratagemDeps(ctx: EngineContext, deps: Partial<CustodesStratagemDeps>): void {
  OVERRIDES.set(ctx, { ...(OVERRIDES.get(ctx) ?? {}), ...deps });
}

export function custodesStratagemDeps(ctx: EngineContext): CustodesStratagemDeps {
  const o = OVERRIDES.get(ctx);
  return o === undefined ? DEFAULT_CUSTODES_STRATAGEM_DEPS : { ...DEFAULT_CUSTODES_STRATAGEM_DEPS, ...o };
}
