// Port of the AI-owned checks of 40k/tests/test_ork_codex_fight.gd (fight parity audit AI-2):
// section H (_section_keep_it_runnin, its AIPlayer half) and section J (_section_ai, its
// AIDecisionMaker / AIPlayer checks). The engine-owned checks of the same sections (offers,
// gates, OrkCodexFight.ai_score) are ported in web/packages/engine/test/ork-fight-godot-ports.test.ts
// (session Y6); this file mirrors that harness through the engine's package exports.
//
// Every Godot `_check` here is one assert with the same label. Each test starts from a fresh
// load of the fixture save (Godot restores the board with _restore_unit_state between parts).
//
// How the Godot test's calls map:
//   _fresh_fight()                     reset usage + CP 6, COMMAND, COMMAND -> FIGHT, the END_PILE_IN halves
//   _no_phase_advance(phase)           the FIGHT handler's completionHold (the phase stays current; held = _phase_done)
//   _drive_to_phase_end(phase)         owed fights settled, then END_FIGHT until a window pends or the phase completes
//   phase.execute_action(a)            dispatch(ctx, S, a)
//   phase.open_stratagem_window(...)   openStratagemWindow on a WindowCtx over the Fight SPEC;
//   phase.consume_window_diffs()       consumeWindowDiffs on that same WindowCtx
//   ai.enabled / ai.ai_players         ctx.seats.isAi, with this package's AiWindowDecider on ctx.windowDecider
//   ADM.decide_window_stratagem        decideWindowStratagem (src/reactive/window.ts)
//
// Godot pokes GameState directly and has no derived-answer caches; the engine caches rules answers
// per state epoch (core/epoch.ts), so every direct write here is followed by bumpStateEpoch (`poked`).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PhaseRegistry, Tx, applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, runDeferredCompletions, startPhase, trackState, transitionToPhase,
  type Action, type DispatchResult, type EngineContext, type PhaseHandler, type State,
} from '@w40k/engine/core';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { PORTED_PHASE_HANDLERS, engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { FightRt, SPEC as FIGHT_SPEC, STEP_ACTIVE, unfoughtEligibleUnits } from '@w40k/engine/phases/fight';
import { markFought } from '@w40k/engine/rules/fight-sequencer';
import { consumeWindowDiffs, hasPendingStratagemWindow, openStratagemWindow, windowCtx } from '@w40k/engine/engine/windows';
import { getFactionStratagemsForPlayer, getWindowOffers, loadAllFactionStratagemsDiffs, onPhaseEnd } from '@w40k/engine/stratagems';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { decideWindowStratagem } from '../src/reactive/window.ts';
import { createAiMemory } from '../src/memory.ts';
import { configLayers } from '../src/data.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- save / phase state is untyped JSON
type Obj = { [k: string]: any };

const FIXTURE = 'ork11e_orks_active';
const PHASE_COMMAND = 6;
const PHASE_FIGHT = 10;
const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const CSV_OINB = 'orks-is-never-beaten-war-horde';
const CSV_KIR = 'keep-it-runnin-blitz-brigade';

const LOADOUT = nodeLoadoutContext();
const AI_DATA = loadAiData();

function loadFixture(): State {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`../../../../40k/tests/saves/${FIXTURE}.w40ksave`, import.meta.url))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${FIXTURE} loads`);
  return r.state as State;
}

/** The live game: the engine context (every ported phase, every codex module), the state, AIPlayer's seats. */
class Game {
  readonly ai = new Set<number>();
  readonly ctx: EngineContext;
  readonly S: State;
  readonly adm: AiWindowDecider;
  /** _phase_done: the Fight phase emitted phase_completed (held, see HOLD) */
  done = false;

  constructor() {
    this.S = loadFixture();
    const registry = new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== PHASE_FIGHT ? h : { ...h, completionHold: (c, s) => h.completionHold?.(c, s) ?? HOLD })));
    this.ctx = engineContextFor({ initialState: this.S }, {
      registry,
      seats: { isAi: (p: number) => this.ai.has(p), networked: false },
      settings: { autoAllocateWounds: true },
      seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }),
      data: { loadout: LOADOUT } as never,
    });
    // AIDecisionMaker (static: one memory) answering the AI seat's windows (BasePhase._ai_decide_window).
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(AI_DATA));
    this.adm = new AiWindowDecider({ mem, data: AI_DATA, abilityEffects: ABILITY_EFFECTS, loadout: LOADOUT, engine: this.ctx });
    this.ctx.windowDecider = this.adm;
  }

  fp(): Obj {
    return (this.S.phase_state as Obj).fight ?? {};
  }

  note(r: Pick<DispatchResult, 'events'>): void {
    for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === PHASE_FIGHT) this.done = true;
  }

  poked(): this {
    bumpStateEpoch(this.S);
    return this;
  }

  setDetachment(player: number, det: string): void {
    (this.S.factions as Obj)[String(player)].detachment = det;
    applyStateChanges(this.S, loadAllFactionStratagemsDiffs(this.ctx, this.S));
  }

  sid(player: number, csv: string): string {
    for (const s of getFactionStratagemsForPlayer(this.ctx, this.S, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
    return '';
  }

  cp(p: number): number {
    return Number((this.S.players as Obj)[String(p)].cp);
  }

  unit(uid: string): Obj {
    return (this.S.units as Obj)[uid] ?? {};
  }

  flags(uid: string): Obj {
    const u = this.unit(uid);
    if (u.flags === null || typeof u.flags !== 'object' || Array.isArray(u.flags)) u.flags = {};
    return u.flags;
  }

  /** _place: model i at points[i] (inches). */
  place(uid: string, points: Array<[number, number]>): void {
    const models: Obj[] = this.unit(uid).models ?? [];
    for (let i = 0; i < models.length && i < points.length; i++) models[i].position = { x: points[i][0] * PX, y: points[i][1] * PX };
  }

  exec(action: Obj): Obj {
    const r = dispatch(this.ctx, this.S, structuredClone(action) as Action);
    this.note(r);
    return { success: r.success, error: r.error, changes: r.changes, ...(r.result ?? {}) };
  }

  /** PhaseManager.transition_to_phase(phase) outside an action. */
  transition(phase: number): void {
    enterPipeline(this.S);
    try {
      trackState(this.S);
      const tx = new Tx(this.S);
      transitionToPhase(this.ctx, this.S, tx, phase);
      runDeferredCompletions(this.ctx, this.S, tx);
      this.note(tx);
    } finally {
      exitPipeline(this.S);
    }
  }

  /** _fresh_fight: _reset_usage, COMMAND, FIGHT, the END_PILE_IN halves. */
  freshFight(): void {
    const S = this.S as Obj;
    S.stratagem_manager = { ...(S.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
    S.players['1'].cp = 6;
    S.players['2'].cp = 6;
    S.meta.phase = PHASE_COMMAND;
    this.note(startPhase(this.ctx, this.S));
    this.transition(PHASE_FIGHT);
    assert.equal(S.meta.phase, PHASE_FIGHT, 'in the Fight phase');
    this.done = false;
    for (let i = 0; i < 2; i++) {
      if (this.fp().pile_in_step_11e !== STEP_ACTIVE) break;
      const r = this.exec({ type: 'END_PILE_IN', player: this.fp().piling_in_player_11e });
      assert.ok(r.success, `END_PILE_IN: ${r.error}`);
    }
  }

  /** _drive_to_phase_end: owed fights settled, then END_FIGHT until a window pends or the phase completes. */
  driveToPhaseEnd(): void {
    enterPipeline(this.S);
    try {
      const rt = new FightRt(this.ctx, this.S, new Tx(this.S), FIGHT_SPEC);
      const L = rt.L as Obj;
      if (L.sequencer_11e !== null) for (const e of unfoughtEligibleUnits(rt)) L.sequencer_11e = markFought(L.sequencer_11e, String(e.unit_id ?? ''), rt.state);
      rt.flush();
    } finally {
      exitPipeline(this.S);
    }
    for (let i = 0; i < 8; i++) {
      if (hasPendingStratagemWindow(this.S) || this.done) return;
      let who = Number((this.S.meta as Obj).active_player);
      if (this.fp().consolidation_step_11e === STEP_ACTIVE) who = this.fp().consolidating_player_11e;
      this.exec({ type: 'END_FIGHT', player: who });
    }
  }
}

function row(x0: number, y: number, n: number, dx: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) out.push([x0 + i * dx, y]);
  return out;
}

test("H. KEEP IT RUNNIN': the AI seat's fight_phase_end decider (test_ork_codex_fight.gd _section_keep_it_runnin, AIPlayer part)", () => {
  const g = new Game();
  g.setDetachment(1, 'Blitz Brigade');
  const sid = g.sid(1, CSV_KIR);
  assert.ok(sid !== '', "KEEP IT RUNNIN' loaded (Blitz Brigade)");
  g.freshFight();
  // _boyz_by_trukk, then Gretchin far away and Custodian Guard C within 12" of the exposed Boyz.
  g.place('U_BOYZ_B', [...row(15.0, 9.8, 5, 1.3), ...row(15.0, 11.1, 5, 1.3)]);
  g.place('U_WARBOSS_A', [[13.6, 9.9]]);
  g.place('U_GRETCHIN_C', row(1.5, 1.5, 10, 0.0));
  g.place('U_CUSTODIAN_GUARD_C', row(14.0, 19.0, 5, 1.7));
  g.poked();
  g.ai.add(1);
  const cp0 = g.cp(1);
  g.driveToPhaseEnd();
  g.ai.delete(1);
  const emb = String(g.unit('U_BOYZ_B').embarked_in ?? '');
  assert.ok(emb === 'U_TRUKK_A' && g.cp(1) === cp0 - 1, `AI decider used KEEP IT RUNNIN' synchronously (enemies within 12"): embarked_in=${emb} cp ${cp0}->${g.cp(1)}`);
  assert.ok(g.done, '…and the phase completed (no stall)');
});

