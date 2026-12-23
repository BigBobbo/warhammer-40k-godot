// Port of 40k/tests/test_custodes_codex_fight.gd section M (_section_ai): the
// AI's answers to the Codex: Adeptus Custodes (11e) FIGHT group stratagem
// windows (AIDecisionMaker.decide_window_stratagem, the AI seat's synchronous
// window answer, AIDecisionMaker._cus11e_ai_step_select) against the same board
// (tests/saves/cus11e_c5_active: P1 Custodes active vs P2 Orks). Sections A-L
// are ported in web/packages/engine/test/custodes-fight-godot-ports.test.ts
// (same harness, mirrored here with the engine's package exports).
//
// Every Godot `_check` is one assert with the same label. Each half of the
// section starts from a fresh load of the save (Godot restores the board with
// _restore_unit_state between them).
//
// How the Godot test's calls map:
//   PM.transition_to_phase(p)          transitionToPhase on the live state
//   _no_phase_advance(phase)           the FIGHT handler's completionHold (the phase stays current)
//   phase.execute_action(a)            dispatch(ctx, S, a)
//   phase.open_stratagem_window(...)   openStratagemWindow on a WindowCtx over the Fight SPEC;
//   phase.consume_window_diffs()       consumeWindowDiffs on that same WindowCtx
//   ai.enabled / ai.ai_players         ctx.seats.isAi, with this package's AiWindowDecider on ctx.windowDecider
//   ADM.decide_window_stratagem        decideWindowStratagem (src/reactive/window.ts)
//   ADM._cus11e_ai_step_select         cus11eAiStepSelect (src/phases/fight.ts)
//   Fight.ai_score                     CUSTODES_DISPATCHER.aiScore (CustodesCodexFight's aiScore; 0 for a row it does not implement)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PhaseRegistry, Tx, dispatch, runDeferredCompletions, startPhase, transitionToPhase, type EngineContext, type PhaseHandler } from '@w40k/engine/core';
import { applyStateChanges } from '@w40k/engine/core';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { PORTED_PHASE_HANDLERS, engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { fightPhase, SPEC as FIGHT_SPEC } from '@w40k/engine/phases/fight';
import { consumeWindowDiffs, getPendingStratagemWindow, hasPendingStratagemWindow, openStratagemWindow, windowCtx } from '@w40k/engine/engine/windows';
import { getFactionStratagemsForPlayer, getStratagem, getWindowOffers, loadAllFactionStratagemsDiffs, onPhaseEnd } from '@w40k/engine/stratagems';
import { CUSTODES_DISPATCHER } from '@w40k/engine/codex';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { decideWindowStratagem } from '../src/reactive/window.ts';
import { createAiMemory } from '../src/memory.ts';
import { aiDataFrom, configLayers } from '../src/data.ts';
import { loadConfigOverrides } from '../src/params.ts';
import type { AbilityEffectsTable } from '../src/eval/abilities.ts';
import { cus11eAiStepSelect } from '../src/phases/fight.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- save / phase state is untyped JSON
type Obj = { [k: string]: any };

const FIXTURE = 'cus11e_c5_active';
const PHASE_COMMAND = 6;
const PHASE_FIGHT = 10;
const STEP_ACTIVE = 1; // FightPhase.PileInStep11e.ACTIVE
const CSV_BM = 'anathema-blademastery-null-maiden-vigil';
const CSV_LW = 'lightning-wrath-dread-host';

const LOADOUT = nodeLoadoutContext();
const readJson = (url: URL): unknown => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
const AI_DATA = aiDataFrom(readJson(new URL('../src/data/generated/ai-data.json', import.meta.url)));
const ABILITY_EFFECTS = (readJson(new URL('../../engine/src/data/generated/abilities-tables.json', import.meta.url)) as Obj).ABILITY_EFFECTS as AbilityEffectsTable;

/** 40k/tests/saves/<name>.w40ksave (the Godot test fixture). */
function loadFixture(name: string): Obj {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`fixture ${name}: ${JSON.stringify(r)}`);
  return r.state as Obj;
}

/** The live game: the engine context (every ported phase, every codex module), the state, AIPlayer's seats. */
class Game {
  readonly ai = new Set<number>();
  readonly ctx: EngineContext;
  readonly S: Obj;
  readonly adm: AiWindowDecider;

