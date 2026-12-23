// Fight-phase parity audit: the sections of 40k/tests/test_ork_codex_fight.gd
// that ork-stratagem-gut-ports.test.ts does not port (it has A registry, B MOW
// 'EM DOWN, C UNBRIDLED CARNAGE, D ARMED TO DA TEEF, G FOD target gates):
//   E   enemy_targets_unit_fight + ORKS IS NEVER BEATEN (Fight On Death)
//   F   Fight On Death edge cases
//   H   fight_phase_end + KEEP IT RUNNIN'
//   H2  reverify:RV-2 networked host path (GameManager END_FIGHT)
//   I   INSTINCTIVE HUNTERS
//   J   AI decisions (only the OrkCodexFight.ai_score / engine-window parts;
//       AIDecisionMaker / AIPlayer checks are AI-owned, see below)
//   K   ScoringPhase: repositioned units survive the round-3 reserves cull (covered by
//       scoring-phase.test.ts, see the end of this file)
//
// Driven like the Godot test: the same fixture save
// (tests/saves/ork11e_orks_active.w40ksave), the detachment switched per
// section, the real engine pipeline for everything Godot sends through
// FightPhase.execute_action (startPhase / dispatch: SELECT_FIGHTER,
// BATCH_FIGHT_ACTIONS, USE / DECLINE_WINDOW_STRATAGEM, END_FIGHT, ...).
//   * _fresh_fight: _reset_usage, enter COMMAND, the section's `prep`, then the
//     COMMAND -> FIGHT transition (PhaseManager.transition_to_phase) and the
//     END_PILE_IN halves.
//   * _no_phase_advance (phase_completed disconnected from PhaseManager): the
//     Fight handler gets a completionHold that records the completion and
//     keeps the phase current (event `phase_completion_held`, reason below).
//   * Godot member pokes (phase.x = ...) are writes to state.phase_state.fight
//     on a fresh copy of the section (setFp); direct calls of FightPhase
//     methods (_ork11e_fod_intercept, _check_kill_diffs) run on a live FightRt.
//   * GameEventLog lines (ScenarioLogCount): Godot writes the same text with
//     log_phase_message; the engine's equivalent is the phase log line
//     (ctx.logger.info "[10][INFO] ..."), captured here.
//   * GameManager.apply_action (H2): the engine has one action path, dispatch
//     (the net Room calls it for the host); H2 runs through it.
//
// AI-owned (web/packages/ai; not ported here):
//   H  "AI decider used KEEP IT RUNNIN' synchronously (enemies within 12\")",
//      "…and the phase completed (no stall)"   (AIPlayer + AIDecisionMaker.decide_window_stratagem)
//   J  "AI uses ORKS IS NEVER BEATEN when Custodians charge into Boyz",
//      "AI declines when the unit has already fought (no swing back left)",
//      "AI enemy_targets_unit_fight window resolves synchronously",
//      "AI spent 1 CP and marked the Boyz",
//      "synchronous diffs handed back"         (AIDecisionMaker / AIPlayer)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../src/core/index.ts';
import type { Action, DispatchResult, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../src/replay/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { GodotRng } from '../src/rng/index.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { canUseStratagem, getFactionStratagemsForPlayer, getStratagem, getWindowOffers, loadAllFactionStratagemsDiffs, onPhaseEnd } from '../src/stratagems/index.ts';
import { getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { openStratagemWindow } from '../src/engine/windows/queue.ts';
import { FightRt, SPEC, unfoughtEligibleUnits } from '../src/phases/fight/index.ts';
import { STEP_ACTIVE } from '../src/phases/fight/runtime.ts';
import { checkKillDiffs, fodIntercept } from '../src/phases/fight/kill.ts';
import { markFought, peekSelection } from '../src/rules/fight-sequencer.ts';
import { eligibleMeleeModelIndices } from '../src/rules/fight.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveAllocationBatch11e } from '../src/damage/allocation-11e.ts';
import { resolveAllocateSaves } from '../src/damage/allocate-saves.ts';
import { fodRollModifier } from '../src/codex/orks/stratagems/fight.ts';
import { orkAiScore } from '../src/codex/orks/stratagems/index.ts';
import { missionState } from '../src/missions/state.ts';
import type { FightLocal } from '../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const FIXTURE = 'ork11e_orks_active';
const PHASE_COMMAND = Phase.COMMAND;
const PHASE_FIGHT = Phase.FIGHT;
const PX = 40.0;
const HOLD = 'test_no_phase_advance';

const CSV_MOW = 'mow-em-down-war-horde';
const CSV_OINB = 'orks-is-never-beaten-war-horde';
const CSV_CR = 'crazed-rampage-dread-mob';
const CSV_KIR = 'keep-it-runnin-blitz-brigade';
const CSV_IH = 'instinctive-hunters-da-big-hunt';

const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

interface Game {
  ctx: EngineContext;
  state: State;
  /** phase log lines (log_phase_message, also Godot's GameEventLog text) and other info lines */
  logs: string[];
  /** _phase_done: the Fight phase emitted phase_completed (held, see HOLD) */
  done: boolean;
  last: DispatchResult | null;
  fp(): FightLocal;
  setFp(f: (L: FightLocal) => void): void;
  /** phase.execute_action / GameManager.apply_action: Godot's result dict */
  exec(action: Action): Obj;
  /** a FightPhase method on a live working copy (writes flushed) */
  live<T>(f: (rt: FightRt) => T): T;
}

/** The fight handler with PhaseManager._on_phase_completed disconnected (Godot `_no_phase_advance`). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== PHASE_FIGHT ? h : { ...h, completionHold: (c, s) => h.completionHold?.(c, s) ?? HOLD })));
}

function loadFixture(): State {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${FIXTURE}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${FIXTURE} loads`);
  return r.state as State;
}

function game(seed = 4242): Game {
  const state = loadFixture();
  const logs: string[] = [];
  const keep = (m: unknown): void => void logs.push(String(m));
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds: true },
    logger: { debug: () => {}, info: keep, warn: keep, error: keep },
  });
  const g: Game = {
    ctx,
    state,
    logs,
    done: false,
    last: null,
    fp: () => state.phase_state.fight as FightLocal,
    setFp(f) {
      const L = structuredClone(state.phase_state.fight) as FightLocal;
      f(L);
      state.phase_state.fight = L;
    },
    exec(action) {
      const r = dispatch(ctx, state, structuredClone(action));
      g.last = r;
      note(g, r);
      return { success: r.success, error: r.error, errors: r.errors, changes: r.changes, events: r.events, ...(r.result ?? {}) };
    },
    live(f) {
      enterPipeline(state);
      try {
        const rt = new FightRt(ctx, state, new Tx(state), SPEC);
        const r = f(rt);
        rt.flush();
        return r;
      } finally {
        exitPipeline(state);
      }
    },
  };
  return g;
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === PHASE_FIGHT) g.done = true;
}

/** PhaseManager.transition_to_phase(phase) outside an action. */
function transition(g: Game, phase: number): void {
  enterPipeline(g.state);
  try {
    trackState(g.state);
    const tx = new Tx(g.state);
    transitionToPhase(g.ctx, g.state, tx, phase);
    runDeferredCompletions(g.ctx, g.state, tx);
    note(g, tx);
  } finally {
    exitPipeline(g.state);
  }
}

/** _set_detachment: factions[p].detachment + load_faction_stratagems_for_player. */
function setDetachment(g: Game, player: number, det: string): void {
  g.state.factions[String(player)].detachment = det;
  applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
}

function sid(g: Game, player: number, csv: string): string {
  for (const s of getFactionStratagemsForPlayer(g.ctx, g.state, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
  return '';
}

const cp = (g: Game, p: number): number => Number(g.state.players[String(p)].cp);
const unit = (g: Game, uid: string): Obj => g.state.units[uid] ?? {};
function flags(g: Game, uid: string): Obj {
  const u = g.state.units[uid];
  if (u.flags === undefined || u.flags === null) u.flags = {};
  return u.flags;
}
const offerIds = (offers: Obj[]): string[] => offers.map((o) => String(o.stratagem_id ?? ''));
function offerTargets(offers: Obj[], id: string): string[] {
  for (const o of offers) if (String(o.stratagem_id ?? '') === id) return (o.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
  return [];
}
function offerEntry(offers: Obj[], id: string, uid: string): Obj {
  for (const o of offers) {
    if (String(o.stratagem_id ?? '') !== id) continue;
    for (const t of o.targets ?? []) if (String(t.unit_id ?? '') === uid) return t;
  }
  return {};
}
/**
 * Godot pokes GameState directly and has no derived-answer caches. The engine caches rules
 * answers per state epoch outside the pipeline (core/epoch.ts), and direct writes must be
 * followed by a bump: every query this test makes after a poke goes through `poked`.
 */
function poked(g: Game): Game {
  bumpStateEpoch(g.state);
  return g;
}
const offers = (g: Game, p: number, windowId: string, ctx: Obj): Obj[] => getWindowOffers(poked(g).ctx, g.state, p, windowId, ctx) as Obj[];
/** OrkCodexFight.ai_score(strat, player, unit_id, window_id, ctx) */
const aiScore = (g: Game, strat: Obj, p: number, uid: string, windowId: string, ctx: Obj): number => orkAiScore({ ctx: poked(g).ctx, state: g.state }, strat, p, uid, windowId, ctx);

/** _place: model i at points[i] (inches). */
function place(g: Game, uid: string, points: Array<[number, number]>): void {
  const models: Obj[] = unit(g, uid).models ?? [];
  for (let i = 0; i < models.length && i < points.length; i++) models[i].position = { x: points[i][0] * PX, y: points[i][1] * PX };
}
function row(x0: number, y: number, n: number, dx: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) out.push([x0 + i * dx, y]);
  return out;
}

/** RulesEngine.set_test_seed(seed): the test-mode seed, counter restarted. */
function setTestSeed(g: Game, seed: number): void {
  g.ctx.seeds.testModeSeed = BigInt(seed);
  g.ctx.seeds.counter = 0;
}

/** _fresh_fight(prep): _reset_usage, COMMAND, prep, FIGHT, the END_PILE_IN halves. */
function freshFight(g: Game, prep?: (g: Game) => void): void {
  g.state.stratagem_manager = { ...(g.state.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  g.state.players['1'].cp = 6;
  g.state.players['2'].cp = 6;
  g.state.meta.phase = PHASE_COMMAND;
  note(g, startPhase(g.ctx, g.state));
  if (prep) prep(g);
  transition(g, PHASE_FIGHT);
  assert.equal(g.state.meta.phase, PHASE_FIGHT, 'in the Fight phase');
  g.done = false;
  for (let i = 0; i < 2; i++) {
    if (g.fp().pile_in_step_11e !== STEP_ACTIVE) break;
    const r = g.exec({ type: 'END_PILE_IN', player: g.fp().piling_in_player_11e });
    assert.ok(r.success, `END_PILE_IN: ${r.error}`);
  }
}

/** _settle_owed_fights: every owed fight marked resolved (12.04, PR #916). */
function settleOwedFights(g: Game): void {
  g.live((rt) => {
    if (rt.L.sequencer_11e === null) return;
    for (const e of unfoughtEligibleUnits(rt)) rt.L.sequencer_11e = markFought(rt.L.sequencer_11e, String(e.unit_id ?? ''), rt.state);
  });
}

/** _drive_to_phase_end: END_FIGHT (Fight step -> Consolidate step -> end-of-phase triggers) until a window pends or the phase completes. */
function driveToPhaseEnd(g: Game, send: (a: Action) => Obj = (a) => g.exec(a)): Obj {
  settleOwedFights(g);
  let last: Obj = {};
  for (let i = 0; i < 8; i++) {
    if (hasPendingStratagemWindow(g.state) || g.done) return last;
    let who = Number(g.state.meta.active_player);
    if (g.fp().consolidation_step_11e === STEP_ACTIVE) who = g.fp().consolidating_player_11e;
    last = send({ type: 'END_FIGHT', player: who });
  }
  return last;
}

const phaseLogCount = (g: Game, fragment: string): number => g.logs.filter((l) => l.startsWith(`[${PHASE_FIGHT}][`) && l.includes(fragment)).length;
const fodRolls = (g: Game, from = 0): Obj[] => (g.fp().dice_log as Obj[]).slice(from).filter((d) => d !== null && typeof d === 'object' && String(d.context ?? '') === 'ork11e_fight_on_death');

function boyzModelStates(g: Game): { alive: number; dead: number; pending: number[]; zero_w_alive: number } {
  const out = { alive: 0, dead: 0, pending: [] as number[], zero_w_alive: 0 };
  for (const m of (unit(g, 'U_BOYZ_B').models ?? []) as Obj[]) {
    if (m.alive ?? true) {
      out.alive += 1;
      if (Number(m.current_wounds ?? 1) <= 0) out.zero_w_alive += 1;
    } else out.dead += 1;
  }
  out.pending = [...(flags(g, 'U_BOYZ_B').ork11e_fod_pending ?? [])];
  return out;
}

function hasPendingDiff(diffs: Obj[], uid: string, expect: number[]): boolean {
  for (const d of diffs) if (String(d.path ?? '') === `units.${uid}.flags.ork11e_fod_pending`) return JSON.stringify((d.value as unknown[]).map(Number)) === JSON.stringify(expect);
  return false;
}

// ---------------------------------------------------------------------------
// E. enemy_targets_unit_fight + ORKS IS NEVER BEATEN (Fight On Death)
// ---------------------------------------------------------------------------

test('test_ork_codex_fight _section_enemy_targets_and_oinb (E): enemy_targets_unit_fight hook + ORKS IS NEVER BEATEN Fight On Death', () => {
  const g = game();
  setDetachment(g, 1, 'War Horde');
  const id = sid(g, 1, CSV_OINB);
  assert.ok(id !== '', 'ORKS IS NEVER BEATEN loaded (War Horde)');
  freshFight(g, (gg) => {
    flags(gg, 'U_CUSTODIAN_GUARD_A').fights_first = true;
    flags(gg, 'U_CUSTODIAN_GUARD_A').charged_this_turn = true;
  });
  // phase.sequencer_11e.peek_selection(GS.state): the selecting player + candidates (FightPhase fight-selection dialog data)
  const sel = g.live((rt) => peekSelection(rt.moveEnv, rt.L.sequencer_11e!, rt.state));
  assert.ok(Number(sel.player) === 2 && (sel.candidates as string[]).includes('U_CUSTODIAN_GUARD_A'), `Custodian Guard A (Fights First) — P2 picks first: ${JSON.stringify(sel)}`);
  let r = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_CUSTODIAN_GUARD_A', player: 2 });
  assert.ok(r.success && !hasPendingStratagemWindow(g.state), `P2 selects Custodian Guard A: ${r.error}`);
  const batch: Action = { type: 'BATCH_FIGHT_ACTIONS', player: 2, sub_actions: [
    { type: 'ASSIGN_ATTACKS', unit_id: 'U_CUSTODIAN_GUARD_A', target_id: 'U_BOYZ_B', weapon_id: 'Guardian spear – Melee', attacking_models: [], player: 2 },
    { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 2 },
    { type: 'ROLL_DICE', player: 2, payload: { fast_roll: true } }] };
  r = g.exec(batch);
  assert.ok(r.success && hasPendingStratagemWindow(g.state), `BATCH succeeds and pauses at CONFIRM: ${r.error}`);
  const pend = getPendingStratagemWindow(g.state) as Obj;
  assert.ok(String(pend.window_id ?? '') === 'enemy_targets_unit_fight' && Number(pend.player ?? 0) === 1, `window enemy_targets_unit_fight for P1 (owner of the target): ${pend.window_id}`);
  assert.ok(String(pend.ctx?.attacker_unit_id ?? '') === 'U_CUSTODIAN_GUARD_A' && JSON.stringify(pend.ctx?.target_unit_ids ?? []) === JSON.stringify(['U_BOYZ_B']), `ctx: attacker + targets: ${JSON.stringify(pend.ctx)}`);
  const offs: Obj[] = pend.offers ?? [];
  assert.deepEqual(offerTargets(offs, id), ['U_BOYZ_B'], 'ORKS IS NEVER BEATEN offered on the Boyz');
  assert.ok((g.fp().confirmed_attacks as unknown[]).length > 0 && !(g.fp().units_that_fought as string[]).includes('U_CUSTODIAN_GUARD_A'), 'no attacks rolled yet (held ROLL_DICE)');
  assert.ok(Object.hasOwn(r, 'stratagem_window_opened'), 'result stamped for the network mirror');
  const blocked = g.exec({ type: 'ROLL_DICE', player: 2, payload: { fast_roll: true } });
  assert.ok(!blocked.success, 'attacker cannot roll while the window waits');
  const wrong = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: 'enemy_targets_unit_fight', stratagem_id: id, target_unit_id: 'U_BOYZ_B' });
  assert.ok(!wrong.success, 'USE by the attacker refused');
  assert.ok(!canUseStratagem(g.ctx, g.state, 1, id, 'U_NOBZ_A', { ...pend.ctx, window_id: 'enemy_targets_unit_fight' }).can_use, 'not offered for an untargeted unit');

  const cp0 = cp(g, 1);
  const before = boyzModelStates(g);
  setTestSeed(g, 4242);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'enemy_targets_unit_fight', stratagem_id: id, target_unit_id: 'U_BOYZ_B' });
  assert.ok(use.success, `USE succeeds: ${use.error}`);
  assert.equal(cp(g, 1), cp0 - 1, 'CP -1 (P1)');
  assert.ok(String(flags(g, 'U_BOYZ_B').ork11e_fod_mode ?? '') === 'riled_up' && String(flags(g, 'U_WARBOSS_A').ork11e_fod_mode ?? '') === 'riled_up', 'Fight On Death marked on Boyz + attached Warboss');
  assert.ok((g.fp().units_that_fought as string[]).includes('U_CUSTODIAN_GUARD_A'), `held ROLL_DICE ran on resume: Custodian Guard A has fought: ${JSON.stringify(g.fp().units_that_fought)}`);
  const rolls = fodRolls(g);
  const after = boyzModelStates(g);
  const destroyed = before.alive - after.alive + after.pending.length;
  console.log(`    Boyz before ${JSON.stringify(before)} after ${JSON.stringify(after)}, FOD rolls ${rolls.length}`);
  assert.ok(destroyed > 0, `the attack destroyed Boyz (seeded): ${JSON.stringify(after)}`);
  assert.equal(rolls.length, destroyed, `one D6 per destroyed Boyz model: ${rolls.length} rolls vs ${destroyed} destroyed`);
  let kept = 0;
  for (const d of rolls) {
    if (d.kept) kept += 1;
    const raw = Number(d.rolls_raw[0]);
    const mod = Number(d.modifier);
    assert.equal(Boolean(d.kept), raw + mod >= 4, `roll ${raw}${mod >= 0 ? '+' : ''}${mod} -> kept=${d.kept} matches the 4+ rule`);
  }
  assert.equal(after.pending.length, kept, `kept models are listed as pending: ${JSON.stringify(after.pending)} vs ${kept}`);
  assert.equal(after.zero_w_alive, kept, 'kept models stay on the battlefield (alive, 0 wounds)');
  assert.ok(phaseLogCount(g, 'ORKS IS NEVER BEATEN') >= 1, 'game log shows the rolls');
  if (kept === 0) {
    console.log('    (seed produced no kept model — forcing one for the rest of the section)');
    const models: Obj[] = unit(g, 'U_BOYZ_B').models;
    const forced = models.findIndex((m) => !(m.alive ?? true));
    if (forced >= 0) {
      models[forced].alive = true;
      models[forced].current_wounds = 0;
      flags(g, 'U_BOYZ_B').ork11e_fod_pending = [forced];
    }
  }
  const pendIdx: number[] = [...(flags(g, 'U_BOYZ_B').ork11e_fod_pending ?? [])].map(Number);

  // Destroyed-but-not-removed: never allocated again.
  const board = structuredClone(g.state) as Obj;
  setTestSeed(g, 99);
  const again = resolveMeleeAttacks(createAttackEnv(g.ctx, board, g.ctx.data.loadout as never), { type: 'FIGHT', actor_unit_id: 'U_CUSTODIAN_GUARD_A', payload: { assignments: [
    { attacker: 'U_CUSTODIAN_GUARD_A', target: 'U_BOYZ_B', weapon: 'Guardian spear – Melee' }] } }, board, g.ctx.seeds.newRng());
  let touchedPending = false;
  for (const d of (again.diffs ?? []) as Obj[]) for (const pi of pendIdx) if (String(d.path ?? '').startsWith(`units.U_BOYZ_B.models.${pi}.`)) touchedPending = true;
  assert.ok(!touchedPending, 'a later attack never allocates to a kept (destroyed) model');
  // Interactive defender path (AllocationGroupOverlay -> resolve_allocation_batch_11e).
  const sd = { target_unit_id: 'U_BOYZ_B', shooter_unit_id: 'U_CUSTODIAN_GUARD_A', wounds_to_save: 12, ap: -2, damage_raw: '2', damage: 2 };
  const allocBatch = resolveAllocationBatch11e({ ctx: g.ctx, state: g.state }, sd as never, [], structuredClone(g.state) as Obj, new GodotRng(31n)) as Obj;
  let inGroups = false;
  for (const grp of (allocBatch.groups ?? []) as Obj[]) {
    for (const vi of (grp.model_indices ?? []) as number[]) {
      const src = allocBatch.sources[Number(vi)];
      if (String(src.unit_id) === 'U_BOYZ_B' && pendIdx.includes(Number(src.model_index))) inGroups = true;
    }
  }
  let batchTouch = false;
  for (const d of (allocBatch.diffs ?? []) as Obj[]) for (const pi of pendIdx) if (String(d.path ?? '').startsWith(`units.U_BOYZ_B.models.${pi}.`)) batchTouch = true;
  assert.ok(!inGroups, 'interactive allocation: kept models are in no allocation group');
  assert.ok(!batchTouch, 'interactive allocation: no damage on kept models');

  // Kept models fight with their unit (only those in Engagement Range / base-contact chain).
  const eligible = eligibleMeleeModelIndices(unit(g, 'U_BOYZ_B'), poked(g).state);
  let keptEligible = 0;
  let onlyAlive = true;
  for (const ei of eligible) {
    if (pendIdx.includes(Number(ei))) keptEligible += 1;
    if (!(unit(g, 'U_BOYZ_B').models[Number(ei)].alive ?? true)) onlyAlive = false;
  }
  assert.ok(keptEligible > 0 && onlyAlive, `kept models in Engagement Range are eligible to fight: ${JSON.stringify(pendIdx)} vs eligible ${JSON.stringify(eligible)}`);
  assert.ok(!Object.hasOwn(g.fp()._kill_reported_units as Obj, 'U_BOYZ_B'), 'no kill recorded while models are kept');

  // P1 now picks: the Boyz fight (HIT 'EM HARDER window declined), then the kept models are removed.
  r = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_BOYZ_B', player: 1 });
  assert.ok(r.success, `P1 selects the Boyz: ${r.error}`);
  if (hasPendingStratagemWindow(g.state)) g.exec({ type: 'DECLINE_WINDOW_STRATAGEM', player: 1, window_id: String((getPendingStratagemWindow(g.state) as Obj).window_id ?? '') });
  r = g.exec({ type: 'BATCH_FIGHT_ACTIONS', player: 1, sub_actions: [
    { type: 'ASSIGN_ATTACKS', unit_id: 'U_BOYZ_B', target_id: 'U_CUSTODIAN_GUARD_A', weapon_id: 'Choppa', attacking_models: [], player: 1 },
    { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 },
    { type: 'ROLL_DICE', player: 1, payload: { fast_roll: true } }] });
  assert.ok(r.success && (g.fp().units_that_fought as string[]).includes('U_BOYZ_B'), `Boyz fight resolves: ${r.error}`);
  let removedAll = true;
  for (const pi of pendIdx) if (unit(g, 'U_BOYZ_B').models[pi].alive ?? true) removedAll = false;
  assert.ok(removedAll && (flags(g, 'U_BOYZ_B').ork11e_fod_pending ?? []).length === 0, 'after the unit has fought, kept models are removed');
  assert.ok(phaseLogCount(g, 'removed from the battlefield (has fought)') >= 1, 'removal logged');
  onPhaseEnd(g.ctx, g.state, new Tx(g.state), PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags(g, 'U_BOYZ_B'), 'ork11e_fod_mode'), 'expiry: Fight On Death marker cleared');
});

// ---------------------------------------------------------------------------
// F. Fight On Death edge cases
// ---------------------------------------------------------------------------

/** phase.open_stratagem_window(player, window_id, ctx, resume_method) outside an action. */
function openWindow(g: Game, player: number, windowId: string, ctx: Obj, resume: string): boolean {
  return g.live((rt) => openStratagemWindow(rt.w, player, windowId, ctx, resume));
}

/** phase._ork11e_fod_intercept(changes): rewrites `changes` in place. */
function intercept(g: Game, changes: Obj[]): void {
  g.live((rt) => fodIntercept(rt, changes as never));
}

const kills2 = (g: Game): number => Number((missionState(g.state).kills_this_round as Obj)['2'] ?? 0);

test('test_ork_codex_fight _section_fod_edges (F): CRAZED RAMPAGE +3, riled-up +1, intercept once, selected-to-fight gate, end-of-phase removal + kill once', () => {
  const g = game();
  setDetachment(g, 1, 'Dread Mob');
  const cr = sid(g, 1, CSV_CR);
  assert.ok(cr !== '', 'CRAZED RAMPAGE loaded (Dread Mob)');
  freshFight(g);
  assert.deepEqual(offerTargets(offers(g, 1, 'enemy_targets_unit_fight', { attacker_unit_id: 'U_PROSECUTORS_A', target_unit_ids: ['U_DEFF_DREAD_A'] }), cr), ['U_DEFF_DREAD_A'], 'CRAZED RAMPAGE offered on the Deff Dread');
  openWindow(g, 1, 'enemy_targets_unit_fight', { phase: 'fight', attacker_unit_id: 'U_PROSECUTORS_A', target_unit_ids: ['U_DEFF_DREAD_A'] }, '');
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'enemy_targets_unit_fight', stratagem_id: cr, target_unit_id: 'U_DEFF_DREAD_A' });
  assert.ok(use.success, `CRAZED RAMPAGE used: ${use.error}`);
  assert.equal(String(flags(g, 'U_DEFF_DREAD_A').ork11e_fod_mode ?? ''), 'deff_dread', 'mode deff_dread');
  assert.equal(fodRollModifier(poked(g).state, 'U_DEFF_DREAD_A').mod, 3, 'DEFF DREAD: +3 to the roll');
  flags(g, 'U_KILLA_KANS_A').ork11e_fod_mode = 'deff_dread';
  assert.equal(fodRollModifier(poked(g).state, 'U_KILLA_KANS_A').mod, 0, 'Killa Kans (WALKER, no DEFF DREAD): +0');
  delete flags(g, 'U_KILLA_KANS_A').ork11e_fod_mode;
  flags(g, 'U_NOBZ_A').ork11e_fod_mode = 'riled_up';
  assert.equal(fodRollModifier(poked(g).state, 'U_NOBZ_A').mod, 0, 'not riled up: +0');
  flags(g, 'U_NOBZ_A').waaagh_active = true;
  assert.equal(fodRollModifier(poked(g).state, 'U_NOBZ_A').mod, 1, 'riled up (Waaagh!): +1');
  delete flags(g, 'U_NOBZ_A').waaagh_active;
  flags(g, 'U_NOBZ_A').ork11e_riled_up = true;
  assert.equal(fodRollModifier(poked(g).state, 'U_NOBZ_A').mod, 1, 'riled up (ork11e_riled_up): +1');

  // The Deff Dread is destroyed (e.g. by mortal wounds): D6+3 always passes.
  const diffs: Obj[] = [
    { op: 'set', path: 'units.U_DEFF_DREAD_A.models.0.current_wounds', value: 0 },
    { op: 'set', path: 'units.U_DEFF_DREAD_A.models.0.alive', value: false }];
  intercept(g, diffs);
  assert.ok(diffs[1].value === true && hasPendingDiff(diffs, 'U_DEFF_DREAD_A', [0]), `Deff Dread kept (D6+3 >= 4): ${JSON.stringify(diffs)}`);
  applyStateChanges(g.state, diffs as never);
  assert.ok((unit(g, 'U_DEFF_DREAD_A').models[0].alive ?? false) && Number(unit(g, 'U_DEFF_DREAD_A').models[0].current_wounds) === 0, 'Deff Dread on the battlefield, 0 wounds, pending');
  const again: Obj[] = [{ op: 'set', path: 'units.U_DEFF_DREAD_A.models.0.alive', value: false }];
  let nRolls = (g.fp().dice_log as unknown[]).length;
  intercept(g, again);
  assert.ok((g.fp().dice_log as unknown[]).length === nRolls && again[0].value === false, 'the same model is never rolled for twice');
  assert.ok(diffs[1].ork11e_fod_rolled ?? false, 'a rolled diff carries the travelling marker');
  flags(g, 'U_KILLA_KANS_A').ork11e_fod_mode = 'riled_up';
  const marked: Obj[] = [{ op: 'set', path: 'units.U_KILLA_KANS_A.models.0.alive', value: false, ork11e_fod_rolled: true }];
  intercept(g, marked);
  assert.ok((g.fp().dice_log as unknown[]).length === nRolls && marked[0].value === false, 'a diff already rolled on another peer (marker) is not rolled again');
  delete flags(g, 'U_KILLA_KANS_A').ork11e_fod_mode;

  // Selected-to-fight gate: Nobz selected -> a destroyed Nobz is removed, no roll.
  g.setFp((L) => void ((L._ork11e_selected_to_fight as Obj).U_NOBZ_A = true));
  const nd: Obj[] = [{ op: 'set', path: 'units.U_NOBZ_A.models.1.alive', value: false }];
  nRolls = (g.fp().dice_log as unknown[]).length;
  intercept(g, nd);
  assert.ok((g.fp().dice_log as unknown[]).length === nRolls && nd[0].value === false, 'unit already selected to fight: no roll, model removed');
  g.setFp((L) => void delete (L._ork11e_selected_to_fight as Obj).U_NOBZ_A);
  delete flags(g, 'U_NOBZ_A').ork11e_fod_mode;
  delete flags(g, 'U_NOBZ_A').ork11e_riled_up;

  // End-of-phase removal: the Deff Dread never fought -> removed at the end of
  // the phase, its destruction processed exactly once.
  const killsBefore = kills2(g);
  driveToPhaseEnd(g);
  if (hasPendingStratagemWindow(g.state)) {
    g.exec({ type: 'DECLINE_WINDOW_STRATAGEM', player: getPendingStratagemWindowDecider(g.state), window_id: 'fight_phase_end' });
    driveToPhaseEnd(g);
  }
  assert.ok(!(unit(g, 'U_DEFF_DREAD_A').models[0].alive ?? true) && (flags(g, 'U_DEFF_DREAD_A').ork11e_fod_pending ?? []).length === 0, 'Deff Dread removed at the end of the phase');
  assert.ok(g.done, 'phase completed');
  assert.equal(kills2(g), killsBefore + 1, `kill credited once, to the Deff Dread's opponent (P2): ${killsBefore} -> ${kills2(g)}`);
  g.live((rt) => checkKillDiffs(rt, [{ op: 'set', path: 'units.U_DEFF_DREAD_A.models.0.alive', value: false }]));
  assert.equal(kills2(g), killsBefore + 1, 'a repeated kill hook does not count it again');
  onPhaseEnd(g.ctx, g.state, new Tx(g.state), PHASE_FIGHT);
});

