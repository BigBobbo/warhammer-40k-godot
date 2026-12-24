// The scenario helper scripts (40k/tests/helpers/*_scen.gd) the windowed
// scenarios `load(...)` in their execute_script steps, ported for the engine
// harness (Y2, Phase 7 whole-scenario passes). Only what a helper does to the
// GAME (state writes as setup privileges, phase actions, state reads) is ported;
// a helper method that drives or reads the UI is not, and the classifier keeps
// a script that calls one as a UI step (cut / dropped), as before.
//
//   cus11e_c5_scen.gd (WP-C5 Custodes stratagems), sm11e_m3a / sm11e_m3b (WP-M3a/b SM
//   stratagems), sw11e_s3_scen.gd (WP-S3 SW), sm11e_m2b_scen.gd (WP-M2b SM detachments)
//
// The classifier asks `portableHelperScript(src)`: a script counts as an engine
// script only when every load() names a ported helper, every method it calls on
// one is in that helper's ENGINE set, and `tree` appears only as the
// `var main = tree.current_scene` header line with `main` unused.

import { pileInInches as custodesPileInInches } from '../../../src/codex/custodes/stratagems/fight.ts';
import { Phase, UNIT_STATUS_NAMES } from '../../../src/state/schema.ts';
import { getUnitWeapons } from '../../../src/data/loadout/stamping.ts';
import type { LoadoutContext } from '../../../src/data/loadout/stamping.ts';
import { getWeaponProfile } from '../../../src/weapons/catalog.ts';
import { applyStateChanges } from '../../../src/core/index.ts';
import { ork11eAbMods } from '../../../src/attack/faction.ts';
import type { EngineContext, State } from '../../../src/core/index.ts';
import { getFactionStratagemsForPlayer, loadAllFactionStratagemsDiffs } from '../../../src/stratagems/registry.ts';
import { createAttackEnv } from '../../../src/attack/env.ts';
import { CloseQuartersShooting } from '../../../src/rules/shootingtypes/close-quarters.ts';
import { getEligibleTargets } from '../../../src/rules/targeting.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../../../src/engine/windows/state.ts';
import { applyTokenLoadoutStamping } from '../../../src/replay/godot-ui-effects.ts';
import { applyKeywordGrants as orkApplyKeywordGrants } from '../../../src/codex/orks/detachments.ts';
import * as orkDet from '../../../src/codex/orks/detachments.ts';
import * as orkCombat from '../../../src/codex/orks/abilities-combat.ts';
import * as orkHelpers from '../../../src/codex/orks/abilities-helpers.ts';
import * as orkAb from '../../../src/codex/orks/abilities.ts';
import * as orkArmy from '../../../src/codex/orks/army-rules.ts';
import * as orkEnh from '../../../src/codex/orks/enhancements.ts';
import * as orkMove from '../../../src/codex/orks/stratagems/movement.ts';
import { enhPsykerLevel } from '../../../src/codex/orks/abilities-bridge.ts';
import { groupWithinObjectiveRange, modelToUnitInches } from '../../../src/rules/reactive-move.ts';
import type { MoveEnv } from '../../../src/rules/movetypes/common.ts';
import type { HookEnv } from '../../../src/codex/hooks.ts';
import { unitIsHidden as smUnitIsHidden } from '../../../src/codex/space_marines/codex-a-combat.ts';
import { noteStateWrite } from '../../../src/core/epoch.ts';
import * as CustodesCodex from '../../../src/codex/custodes/stratagems/index.ts';
import { chargeRollModifier as custodesChargeRollModifier } from '../../../src/codex/custodes/stratagems/other.ts';
import { ignoresBsWorsening as custodesIgnoresBsWorsening, modifyAp as custodesModifyAp, rangedStrengthBonus as custodesRangedStrengthBonus, singleRerollAvailable as custodesSingleRerollAvailable } from '../../../src/codex/custodes/stratagems/shooting.ts';
import { ignoresMovePenalties as custodesIgnoresMovePenalties } from '../../../src/codex/custodes/stratagems/movement.ts';
import { meleeLethalHits as custodesMeleeLethalHits } from '../../../src/codex/custodes/stratagems/fight.ts';
import { isReadied as custodesIsReadied } from '../../../src/codex/custodes/katah.ts';
import { hasEffectAdvanceAndCharge, hasEffectAdvanceAndShoot, hasEffectFallBackAndCharge, hasEffectFallBackAndShoot } from '../../../src/effects/query.ts';
import * as SmCodex from '../../../src/codex/space_marines/codex.ts';
import { fodRoll as smBFodRoll } from '../../../src/codex/space_marines/codex-b-combat.ts';
import { embarkBlocked as smBEmbarkBlocked } from '../../../src/codex/space_marines/codex-b-action.ts';
import * as SmDetB from '../../../src/codex/space_marines/detachments-b.ts';
import { groupHas as smCGroupHas } from '../../../src/codex/space_marines/abilities-c.ts';
import { snaredObjectives as smSnaredObjectives } from '../../../src/codex/space_marines/codex-a-command.ts';
import * as SwCodex from '../../../src/codex/space_wolves/codex.ts';
import { chargeRerollSource as swChargeRerollSource } from '../../../src/codex/space_wolves/detachments.ts';
import { applyListBuild as swEnhApplyListBuild } from '../../../src/data/army/listbuild/sw-enhancements.ts';
import { activeDoctrines as astActiveDoctrines, doctrineActive as astDoctrineActive, groupInObjectiveRange as astGroupInObjectiveRange, groupInRangeOfAnyObjective as astGroupInRangeOfAnyObjective, isEngaged as astIsEngaged, objectiveById as astObjectiveById, objectiveSecuredBy as astObjectiveSecuredBy } from '../../../src/codex/astartes/common.ts';
import { curseSource as swCurseSource, doctrineAvailable as swDoctrineAvailable } from '../../../src/codex/astartes/doctrines.ts';
import { objectiveController as custodesObjectiveController, objectiveSecuredBy as custodesObjectiveSecuredBy } from '../../../src/codex/custodes/stratagems/common.ts';
import { ConsolidationMove } from '../../../src/rules/movetypes/fight-moves.ts';
import { fightMoveEnv } from '../../../src/phases/fight/preview.ts';
import { getMoveType } from '../../../src/rules/movetypes/registry.ts';
import * as CustodesDet from '../../../src/codex/custodes/detachments.ts';
import * as CustodesEnh from '../../../src/codex/custodes/enhancements.ts';
import { UnsupportedScript } from './gdscript.ts';
import type { HostObject } from './gdscript.ts';

type Dict = { [key: string]: any };

/** What a helper needs of the harness run (ScenarioRun). */
export interface HelperRun {
  readonly ctx: EngineContext;
  readonly state: State;
  execute(action: Dict): Dict;
  phaseProperty(name: string): unknown;
  /** The phase instance host object (PhaseManager.get_current_phase_instance()). */
  phaseObject(): HostObject;
  /** AIDecisionMaker._compute_charge_move, injected (ScenarioUiHooks.chargeMove; the engine cannot import @w40k/ai). */
  chargeMove?: ChargeMoveHook;
}

export type ChargeMoveHook = (ctx: EngineContext, snapshot: State, unitId: string, rolled: number, targets: string[], player: number, actionType: string) => Dict;

/**
 * AIDecisionMaker (the autoload and res://scripts/AIDecisionMaker.gd): only the static _compute_charge_move(snapshot,
 * unit_id, rolled, targets, player, action_type = "APPLY_CHARGE_MOVE") the scenarios use for the charge tools' move.
 */
export function aiDecisionMakerHost(run: Pick<HelperRun, 'ctx' | 'chargeMove'>): HostObject {
  return {
    __host: 'AIDecisionMaker',
    getMember: (n) => { throw new UnsupportedScript(`AIDecisionMaker.${n}`); },
    callMethod: (n, a) => {
      if (n !== '_compute_charge_move') throw new UnsupportedScript(`AIDecisionMaker.${n}()`);
      if (!run.chargeMove) throw new UnsupportedScript('AIDecisionMaker._compute_charge_move: no AI charge-move solver injected (run-all injects @w40k/ai/move/charge-move)');
      return run.chargeMove(run.ctx, a[0] as State, String(a[1]), Number(a[2]), ((a[3] ?? []) as unknown[]).map(String), Number(a[4]), a.length > 5 ? String(a[5]) : 'APPLY_CHARGE_MOVE');
    },
  };
}

const PX = 40.0;
const HELPER_ROOT = 'res://tests/helpers/';

interface HelperSpec {
  /** Methods ported (the script is an engine script when it calls only these). */
  engine: ReadonlySet<string>;
  /** Methods that only read the UI (GameEventLog, dialogs): a script calling one with an expectation is a dropped UI read. */
  uiRead: ReadonlySet<string>;
  make(run: HelperRun): HostObject;
}

// ── the shared helper body (cus11e_c5 / sm11e_m3a / sm11e_m3b / sw11e_s3 / sm11e_m2b) ──

type Fn = (...a: any[]) => unknown;