  constructor() {
    this.S = loadFixture(FIXTURE);
    // _no_phase_advance: the Fight phase's phase_completed no longer reaches PhaseManager.
    const fight: PhaseHandler = {
      ...fightPhase,
      completionHold: (c, s) => fightPhase.completionHold?.(c, s) ?? 'test: phase_completed disconnected (_no_phase_advance)',
    };
    this.ctx = engineContextFor({ initialState: this.S as never }, {
      registry: new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h) => (h.phase === PHASE_FIGHT ? fight : h))),
      seats: { isAi: (p: number) => this.ai.has(p), networked: false },
      settings: { autoAllocateWounds: true },
      seeds: new SeedSource({ testModeSeed: 20260 }),
      data: { loadout: LOADOUT } as never,
    });
    // AIDecisionMaker (static: one memory) answering the AI seat's windows (BasePhase._ai_decide_window).
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(AI_DATA));
    this.adm = new AiWindowDecider({ mem, data: AI_DATA, abilityEffects: ABILITY_EFFECTS, loadout: LOADOUT, engine: this.ctx });
    this.ctx.windowDecider = this.adm;
    // _stage_fixture: SaveLoadManager.load_game (the save's phase, COMMAND, is entered)
    assert.ok(startPhase(this.ctx, this.S).success, `fixture ${FIXTURE} loads`);
  }

  fp(): Obj {
    return this.S.phase_state?.fight ?? {};
  }

  setDetachment(player: number, det: string): void {
    this.S.factions[String(player)].detachment = det;
    applyStateChanges(this.S, loadAllFactionStratagemsDiffs(this.ctx, this.S));
  }

  sid(player: number, csv: string): string {
    for (const s of getFactionStratagemsForPlayer(this.ctx, this.S, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
    return '';
  }

  cp(p: number): number {
    return Number(this.S.players[String(p)].cp);
  }

  flags(uid: string): Obj {
    const u = this.S.units[uid] ?? {};
    if (u.flags === null || typeof u.flags !== 'object' || Array.isArray(u.flags)) u.flags = {};
    return u.flags;
  }

  resetUsage(cp = 6): void {
    this.S.stratagem_manager = { ...(this.S.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
    this.S.players['1'].cp = cp;
    this.S.players['2'].cp = cp;
  }

  transition(p: number): void {
    const tx = new Tx(this.S);
    transitionToPhase(this.ctx, this.S, tx, p);
    runDeferredCompletions(this.ctx, this.S, tx);
  }

  cus11eUnready(): void {
    const rnd = Number(this.S.meta.battle_round);
    for (const uid of Object.keys(this.S.units)) {
      const f = this.flags(uid);
      delete f.cus11e_readied;
      f.cus11e_master_of_katahs_round = rnd;
    }
    this.flags('U_TRAJANN_A').moment_shackle_used = true;
  }

  exec(action: Obj): Obj {
    const r = dispatch(this.ctx, this.S, structuredClone(action) as never);
    return { success: r.success, error: r.error, ...(r.result ?? {}) };
  }

  declinePending(): void {
    for (let n = 0; n < 8 && hasPendingStratagemWindow(this.S); n++) {
      const w = getPendingStratagemWindow(this.S);
      this.exec({ type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player ?? 0), window_id: String(w.window_id ?? '') });
    }
  }

  /** _fresh_fight(Callable(), end_pile_in) */
  freshFight(endPileIn = true): void {
    this.resetUsage();
    this.transition(PHASE_COMMAND);
    this.cus11eUnready();
    this.transition(PHASE_FIGHT);
    this.declinePending();
    if (endPileIn) {
      for (let i = 0; i < 2; i++) {
        if (Number(this.fp().pile_in_step_11e) !== STEP_ACTIVE) break;
        this.exec({ type: 'END_PILE_IN', player: Number(this.fp().piling_in_player_11e) });
        this.declinePending();
      }
    }
  }
}

test('M. AI decisions: ANATHEMA BLADEMASTERY window (test_custodes_codex_fight.gd _section_ai)', () => {
  const g = new Game();
  g.setDetachment(1, 'Null Maiden Vigil');
  const bm = g.sid(1, CSV_BM);
  g.freshFight();
  const ctx = { phase: 'fight', unit_id: 'U_VIGILATORS_A' };
  const offers = getWindowOffers(g.ctx, g.S, 1, 'unit_selected_to_fight', ctx) as Obj[];
  const d: Obj = decideWindowStratagem(g.adm.context(g.S as never), 1, 'unit_selected_to_fight', offers, ctx, g.adm.codexAi);
  assert.ok(d.use === true && String(d.stratagem_id ?? '') === bm, `AI uses ANATHEMA BLADEMASTERY on engaged Vigilators: ${JSON.stringify(d)}`);
  const dctx: Obj = d.context ?? {};
  assert.ok(['lethal_hits', 'sustained_hits'].includes(String(dctx.variant_id ?? '')), `AI picks a variant: ${JSON.stringify(d)}`);
  g.ai.add(1);
  const cp0 = g.cp(1);
  const w = windowCtx(g.ctx, g.S, new Tx(g.S), FIGHT_SPEC);
  const paused = openStratagemWindow(w, 1, 'unit_selected_to_fight', ctx, '');
  const sync = consumeWindowDiffs(w);
  g.ai.delete(1);
  assert.ok(!paused && !hasPendingStratagemWindow(g.S), 'AI window resolves synchronously (never pauses)');
  assert.ok(g.cp(1) === cp0 - 1 && Object.hasOwn(g.flags('U_VIGILATORS_A'), 'cus11e_anathema_blademastery'), 'AI spent 1 CP and the flag is set');
  assert.ok(sync.length > 0, 'synchronous diffs handed back');
  onPhaseEnd(g.ctx, g.S, new Tx(g.S), PHASE_FIGHT);
});

test('M. AI decisions: LIGHTNING WRATH pile-in select (test_custodes_codex_fight.gd _section_ai)', () => {
  const g = new Game();
  // LIGHTNING WRATH / EMPEROR'S DOMAIN: the AI selects the unit first, decides.
  g.setDetachment(1, 'Dread Host');
  g.freshFight(false);
  if (Number(g.fp().piling_in_player_11e) !== 1) {
    g.exec({ type: 'END_PILE_IN', player: Number(g.fp().piling_in_player_11e) });
    g.declinePending();
  }
  const act = cus11eAiStepSelect(g.adm.context(g.S as never), 'pile_in', 'U_CUSTODIAN_GUARD_A', 1);
  assert.equal(String(act.type ?? ''), 'CUS11E_SELECT_PILE_IN_UNIT', `AI: pile-in for a Dread Host unit selects it first (CUS11E_SELECT_PILE_IN_UNIT): ${JSON.stringify(act)}`);
  g.ai.add(1);
  const r = g.exec(act);
  g.ai.delete(1);
  assert.ok(r.success && !hasPendingStratagemWindow(g.S), `AI select resolves synchronously: ${r.error ?? ''}`);
  assert.equal(Object.keys(cus11eAiStepSelect(g.adm.context(g.S as never), 'pile_in', 'U_CUSTODIAN_GUARD_A', 1)).length, 0, 'AI: not asked twice for the same unit');
  assert.equal(Object.keys(cus11eAiStepSelect(g.adm.context(g.S as never), 'pile_in', 'U_BOYZ_B', 2)).length, 0, 'AI: no select for an army without such a stratagem (P2)');
  const lw = CUSTODES_DISPATCHER.aiScore({ ctx: g.ctx, state: g.S }, getStratagem(g.ctx, g.S, g.sid(1, CSV_LW)), 1, 'U_CUSTODIAN_GUARD_A', 'unit_selected_to_pile_in', {});
  console.log(`    LIGHTNING WRATH AI score for Custodian Guard A: ${lw.toFixed(2)} (cus11e_lightning_wrath=${g.flags('U_CUSTODIAN_GUARD_A').cus11e_lightning_wrath ?? '-'})`);
  assert.ok(lw >= 0.0, 'AI LIGHTNING WRATH score is a number >= 0');
  onPhaseEnd(g.ctx, g.S, new Tx(g.S), PHASE_FIGHT);
});