test('test_ork_codex_fight _section_fod_edges (F): interactive defender path — FOD rolled before the 11e allocation batch is applied, diffs marked', () => {
  // Godot drives AllocationGroupOverlay (UI) in auto mode; its _finalize_batch rules part
  // (FOD intercept on the batch diffs, apply, bodyguard check) is the engine's ALLOCATE_SAVES
  // body, resolveAllocateSaves with the FOD intercept, as processApplyMeleeSaves calls it.
  const g = game();
  setDetachment(g, 1, 'Dread Mob');
  freshFight(g);
  for (const uid of ['U_BOYZ_B', 'U_WARBOSS_A']) {
    flags(g, uid).ork11e_fod_mode = 'riled_up';
    flags(g, uid).waaagh_active = true;
  }
  const rollsBefore = (g.fp().dice_log as unknown[]).length;
  const sd = { target_unit_id: 'U_BOYZ_B', target_unit_name: 'Boyz', shooter_unit_id: 'U_CUSTODIAN_GUARD_A',
    weapon_name: 'Guardian spear', wounds_to_save: 14, total_wounds: 14, ap: -3, damage: 2, damage_raw: '2',
    base_save: 6, is_psychic: false, has_devastating_wounds: false, devastating_wounds: 0, melta_bonus: 0 };
  const res = g.live((rt) => resolveAllocateSaves(rt.env, sd as never, 1, {}, rt.state, rt.makeRng(), { fodIntercept: (d) => fodIntercept(rt, d) }));
  assert.ok(res.success, `ALLOCATE_SAVES (auto) resolves: ${res.errors.join(', ')}`);
  applyStateChanges(g.state, res.diffs);
  const ovRolls = fodRolls(g, rollsBefore);
  const ovKept = ovRolls.filter((d) => d.kept).length;
  let zeroAlive = 0;
  for (const m of unit(g, 'U_BOYZ_B').models as Obj[]) if ((m.alive ?? true) && Number(m.current_wounds ?? 1) <= 0) zeroAlive += 1;
  const casualties = Number(res.batch?.casualties ?? 0);
  console.log(`    overlay batch: casualties=${casualties} rolls=${ovRolls.length} kept=${ovKept}`);
  assert.ok(ovRolls.length > 0 && ovRolls.length === casualties, `overlay: one D6 per model its batch destroyed: ${ovRolls.length} rolls vs ${casualties} casualties`);
  assert.equal(zeroAlive, ovKept, 'overlay: kept models applied as alive with 0 wounds');
  let markedAll = true;
  let hasPending = false;
  for (const d of res.diffs as Obj[]) {
    if (String(d.path ?? '').endsWith('.alive') && !(d.ork11e_fod_rolled ?? false)) markedAll = false;
    if (String(d.path ?? '') === 'units.U_BOYZ_B.flags.ork11e_fod_pending') hasPending = true;
  }
  assert.ok(markedAll && res.diffs.length > 0, 'overlay summary: every destroyed-model diff marked as rolled');
  assert.equal(hasPending, ovKept > 0, 'overlay summary: carries the pending list');
  const nAfter = (g.fp().dice_log as unknown[]).length;
  intercept(g, structuredClone(res.diffs) as Obj[]);
  assert.equal((g.fp().dice_log as unknown[]).length, nAfter, "APPLY_MELEE_SAVES pass never re-rolls the overlay's models");
  onPhaseEnd(g.ctx, g.state, new Tx(g.state), PHASE_FIGHT);
});