function helperBase(run: HelperRun, name: string): { [m: string]: Fn } & { _refresh: () => null } {
  const units = (): Dict => run.state.units as Dict;
  const unit = (uid: string): Dict => (units()[uid] ?? {}) as Dict;
  const loadout = (): LoadoutContext => {
    const l = run.ctx.data.loadout as LoadoutContext | undefined;
    if (!l) throw new UnsupportedScript('no loadout resolver in ctx.data.loadout');
    return l;
  };
  const weapons = (uid: string): { [mid: string]: string[] } => getUnitWeapons(uid, run.state as Dict, loadout());
  // Main._recreate_unit_visuals: the tokens stamp their resolved loadout (TokenVisual) again.
  const refresh = (): null => {
    applyTokenLoadoutStamping(run.state, loadout());
    return null;
  };
  const pos = (m: Dict): { x: number; y: number } => ({ x: Number(m.position.x), y: Number(m.position.y) });
  const errOf = (r: Dict): string => String(r.error ?? r.errors ?? 'failed');
  const prop = (n: string): unknown => {
    try {
      return run.phaseProperty(n);
    } catch (e) {
      if (e instanceof UnsupportedScript) return undefined;
      throw e;
    }
  };
  const diceLog = (): Dict[] => ((prop('dice_log') ?? []) as unknown[]).filter((b): b is Dict => b !== null && typeof b === 'object' && !Array.isArray(b));
  const lastDice = (pred: (b: Dict) => boolean): Dict => {
    let out: Dict = {};
    for (const b of diceLog()) if (pred(b)) out = b;
    return out;
  };
  const pending = (): Dict | null => (hasPendingStratagemWindow(run.state) ? (getPendingStratagemWindow(run.state) as Dict) : null);
  const declineWhile = (cond: (w: Dict) => boolean, max: number): number => {
    let n = 0;
    for (let w = pending(); w !== null && cond(w) && n < max; w = pending()) {
      run.execute({ type: 'DECLINE_WINDOW_STRATAGEM', player: Math.trunc(Number(w.player ?? 0)), window_id: String(w.window_id ?? '') });
      n++;
    }
    return n;
  };
  const eligibleWeapons = (shooter: string, target: string): string[] => {
    const deps = createAttackEnv(run.ctx, structuredClone(run.state) as Dict, loadout()).targeting;
    const elig = getEligibleTargets(shooter, structuredClone(run.state) as Dict, deps);
    return Object.prototype.hasOwnProperty.call(elig, target) ? [...elig[target].weapons_in_range] : [];
  };
  const loadStratagems = (p: string): void => {
    applyStateChanges(run.state, loadAllFactionStratagemsDiffs(run.ctx, run.state).filter((c) => !c.path.startsWith('stratagem_manager.player_faction_stratagems.') || c.path.endsWith(`.${p}`)) as never);
  };
  const setCommon = (opts: Dict): void => {
    for (const [cp, v] of Object.entries((opts.cp ?? {}) as Dict)) (run.state.players as Dict)[String(cp)].cp = Math.trunc(Number(v));
    for (const [uid, fl] of Object.entries((opts.flags ?? {}) as Dict)) for (const [k, v] of Object.entries(fl as Dict)) units()[uid].flags[k] = v;
  };
  const moveTo = (uid: string, x: number, y: number): boolean => {
    const placed = ((unit(uid).models ?? []) as Dict[]).filter((m) => m.position != null);
    if (placed.length === 0) return false;
    const cx = placed.reduce((a, m) => a + pos(m).x, 0) / placed.length;
    const cy = placed.reduce((a, m) => a + pos(m).y, 0) / placed.length;
    const dx = x * PX - cx;
    const dy = y * PX - cy;
    for (const m of placed) m.position = { x: pos(m).x + dx, y: pos(m).y + dy };
    refresh();
    return true;
  };
  return {
    _refresh: refresh,
    _units: units as Fn,
    _loadStratagems: loadStratagems as Fn,
    _setCommon: setCommon as Fn,
    _weapons: weapons as Fn,
    _loadout: loadout as Fn,
    _errOf: errOf as Fn,
    _eligibleWeapons: eligibleWeapons as Fn,
    _lastDice: lastDice as Fn,
    phase: () => run.phaseObject(),
    refresh,
    unit: (uid: string) => units()[uid] ?? {},
    keywords: (uid: string) => ((unit(uid).meta ?? {}) as Dict).keywords ?? [],
    flag: (uid: string, key: string) => ((unit(uid).flags ?? {}) as Dict)[key] ?? null,
    alive: (uid: string) => ((unit(uid).models ?? []) as Dict[]).filter((m) => m.alive !== false).length,
    wounds: (uid: string) => ((unit(uid).models ?? []) as Dict[]).filter((m) => m.alive !== false).reduce((a, m) => a + Math.trunc(Number(m.current_wounds ?? m.wounds ?? 1)), 0),
    window_id: () => String(pending()?.window_id ?? ''),
    decider: () => Math.trunc(Number(run.phaseObject().callMethod!('get_pending_stratagem_window_decider', []))),
    offered: (sid: string) => {
      for (const o of (pending()?.offers ?? []) as Dict[]) if (String(o.stratagem_id ?? '') === sid) return ((o.targets ?? []) as Dict[]).map((t) => String(t.unit_id ?? ''));
      return [];
    },
    sid: (player: number, csv: string) => {
      for (const st of getFactionStratagemsForPlayer(run.ctx, run.state, Math.trunc(Number(player)))) if (String(st.csv_id ?? '') === csv) return String(st.id);
      return '';
    },
    shift: (uid: string, dx: number, dy: number) => {
      for (const m of (unit(uid).models ?? []) as Dict[]) if (m.position != null) m.position = { x: pos(m).x + dx * PX, y: pos(m).y + dy * PX };
      refresh();
      return true;
    },
    move_to: moveTo,
    // STAGE_MODEL_MOVE per model (front first) by (dx, dy) inches, then CONFIRM_UNIT_MOVE.
    move: (uid: string, dx: number, dy: number, confirm = true) => {
      const entries = ((unit(uid).models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position != null);
      entries.sort((a, b) => pos(b).x * dx + pos(b).y * dy - (pos(a).x * dx + pos(a).y * dy));
      for (const m of entries) {
        const p = pos(m);
        const r = run.execute({ type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, payload: { model_id: String(m.id), dest: [p.x + dx * PX, p.y + dy * PX] } });
        if (!r.success) return `stage ${m.id}: ${errOf(r)}`;
      }
      if (!confirm) return true;
      const c = run.execute({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, payload: {} });
      return c.success ? true : `confirm: ${errOf(c)}`;
    },
    // SHOOT with every weapon of `shooter` that reaches `target` (optionally only ids containing `contains`).
    shoot: (shooter: string, target: string, contains = '') => {
      const inRange = eligibleWeapons(shooter, target);
      const per = new Map<string, string[]>();
      const uw = weapons(shooter);
      for (const mid of Object.keys(uw)) for (const wid of uw[mid]) if (inRange.includes(wid) && (contains === '' || String(wid).includes(contains))) per.set(wid, [...(per.get(wid) ?? []), mid]);
      const asg = [...per].map(([wid, mids]) => ({ weapon_id: wid, target_unit_id: target, model_ids: mids }));
      if (asg.length === 0) return `${shooter} cannot target ${target}`;
      const r = run.execute({ type: 'SHOOT', actor_unit_id: shooter, player: Math.trunc(Number(unit(shooter).owner)), payload: { assignments: asg } });
      return r.success ? true : errOf(r);
    },
    // ASSIGN_TARGET (the first weapon in range) + CONFIRM_TARGETS.
    assign_and_confirm: (player: number, uid: string, tid: string) => {
      const inRange = eligibleWeapons(uid, tid);
      if (inRange.length === 0) return `${uid} cannot target ${tid}`;
      const wid = inRange[0];
      const w = weapons(uid);
      const modelIds = Object.keys(w).filter((mid) => w[mid].includes(wid)).map(String);
      let r = run.execute({ type: 'ASSIGN_TARGET', actor_unit_id: uid, player, payload: { weapon_id: wid, target_unit_id: tid, model_ids: modelIds } });
      if (!r.success) return `assign: ${errOf(r)}`;
      r = run.execute({ type: 'CONFIRM_TARGETS', player });
      return r.success ? true : `confirm: ${errOf(r)}`;
    },
    decline_others: (player: number) => declineWhile((w) => Math.trunc(Number(w.player ?? 0)) !== Number(player), 6),
    decline_until_window: (windowId: string) => declineWhile((w) => String(w.window_id ?? '') !== windowId, 8),
    dice: (context: string, uid = '') =>
      lastDice((b) => String(b.context ?? '') === context && (uid === '' || String(b.attacker_unit_id ?? b.unit_id ?? b.actor_unit_id ?? uid) === uid)),
    ledger_names: (context: string, source: string) => diceLog().some((b) => String(b.context ?? '') === context && ((b.modifier_ledger ?? []) as Dict[]).some((e) => String(e.source ?? '') === source)),
    ledger_has: (context: string, source: string) => diceLog().some((b) => String(b.context ?? '') === context && ((b.modifier_ledger ?? []) as Dict[]).some((e) => String(e.source ?? '').includes(source))),
    charge_roll: (uid: string) => lastDice((d) => String(d.context ?? '') === 'charge_roll' && String(d.unit_id ?? '') === uid),
    // Names the Fire Overwatch dialog for a click (UI only; its Decline is a mapped no-op at 11e).
    tag_prompts: () => [],
    // frame(x, y, z) (Z5): Main's camera framed on a board point (view only); true, as Main always has its camera.
    frame: () => true,
    // Declines any prompt not under test with the action its dialog sends.
    settle: () => {
      const done: string[] = [];
      const active = Number(run.state.meta.active_player);
      const on = (n: string): boolean => prop(n) === true;
      for (let i = 0; i < 6; i++) {
        if (on('_awaiting_fire_overwatch') || on('_awaiting_overwatch_decision')) {
          run.execute({ type: 'DECLINE_FIRE_OVERWATCH', player: Math.trunc(Number(prop('_fire_overwatch_player') ?? 0)) });
          done.push('fire_overwatch');
        } else if (name === 'cus11e_c5_scen.gd' && on('awaiting_fire_overwatch')) {
          run.execute({ type: 'DECLINE_FIRE_OVERWATCH', player: 3 - active });
          done.push('fire_overwatch');
        } else if (on('_awaiting_reroll_decision')) {
          run.execute({ type: 'DECLINE_COMMAND_REROLL' });
          done.push('command_reroll');
        } else if (name === 'cus11e_c5_scen.gd' && on('awaiting_reroll_decision')) {
          run.execute({ type: 'DECLINE_COMMAND_REROLL', player: active });
          done.push('command_reroll');
        } else if (name === 'cus11e_c5_scen.gd' && on('awaiting_ability_reroll')) {
          run.execute({ type: 'DECLINE_ABILITY_REROLL', player: active });
          done.push('ability_reroll');
        } else if (on('_awaiting_krump_and_run')) {
          run.execute({ type: 'DECLINE_KRUMP_AND_RUN' });
          done.push('krump_and_run');
        } else if (on('_awaiting_scatter')) {
          run.execute({ type: 'DECLINE_SCATTER' });
          done.push('scatter');
        } else break;
      }
      return done;
    },
    // FightPhase: mark every fighter as fought, then END_FIGHT until the consolidation step is ACTIVE.
    to_consolidation: () => {
      const ph = run.phaseObject();
      const seq = ph.getMember('sequencer_11e') as HostObject | null;
      if (seq === null || !seq.callMethod) throw new UnsupportedScript('to_consolidation outside the 11e Fight phase');
      for (const uid of Object.keys(units())) if (seq.callMethod('eligible_to_fight', [uid, run.state]) === true) seq.callMethod('mark_fought', [uid, run.state]);
      const ACTIVE = 1;
      for (let i = 0; i < 4; i++) {
        if (Number(prop('consolidation_step_11e')) === ACTIVE) break;
        run.execute({ type: 'END_FIGHT', player: Math.trunc(Number(run.state.meta.active_player)) });
      }
      return Number(prop('consolidation_step_11e')) === ACTIVE;
    },
  };
}

function hostOf(name: string, methods: { [m: string]: Fn }): HostObject {
  return {
    __host: name,
    getMember: (n) => {
      if (n === 'PX') return PX;
      throw new UnsupportedScript(`${name}.${n}`);
    },
    callMethod: (n, a) => {
      const f = n.startsWith('_') ? undefined : methods[n];
      if (!f) throw new UnsupportedScript(`${name}.${n}() is not ported (UI or codex internals)`);
      return f(...a);
    },
  };
}

/**
 * CustodesCodex11e.gd as a script sees it (cus11e_c5_scen.gd codex() / load of the codex): its read queries over the
 * ported groups (src/codex/custodes/stratagems), each the façade CustodesCodex11e.gd has, and its HIT_ / WOUND_ bits.
 * `board` arguments (GameState.state) are the live state the env carries.
 */
const CUSTODES_CODEX_METHODS = ['pile_in_inches', 'modify_ap', 'hit_roll_effects', 'apply_hit_bits', 'wound_roll_effects', 'apply_wound_bits', 'bonus_attacks_per_model', 'melee_lethal_hits', 'charge_roll_modifier', 'ignores_bs_worsening', 'ranged_strength_bonus', 'ignores_move_penalties', 'grants'];
const CUSTODES_CODEX_CONSTANTS: { readonly [n: string]: number } = { HIT_REROLL_ONES: CustodesCodex.HIT_REROLL_ONES, HIT_PLUS_ONE: CustodesCodex.HIT_PLUS_ONE, HIT_MINUS_ONE: CustodesCodex.HIT_MINUS_ONE, WOUND_PLUS_ONE: CustodesCodex.WOUND_PLUS_ONE, WOUND_MINUS_ONE: CustodesCodex.WOUND_MINUS_ONE };
function custodesCodexHost(run: Pick<HelperRun, 'ctx' | 'state'>): HostObject {
  const env = () => ({ ctx: run.ctx, state: run.state as Dict });
  const methods: { [m: string]: Fn } = {
    // grants(unit, what) (AI3): the turn-long stratagem grants (GroupMovement.grants / GroupShooting.grants_ranged_assault).
    grants: (u: Dict, what: string) => CustodesCodex.grants(u, String(what)),
    // modify_ap(ap, attacker, target) -> GroupShooting.modify_ap (the attacker is unused there)
    modify_ap: (ap: number, _attacker: Dict, target: Dict) => custodesModifyAp(env(), Math.trunc(Number(ap)), target),
    hit_roll_effects: (attacker: Dict, target: Dict, melee: boolean) => CustodesCodex.hitRollEffects(env(), attacker, target, !!melee),
    apply_hit_bits: (bits: number, attacker: Dict, target: Dict, melee: boolean, _board: Dict, ledger: unknown) => CustodesCodex.applyHitBits(env(), Math.trunc(Number(bits)), attacker, target, !!melee, ledger),
    wound_roll_effects: (attacker: Dict, target: Dict, melee: boolean, st: number, t: number) => CustodesCodex.woundRollEffects(env(), attacker, target, !!melee, Math.trunc(Number(st)), Math.trunc(Number(t))),
    apply_wound_bits: (bits: number, attacker: Dict, target: Dict, melee: boolean, st: number, t: number, ledger: unknown) => CustodesCodex.applyWoundBits(env(), Math.trunc(Number(bits)), attacker, target, !!melee, Math.trunc(Number(st)), Math.trunc(Number(t)), ledger),
    bonus_attacks_per_model: (attacker: Dict, target: Dict, profile: Dict, torrent: boolean, melee: boolean) => CustodesCodex.bonusAttacksPerModel(env(), attacker, target, profile ?? {}, !!torrent, !!melee),
    melee_lethal_hits: (attacker: Dict, target: Dict) => custodesMeleeLethalHits(run.state as Dict, attacker, target),
    charge_roll_modifier: (u: Dict, base: number) => custodesChargeRollModifier(env(), u, Math.trunc(Number(base))),
    ignores_bs_worsening: (attacker: Dict, melee: boolean) => custodesIgnoresBsWorsening(attacker, !!melee),
    ranged_strength_bonus: (attacker: Dict, target: Dict, _board: Dict = {}) => custodesRangedStrengthBonus(run.state as Dict, attacker, target),
    ignores_move_penalties: (u: Dict) => custodesIgnoresMovePenalties(run.state as Dict, u),
    // single_reroll_available(attacker, stage, is_melee = false) (CustodesCodex11e.gd:293) -> GroupShooting.single_reroll_available (PRIME TARGET)
    single_reroll_available: (attacker: Dict, stage: string, melee = false) => custodesSingleRerollAvailable(attacker ?? {}, String(stage), !!melee),
    // pile_in_inches(unit_id) -> GroupFight.pile_in_inches (LIGHTNING WRATH's rolled D3+3")
    pile_in_inches: (unitId: string) => custodesPileInInches(run.state as Dict, String(unitId)),
  };
  return {
    __host: 'CustodesCodex11e.gd',
    getMember: (n) => {
      if (Object.prototype.hasOwnProperty.call(CUSTODES_CODEX_CONSTANTS, n)) return CUSTODES_CODEX_CONSTANTS[n];
      throw new UnsupportedScript(`CustodesCodex11e.${n}`);
    },
    callMethod: (n, a) => {
      const f = methods[n];
      if (!f) throw new UnsupportedScript(`CustodesCodex11e.${n}() is not ported`);
      return f(...a);
    },
  };
}

// cus11e_c5_scen.gd: setup(player, det, opts), place / to_reserves / weapon pickers, the panel's SHOOT.
function cus11eC5(run: HelperRun): HostObject {
  const name = 'cus11e_c5_scen.gd';
  const b = helperBase(run, name);
  const units = b._units as () => Dict;
  const unit = (uid: string): Dict => (units()[uid] ?? {}) as Dict;
  const weapons = b._weapons as (uid: string) => { [mid: string]: string[] };
  const errOf = b._errOf as (r: Dict) => string;
  const weapon = (uid: string, contains = ''): string => {
    const w = weapons(uid);
    for (const mid of Object.keys(w)) for (const wid of w[mid]) if (!String(wid).endsWith('_melee') && (contains === '' || String(wid).toLowerCase().includes(contains.toLowerCase()))) return String(wid);
    return '';
  };
  const assignment = (uid: string, wid: string, tid: string): Dict => {
    const w = weapons(uid);
    return { weapon_id: wid, target_unit_id: tid, model_ids: Object.keys(w).filter((mid) => w[mid].includes(wid)).map(String) };
  };
  const longestWeapon = (uid: string): string => {
    let best = '';
    let bestR = -1;
    const w = weapons(uid);
    for (const mid of Object.keys(w)) {
      for (const wid of w[mid]) {
        if (String(wid).endsWith('_melee')) continue;
        // str(range).to_int(): the leading integer of the range text ("24\"" -> 24), else 0.
        const prof = getWeaponProfile(String(wid), run.state as Dict, { legacy: (b._loadout() as LoadoutContext).legacy }) as Dict;
        const r = Math.trunc(Number(/-?\d+/.exec(String(prof.range ?? '0'))?.[0] ?? 0));
        if (r > bestR) {
          bestR = r;
          best = String(wid);
        }
      }
    }
    return best;
  };
  const codex = custodesCodexHost(run);
  // main() = Main (cus11e_c5_scen.gd main(): tree.current_scene): only its set_meta / get_meta / has_meta, the scripts'
  // scratch storage across steps (a Godot Object's metadata on the Main node); no game state.
  const meta = new Map<string, unknown>();
  const main: HostObject = {
    __host: 'Main',
    getMember: (n: string) => { throw new UnsupportedScript(`Main.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      const k = String(a[0]);
      if (n === 'set_meta') { meta.set(k, structuredClone(a[1])); return null; }
      if (n === 'get_meta') return meta.has(k) ? structuredClone(meta.get(k)) : a.length > 1 ? a[1] : null;
      if (n === 'has_meta') return meta.has(k);
      throw new UnsupportedScript(`Main.${n}()`);
    },
  };
  return hostOf(name, {
    ...b,
    main: () => main,
    // codex() = load("res://scripts/codex/custodes/CustodesCodex11e.gd"); hit_fx / wound_fx: its hit / wound roll effects on one batch.
    codex: () => codex,
    hit_fx: (attacker: string, target: string, melee: boolean) => codex.callMethod!('hit_roll_effects', [unit(attacker), unit(target), melee, run.state]),
    wound_fx: (attacker: string, target: string, melee: boolean, st: number, t: number) => codex.callMethod!('wound_roll_effects', [unit(attacker), unit(target), melee, st, t]),
    // The Custodes player's detachment (stratagems reloaded), auto wound allocation, Trajann's Moment
    // Shackle spent unless opts.keep_shackle, the Custodes unreadied, opts.cp / opts.flags.
    setup: (player: number, det: string, opts: Dict = {}) => {
      const p = String(Math.trunc(Number(player)));
      const st = run.state as Dict;
      st.factions[p] = { ...(st.factions[p] ?? {}), detachment: det };
      b._loadStratagems(p);
      (run.ctx.settings as Dict).autoAllocateWounds = true;
      if (!opts.keep_shackle && units().U_TRAJANN_A) units().U_TRAJANN_A.flags.moment_shackle_used = true;
      for (const u of Object.values(units()) as Dict[]) if (u.flags && typeof u.flags === 'object') delete u.flags.cus11e_readied;
      b._setCommon(opts);
      b._refresh();
      return String(st.factions[p].detachment ?? '');
    },
    place: (uid: string, cx: number, frontY: number, cols = 3, dir = 1) => {
      const models = (unit(uid).models ?? []) as Dict[];
      const n = models.length;
      if (n === 0) return false;
      let r = 0;
      for (const m of models) {
        let mm = Number(m.base_mm ?? 32);
        const dims = m.base_dimensions;
        if (dims && typeof dims === 'object' && Object.keys(dims).length > 0) mm = Math.max(Number(dims.length ?? mm), Number(dims.width ?? mm));
        r = Math.max(r, mm / 25.4 / 2.0);
      }
      const cell = r * 2.0 + 0.25;
      const c = Math.max(1, Math.min(Math.trunc(cols), n));
      for (let i = 0; i < n; i++) {
        const row = Math.trunc(i / c);
        const col = i % c;
        const inRow = Math.min(c, n - row * c);
        models[i].position = { x: (cx + (col - (inRow - 1) / 2.0) * cell) * PX, y: (frontY + dir * (r + row * cell)) * PX };
        models[i].rotation = 0.0;
      }
      b._refresh();
      return true;
    },
    to_reserves: (uid: string, reserveType = 'deep_strike') => {
      const u = unit(uid);
      u.status = UNIT_STATUS_NAMES.indexOf('IN_RESERVES');
      u.reserve_type = reserveType;
      for (const m of u.models ?? []) m.position = null;
      b._refresh();
      return true;
    },
    weapon,
    assignment,
    longest_weapon: longestWeapon,
    // The atomic SHOOT the shooting panel's auto-resolve sends.
    shoot: (player: number, uid: string, tid: string, contains = '', seed = 7) => {
      const wid = weapon(uid, contains);
      if (wid === '') return `no weapon matching '${contains}' on ${uid}`;
      const r = run.execute({ type: 'SHOOT', actor_unit_id: uid, player, payload: { assignments: [assignment(uid, wid, tid)], rng_seed: seed } });
      return r.success ? true : errOf(r);
    },
    // ASSIGN_TARGET + CONFIRM_TARGETS; contains == "" -> the longest-ranged weapon.
    assign_and_confirm: (player: number, uid: string, tid: string, contains = '') => {
      const wid = contains !== '' ? weapon(uid, contains) : longestWeapon(uid);
      if (wid === '') return `no weapon matching '${contains}' on ${uid} (weapons: ${JSON.stringify(weapons(uid))})`;
      let r = run.execute({ type: 'ASSIGN_TARGET', actor_unit_id: uid, player, payload: assignment(uid, wid, tid) });
      if (!r.success) return `assign: ${errOf(r)}`;
      r = run.execute({ type: 'CONFIRM_TARGETS', player });
      return r.success ? true : `confirm: ${errOf(r)}`;
    },
  });
}

// sm11e_m3a / sm11e_m3b / sw11e_s3: setup(player, opts) gives the player the helper's detachment list.
function detachmentSetup(name: string, dets: readonly string[], doctrine: boolean, ret: 'count' | 'join') {
  return (run: HelperRun): HostObject => {
    const b = helperBase(run, name);
    return hostOf(name, {
      ...b,
      setup: (player: number, opts: Dict = {}) => {
        const p = String(Math.trunc(Number(player)));
        const st = run.state as Dict;
        st.factions[p] = { ...(st.factions[p] ?? {}), detachment: dets[0], detachments: [...dets] };
        b._loadStratagems(p);
        (run.ctx.settings as Dict).autoAllocateWounds = true;
        for (const [cp, v] of Object.entries((opts.cp ?? {}) as Dict)) (run.state.players as Dict)[String(cp)].cp = Math.trunc(Number(v));
        if (doctrine && Object.prototype.hasOwnProperty.call(opts, 'doctrine')) st.factions[p].sw11e_doctrine = String(opts.doctrine);
        for (const [uid, fl] of Object.entries((opts.flags ?? {}) as Dict)) for (const [k, v] of Object.entries(fl as Dict)) (b._units() as Dict)[uid].flags[k] = v;
        b._refresh();
        const list = (st.factions[p].detachments ?? []) as string[];
        return ret === 'count' ? `${list.length} detachments` : list.join(' + ');
      },
    });
  };
}

// sm11e_m2b_scen.gd: setup(opts) edits the fixture (P1 detachments, attachments, placement, wounds, ...).
function sm11eM2b(run: HelperRun): HostObject {
  const name = 'sm11e_m2b_scen.gd';
  const b = helperBase(run, name);
  const units = b._units as () => Dict;
  return hostOf(name, {
    ...b,
    setup: (opts: Dict = {}) => {
      const st = run.state as Dict;
      (run.ctx.settings as Dict).autoAllocateWounds = true;
      for (const [cp, v] of Object.entries((opts.cp ?? {}) as Dict)) st.players[String(cp)].cp = Math.trunc(Number(v));
      if (Object.prototype.hasOwnProperty.call(opts, 'active')) st.meta.active_player = Math.trunc(Number(opts.active));
      if (Object.prototype.hasOwnProperty.call(opts, 'round')) st.meta.battle_round = Math.trunc(Number(opts.round));
      if (Object.prototype.hasOwnProperty.call(opts, 'dets')) {
        st.factions['1'].detachment = String(opts.dets[0]);
        st.factions['1'].detachments = [...opts.dets];
      }
      if (Object.prototype.hasOwnProperty.call(opts, 'faction')) st.factions['1'].name = String(opts.faction);
      for (const [cid, bid] of Object.entries((opts.attach ?? {}) as Dict)) {
        units()[cid].attached_to = String(bid);
        units()[String(bid)].attachment_data = { attached_characters: [cid] };
      }
      for (const [uid, xy] of Object.entries((opts.place ?? {}) as Dict)) (b.move_to as Fn)(uid, Number(xy[0]), Number(xy[1]));
      for (const [uid, w] of Object.entries((opts.wound ?? {}) as Dict)) units()[uid].models[0].current_wounds = Math.trunc(Number(w));
      for (const [uid, k] of Object.entries((opts.kill ?? {}) as Dict)) {
        let n = Math.trunc(Number(k));
        for (const m of [...(units()[uid].models as Dict[])].reverse()) {
          if (n <= 0) break;
          m.alive = false;
          m.current_wounds = 0;
          n--;
        }
      }
      for (const [uid, stats] of Object.entries((opts.stats ?? {}) as Dict)) for (const [k, v] of Object.entries(stats as Dict)) units()[uid].meta.stats[k] = v;
      for (const [uid, enh] of Object.entries((opts.enh ?? {}) as Dict)) units()[uid].meta.enhancements = [...(enh as unknown[])];
      for (const [uid, fl] of Object.entries((opts.flags ?? {}) as Dict)) for (const [k, v] of Object.entries(fl as Dict)) units()[uid].flags[k] = v;
      if (Object.prototype.hasOwnProperty.call(opts, 'doctrine')) st.factions['1'].sw11e_doctrine = String(opts.doctrine);
      if (Object.prototype.hasOwnProperty.call(opts, 'doctrines_used')) st.factions['1'].sw11e_doctrines_used = [...opts.doctrines_used];
      for (const uid of (opts.reserves ?? []) as string[]) {
        units()[uid].status = UNIT_STATUS_NAMES.indexOf('IN_RESERVES');
        units()[uid].reserve_type = 'deep_strike';
        for (const m of units()[uid].models) m.position = null;
      }
      b._refresh();
      return true;
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// (Z5) Codex: Space Marines / Space Wolves 11e modules as the sm11e_ / sw11e_ scripts load them (directly or through a
// helper's codex() / common() / det()): each static method maps to the TS port it wraps (src/codex/space_marines,
// space_wolves, astartes). GameConstants.edition >= 11 holds for every port.
// ---------------------------------------------------------------------------------------------------------------------

/** SMCodex11e.gd (sm11e_m3a_scen.gd codex()). */
function smCodex11eHost(run: HelperRun): HostObject {
  return hostOf('SMCodex11e.gd', {
    validate: (strat: Dict, player: number, tid: string, ctx: Dict) => SmCodex.validate(envOf(run), strat ?? {}, Math.trunc(Number(player)), String(tid), ctx ?? {}),
    modify_ap: (ap: number, a: Dict, t: Dict) => SmCodex.modifyAp(envOf(run), Math.trunc(Number(ap)), a ?? {}, t ?? {}),
    apply_hit_bits: (bits: number, a: Dict, t: Dict, melee: boolean, ledger: unknown[]) => SmCodex.applyHitBits(envOf(run), Math.trunc(Number(bits)), a ?? {}, t ?? {}, melee === true, (ledger ?? []) as unknown[]),
    apply_wound_bits: (bits: number, a: Dict, t: Dict, melee: boolean, ledger: unknown[]) => SmCodex.applyWoundBits(envOf(run), Math.trunc(Number(bits)), a ?? {}, t ?? {}, melee === true, (ledger ?? []) as unknown[]),
    ignores_bs_worsening: (a: Dict, melee: boolean) => SmCodex.ignoresBsWorsening(envOf(run), a ?? {}, melee === true),
    attack_grants: (a: Dict, t: Dict, melee: boolean) => SmCodex.attackGrants(envOf(run), a ?? {}, t ?? {}, melee === true),
    ignores_move_penalties: (u: Dict) => SmCodex.ignoresMovePenalties(envOf(run), u ?? {}),
    fod_roll: (uid: string, idx: number) => SmCodex.fodRoll(String(uid), Math.trunc(Number(idx))),
  });
}

/** SMCodexB.gd (sm11e_m3b_scen.gd codex()): fod_roll -> GroupCombat, embark_blocked -> GroupAction. */
function smCodexBHost(run: HelperRun): HostObject {
  return hostOf('SMCodexB.gd', {
    fod_roll: (uid: string, idx: number) => smBFodRoll(run.state as Dict, String(uid), Math.trunc(Number(idx))),
    embark_blocked: (u: Dict) => smBEmbarkBlocked(run.state as Dict, u ?? {}),
  });
}

/** SWCodex11e.gd (sw11e_s3_scen.gd codex()). */
function swCodex11eHost(run: HelperRun): HostObject {
  return hostOf('SWCodex11e.gd', {
    validate: (strat: Dict, player: number, tid: string, ctx: Dict) => SwCodex.validate(envOf(run), strat ?? {}, Math.trunc(Number(player)), String(tid), ctx ?? {}),
    apply_hit_bits: (bits: number, a: Dict, t: Dict, melee: boolean, ledger: unknown[]) => SwCodex.applyHitBits(envOf(run), Math.trunc(Number(bits)), a ?? {}, t ?? {}, melee === true, (ledger ?? []) as unknown[]),
    apply_wound_bits: (bits: number, a: Dict, t: Dict, melee: boolean, ledger: unknown[]) => SwCodex.applyWoundBits(envOf(run), Math.trunc(Number(bits)), a ?? {}, t ?? {}, melee === true, (ledger ?? []) as unknown[]),
  });
}

/** SWCommon.gd (the helpers' common(); the astartes shared queries). */
function swCommonHost(run: HelperRun): HostObject {
  return hostOf('SWCommon.gd', {
    is_engaged: (uid: string) => astIsEngaged(run.state as Dict, String(uid)),
    group_in_range_of_any_objective: (uid: string) => astGroupInRangeOfAnyObjective(run.state as Dict, String(uid)),
    objective_secured_by: (obj: string) => astObjectiveSecuredBy(run.state as Dict, String(obj)),
    active_doctrines: (u: Dict) => astActiveDoctrines(run.state as Dict, u ?? {}),
    objective_by_id: (id: string) => astObjectiveById(run.state as Dict, String(id)),
    group_in_objective_range: (uid: string, obj: Dict, includeDead = false) => astGroupInObjectiveRange(run.state as Dict, String(uid), obj ?? {}, includeDead === true),
    doctrine_active_id: (uid: string, doctrine: string) => astDoctrineActive(run.state as Dict, ((run.state.units as Dict)[String(uid)] ?? {}) as Dict, String(doctrine)),
  });
}

/** SMDetachmentsB.gd (sm11e_m2b_scen.gd det()). */
function smDetachmentsBHost(run: HelperRun): HostObject {
  return hostOf('SMDetachmentsB.gd', {
    walking_fortress_applies: (u: Dict) => SmDetB.walkingFortressApplies(run.state as Dict, u ?? {}),
    full_range_rapid_fire: (u: Dict) => SmDetB.fullRangeRapidFire(run.state as Dict, u ?? {}),
    free_advance_reroll_source: (u: Dict) => SmDetB.freeAdvanceRerollSource(run.state as Dict, u ?? {}),
    battle_shock_reroll_source: (uid: string) => SmDetB.battleShockRerollSource(run.state as Dict, String(uid)),
    window_offers: (player: number, windowId: string, ctx: Dict = {}) => SmDetB.windowOffers(run.state as Dict, Math.trunc(Number(player)), String(windowId), ctx ?? {}),
  });
}

const SM_SW_LOADS: { readonly [path: string]: { methods: ReadonlySet<string>; make(run: HelperRun): HostObject } } = {
  'res://scripts/codex/space_marines/SMCodex11e.gd': { methods: new Set(['validate', 'modify_ap', 'apply_hit_bits', 'apply_wound_bits', 'ignores_bs_worsening', 'attack_grants', 'ignores_move_penalties', 'fod_roll']), make: smCodex11eHost },
  'res://scripts/codex/space_marines/SMCodexB.gd': { methods: new Set(['fod_roll', 'embark_blocked']), make: smCodexBHost },
  'res://scripts/codex/space_wolves/SWCodex11e.gd': { methods: new Set(['validate', 'apply_hit_bits', 'apply_wound_bits']), make: swCodex11eHost },
  'res://scripts/codex/space_wolves/SWCommon.gd': { methods: new Set(['is_engaged', 'group_in_range_of_any_objective', 'objective_secured_by', 'active_doctrines', 'objective_by_id', 'doctrine_active_id', 'group_in_objective_range']), make: swCommonHost },
  'res://scripts/codex/space_marines/SMDetachmentsB.gd': { methods: new Set(['walking_fortress_applies', 'full_range_rapid_fire', 'free_advance_reroll_source', 'battle_shock_reroll_source', 'window_offers']), make: smDetachmentsBHost },
  // (Z5) CloseQuartersShooting.gd .new().weapon_allowed(weapon_profile, unit, board) (src/rules/shootingtypes/close-quarters.ts;
  // POINT-BLANK BRUTALITY's granted [CLOSE-QUARTERS] through the codex hook).
  'res://scripts/rules/shootingtypes/CloseQuartersShooting.gd': {
    methods: new Set(['new']),
    make: (run) => hostOf('CloseQuartersShooting.gd', {
      new: () => hostOf('CloseQuartersShooting', {
        weapon_allowed: (w: Dict, u: Dict, board: Dict) => CloseQuartersShooting.weaponAllowed(w ?? {}, u ?? {}, board ?? run.state, createAttackEnv(run.ctx, run.state, run.ctx.data.loadout as LoadoutContext).targeting),
      }),
    }),
  },
  // SMAbilitiesC.group_has(unit_id, slug) / SMCodexACommand.snared_objectives(player)
  'res://scripts/codex/space_marines/SMAbilitiesC.gd': { methods: new Set(['group_has']), make: (run) => hostOf('SMAbilitiesC.gd', { group_has: (uid: string, slug: string) => smCGroupHas(envOf(run), String(uid), String(slug)) }) },
  'res://scripts/codex/space_marines/SMCodexACommand.gd': { methods: new Set(['snared_objectives']), make: (run) => hostOf('SMCodexACommand.gd', { snared_objectives: (player: number) => smSnaredObjectives(run.state as Dict, Math.trunc(Number(player))) }) },
  // SWArmyRules11e.doctrine_available(player, doctrine) / curse_source(u) (src/codex/astartes/doctrines.ts)
  'res://scripts/codex/space_wolves/SWArmyRules11e.gd': {
    methods: new Set(['doctrine_available', 'curse_source']),
    make: (run) => hostOf('SWArmyRules11e.gd', {
      doctrine_available: (player: number, d: string) => swDoctrineAvailable(envOf(run), Math.trunc(Number(player)), String(d)),
      curse_source: (u: Dict) => swCurseSource(run.state as Dict, u ?? {}),
    }),
  },
  // SWDetachments11e.charge_reroll_source(u) -> SWEnhancements11e (Preyslayer)
  'res://scripts/codex/space_wolves/SWDetachments11e.gd': { methods: new Set(['charge_reroll_source']), make: (run) => hostOf('SWDetachments11e.gd', { charge_reroll_source: (u: Dict) => swChargeRerollSource(run.state as Dict, u ?? {}) }) },
  // SWEnhancements11e.apply_list_build(unit_id, unit, detachment_names): the list-build grants written into the unit in place.
  'res://scripts/codex/space_wolves/SWEnhancements11e.gd': { methods: new Set(['apply_list_build']), make: () => hostOf('SWEnhancements11e.gd', { apply_list_build: (uid: string, u: Dict, dets: unknown[] = []) => swEnhApplyListBuild(String(uid), u, ((dets ?? []) as unknown[]).map(String)) }) },
};

/** A helper made by `make`, with extra methods (Z5: the sm11e_ / sw11e_ helpers' codex() / common() / det() / mods / charge). */
function withExtras(make: (run: HelperRun) => HostObject, extras: (run: HelperRun) => { [m: string]: Fn }): (run: HelperRun) => HostObject {
  return (run) => {
    const h = make(run);
    const ex = extras(run);
    return { ...h, callMethod: (n: string, a: unknown[]) => (Object.prototype.hasOwnProperty.call(ex, n) ? ex[n](...a) : h.callMethod!(n, a)) };
  };
}

/**
 * sm11e_m3b_scen.gd charge(player, uid, target, roll_seed = 11): DECLARE_CHARGE (a window declined), CHARGE_ROLL with the
 * seed (re-roll pauses declined), then the AI's charge move for the roll (AIDecisionMaker._compute_charge_move on a
 * snapshot) routed as NetworkIntegration routes it.
 */
function sm11eCharge(run: HelperRun): (player: number, uid: string, target: string, seed?: number) => unknown {
  return (playerIn, uidIn, targetIn, seed = 11) => {
    const player = Math.trunc(Number(playerIn));
    const uid = String(uidIn);
    const target = String(targetIn);
    const err = (r: Dict): string => String(r.error ?? r.errors ?? '');
    let r = run.execute({ type: 'DECLARE_CHARGE', actor_unit_id: uid, player, payload: { target_unit_ids: [target] } });
    if (r.success !== true) return `declare: ${err(r)}`;
    if (hasPendingStratagemWindow(run.state)) {
      const w = getPendingStratagemWindow(run.state);
      run.execute({ type: 'DECLINE_WINDOW_STRATAGEM', player: Math.trunc(Number(w.player ?? 0)), window_id: String(w.window_id ?? '') });
    }
    r = run.execute({ type: 'CHARGE_ROLL', actor_unit_id: uid, player, payload: { rng_seed: Math.trunc(Number(seed)) } });
    if (r.success !== true) return `roll: ${err(r)}`;
    const prop = (n: string): unknown => {
      try {
        return run.phaseProperty(n);
      } catch (e) {
        if (e instanceof UnsupportedScript) return undefined;
        throw e;
      }
    };
    if (prop('awaiting_ability_reroll') === true) run.execute({ type: 'DECLINE_ABILITY_REROLL', actor_unit_id: uid, player });
    if (prop('awaiting_reroll_decision') === true) run.execute({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, player });
    const dist = Math.trunc(Number(((((prop('pending_charges') ?? {}) as Dict)[uid] ?? {}) as Dict).distance ?? 0));
    if (!run.chargeMove) throw new UnsupportedScript('sm11e_m3b_scen.gd charge(): no AI charge-move solver injected (run-all injects @w40k/ai/move/charge-move)');
    const mv = run.chargeMove(run.ctx, structuredClone(run.state), uid, dist, [target], player, 'APPLY_CHARGE_MOVE');
    if (String(mv.type ?? '') !== 'APPLY_CHARGE_MOVE') return `no charge move for a roll of ${dist}`;
    r = run.execute({ ...mv, player, timestamp: 0 });
    run.ctx.logger.info(`[sm11e m3b scen] charge ${uid} -> ${target}: roll ${dist}, ${String(r.success === true)}`);
    return r.success === true ? true : `apply: ${err(r)}`;
  };
}

/**
 * (Z5) sm11e_m3a_scen.gd ruin_under(uid): a tall ruin over the unit's model-position box padded 2" each side (px), as
 * the board's only terrain (TerrainManager.terrain_features = [...] + terrain_loaded), then
 * SMCodexACombat.unit_is_hidden(uid) (src/codex/space_marines/codex-a-combat.ts unitIsHidden).
 */
/** (Z5) sm11e_m3a_scen.gd _pos(m): the model's position as a Vector2 ({x, y} px; Vector2.ZERO when unplaced). */
const sm11ePos = (m: Dict): { x: number; y: number } => {
  const p = (m?.position ?? null) as Dict | null;
  if (p === null) throw new UnsupportedScript('sm11e_m3a_scen.gd _pos(m) of an unplaced model (null in Godot)');
  return { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
};

function sm11eRuinUnder(run: HelperRun): Fn {
  return (uid: string): boolean => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of (((run.state.units as Dict)[uid] as Dict).models ?? []) as Dict[]) {
      const p = (m.position ?? { x: 0, y: 0 }) as Dict;
      const x = Number(p.x ?? 0), y = Number(p.y ?? 0);
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    const cx = (minX + maxX) / 2.0, cy = (minY + maxY) / 2.0;
    const w = maxX - minX + 4.0 * PX, h = maxY - minY + 4.0 * PX;
    const polygon = [{ x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 }];
    const board = (run.state.board ?? (run.state.board = {})) as Dict;
    board.terrain_features = [{ id: 'sm11e_scen_ruin', type: 'ruins', polygon, height_category: 'tall' }];
    board.terrain = structuredClone(board.terrain_features);
    noteStateWrite(run.state, 'board');
    return smUnitIsHidden(envOf(run), uid);
  };
}

/** sm11e_m3b_scen.gd mods(attacker, target, melee): RulesEngine.ork11e_ab_mods(unit(a), unit(t), {}, melee, state) (src/attack/faction.ts). */
function sm11eMods(run: HelperRun): (a: string, t: string, melee: boolean) => Dict {
  const units = (): Dict => run.state.units as Dict;
  return (a, t, melee) => ork11eAbMods({ ctx: run.ctx, state: run.state }, (units()[String(a)] ?? {}) as Dict, (units()[String(t)] ?? {}) as Dict, {}, melee === true, run.state as Dict) as Dict;
}

const BASE_ENGINE = ['phase', 'refresh', 'unit', 'keywords', 'flag', 'alive', 'wounds', 'window_id', 'decider', 'offered', 'sid', 'dice', 'ledger_names', 'ledger_has', 'charge_roll', 'tag_prompts', 'frame'];
// Methods that write the game state: a script calling one is never dropped as a UI read.
const MUTATING: ReadonlySet<string> = new Set(['ruin_under', 'setup', 'refresh', 'place', 'to_reserves', 'shift', 'move_to', 'move', 'shoot', 'assign_and_confirm', 'decline_others', 'decline_until_window', 'settle', 'to_consolidation']);
// Camera / Game Log / dialog / log-file reads: no game effect.
const UI_READS = ['log_count', 'error_lines', 'dialog_by_script', 'show_dice_tab', 'close_popups'];

const spec = (make: (run: HelperRun) => HostObject, engine: string[]): HelperSpec => ({ engine: new Set([...BASE_ENGINE, ...engine]), uiRead: new Set(UI_READS), make });

export const HELPERS: { readonly [file: string]: HelperSpec } = {
  'cus11e_c5_scen.gd': spec(cus11eC5, ['setup', 'place', 'to_reserves', 'weapon', 'assignment', 'longest_weapon', 'shoot', 'assign_and_confirm', 'move', 'move_to', 'settle', 'codex', 'hit_fx', 'wound_fx', 'main']),
  'sm11e_m3a_scen.gd': spec(withExtras(detachmentSetup('sm11e_m3a_scen.gd', ['Gladius Task Force', 'Ironstorm Spearhead', 'Stormlance Task Force', 'Gauntlet Task Force', 'Phobos Shadow Force', 'Tacticus Attack Force', 'Phobos Shock Force'], false, 'count'), (run) => ({ codex: () => smCodex11eHost(run), common: () => swCommonHost(run), ruin_under: sm11eRuinUnder(run), _pos: sm11ePos })), ['setup', 'shift', 'move', 'shoot', 'assign_and_confirm', 'decline_others', 'settle', 'to_consolidation', 'codex', 'common', 'ruin_under', '_pos']),
  'sm11e_m3b_scen.gd': spec(withExtras(detachmentSetup('sm11e_m3b_scen.gd', ['Terminator Storm Force', 'Assault Brethren', 'Gravis Linebreaker Force', 'Devastator Brethren', 'Gravis Siege Force', 'Tactical Brethren', 'Ironclad Champions', 'Tacticus Firestorm Force'], true, 'join'), (run) => ({ codex: () => smCodexBHost(run), common: () => swCommonHost(run), mods: sm11eMods(run), charge: sm11eCharge(run), gs: () => ({ state: run.state }) })), ['setup', 'shift', 'shoot', 'assign_and_confirm', 'decline_others', 'move_to', 'move', 'settle', 'decline_until_window', 'codex', 'common', 'mods', 'charge', 'gs']),
  'sw11e_s3_scen.gd': spec(withExtras(detachmentSetup('sw11e_s3_scen.gd', ['Saga of the Great Wolf', 'Champions of Fenris', 'Saga of the Beastslayer'], false, 'join'), (run) => ({ codex: () => swCodex11eHost(run), common: () => swCommonHost(run) })), ['setup', 'shift', 'shoot', 'assign_and_confirm', 'decline_others', 'codex', 'common']),
  'sm11e_m2b_scen.gd': spec(withExtras(sm11eM2b, (run) => ({ det: () => smDetachmentsBHost(run) })), ['setup', 'move_to', 'shoot', 'det']),
};

/** Codex scripts the setup scripts load for one static call (Y2 batch 3): path -> methods ported. */
const CODEX_LOADS: { readonly [path: string]: { methods: ReadonlySet<string>; make(run: HelperRun): HostObject } } = {
  ...SM_SW_LOADS,
  'res://scripts/AIDecisionMaker.gd': { methods: new Set(['_compute_charge_move']), make: (run) => aiDecisionMakerHost(run) },
  // CustodesCodex11e.gd: its read queries (custodesCodexHost).
  'res://scripts/codex/custodes/CustodesCodex11e.gd': { methods: new Set(CUSTODES_CODEX_METHODS), make: (run) => custodesCodexHost(run) },
  // CustodesDetachments.gd (Z4): the detachment-rule queries the cus11e_det_* / cus11e_enh_* setup scripts call once the
  // script has set factions[p].detachment (src/codex/custodes/detachments.ts, the functions its codex hooks wrap).
  // `board` (GameState.state or {}) is the live state the env carries.
  'res://scripts/codex/custodes/CustodesDetachments.gd': {
    methods: new Set(['within_objective_range', 'invuln_save', 'oc_bonus', 'charge_reroll_source', 'fall_back_allows_charge', 'fight_move_cap', 'any_consolidation_mode', 'below_starting_strength', 'below_half_strength', 'apply_keyword_grants']),
    make: (run) => hostOf('CustodesDetachments.gd', {
      // apply_keyword_grants(player) (CustodesDetachments.gd:784; Z5): Godot writes the Silent Sisterhood BATTLELINE grants in
      // place and returns them as diffs; here the diffs are applied.
      apply_keyword_grants: (player: number) => {
        const d = CustodesDet.applyKeywordGrants(envOf(run), Math.trunc(Number(player)));
        applyStateChanges(run.state, d as never);
        return d;
      },
      within_objective_range: (u: Dict, board?: Dict) => CustodesDet.withinObjectiveRange(run.state as Dict, u, boardOr(run, board)),
      invuln_save: (t: Dict, melee: boolean, board?: Dict) => CustodesDet.invulnSave(run.state as Dict, t, melee === true, boardOr(run, board)),
      oc_bonus: (u: Dict) => CustodesDet.ocBonus(run.state as Dict, u),
      charge_reroll_source: (u: Dict) => CustodesDet.chargeRerollSource(run.state as Dict, u),
      fall_back_allows_charge: (u: Dict) => CustodesDet.fallBackAllowsCharge(run.state as Dict, u),
      fight_move_cap: (uid: string, cap: number) => CustodesDet.fightMoveCap(envOf(run), String(uid), Number(cap)),
      any_consolidation_mode: (uid: string) => String(uid) !== '' && CustodesEnh.anyConsolidationMode(run.state as Dict, String(uid)),
      below_starting_strength: (u: Dict) => CustodesDet.belowStartingStrength(u),
      below_half_strength: (u: Dict) => CustodesDet.belowHalfStrength(u),
    }),
  },
  // CustodesEnhancements.apply_list_build(unit_id, unit) (Z4): the list-build stat / weapon / ability grants, written into
  // the unit in place as Godot does (the setup script reads the same `u` back).
  'res://scripts/codex/custodes/CustodesEnhancements.gd': {
    methods: new Set(['apply_list_build']),
    make: () => hostOf('CustodesEnhancements.gd', { apply_list_build: (uid: string, u: Dict) => CustodesEnh.applyListBuild(String(uid), u) }),
  },
  // CustodesKatah.is_readied(unit_id): the unit (or its attached group) carries cus11e_readied.
  'res://scripts/codex/custodes/CustodesKatah.gd': {
    methods: new Set(['is_readied']),
    make: (run) => hostOf('CustodesKatah.gd', { is_readied: (uid: string) => custodesIsReadied(run.state as Dict, String(uid)) }),
  },
  // EffectPrimitives.has_effect_advance_and_charge / _shoot(unit): the effect flags plus the codex grants (src/effects/query.ts).
  'res://autoloads/EffectPrimitives.gd': {
    methods: new Set(['has_effect_advance_and_charge', 'has_effect_advance_and_shoot', 'has_effect_fall_back_and_shoot', 'has_effect_fall_back_and_charge']),
    make: (run) => hostOf('EffectPrimitives.gd', {
      has_effect_fall_back_and_charge: (u: Dict) => hasEffectFallBackAndCharge(u, { ctx: run.ctx, state: run.state as Dict }),
      has_effect_fall_back_and_shoot: (u: Dict) => hasEffectFallBackAndShoot(u, { ctx: run.ctx, state: run.state as Dict }),
      has_effect_advance_and_charge: (u: Dict) => hasEffectAdvanceAndCharge(u, { ctx: run.ctx, state: run.state as Dict }),
      has_effect_advance_and_shoot: (u: Dict) => hasEffectAdvanceAndShoot(u, { ctx: run.ctx, state: run.state as Dict }),
    }),
  },
  // CustodesCommon.objective_controller / objective_secured_by(obj_id) (AI3): MissionManager's control state and
  // is_objective_secured, read off the game state (src/codex/custodes/stratagems/common.ts).
  'res://scripts/codex/custodes/CustodesCommon.gd': {
    methods: new Set(['objective_controller', 'objective_secured_by']),
    make: (run) => hostOf('CustodesCommon.gd', {
      objective_controller: (oid: string) => custodesObjectiveController(run.state as Dict, String(oid)),
      objective_secured_by: (oid: string) => custodesObjectiveSecuredBy(run.state as Dict, String(oid)),
    }),
  },
  // ConsolidationMove.new().select_mode(unit_id, board, context) (AI3): the 12.08 mode pick (src/rules/movetypes/fight-moves.ts)
  // over the Fight phase's move env (engagement deps); the result as the Dictionary Godot returns.
  // (Z5) MoveTypes.get_type(id) (MoveTypes.gd:15, src/rules/movetypes/registry.ts): the move type's select_mode(unit_id,
  // board, context) over the move environment the phases use (fightMoveEnv: GameState-reading, as Godot's move types).
  'res://scripts/rules/movetypes/MoveTypes.gd': {
    methods: new Set(['get_type']),
    make: (run) => hostOf('MoveTypes.gd', {
      get_type: (id: string) => {
        const mt = getMoveType(String(id));
        if (mt === null) return null;
        return hostOf(`MoveType(${String(id)})`, {
          select_mode: (uid: string, board?: Dict, context?: Dict) => ({ ...mt.selectMode(fightMoveEnv(run.ctx, run.state as State), String(uid), (board ?? run.state) as Dict, context ?? {}) }),
        });
      },
    }),
  },
  'res://scripts/rules/movetypes/ConsolidationMove.gd': {
    methods: new Set(['new']),
    make: (run) => hostOf('ConsolidationMove.gd', {
      new: () => hostOf('ConsolidationMove', {
        select_mode: (uid: string, board?: Dict, context?: Dict) => ({ ...new ConsolidationMove().selectMode(fightMoveEnv(run.ctx, run.state as State), String(uid), (board ?? run.state) as Dict, context ?? {}) }),
      }),
    }),
  },
  // OrkDetachments11e.apply_keyword_grants(player): Godot writes the BATTLELINE grants in place; here the diffs are applied.
  'res://scripts/codex/orks/OrkDetachments11e.gd': {
    methods: new Set(['apply_keyword_grants', 'advance_roll_override', 'ard_as_nails_roll_modifier', 'attack_ap_bonus', 'charge_reroll_source', 'hit_plus_one_source', 'hit_reroll_ones_source', 'melee_sustained_hits', 'strength_bonus']),
    make: (run) => hostOf('OrkDetachments11e.gd', {
      apply_keyword_grants: (player: number) => {
        const d = orkApplyKeywordGrants({ ctx: run.ctx, state: run.state }, Math.trunc(Number(player)));
        applyStateChanges(run.state, d as never);
        return d;
      },
      // Read queries (Z1): the Ork detachment rules' attack / roll answers.
      advance_roll_override: (u: Dict) => orkDet.advanceRollOverride(envOf(run), u),
      ard_as_nails_roll_modifier: (u: Dict) => orkDet.ardAsNailsRollModifier(envOf(run), u),
      attack_ap_bonus: (a: Dict, t: Dict, board?: Dict) => orkDet.attackApBonus(envOf(run), a, t, board ?? {}),
      charge_reroll_source: (u: Dict) => orkDet.chargeRerollSource(envOf(run), u),
      hit_plus_one_source: (a: Dict, t: Dict, melee: boolean, board?: Dict) => orkDet.hitPlusOneSource(envOf(run), a, t, melee === true, board ?? {}),
      hit_reroll_ones_source: (a: Dict, t: Dict, melee: boolean, board?: Dict) => orkDet.hitRerollOnesSource(envOf(run), a, t, melee === true, board ?? {}),
      melee_sustained_hits: (a: Dict, board?: Dict) => orkDet.meleeSustainedHits(envOf(run), a, board ?? {}),
      // strength_bonus reads RulesEngine.is_psychic_weapon: the attack env (weapon tables) over the live state.
      strength_bonus: (a: Dict, weaponId: string, board?: Dict) => orkDet.strengthBonus(createAttackEnv(run.ctx, run.state, run.ctx.data.loadout as LoadoutContext), a, String(weaponId), board ?? {}),
    }),
  },
  // OrkAbilities11e read queries (Z1, src/codex/orks/abilities*.ts).
  'res://scripts/codex/orks/OrkAbilities11e.gd': {
    methods: new Set(['attack_mods', 'blocks_fire_overwatch', 'cannot_take_to_skies', 'detection_range_bonus', 'dist_in', 'engine_of', 'leadership_penalty', 'move_modifier', 'shokk_boosta_active', 'used_in_battle', 'used_this_turn', 'has']),
    make: (run) => hostOf('OrkAbilities11e.gd', {
      // Godot's static attack_mods ends with _enh().merge_attack_mods(m, ...) (OrkAbilities11e.gd:822); so does
      // orkCombat.attackMods (Z1 enhancement fix), so the binding must not merge a second time.
      attack_mods: (a: Dict, t: Dict, w: Dict, melee: boolean, board?: Dict, bearers?: unknown[]) =>
        orkCombat.attackMods(envOf(run), a, t, w, melee === true, board ?? {}, bearers ?? []),
      blocks_fire_overwatch: (uid: string) => orkCombat.blocksFireOverwatch(run.state, String(uid)),
      cannot_take_to_skies: (uid: string) => orkCombat.cannotTakeToSkies(run.state, String(uid)),
      detection_range_bonus: (u: Dict) => orkCombat.detectionRangeBonus(envOf(run), u),
      dist_in: (a: string, b: string, board?: Dict) => orkHelpers.distIn(run.state, String(a), String(b), board ?? {}),
      engine_of: (uid: string) => orkCombat.engineOf(run.state, String(uid)),
      leadership_penalty: (uid: string) => orkCombat.leadershipPenalty(envOf(run), String(uid)),
      move_modifier: (u: Dict) => orkCombat.moveModifier(envOf(run), u),
      shokk_boosta_active: (uid: string) => orkCombat.shokkBoostaActive(run.state, String(uid)),
      used_in_battle: (uid: string, slug: string) => orkAb.usedInBattle(run.state, String(uid), String(slug)),
      used_this_turn: (uid: string, slug: string) => orkAb.usedThisTurn(run.state, String(uid), String(slug)),
      has: (u: Dict, slug: string) => orkAb.has(run.state, u, String(slug)),
    }),
  },
  // OrkArmyRules11e read queries (Z1, src/codex/orks/army-rules.ts).
  'res://scripts/codex/orks/OrkArmyRules11e.gd': {
    methods: new Set(['free_advance_reroll_source', 'has_ability', 'psychic_levels_used', 'psyker_level']),
    make: (run) => hostOf('OrkArmyRules11e.gd', {
      free_advance_reroll_source: (u: Dict) => orkArmy.freeAdvanceRerollSource(run.state, u),
      has_ability: (u: Dict, name: string) => orkArmy.hasAbility(u, String(name)),
      psychic_levels_used: (u: Dict) => orkArmy.psychicLevelsUsed(run.state, u),
      psyker_level: (u: Dict) => orkArmy.psykerLevel(u, (x: Dict) => enhPsykerLevel(envOf(run), x)),
    }),
  },
  // OrkEnhancements11e.has(u, slug, det) (Z1, src/codex/orks/enhancements.ts).
  'res://scripts/codex/orks/OrkEnhancements11e.gd': {
    methods: new Set(['has']),
    make: (run) => hostOf('OrkEnhancements11e.gd', {
      has: (u: Dict, slug: string, det?: unknown) => orkEnh.has(run.state, u, String(slug), det ?? ''),
    }),
  },
  // ReactiveMove11e.group_within_objective_range(board, unit_id) (Z1, src/rules/reactive-move.ts): GRAB IT! / the
  // reactive moves' end condition. It reads only the board / state (no engagement deps).
  'res://scripts/rules/ReactiveMove11e.gd': {
    methods: new Set(['group_within_objective_range', 'model_to_unit_inches']),
    make: (run) => hostOf('ReactiveMove11e.gd', {
      model_to_unit_inches: (m: Dict, uid: string, board?: Dict) => modelToUnitInches(m, String(uid), (board ?? run.state) as Dict),
      group_within_objective_range: (board: Dict, uid: string) => groupWithinObjectiveRange(envOf(run) as MoveEnv, (board ?? run.state) as Dict, String(uid)),
    }),
  },
  // OrkCodexMovement read queries (the Ork stratagem module, src/codex/orks/stratagems/movement.ts).
  'res://scripts/stratagems/ork_codex/OrkCodexMovement.gd': {
    methods: new Set(['delicious_squigs_targets', 'is_attached_unit_engaged', 'units_engaged_with_each_other']),
    make: (run) => hostOf('OrkCodexMovement.gd', {
      delicious_squigs_targets: (buggies: string, player: number) => orkMove.deliciousSquigsTargets(run.state, String(buggies), Math.trunc(Number(player))),
      is_attached_unit_engaged: (uid: string) => orkMove.isAttachedUnitEngaged(envOf(run), String(uid)),
      units_engaged_with_each_other: (a: string, b: string, board?: Dict) => orkMove.unitsEngagedWithEachOther(envOf(run), String(a), String(b), board ?? {}),
    }),
  },
};
const envOf = (run: HelperRun): HookEnv => ({ ctx: run.ctx, state: run.state });
/** A codex `board` argument: GameState.state (or an empty / missing board) is the live state; a copy board is used as is. */
const boardOr = (run: HelperRun, board?: Dict): Dict | undefined => (board === undefined || board === null || board === run.state || Object.keys(board).length === 0 ? undefined : board);

/** The `load` global: a ported helper script as a host object, anything else unsupported. */
export function helperLoader(run: HelperRun): (path: unknown) => HostObject {
  const cache = new Map<string, HostObject>();
  return (path: unknown) => {
    const p = String(path);
    const spec = p.startsWith(HELPER_ROOT) ? HELPERS[p.slice(HELPER_ROOT.length)] : CODEX_LOADS[p];
    if (!spec) throw new UnsupportedScript(`load("${p}")`);
    let h = cache.get(p);
    if (!h) cache.set(p, (h = spec.make(run)));
    return h;
  };
}

/**
 * `tree` in a scenario script: tree.current_scene / tree.root.get_node("Main") give Main, whose only
 * engine-relevant call is _recreate_unit_visuals() (TokenVisual stamps each unit's resolved loadout).
 */
export function treeHost(run: Pick<HelperRun, 'ctx' | 'state'>): HostObject {
  const main: HostObject = {
    __host: 'Main',
    getMember: (m: string) => {
      // ChargeController._refresh_ui (ChargeController.gd:1267, Z1): rebuilds the panel's unit list from the phase's
      // queries; no game write (a setup script's redraw after it moves units).
      if (m === 'charge_controller') return { __host: 'ChargeController', getMember: (n: string) => { throw new UnsupportedScript(`charge_controller.${n} (UI)`); }, callMethod: (n: string) => { if (n === '_refresh_ui') return null; throw new UnsupportedScript(`charge_controller.${n}() (UI)`); } } as HostObject;
      throw new UnsupportedScript(`main.${m} (UI)`);
    },
    callMethod: (m: string, a: unknown[]) => {
      if (m === '_recreate_unit_visuals') {
        applyTokenLoadoutStamping(run.state, run.ctx.data.loadout as LoadoutContext | undefined);
        return null;
      }
      // (Z5) Main's CommandController (set up in the Command phase only, Main._setup_phase_controllers): its _refresh_ui
      // redraws the panel from the phase's queries; no game write.
      // ... and its ShootingController (Shooting phase): _show_range_indicators draws the weapons' range rings.
      const controller = (name: string, phase: number, redraw: string): HostObject | null => {
        if (Number((run.state.meta as Dict | undefined)?.phase) !== phase) return null;
        return {
          __host: name,
          getMember: (n: string) => { throw new UnsupportedScript(`${name}.${n} (UI)`); },
          callMethod: (n: string, b: unknown[]) => {
            if (n === redraw) return null;
            if (n === 'has_method') return String(b[0]) === redraw;
            throw new UnsupportedScript(`${name}.${n}() (UI)`);
          },
        } as HostObject;
      };
      if (m === 'get_node_or_null' && String(a[0]) === 'CommandController') return controller('CommandController', Phase.COMMAND, '_refresh_ui');
      if (m === 'get_node_or_null' && String(a[0]) === 'ShootingController') return controller('ShootingController', Phase.SHOOTING, '_show_range_indicators');
      throw new UnsupportedScript(`main.${m}() (UI)`);
    },
  };
  const root: HostObject = {
    __host: 'Window(root)',
    getMember: (n: string) => { throw new UnsupportedScript(`tree.root.${n} (UI)`); },
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'get_node' && ['Main', '/root/Main'].includes(String(a[0]))) return main;
      // The popup Windows under the root (Z1): the harness opens none (its prompts are the engine's pending
      // decisions), so a "close every popup" loop has nothing to close.
      if (n === 'get_children' && a.length === 0) return [];
      throw new UnsupportedScript(`tree.root.${n}() (UI)`);
    },
  };
  return {
    __host: 'SceneTree',
    getMember: (n) => {
      if (n === 'current_scene') return main;
      if (n === 'root') return root;
      throw new UnsupportedScript(`tree.${n}`);
    },
  };
}

/**
 * `SceneRefs` in a scenario script (Z1): SceneRefs.main() is Main (the tree host's current_scene), whose only
 * engine-relevant call is _recreate_unit_visuals().
 */
export function sceneRefsHost(tree: HostObject): HostObject {
  return {
    __host: 'SceneRefs',
    getMember: (n: string) => { throw new UnsupportedScript(`SceneRefs.${n}`); },
    callMethod: (n: string) => {
      if (n === 'main') return tree.getMember('current_scene');
      throw new UnsupportedScript(`SceneRefs.${n}() (UI)`);
    },
  };
}

/**
 * The Main redraw calls a game-state script may carry (they only re-stamp loadouts), and the "close the popup
 * Windows" loop (Z1: Window.hide() / queue_free() emit no dialog signal, so no game effect; the harness opens no
 * popup, treeHost's root.get_children() is empty).
 */
// (Z5) the ShootingController range-indicator redraw and the CommandController panel refresh (UI only) as whole blocks.
const REDRAWS = [/^var sc = tree\.root\.get_node\("Main"\)\.get_node_or_null\("ShootingController"\)\nif sc and sc\.has_method\("_show_range_indicators"\):\n\tsc\._show_range_indicators\(\)\n/m, /^var cc = tree\.root\.get_node\("Main"\)\.get_node_or_null\("CommandController"\)\nif cc and cc\.has_method\("_refresh_ui"\):\n\tcc\._refresh_ui\(\)\nelif cc and cc\.has_method\("refresh_ui"\):\n\tcc\.refresh_ui\(\)\n/m, /\btree\.root\.get_node\("(?:\/root\/)?Main"\)\.charge_controller\._refresh_ui\(\)/g, /\bSceneRefs\.main\(\)\.charge_controller\._refresh_ui\(\)/g, /\btree\.current_scene\.get_node_or_null\("CommandController"\)\._refresh_ui\(\)/g, /\btree\.current_scene\._recreate_unit_visuals\(\)/g, /\btree\.root\.get_node\("(?:\/root\/)?Main"\)\._recreate_unit_visuals\(\)/g, /\bmain\._recreate_unit_visuals\(\)/g, /\bSceneRefs\.main\(\)\._recreate_unit_visuals\(\)/g,
  /^([ \t]*)for (\w+) in tree\.root\.get_children\(\):\n\1\tif \2 is Window and \2 != tree\.root(?: and str\(\2\.name\)(?: (?:==|!=) "\w+"|\.contains\("\w+"\)))?:\n\1\t\t\2\.hide\(\)\n\1\t\t\2\.queue_free\(\)$/gm];

/**
 * True when a script's only `tree` / `main` uses are the Main header (`var main = tree.current_scene`)
 * and the redraw calls: then the rest decides (the classifier's ENGINE_GLOBALS / helper rules).
 */
export function onlyRedrawTreeUses(src: string): boolean {
  let rest = src.replace(MAIN_HEADER, '');
  for (const r of REDRAWS) rest = rest.replace(r, '');
  // (Z5) `X.main` is a member (a helper's main(), e.g. cus11e_c5_scen.gd), not the Main header's local.
  return !/\btree\b/.test(rest) && !/(?<!\.)\bmain\b/.test(rest) && !/\bSceneRefs\b/.test(rest);
}

const MAIN_HEADER = /^[ \t]*var[ \t]+main[ \t]*(?::=|=)[ \t]*tree\.current_scene[ \t]*$/m;


/**
 * How a script using `load` / `tree` classifies: 'engine' (every load is a ported helper, only its
 * engine methods are called, `tree` only in the unused Main header), 'ui_read' (as engine, but it
 * also calls a UI-read helper method), or null (not a helper script: the classifier's UI rules apply).
 */
export function portableHelperScript(src: string): 'engine' | 'ui_read' | null {
  if (!onlyRedrawTreeUses(src)) return null;
  let rest = src.replace(MAIN_HEADER, '');
  for (const r of REDRAWS) rest = rest.replace(r, '');
  const loads = [...rest.matchAll(/\bload\(\s*"([^"]*)"\s*\)/g)];
  if (loads.length === 0) return null;
  if ((rest.match(/\bload\s*\(/g) ?? []).length !== loads.length) return null;
  let ui = false;
  let mutating = false;
  for (const m of loads) {
    const p = m[1];
    const codex = CODEX_LOADS[p];
    const spec: Pick<HelperSpec, 'engine' | 'uiRead'> | undefined = p.startsWith(HELPER_ROOT) ? HELPERS[p.slice(HELPER_ROOT.length)] : codex ? { engine: codex.methods, uiRead: new Set() } : undefined;
    if (!spec) return null;
    const called = new Set<string>();
    // load("…").m(…) and VAR = load("…") … VAR.m(…)
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const d of rest.matchAll(new RegExp(`load\\(\\s*"${esc}"\\s*\\)\\.(\\w+)`, 'g'))) called.add(d[1]);
    // (Z1) only `VAR = load("…")` itself: `VAR = load("…").m(…)` binds m's result (a Dictionary, ...), not the helper.
    for (const v of rest.matchAll(new RegExp(`\\b(\\w+)\\s*:?=\\s*load\\(\\s*"${esc}"\\s*\\)(?!\\s*\\.)`, 'g'))) {
      for (const c of rest.matchAll(new RegExp(`\\b${v[1]}\\.(\\w+)`, 'g'))) called.add(c[1]);
      // the helper object itself passed around / returned: not followed
      if (new RegExp(`\\b${v[1]}\\b(?!\\.)`, 'g').test(rest.replace(v[0], ''))) return null;
    }
    for (const c of called) {
      if (spec.uiRead.has(c)) ui = true;
      else if (!spec.engine.has(c)) return null;
      if (MUTATING.has(c)) mutating = true;
    }
  }
  // A UI read that also writes the game (setup + log_count) is neither: the classifier's UI rules decide (a cut).
  if (ui && mutating) return null;
  return ui ? 'ui_read' : 'engine';
}
