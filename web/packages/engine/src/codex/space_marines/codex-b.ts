// SMCodexB.gd (scripts/codex/space_marines, 257 lines): the WP-M3b facade
// for the 24 stratagems of the eight generic Codex: Space Marines (11e)
// detachments added by WP-M2b (Terminator Storm Force, Assault Brethren,
// Gravis Linebreaker Force, Devastator Brethren, Gravis Siege Force, Tactical
// Brethren, Ironclad Champions, Tacticus Firestorm Force). The SMCodex11e
// dispatcher (codex.ts) sees this group; it delegates each row to
// SMCodexBCombat (codex-b-combat.ts) or SMCodexBAction (codex-b-action.ts),
// like Godot's _group(strat).
//
// It also implements engine hooks of its own (registerSmCodexB, sources
// "SMCodexB.<func>"): damage_minus, ap_worsen, on_unit_has_attacked,
// merge_attack_mods, grants_close_quarters, weapon_gets_close_quarters,
// is_fod_mode, fod_roll, oc_bonus, embark_blocked,
// opponent_command_window_entries, player_has_window_stratagem.

import type { Change } from '../../core/diff.ts';
import { getFactionStratagemsForPlayer } from '../../stratagems/registry.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { gstr } from '../common.ts';
import type { Dict } from '../common.ts';
import { isSmArmy, unitNumberMemo } from '../astartes/common.ts';
import * as GroupAction from './codex-b-action.ts';
import * as GroupCombat from './codex-b-combat.ts';
import type { SmCodexGroup } from './group-api.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const MARKER_EFFECT = 'custom:sm11e';

/** SMCodexB.gd:40 IDS (= SMCodexBCombat.IDS + SMCodexBAction.IDS, in Godot's detachment order). */
export const IDS: readonly string[] = [
  // Terminator Storm Force
  'tactical-dreadnought-fortitude-terminator-storm-force',
  'merciless-veterans-terminator-storm-force',
  'gunship-extraction-terminator-storm-force',
  // Assault Brethren
  'armour-of-contempt-assault-brethren',
  'duty-in-death-assault-brethren',
  'gene-wrought-might-assault-brethren',
  // Gravis Linebreaker Force
  'armoured-impact-gravis-linebreaker-force',
  'annihilating-force-gravis-linebreaker-force',
  'purgation-push-gravis-linebreaker-force',
  // Devastator Brethren
  'armour-of-contempt-devastator-brethren',
  'hail-of-vengeance-devastator-brethren',
  'storm-of-fire-devastator-brethren',
  // Gravis Siege Force
  'suppression-volleys-gravis-siege-force',
  'stand-unyielding-gravis-siege-force',
  'annihilating-force-gravis-siege-force',
  // Tactical Brethren
  'armour-of-contempt-tactical-brethren',
  'domination-fire-tactical-brethren',
  'masterful-tactics-tactical-brethren',
  // Ironclad Champions
  'adamantine-terror-ironclad-champions',
  'upstoppable-advance-ironclad-champions',
  'mercy-is-weakness-ironclad-champions',
  // Tacticus Firestorm Force
  'point-blank-brutality-tacticus-firestorm-force',
  'for-the-emperor-tacticus-firestorm-force',
  'relentless-assault-tacticus-firestorm-force',
];

/** SMCodexB.gd:75 IMPLEMENTED (every row). */
export const IMPLEMENTED: { readonly [csvId: string]: boolean } = Object.fromEntries(IDS.map((k) => [k, true]));

/** SMCodexB.handled_ids. */
export function handledIds(): string[] {
  return [...IDS];
}

/** SMCodexB._group(strat): the sub-group owning the row, or null. */
function subGroup(strat: Dict): SmCodexGroup | null {
  const csv = gstr(strat?.csv_id ?? '');
  if (GroupCombat.smCodexBCombat.ids.includes(csv)) return GroupCombat.smCodexBCombat;
  if (GroupAction.smCodexBAction.ids.includes(csv)) return GroupAction.smCodexBAction;
  return null;
}

const no = (reason: string): { ok: boolean; reason: string } => ({ ok: false, reason });

/** The group the SMCodex11e dispatcher sees (SMCodexB.gd:124-181, the group-script API). */
export const smCodexB: SmCodexGroup = {
  name: 'SMCodexB',
  ids: IDS,
  implemented: IMPLEMENTED,
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: IDS,
  aiKind: { ...GroupCombat.smCodexBCombat.aiKind, ...GroupAction.smCodexBAction.aiKind },

  eligibleTargets(env, strat, player, windowId, ctx) {
    const g = subGroup(strat);
    if (g === null || !isSmArmy(env.state, player)) return [];
    return g.eligibleTargets!(env, strat, player, windowId, ctx);
  },

  validate(env, strat, player, targetUnitId, ctx) {
    const g = subGroup(strat);
    if (g === null) return no(`${gstr(strat?.name ?? '?')} is not handled by SMCodexB`);
    if (!isSmArmy(env.state, player)) return no(`${gstr(strat?.name ?? '?')}: only a Space Marines army (Codex: Space Marines 11e) can use it`);
    return g.validate!(env, strat, player, targetUnitId, ctx);
  },

  apply(env, strat, targetUnitId, ctx) {
    const g = subGroup(strat);
    if (g === null) {
      env.ctx.logger.error(`SMCodexB: no handler for ${gstr(strat?.name ?? '?')} (${gstr(strat?.csv_id ?? '?')}) — effect NOT applied`);
      return [];
    }
    return g.apply!(env, strat, targetUnitId, ctx);
  },

  clear(env, strat, unitId) {
    const g = subGroup(strat);
    return g === null ? [] : g.clear!(env, strat, unitId);
  },

  aiScore(env, strat, player, targetUnitId, windowId, ctx) {
    const g = subGroup(strat);
    return g === null ? 0.0 : Number(g.aiScore!(env, strat, player, targetUnitId, windowId, ctx));
  },

  variantCpCost(strat, variantId) {
    const g = subGroup(strat);
    return g === null ? -1 : Math.trunc(Number(g.variantCpCost!(strat, variantId)));
  },

  variantLabel(strat, variantId) {
    const g = subGroup(strat);
    return g === null ? '' : gstr(g.variantLabel!(strat, variantId));
  },

  allowsBattleShockedTarget(env, strat, ctx) {
    const g = subGroup(strat);
    return g === null ? false : Boolean(g.allowsBattleShockedTarget!(env, strat, ctx));
  },
};