test('test_ork_codex_fight _section_fod_edges (F): phase left by a transition — kept models still removed on exit', () => {
  const g = game();
  setDetachment(g, 1, 'Dread Mob');
  freshFight(g);
  flags(g, 'U_DEFF_DREAD_A').ork11e_fod_mode = 'deff_dread';
  const d2: Obj[] = [{ op: 'set', path: 'units.U_DEFF_DREAD_A.models.0.current_wounds', value: 0 },
    { op: 'set', path: 'units.U_DEFF_DREAD_A.models.0.alive', value: false }];
  intercept(g, d2);
  applyStateChanges(g.state, d2 as never);
  transition(g, PHASE_COMMAND);
  assert.ok(!(unit(g, 'U_DEFF_DREAD_A').models[0].alive ?? true), 'phase exit removes kept models');
});

// ---------------------------------------------------------------------------
// H. fight_phase_end + KEEP IT RUNNIN'
// ---------------------------------------------------------------------------

/** _boyz_by_trukk: Boyz + attached Warboss in two ranks just in front of the Trukk. */
function boyzByTrukk(g: Game): void {
  place(g, 'U_BOYZ_B', [...row(15.0, 9.8, 5, 1.3), ...row(15.0, 11.1, 5, 1.3)]);
  place(g, 'U_WARBOSS_A', [[13.6, 9.9]]);
}