test('J. AI decisions: ORKS IS NEVER BEATEN (test_ork_codex_fight.gd _section_ai, AIDecisionMaker / AIPlayer checks)', () => {
  const g = new Game();
  g.setDetachment(1, 'War Horde');
  const oinb = g.sid(1, CSV_OINB);
  assert.ok(oinb !== '', 'ORKS IS NEVER BEATEN loaded (War Horde)');
  g.freshFight();
  const ctx = { phase: 'fight', attacker_unit_id: 'U_CUSTODIAN_GUARD_A', target_unit_ids: ['U_BOYZ_B'] };
  let offers = getWindowOffers(g.poked().ctx, g.S, 1, 'enemy_targets_unit_fight', ctx) as Obj[];
  let d: Obj = decideWindowStratagem(g.adm.context(g.S), 1, 'enemy_targets_unit_fight', offers, ctx, g.adm.codexAi);
  assert.ok(d.use === true && String(d.stratagem_id ?? '') === oinb, `AI uses ORKS IS NEVER BEATEN when Custodians charge into Boyz: ${JSON.stringify(d)}`);
  g.flags('U_BOYZ_B').has_fought = true;
  offers = getWindowOffers(g.poked().ctx, g.S, 1, 'enemy_targets_unit_fight', ctx) as Obj[];
  d = decideWindowStratagem(g.adm.context(g.S), 1, 'enemy_targets_unit_fight', offers, ctx, g.adm.codexAi);
  assert.ok(!(d.use ?? true), `AI declines when the unit has already fought (no swing back left): ${JSON.stringify(d)}`);
  delete g.flags('U_BOYZ_B').has_fought;
  // The MOW 'EM DOWN set-up between them (its offer / ai_score checks are engine-owned, ported by Y6).
  g.place('U_CUSTODIAN_GUARD_C', row(6.3, 9.6, 5, 1.6));
  g.flags('U_BATTLEWAGON_A').charged_this_turn = true;
  g.poked();
  // Synchronous AI window in the real hook: never pauses.
  g.ai.add(1);
  const cp0 = g.cp(1);
  const w = windowCtx(g.ctx, g.S, new Tx(g.S), FIGHT_SPEC);
  const paused = openStratagemWindow(w, 1, 'enemy_targets_unit_fight', ctx, '');
  const sync = consumeWindowDiffs(w);
  g.ai.delete(1);
  assert.ok(!paused && !hasPendingStratagemWindow(g.S), 'AI enemy_targets_unit_fight window resolves synchronously');
  assert.ok(g.cp(1) === cp0 - 1 && String(g.flags('U_BOYZ_B').ork11e_fod_mode ?? '') === 'riled_up', `AI spent 1 CP and marked the Boyz: cp ${cp0}->${g.cp(1)} mode=${g.flags('U_BOYZ_B').ork11e_fod_mode}`);
  assert.ok(sync.length > 0, 'synchronous diffs handed back');
  onPhaseEnd(g.ctx, g.S, new Tx(g.S), PHASE_FIGHT);
});