// ---------------------------------------------------------------------------
// Engine hooks (SMCodexB.gd:183-257): no-ops unless one of these stratagems
// wrote its flag.
// ---------------------------------------------------------------------------

/** TACTICAL DREADNOUGHT FORTITUDE (EffectPrimitives.get_effect_minus_damage). */
export function damageMinus(target: Dict): number {
  return GroupCombat.damageMinus(target);
}

/** ARMOUR OF CONTEMPT (EffectPrimitives.get_effect_worsen_ap). */
export function apWorsen(target: Dict): number {
  return GroupCombat.apWorsen(target);
}

/** An attacking unit has finished its attacks: TDF / ARMOUR OF CONTEMPT used against it end. */
export function onUnitHasAttacked(env: HookEnv, attackerUnitId: string): Change[] {
  return GroupCombat.onUnitHasAttacked(env, attackerUnitId);
}

/** Attack-batch modifiers (RulesEngine.ork11e_ab_mods aggregator). */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean): void {
  if (!isDict(actor) || Object.keys(actor).length === 0) return;
  GroupCombat.mergeAttackMods(env, m, actor, target, weaponProfile, isMelee);
  GroupAction.mergeAttackMods(env.state, m, actor);
}

/** True when `player` has one of these 24 stratagems offered in `windowId` (SMCodexB.gd:248). */
export function playerHasWindowStratagem(env: HookEnv, player: number, windowId: string): boolean {
  if (!isSmArmy(env.state, player)) return false;
  for (const s of getFactionStratagemsForPlayer(env.ctx, env.state, player)) {
    if (!IDS.includes(gstr(s.csv_id ?? ''))) continue;
    const windows = dictOr(s.timing).windows ?? [];
    if (Array.isArray(windows) && windows.map((w) => gstr(w)).includes(windowId)) return true;
  }
  return false;
}

/** The opponent's Command phase window entries (CommandPhase, next to command_phase_main). */
export function opponentCommandWindowEntries(env: HookEnv, activePl: number): Dict[] {
  return GroupAction.opponentCommandWindowEntries(activePl, (p, w) => playerHasWindowStratagem(env, p, w));
}

/** Register the hooks SMCodexB.gd implements itself (sources "SMCodexB.<func>"). */
export function registerSmCodexB(codex: CodexHooks): CodexHooks {
  const S = 'SMCodexB';
  codex.register('damage_minus', (_env, t) => damageMinus(t), `${S}.damage_minus`);
  codex.register('ap_worsen', (_env, t) => apWorsen(t), `${S}.ap_worsen`);
  codex.register('on_unit_has_attacked', (env, id) => onUnitHasAttacked(env, id), `${S}.on_unit_has_attacked`);
  codex.register('merge_attack_mods', (env, m, a, t, w, melee) => mergeAttackMods(env, m, a, t, w, melee), `${S}.merge_attack_mods`);
  codex.register('grants_close_quarters', (_env, u) => GroupCombat.grantsCloseQuarters(u), `${S}.grants_close_quarters`);
  codex.register('weapon_gets_close_quarters', (_env, w, u) => GroupCombat.weaponGetsCloseQuarters(w, u), `${S}.weapon_gets_close_quarters`);
  codex.register('is_fod_mode', (_env, mode) => GroupCombat.isFodMode(mode), `${S}.is_fod_mode`);
  // One `first` hook for three codex modules (FightPhase.gd:3128-3137 calls each module's fod_roll only
  // after ITS is_fod_mode): this implementation answers only for a unit in DUTY IN DEATH's mode, so the
  // hook's first-wins picks the right module (Godot: SMCodexB.fod_roll answers for any unit).
  codex.register(
    'fod_roll',
    (env, id, idx) => (gstr(dictOr(dictOr(dictOr(env.state?.units)[id]).flags)[GroupCombat.FLAG_FOD_MODE] ?? '') === GroupCombat.FOD_MODE_DUTY ? GroupCombat.fodRoll(env.state, id, idx) : undefined),
    `${S}.fod_roll`,
  );
  // Cached per (tracked state, epoch, unit): asked per model by every objective-control recompute (perf).
  codex.register('oc_bonus', (env, u) => unitNumberMemo(env.state, 'smcb:oc_bonus', u, () => GroupAction.ocBonus(env.state, u)), `${S}.oc_bonus`);
  codex.register('embark_blocked', (env, u) => GroupAction.embarkBlocked(env.state, u), `${S}.embark_blocked`);
  codex.register('opponent_command_window_entries', (env, active) => opponentCommandWindowEntries(env, active), `${S}.opponent_command_window_entries`);
  codex.register('player_has_window_stratagem', (env, player, windowId) => playerHasWindowStratagem(env, player, windowId), `${S}.player_has_window_stratagem`);
  return codex;
}