const FPE = { phase: 'fight' };

test("test_ork_codex_fight _section_keep_it_runnin (H): fight_phase_end offers, gates, the real end-of-phase window, embark follow-up", () => {
  const g = game();
  setDetachment(g, 1, 'Blitz Brigade');
  const id = sid(g, 1, CSV_KIR);
  assert.ok(id !== '', "KEEP IT RUNNIN' loaded (Blitz Brigade)");
  freshFight(g);
  assert.ok(Boolean(flags(g, 'U_BOYZ_B').was_eligible_to_fight ?? false), "Boyz stamped 'was eligible to fight' at phase start");
  assert.ok(!offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes('U_BOYZ_B'), 'not offered while engaged');
  boyzByTrukk(g);
  place(g, 'U_KOMMANDOS_A', [...row(6.2, 9.4, 5, 1.3), ...row(6.2, 10.7, 5, 1.3)]);
  let offs = offers(g, 1, 'fight_phase_end', FPE);
  const t = offerTargets(offs, id);
  assert.ok(t.includes('U_BOYZ_B'), `offered: unengaged Boyz wholly within 6" of the Trukk: ${JSON.stringify(offs)}`);
  assert.ok(!t.includes('U_WARBOSS_A'), 'attached Warboss is not offered on its own');
  assert.ok(!t.includes('U_KOMMANDOS_A'), `not offered: Kommandos were never eligible to fight: ${JSON.stringify(t)}`);
  let entry = offerEntry(offs, id, 'U_BOYZ_B');
  assert.ok(!Object.hasOwn(entry, 'secondary') && String(entry.label ?? '').includes('Trukk'), `single transport: no secondary pick, label names it: ${JSON.stringify(entry)}`);
  assert.ok(!offerIds(offers(g, 1, 'unit_selected_to_fight', { unit_id: 'U_BOYZ_B' })).includes(id), 'not offered in another window');
  // Out of range
  const saved = structuredClone(unit(g, 'U_BOYZ_B').models[9].position);
  unit(g, 'U_BOYZ_B').models[9].position = { x: 15.0 * PX, y: 16.5 * PX };
  assert.ok(!offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes('U_BOYZ_B'), 'not offered: one model not wholly within 6"');
  unit(g, 'U_BOYZ_B').models[9].position = saved;
  // Capacity: Trukk (12) already carrying 10 Gretchin cannot take 11 more models.
  unit(g, 'U_TRUKK_A').transport_data.embarked_units = ['U_GRETCHIN_D'];
  unit(g, 'U_GRETCHIN_D').embarked_in = 'U_TRUKK_A';
  assert.ok(!offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes('U_BOYZ_B'), 'not offered: transport without the capacity');
  unit(g, 'U_TRUKK_A').transport_data.embarked_units = [];
  delete unit(g, 'U_GRETCHIN_D').embarked_in;
  // Two transports -> secondary pick.
  const bwSaved = structuredClone(unit(g, 'U_BATTLEWAGON_A').models[0].position);
  unit(g, 'U_BATTLEWAGON_A').models[0].position = { x: 17.6 * PX, y: 15.6 * PX };
  entry = offerEntry(offers(g, 1, 'fight_phase_end', FPE), id, 'U_BOYZ_B');
  const opts = ((entry.secondary ?? {}).options ?? []).map((o: Obj) => String(o.id));
  assert.ok(opts.includes('U_TRUKK_A') && opts.includes('U_BATTLEWAGON_A'), `two transports in range: secondary pick lists both: ${JSON.stringify(entry)}`);
  unit(g, 'U_BATTLEWAGON_A').models[0].position = bwSaved;

  // Real end of phase: END_FIGHT -> Consolidate step -> fight_phase_end window.
  const cp0 = cp(g, 1);
  driveToPhaseEnd(g);
  const pend = getPendingStratagemWindow(g.state) as Obj;
  assert.ok(hasPendingStratagemWindow(g.state) && String(pend.window_id ?? '') === 'fight_phase_end' && getPendingStratagemWindowDecider(g.state) === 1,
    `fight_phase_end window pending for the ACTIVE player first: ${JSON.stringify(pend)}`);
  assert.ok(!g.done, 'phase not completed while the window waits');
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'fight_phase_end', stratagem_id: id, target_unit_id: 'U_BOYZ_B' });
  assert.ok(use.success, `USE succeeds: ${use.error}`);
  assert.equal(cp(g, 1), cp0 - 1, 'CP -1');
  assert.equal(String(unit(g, 'U_BOYZ_B').embarked_in ?? ''), 'U_TRUKK_A', 'embark follow-up: Boyz embarked within the Trukk');
  assert.equal(String(unit(g, 'U_WARBOSS_A').embarked_in ?? ''), 'U_TRUKK_A', 'attached Warboss embarked too');
  const emb: string[] = unit(g, 'U_TRUKK_A').transport_data.embarked_units;
  assert.ok(emb.includes('U_BOYZ_B') && emb.includes('U_WARBOSS_A'), 'Trukk lists both units');
  const m0 = unit(g, 'U_BOYZ_B').models[0];
  assert.equal(Object.hasOwn(m0, 'position') ? m0.position : 1, null, 'models left the battlefield (positions cleared)');
  const hasEmbarkDiff = (use.changes as Obj[]).some((d) => String(d.path ?? '') === 'units.U_BOYZ_B.embarked_in');
  assert.ok(hasEmbarkDiff, 'embark diffs in the action result (replay/network)');
  assert.ok(g.done && !hasPendingStratagemWindow(g.state), 'phase completed after the window(s)');
});

test("test_ork_codex_fight _section_keep_it_runnin (H): OrkCodexFight.ai_score for KEEP IT RUNNIN' (the AIPlayer decider part is AI-owned)", () => {
  const g = game();
  setDetachment(g, 1, 'Blitz Brigade');
  const id = sid(g, 1, CSV_KIR);
  const kir = getStratagem(g.ctx, g.state, id);
  freshFight(g);
  boyzByTrukk(g);
  place(g, 'U_GRETCHIN_C', row(1.5, 1.5, 10, 0.0));
  assert.ok(aiScore(g, kir, 1, 'U_GRETCHIN_C', 'fight_phase_end', {}) < 2.0, 'AI score: no enemy within 12" -> keep the CP');
  place(g, 'U_CUSTODIAN_GUARD_C', row(14.0, 19.0, 5, 1.7));
  assert.ok(aiScore(g, kir, 1, 'U_BOYZ_B', 'fight_phase_end', {}) >= 2.0, 'AI score: enemy within 12" -> worth it');
  // AI-owned (AIPlayer enabled for P1, AIDecisionMaker.decide_window_stratagem at fight_phase_end):
  //   "AI decider used KEEP IT RUNNIN' synchronously (enemies within 12\")", "…and the phase completed (no stall)".
});

// ---------------------------------------------------------------------------
// H2. reverify:RV-2 networked host path: GameManager END_FIGHT
// ---------------------------------------------------------------------------

test('test_ork_codex_fight _section_keep_it_runnin_host_path (H2): END_FIGHT through the host action path reaches the fight_phase_end window, stamp, USE, completion', () => {
  // GameManager.apply_action is the engine's dispatch (the net Room's host path calls it).
  const g = game();
  setDetachment(g, 1, 'Blitz Brigade');
  const id = sid(g, 1, CSV_KIR);
  freshFight(g);
  boyzByTrukk(g);
  assert.ok(offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes('U_BOYZ_B'), 'KIR offered on the Boyz');
  const cp0 = cp(g, 1);
  const last = driveToPhaseEnd(g);
  assert.ok(hasPendingStratagemWindow(g.state) && String((getPendingStratagemWindow(g.state) as Obj).window_id ?? '') === 'fight_phase_end' && !g.done,
    `GameManager END_FIGHT reaches the fight_phase_end window (phase not completed): pending=${JSON.stringify(getPendingStratagemWindow(g.state))} done=${g.done}`);
  const stamp: Obj = last.stratagem_window_opened ?? {};
  assert.ok(String(stamp.window_id ?? '') === 'fight_phase_end' && Number(stamp.player ?? 0) === 1, `the END_FIGHT result carries the window stamp for the client mirror: ${JSON.stringify(stamp)}`);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'fight_phase_end', stratagem_id: id, target_unit_id: 'U_BOYZ_B', context: {} });
  assert.ok(use.success && cp(g, 1) === cp0 - 1 && String(unit(g, 'U_BOYZ_B').embarked_in ?? '') === 'U_TRUKK_A',
    `USE through GameManager succeeds, CP -1, Boyz embarked: ${use.error} cp ${cp0}->${cp(g, 1)}`);
  for (let i = 0; i < 3; i++) {
    if (!hasPendingStratagemWindow(g.state)) break;
    const w = getPendingStratagemWindow(g.state) as Obj;
    g.exec({ type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player ?? 0), window_id: String(w.window_id ?? '') });
  }
  assert.ok(g.done && !hasPendingStratagemWindow(g.state), 'the window decisions complete the Fight phase');
});

// ---------------------------------------------------------------------------
// I. INSTINCTIVE HUNTERS
// ---------------------------------------------------------------------------

test("test_ork_codex_fight _section_instinctive_hunters (I): own turn: never offered", () => {
  const g = game();
  setDetachment(g, 1, 'Da Big Hunt');
  const id = sid(g, 1, CSV_IH);
  assert.ok(id !== '', 'INSTINCTIVE HUNTERS loaded (Da Big Hunt)');
  freshFight(g);
  place(g, 'U_BEAST_SNAGGA_BOYZ_A', [...row(1.0, 22.0, 5, 1.3), ...row(1.0, 23.3, 5, 1.3)]);
  assert.ok(!offerIds(offers(g, 1, 'fight_phase_end', FPE)).includes(id), "own Fight phase: not offered (opponent's turn only)");
});

test("test_ork_codex_fight _section_instinctive_hunters (I): opponent's Fight phase: gates, the fight_phase_end window, strategic_reserves follow-up", () => {
  const g = game();
  setDetachment(g, 1, 'Da Big Hunt');
  const id = sid(g, 1, CSV_IH);
  freshFight(g, (gg) => void (gg.state.meta.active_player = 2));
  assert.equal(Number(g.state.meta.active_player), 2, 'P2 is the active player');
  const bs = 'U_BEAST_SNAGGA_BOYZ_A';
  assert.ok(!offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes(bs), 'engaged Beast Snagga not offered');
  place(g, bs, [...row(16.0, 22.0, 5, 1.3), ...row(16.0, 23.3, 5, 1.3)]);
  assert.ok(!offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes(bs), 'unengaged but not within 6" of an edge: not offered');
  place(g, bs, [...row(1.0, 22.0, 5, 1.3), ...row(1.0, 23.3, 5, 1.3)]);
  assert.deepEqual(offerTargets(offers(g, 1, 'fight_phase_end', FPE), id), [bs], 'unengaged within 6" of a battlefield edge: offered');
  assert.ok(!offerTargets(offers(g, 1, 'fight_phase_end', FPE), id).includes('U_FLASH_GITZ_A'), 'not offered to a non-BEAST SNAGGA unit near the edge');
  const cp0 = cp(g, 1);
  driveToPhaseEnd(g);
  assert.ok(hasPendingStratagemWindow(g.state) && getPendingStratagemWindowDecider(g.state) === 1,
    `fight_phase_end: Custodes (active, no offers) first, then the Ork window: ${JSON.stringify(getPendingStratagemWindow(g.state))}`);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'fight_phase_end', stratagem_id: id, target_unit_id: bs });
  assert.ok(use.success, `USE succeeds: ${use.error}`);
  assert.equal(cp(g, 1), cp0 - 1, 'CP -1 (non-active player)');
  const u = unit(g, bs);
  assert.ok(Number(u.status ?? -1) === UnitStatus.IN_RESERVES && String(u.reserve_type ?? '') === 'strategic_reserves', `strategic_reserves follow-up: unit IN_RESERVES / strategic_reserves: ${u.status}`);
  assert.ok(Boolean(u.flags.repositioned_to_reserves ?? false), 'repositioned flag (20.04 exemption)');
  assert.ok(g.done, 'phase completed');
});

// ---------------------------------------------------------------------------
// J. AI decisions (engine parts only)
// ---------------------------------------------------------------------------

test("test_ork_codex_fight _section_ai (J): MOW 'EM DOWN offer + OrkCodexFight.ai_score (AIDecisionMaker / AIPlayer checks are AI-owned)", () => {
  const g = game();
  setDetachment(g, 1, 'War Horde');
  const mow = sid(g, 1, CSV_MOW);
  freshFight(g);
  // AI-owned: "AI uses ORKS IS NEVER BEATEN when Custodians charge into Boyz",
  //           "AI declines when the unit has already fought (no swing back left)" (AIDecisionMaker.decide_window_stratagem).
  // MOW 'EM DOWN: engaged charged Battlewagon vs a 5-model unit.
  place(g, 'U_CUSTODIAN_GUARD_C', row(6.3, 9.6, 5, 1.6));
  flags(g, 'U_BATTLEWAGON_A').charged_this_turn = true;
  const mctx = { phase: 'fight', unit_id: 'U_BATTLEWAGON_A' };
  assert.ok(offerIds(offers(g, 1, 'unit_selected_to_fight', mctx)).includes(mow), "MOW 'EM DOWN offered for the AI too");
  const ms = aiScore(g, getStratagem(g.ctx, g.state, mow), 1, 'U_BATTLEWAGON_A', 'unit_selected_to_fight', mctx);
  assert.ok(ms > 0.0, `MOW 'EM DOWN AI score > 0 when engaged with a 5+ model unit (${ms.toFixed(2)})`);
  // AI-owned: "AI enemy_targets_unit_fight window resolves synchronously", "AI spent 1 CP and marked the Boyz",
  //           "synchronous diffs handed back" (AIPlayer seat + AIDecisionMaker through open_stratagem_window).
});

// ---------------------------------------------------------------------------
// K. ScoringPhase: repositioned units survive the round-3 reserves cull
// ---------------------------------------------------------------------------

// Not re-ported: both checks ("repositioned Beast Snagga not destroyed", "ordinary reserves unit
// still destroyed") are covered by test/scoring-phase.test.ts 'end of Round 3: units still in
// reserves (and embarked in them) are destroyed, repositioned ones kept' (END_SCORING at the end of
// Round 3 through dispatch -> ScoringPhase._destroy_remaining_reserves: the repositioned_to_reserves
// unit K is kept, the ordinary IN_RESERVES unit R is destroyed).
