// Port of 40k/tests/test_custodes_codex_fight.gd sections A-H and J-L (the
// Codex: Adeptus Custodes (11e) FIGHT group stratagems, CustodesCodexFight.gd)
// against the same board (tests/saves/cus11e_c5_active: P1 Custodes active vs
// P2 Orks), the detachment switched per stratagem as the Godot test does.
// Section I (INDOMITABLE GUARDIANS) is ported in custodes-stratagems-godot-ports.test.ts,
// section M (AI decisions) in web/packages/ai/test/custodes-fight-ai-godot-port.test.ts.
//
// Every Godot `_check` is one assert with the same label. Each section starts
// from a fresh load of the save (the Godot test restores positions / wounds /
// flags / active player between sections with _restore_unit_state).
//
// How the Godot test's calls map onto the engine:
//   PM.transition_to_phase(p)        transitionToPhase on the live state (phase exit, hooks, enter)
//   _no_phase_advance(phase)         the FIGHT handler's completionHold (phase_completed is
//                                    "disconnected": the phase stays current, _phase_done is set)
//   phase.execute_action(a)          dispatch(ctx, S, a)
//   phase.open_stratagem_window(...) openStratagemWindow on a WindowCtx over the Fight SPEC
//   phase.<member>                   S.phase_state.fight.<member>
//   SM.*                             src/stratagems (getWindowOffers, canUseStratagem, useStratagem, onPhaseEnd)
//   Codex.* / Fight.*                src/codex/custodes/stratagems (index.ts / fight.ts)
//   RE.set_test_seed(s); RNGService.new()   ctx.seeds = SeedSource({testModeSeed: s}); ctx.seeds.newRng()
//   cus11e_step_unit_ready (signal)  the decision_required event kind 'codex_reactive_move'
//                                    (src/phases/fight/index.ts cusStepUnitReady)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tx } from '../src/core/tx.ts';
import { dispatch } from '../src/core/pipeline.ts';
import type { DispatchResult } from '../src/core/pipeline.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { PhaseHandler } from '../src/core/registry.ts';
import { runDeferredCompletions, transitionToPhase } from '../src/core/phase-machine.ts';
import { startPhase } from '../src/core/pipeline.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow, openStratagemWindow, windowCtx } from '../src/engine/windows/index.ts';
import { FightRt, fightPhase, SPEC as FIGHT_SPEC, unfoughtEligibleUnits } from '../src/phases/fight/index.ts';
import { PORTED_PHASE_HANDLERS } from '../src/replay/registry.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { markFought, peekSelection } from '../src/rules/fight-sequencer.ts';
import type { FightSequencerState } from '../src/rules/fight-sequencer.ts';
import { fightEffectiveMoveCap } from '../src/rules/movement.ts';
import { ConsolidationMove } from '../src/rules/movetypes/index.ts';
import { getUnitMeleeWeapons } from '../src/weapons/catalog.ts';
import { canUseStratagem, getFactionStratagemsForPlayer, getStratagem, getWindowOffers, loadAllFactionStratagemsDiffs, onPhaseEnd, useStratagem } from '../src/stratagems/index.ts';
import * as Codex from '../src/codex/custodes/stratagems/index.ts';
import * as Fight from '../src/codex/custodes/stratagems/fight.ts';
import { CUSTODES_DISPATCHER } from '../src/codex/stratagem-dispatchers.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { applyDiffs, loadFixture, phaseCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const FIXTURE = 'cus11e_c5_active';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_FIGHT = 10;
const STEP_ACTIVE = 1; // FightPhase.PileInStep11e.ACTIVE / ConsolidationStep11e.ACTIVE

const CSV_BM = 'anathema-blademastery-null-maiden-vigil';
const CSV_DUTY = 'duty-unto-death-auric-champions';
const CSV_GRIM = 'grim-responsibility-shadowkeepers';
const CSV_SOH = 'shield-of-honour-guardians-of-the-throne';
const CSV_AVENGE = 'avenge-the-fallen-honoured-companions';
const CSV_DOMAIN = 'emperors-domain-honoured-companions';
const CSV_BEARERS = 'bearers-of-his-light-emissaries-imperatus';
const CSV_SLAYERS = 'slayers-of-nightmares-emissaries-imperatus';
const CSV_INDOM = 'indomitable-guardians-shadowkeepers';
const CSV_LW = 'lightning-wrath-dread-host';
const CSV_HI = 'honoured-interred-might-of-the-moritoi';

const LOADOUT = nodeLoadoutContext();

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

/** One game: the engine context (all phases, every codex module), the live state, the test's member mirrors. */
class Game {
  readonly ai = new Set<number>();
  /** _phase_done: the Fight phase emitted phase_completed (held: the test disconnected PhaseManager). */
  phaseDone = false;
  readonly ctx: EngineContext;
  S: Obj;
  /** every dispatch result (events, for the stratagem_window_opened / cus11e_step_unit_ready mirrors) */
  readonly results: DispatchResult[] = [];

  constructor() {
    // _no_phase_advance: the Fight phase's phase_completed no longer reaches PhaseManager.
    const fight: PhaseHandler = {
      ...fightPhase,
      completionHold: (c, s) => {
        const h = fightPhase.completionHold?.(c, s) ?? null;
        if (h !== null) return h;
        this.phaseDone = true;
        return 'test: phase_completed disconnected (_no_phase_advance)';
      },
    };
    const registry = new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h) => (h.phase === PHASE_FIGHT ? fight : h)));
    this.ctx = phaseCtx({
      registry,
      seats: { isAi: (p: number) => this.ai.has(p), networked: false },
      settings: { autoAllocateWounds: true },
      seeds: new SeedSource({ testModeSeed: 20260 }),
    });
    // _stage_fixture: SaveLoadManager.load_game (the save's phase, COMMAND, is entered)
    this.S = loadFixture(FIXTURE);
    assert.ok(startPhase(this.ctx, this.S).success, `fixture ${FIXTURE} loads`);
  }

  get env(): HookEnv {
    return { ctx: this.ctx, state: this.S };
  }

  fp(): Obj {
    return this.S.phase_state?.fight ?? {};
  }

  /** A member poke (phase.x = …) on a fresh copy of the section. */
  setFp(f: (L: Obj) => void): void {
    const L = structuredClone(this.S.phase_state.fight);
    f(L);
    this.S.phase_state.fight = L;
  }

  setDetachment(player: number, det: string): void {
    this.S.factions[String(player)].detachment = det;
    applyDiffs(this.S, loadAllFactionStratagemsDiffs(this.ctx, this.S));
  }

  sid(player: number, csv: string): string {
    for (const s of getFactionStratagemsForPlayer(this.ctx, this.S, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
    return '';
  }

  cp(p: number): number {
    return Number(this.S.players[String(p)].cp);
  }

  unit(uid: string): Obj {
    return this.S.units[uid] ?? {};
  }

  flags(uid: string): Obj {
    const u = this.unit(uid);
    if (u.flags === null || typeof u.flags !== 'object' || Array.isArray(u.flags)) u.flags = {};
    return u.flags;
  }

  resetUsage(cp = 6): void {
    this.S.stratagem_manager = { ...(this.S.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
    this.S.players['1'].cp = cp;
    this.S.players['2'].cp = cp;
  }

  /** PM.transition_to_phase(p) */
  transition(p: number): Tx {
    const tx = new Tx(this.S);
    transitionToPhase(this.ctx, this.S, tx, p);
    runDeferredCompletions(this.ctx, this.S, tx);
    if (p === PHASE_FIGHT) this.phaseDone = false;
    return tx;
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

  /** phase.execute_action(action): Godot's result dict (success + the phase's result fields). */
  exec(action: Obj): Obj {
    const r = dispatch(this.ctx, this.S, structuredClone(action) as never);
    this.results.push(r);
    return { success: r.success, error: r.error, errors: r.errors, ...(r.result ?? {}), _events: r.events };
  }

  pending(): Obj {
    return getPendingStratagemWindow(this.S) ?? {};
  }

  declinePending(): number {
    let n = 0;
    while (hasPendingStratagemWindow(this.S) && n < 8) {
      const w = this.pending();
      this.exec({ type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player ?? 0), window_id: String(w.window_id ?? '') });
      n += 1;
    }
    return n;
  }

  /** _fresh_fight(prep, end_pile_in) */
  freshFight(prep: (() => void) | null = null, endPileIn = true): void {
    this.resetUsage();
    this.transition(PHASE_COMMAND);
    this.cus11eUnready();
    if (prep !== null) prep();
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

  /** phase.open_stratagem_window(player, window_id, ctx, "") */
  openWindow(player: number, windowId: string, c: Obj): boolean {
    return openStratagemWindow(windowCtx(this.ctx, this.S, new Tx(this.S), FIGHT_SPEC), player, windowId, c, '');
  }

  offers(p: number, w: string, c: Obj = {}): Obj[] {
    return getWindowOffers(this.ctx, this.S, p, w, c) as Obj[];
  }

  can(p: number, id: string, tid = '', c: Obj = {}): Obj {
    return canUseStratagem(this.ctx, this.S, p, id, tid, c) as Obj;
  }

  /** SM.on_phase_end(phase) */
  phaseEnd(p: number): void {
    onPhaseEnd(this.ctx, this.S, new Tx(this.S), p);
  }

  moveEnv(): Obj {
    return { ctx: this.ctx, state: this.S, eng: engagementDeps({ memo: createTargetingMemo(), env: this.env }) };
  }

  /** phase.sequencer_11e.peek_selection(GS.state) */
  peekSelection(): Obj {
    return peekSelection(this.moveEnv() as never, this.fp().sequencer_11e as FightSequencerState, this.S) as Obj;
  }

  /** RE.get_unit_melee_weapons: the first weapon id */
  firstMeleeWeapon(uid: string): string {
    const w = getUnitMeleeWeapons(uid, this.S, LOADOUT);
    for (const mid of Object.keys(w)) for (const wid of w[mid]) return String(wid);
    return '';
  }

  /** RE.set_test_seed(seed) */
  setTestSeed(seed: number): void {
    (this.ctx as { seeds: SeedSource }).seeds = new SeedSource({ testModeSeed: seed });
  }

  // --- the melee A/B (_melee_board / _melee_result / _ab_sum) ---

  meleeResult(board: Obj, seed: number): Obj {
    this.setTestSeed(seed);
    const rng = this.ctx.seeds.newRng();
    const aenv = createAttackEnv(this.ctx, board, LOADOUT);
    return resolveMeleeAttacks(aenv, { type: 'FIGHT', actor_unit_id: 'U_ATK', payload: { assignments: [{ attacker: 'U_ATK', target: 'U_TGT', weapon: 'Test Blade' }] } }, board, rng) as Obj;
  }

  /** [hits_off, hits_on, wounds_off, wounds_on, never_worse] summed over seeds. */
  abSum(off: Obj, on: Obj, seeds: number[]): [number, number, number, number, boolean] {
    let hitsOff = 0;
    let hitsOn = 0;
    let wOff = 0;
    let wOn = 0;
    let neverWorse = true;
    for (const sd of seeds) {
      const a = this.meleeResult(structuredClone(off), sd);
      const b = this.meleeResult(structuredClone(on), sd);
      hitsOff += Number(block(a, 'hit_roll_melee').successes ?? 0);
      hitsOn += Number(block(b, 'hit_roll_melee').successes ?? 0);
      const wa = woundsTotal(a);
      const wb = woundsTotal(b);
      wOff += wa;
      wOn += wb;
      if (wb < wa) neverWorse = false;
    }
    return [hitsOff, hitsOn, wOff, wOn, neverWorse];
  }
}

const offerIds = (offers: Obj[]): string[] => offers.map((o) => String(o.stratagem_id ?? ''));
function offerTargets(offers: Obj[], sid: string): string[] {
  for (const o of offers) if (String(o.stratagem_id ?? '') === sid) return ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? ''));
  return [];
}
function offerEntry(offers: Obj[], sid: string, uid: string): Obj {
  for (const o of offers) {
    if (String(o.stratagem_id ?? '') !== sid) continue;
    for (const t of (o.targets ?? []) as Obj[]) if (String(t.unit_id ?? '') === uid) return t;
  }
  return {};
}

function block(result: Obj, name: string): Obj {
  for (const d of (result.dice ?? []) as Obj[]) if (String(d.context ?? '') === name) return d;
  return {};
}

function woundsTotal(result: Obj): number {
  let b = block(result, 'wound_roll_melee');
  if (Object.keys(b).length === 0) b = block(result, 'wound_roll');
  return Number(b.successes ?? 0);
}

function blade(rules: string, a = '4', s = '5'): Obj {
  return { name: 'Test Blade', type: 'Melee', range: 'Melee', attacks: a, weapon_skill: '2', strength: s, ap: '-1', damage: '1', special_rules: rules };
}

function meleeBoard(attackerFlags: Obj, attackerKw: string[], weapon: Obj, nAtt: number, nTgt: number, tgtKw: string[] = ['INFANTRY'], tgtT = 4, attT = 6, tgtFlags: Obj = {}): Obj {
  const atk: Obj[] = [];
  for (let i = 0; i < nAtt; i++) atk.push({ id: `ma${i}`, position: { x: 10.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 });
  const tgt: Obj[] = [];
  for (let i = 0; i < nTgt; i++) tgt.push({ id: `mt${i}`, position: { x: 30.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 });
  return {
    units: {
      U_ATK: { id: 'U_ATK', owner: 1, meta: { name: 'Attackers', keywords: attackerKw, stats: { toughness: attT, save: 6, wounds: 3 }, abilities: [], weapons: [weapon] }, flags: attackerFlags, models: atk },
      U_TGT: { id: 'U_TGT', owner: 2, meta: { name: 'Targets', keywords: tgtKw, stats: { toughness: tgtT, save: 3, wounds: 3 }, abilities: [] }, flags: tgtFlags, models: tgt },
    },
    meta: { phase: 10, active_player: 1, battle_round: 2 },
  };
}

/** phase.get_unfought_eligible_units(): the unit ids (a read-only FightPhase view). */
function unfoughtEligible(g: Game): string[] {
  const rt = new FightRt(g.ctx, g.S, null as unknown as Tx, FIGHT_SPEC);
  rt.dead = true;
  return unfoughtEligibleUnits(rt).map((e) => String(e.unit_id ?? ''));
}

const range = (a: number, b: number): number[] => Array.from({ length: b - a }, (_, i) => a + i);
const keysOf = (o: Obj): string[] => Object.keys(o ?? {});

// ---------------------------------------------------------------------------
test('A. registry: the 11 FIGHT csv ids are implemented (test_custodes_codex_fight.gd _section_registry)', () => {
  // Codex.all_implemented_ids() / Fight.IMPLEMENTED / Codex.group_for_id(csv) == Fight
  const impl = CUSTODES_DISPATCHER.allImplementedIds();
  for (const csv of [CSV_BM, CSV_DUTY, CSV_GRIM, CSV_SOH, CSV_AVENGE, CSV_DOMAIN, CSV_BEARERS, CSV_SLAYERS, CSV_INDOM, CSV_LW, CSV_HI]) {
    assert.ok(impl.includes(csv) && Fight.IMPLEMENTED[csv] === true && CUSTODES_DISPATCHER.groupForId(csv) === Fight.custodesCodexFight, `${csv} implemented (Fight group)`);
  }
});

// ---------------------------------------------------------------------------
test('B. ANATHEMA BLADEMASTERY (test_custodes_codex_fight.gd _section_blademastery)', () => {
  const g = new Game();
  g.setDetachment(1, 'Null Maiden Vigil');
  const sid = g.sid(1, CSV_BM);
  assert.ok(sid !== '', 'loaded (Null Maiden Vigil)');
  g.freshFight();
  const ctx = { phase: 'fight', unit_id: 'U_VIGILATORS_A' };
  const offers = g.offers(1, 'unit_selected_to_fight', ctx);
  assert.deepEqual(offerTargets(offers, sid), ['U_VIGILATORS_A'], `offered when the VIGILATOR SQUAD is selected to fight: ${JSON.stringify(offers)}`);
  const entry = offerEntry(offers, sid, 'U_VIGILATORS_A');
  assert.ok((entry.variants ?? []).length === 2 && entry.require_variant === true, `two variants, a choice is required: ${JSON.stringify(entry)}`);
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_fight', { unit_id: 'U_CUSTODIAN_GUARD_A' })).includes(sid), 'not offered on Custodian Guard A (not VIGILATOR SQUAD)');
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_shoot', ctx)).includes(sid), 'not offered in unit_selected_to_shoot');
  assert.equal(g.offers(2, 'unit_selected_to_fight', ctx).length, 0, 'not offered to P2');
  // Real hook: Vigilators selected to fight (P1 active, engaged with the Warboss).
  const sel = g.peekSelection();
  console.log(`    selection: ${JSON.stringify(sel)}`);
  const r = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_VIGILATORS_A', player: Number(sel.player ?? 1) });
  const pend = g.pending();
  assert.ok(r.success && String(pend.window_id ?? '') === 'unit_selected_to_fight' && Number(pend.player ?? 0) === 1, `SELECT_FIGHTER Vigilators opens unit_selected_to_fight for P1: ${r.error ?? ''} / ${pend.window_id ?? ''}`);
  const noVariant = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_fight', stratagem_id: sid, target_unit_id: 'U_VIGILATORS_A' });
  assert.ok(!noVariant.success, `USE without a variant refused (one of its options must be chosen): ${JSON.stringify(noVariant.error)}`);
  const cp0 = g.cp(1);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_fight', stratagem_id: sid, target_unit_id: 'U_VIGILATORS_A', context: { variant_id: 'lethal_hits' } });
  assert.ok(use.success, `USE [LETHAL HITS] succeeds: ${use.error ?? ''}`);
  assert.equal(g.cp(1), cp0 - 1, `CP -1: ${cp0} -> ${g.cp(1)}`);
  assert.ok(g.flags('U_VIGILATORS_A').effect_lethal_hits_melee === true && String(g.flags('U_VIGILATORS_A').cus11e_anathema_blademastery ?? '') === 'lethal_hits', 'melee [LETHAL HITS] flag + variant marker');
  assert.ok(!Object.hasOwn(g.flags('U_VIGILATORS_A'), 'effect_sustained_hits_melee'), 'no [SUSTAINED HITS] flag for the lethal choice');
  assert.ok(use.trigger_attack_assignment === true || g.fp().active_fighter_id === 'U_VIGILATORS_A', `activation resumed (attack assignment): ${keysOf(use)}`);
  assert.ok(!g.can(1, sid, 'U_VIGILATORS_A', { window_id: 'unit_selected_to_fight', unit_id: 'U_VIGILATORS_A', variant_id: 'lethal_hits' }).can_use, 'once per phase: a second use refused');
  // A/B lethal: high-T target, same seeds.
  const vig = ['ADEPTUS CUSTODES', 'INFANTRY', 'VIGILATOR SQUAD'];
  const ab = g.abSum(meleeBoard({}, vig, blade(''), 4, 1, ['VEHICLE'], 12), meleeBoard({ effect_lethal_hits_melee: true }, vig, blade(''), 4, 1, ['VEHICLE'], 12), range(6100, 6120));
  assert.ok(ab[0] === ab[1] && ab[3] > ab[2] && ab[4], `A/B [LETHAL HITS]: same hits, more wounds vs T12 (${ab[2]} -> ${ab[3]} over 20 seeds), never fewer: ${JSON.stringify(ab)}`);
  const sus = g.abSum(meleeBoard({}, ['ADEPTUS CUSTODES'], blade(''), 4, 1), meleeBoard({ effect_sustained_hits_melee: true }, ['ADEPTUS CUSTODES'], blade(''), 4, 1), range(6200, 6220));
  assert.ok(sus[3] > sus[2] && sus[4], `A/B [SUSTAINED HITS 1]: more wounds from the extra hits (${sus[2]} -> ${sus[3]} over 20 seeds), never fewer: ${JSON.stringify(sus)}`);
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_VIGILATORS_A'), 'effect_lethal_hits_melee') && !Object.hasOwn(g.flags('U_VIGILATORS_A'), 'cus11e_anathema_blademastery'), 'expiry: both flags cleared at end of phase');
});

// ---------------------------------------------------------------------------
test('C. GRIM RESPONSIBILITY (test_custodes_codex_fight.gd _section_grim)', () => {
  const g = new Game();
  g.setDetachment(1, 'Shadowkeepers');
  const sid = g.sid(1, CSV_GRIM);
  assert.ok(sid !== '', 'loaded (Shadowkeepers)');
  g.freshFight();
  assert.deepEqual(offerTargets(g.offers(1, 'unit_selected_to_fight', { unit_id: 'U_VIGILATORS_A' }), sid), ['U_VIGILATORS_A'], 'offered on an ADEPTUS CUSTODES INFANTRY unit selected to fight');
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_fight', { unit_id: 'U_CONTEMPTOR_A' })).includes(sid), 'not offered on the Contemptor (VEHICLE)');
  assert.ok(!offerIds(g.offers(1, 'fight_phase_start', { phase: 'fight' })).includes(sid), 'not offered at the start of the Fight phase');
  const cp0 = g.cp(1);
  g.openWindow(1, 'unit_selected_to_fight', { phase: 'fight', unit_id: 'U_VIGILATORS_A' });
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_fight', stratagem_id: sid, target_unit_id: 'U_VIGILATORS_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  assert.ok(g.flags('U_VIGILATORS_A').cus11e_grim_responsibility === true, 'flag cus11e_grim_responsibility');
  const inf = ['ADEPTUS CUSTODES', 'INFANTRY'];
  const onChar = g.abSum(meleeBoard({}, inf, blade(''), 4, 1, ['CHARACTER', 'INFANTRY'], 12), meleeBoard({ cus11e_grim_responsibility: true }, inf, blade(''), 4, 1, ['CHARACTER', 'INFANTRY'], 12), range(6300, 6320));
  assert.ok(onChar[3] > onChar[2] && onChar[4], `A/B vs a CHARACTER (T12): lethal hits add wounds (${onChar[2]} -> ${onChar[3]}): ${JSON.stringify(onChar)}`);
  const onPlain = g.abSum(meleeBoard({}, inf, blade(''), 4, 1, ['VEHICLE'], 12), meleeBoard({ cus11e_grim_responsibility: true }, inf, blade(''), 4, 1, ['VEHICLE'], 12), range(6300, 6320));
  assert.ok(onPlain[3] === onPlain[2], `A/B vs a non-CHARACTER/MONSTER (T12): unchanged (${onPlain[2]} == ${onPlain[3]}): ${JSON.stringify(onPlain)}`);
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_VIGILATORS_A'), 'cus11e_grim_responsibility'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
test('D. AVENGE THE FALLEN (test_custodes_codex_fight.gd _section_avenge)', () => {
  const g = new Game();
  g.setDetachment(1, 'Honoured Companions');
  const sid = g.sid(1, CSV_AVENGE);
  assert.ok(sid !== '', 'loaded (Honoured Companions)');
  g.freshFight();
  const ctx = { phase: 'fight', unit_id: 'U_CUSTODIAN_GUARD_A' };
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_fight', ctx)).includes(sid), 'not offered at starting strength');
  g.unit('U_CUSTODIAN_GUARD_A').models[2].alive = false;
  g.unit('U_CUSTODIAN_GUARD_A').models[2].current_wounds = 0;
  assert.deepEqual(offerTargets(g.offers(1, 'unit_selected_to_fight', ctx), sid), ['U_CUSTODIAN_GUARD_A'], 'offered when below starting strength (TRUSTED SENTINEL)');
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_fight', { unit_id: 'U_VIGILATORS_A' })).includes(sid), 'not offered on the Vigilators (not TRUSTED SENTINEL)');
  const cp0 = g.cp(1);
  g.openWindow(1, 'unit_selected_to_fight', ctx);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_fight', stratagem_id: sid, target_unit_id: 'U_CUSTODIAN_GUARD_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  assert.equal(Number(g.flags('U_CUSTODIAN_GUARD_A').cus11e_avenge_the_fallen ?? 0), 2, 'flag cus11e_avenge_the_fallen = 2');
  const ts = ['ADEPTUS CUSTODES', 'TRUSTED SENTINEL'];
  const aOff = Number(block(g.meleeResult(meleeBoard({}, ts, blade('', '3'), 2, 3), 6401), 'hit_roll_melee').total_attacks ?? -1);
  const aOn = Number(block(g.meleeResult(meleeBoard({ cus11e_avenge_the_fallen: 2 }, ts, blade('', '3'), 2, 3), 6401), 'hit_roll_melee').total_attacks ?? -1);
  assert.ok(aOff === 6 && aOn === 10, `A/B: 2 models x A3 = 6 -> +2 A each = 10: ${aOff} -> ${aOn}`);
  const aChar = Number(block(g.meleeResult(meleeBoard({ cus11e_avenge_the_fallen: 2 }, ['ADEPTUS CUSTODES', 'CHARACTER'], blade('', '3'), 1, 3), 6402), 'hit_roll_melee').total_attacks ?? -1);
  assert.equal(aChar, 3, 'CHARACTER models do not get the +2 A');
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_CUSTODIAN_GUARD_A'), 'cus11e_avenge_the_fallen'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
test('E. BEARERS OF HIS LIGHT (test_custodes_codex_fight.gd _section_bearers)', () => {
  const g = new Game();
  g.setDetachment(1, 'Emissaries Imperatus');
  const sid = g.sid(1, CSV_BEARERS);
  assert.ok(sid !== '', 'loaded (Emissaries Imperatus)');
  g.freshFight();
  const ctx = { phase: 'fight', unit_id: 'U_CONTEMPTOR_A' };
  assert.deepEqual(offerTargets(g.offers(1, 'unit_selected_to_fight', ctx), sid), ['U_CONTEMPTOR_A'], 'offered on any ADEPTUS CUSTODES unit selected to fight (Contemptor)');
  const cp0 = g.cp(1);
  g.openWindow(1, 'unit_selected_to_fight', ctx);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_fight', stratagem_id: sid, target_unit_id: 'U_CONTEMPTOR_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  assert.ok(g.flags('U_CONTEMPTOR_A').cus11e_bearers_of_his_light === true, 'flag cus11e_bearers_of_his_light');
  // Penalties ignored: the -1 hit / -1 wound bits are dropped.
  const bearer = (): Obj => ({ id: 'X', owner: 1, flags: { cus11e_bearers_of_his_light: true }, meta: { keywords: ['ADEPTUS CUSTODES'] } });
  const led: unknown[] = [];
  const bits = Codex.applyHitBits(g.env, Codex.HIT_MINUS_ONE, bearer(), { id: 'Y', owner: 2 }, true, led);
  assert.equal(bits & Codex.HIT_MINUS_ONE, 0, `hit bits: an existing -1 is removed: ${bits}`);
  const wbits = Codex.applyWoundBits(g.env, Codex.WOUND_MINUS_ONE, bearer(), { id: 'Y', owner: 2 }, true, 5, 4, []);
  assert.equal(wbits & Codex.WOUND_MINUS_ONE, 0, `wound bits: an existing -1 is removed: ${wbits}`);
  const keep = Codex.applyHitBits(g.env, Codex.HIT_PLUS_ONE, bearer(), { id: 'Y', owner: 2 }, true, []);
  assert.notEqual(keep & Codex.HIT_PLUS_ONE, 0, `hit bits: a +1 is kept (only harmful modifiers ignored): ${keep}`);
  // A/B in the real melee resolver: the target's Kaptaris-style -1 to hit.
  const w = blade('', '5');
  const pen = { cus11e_katah_kaptaris: true };
  const off = g.abSum(meleeBoard({}, ['ADEPTUS CUSTODES'], w, 2, 1, ['INFANTRY'], 4, 6, pen), meleeBoard({ cus11e_bearers_of_his_light: true }, ['ADEPTUS CUSTODES'], w, 2, 1, ['INFANTRY'], 4, 6, pen), range(6500, 6520));
  assert.ok(off[1] > off[0], `A/B vs a -1 to hit penalty: more hits with BEARERS (${off[0]} -> ${off[1]}): ${JSON.stringify(off)}`);
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_CONTEMPTOR_A'), 'cus11e_bearers_of_his_light'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
test('F. SLAYERS OF NIGHTMARES (test_custodes_codex_fight.gd _section_slayers)', () => {
  const g = new Game();
  g.setDetachment(1, 'Emissaries Imperatus');
  const sid = g.sid(1, CSV_SLAYERS);
  assert.ok(sid !== '', 'loaded (Emissaries Imperatus)');
  g.freshFight();
  const ctx = { phase: 'fight', unit_id: 'U_BLADE_CHAMPION_A' };
  assert.deepEqual(offerTargets(g.offers(1, 'unit_selected_to_fight', ctx), sid), ['U_BLADE_CHAMPION_A'], 'offered on the Blade Champion selected to fight');
  const cp0 = g.cp(1);
  g.openWindow(1, 'unit_selected_to_fight', ctx);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_fight', stratagem_id: sid, target_unit_id: 'U_BLADE_CHAMPION_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  const bcT = Number(g.unit('U_BLADE_CHAMPION_A').meta.stats.toughness);
  const ddT = Number(g.unit('U_DEFF_DREAD_A').meta.stats.toughness);
  const bits = Codex.applyWoundBits(g.env, 0, g.unit('U_BLADE_CHAMPION_A'), g.unit('U_DEFF_DREAD_A'), true, 6, ddT, []);
  assert.ok(ddT > bcT && (bits & Codex.WOUND_PLUS_ONE) !== 0, `+1 to wound vs the Deff Dread (T${ddT} > T${bcT}): ${bits}`);
  const bits2 = Codex.applyWoundBits(g.env, 0, g.unit('U_BLADE_CHAMPION_A'), g.unit('U_BOYZ_B'), true, 6, Number(g.unit('U_BOYZ_B').meta.stats.toughness), []);
  assert.equal(bits2 & Codex.WOUND_PLUS_ONE, 0, `no bonus vs the Boyz (lower T): ${bits2}`);
  const off = g.abSum(meleeBoard({}, ['ADEPTUS CUSTODES'], blade('', '6', '6'), 1, 1, ['VEHICLE'], 10, 6), meleeBoard({ cus11e_slayers_of_nightmares: true }, ['ADEPTUS CUSTODES'], blade('', '6', '6'), 1, 1, ['VEHICLE'], 10, 6), range(6600, 6620));
  assert.ok(off[3] > off[2] && off[4], `A/B vs T10 (attacker T6): more wounds (${off[2]} -> ${off[3]}), never fewer: ${JSON.stringify(off)}`);
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_BLADE_CHAMPION_A'), 'cus11e_slayers_of_nightmares'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
test('G. DUTY UNTO DEATH (test_custodes_codex_fight.gd _section_duty)', () => {
  const g = new Game();
  g.setDetachment(1, 'Auric Champions');
  const sid = g.sid(1, CSV_DUTY);
  assert.ok(sid !== '', 'loaded (Auric Champions)');
  const fodStates = (uid: string): { alive: number; pending: unknown[] } => {
    let alive = 0;
    for (const m of g.unit(uid).models ?? []) if (m.alive ?? true) alive += 1;
    return { alive, pending: (g.flags(uid).ork11e_fod_pending ?? []) as unknown[] };
  };
  // The Boyz charged (Fights First) so P2 attacks first in P1's Fight phase.
  g.freshFight(() => {
    g.flags('U_BOYZ_B').charged_this_turn = true;
    g.flags('U_BOYZ_B').fights_first = true;
  });
  const sel = g.peekSelection();
  assert.ok(Number(sel.player) === 2 && (sel.candidates ?? []).includes('U_BOYZ_B'), `Boyz (Fights First) — P2 picks first: ${JSON.stringify(sel)}`);
  for (const m of g.unit('U_CUSTODIAN_GUARD_A').models) m.current_wounds = 1;
  let r = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_BOYZ_B', player: 2 });
  g.declinePending();
  const batch = {
    type: 'BATCH_FIGHT_ACTIONS',
    player: 2,
    sub_actions: [
      { type: 'ASSIGN_ATTACKS', unit_id: 'U_BOYZ_B', target_id: 'U_CUSTODIAN_GUARD_A', weapon_id: g.firstMeleeWeapon('U_BOYZ_B'), attacking_models: [], player: 2 },
      { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 2 },
      { type: 'ROLL_DICE', player: 2, payload: { fast_roll: true } },
    ],
  };
  r = g.exec(batch);
  const pend = g.pending();
  assert.ok(r.success && String(pend.window_id ?? '') === 'enemy_targets_unit_fight' && Number(pend.player ?? 0) === 1, `CONFIRM opens enemy_targets_unit_fight for P1: ${r.error ?? ''} / ${pend.window_id ?? ''}`);
  assert.deepEqual(offerTargets(pend.offers ?? [], sid), ['U_CUSTODIAN_GUARD_A'], `DUTY UNTO DEATH offered on the targeted Custodian Guard A: ${JSON.stringify(pend.offers ?? [])}`);
  assert.ok(!g.can(1, sid, 'U_VIGILATORS_A', { ...(pend.ctx ?? {}), window_id: 'enemy_targets_unit_fight' }).can_use, 'not offered on an untargeted unit');
  const cp0 = g.cp(1);
  const before = fodStates('U_CUSTODIAN_GUARD_A');
  g.setTestSeed(4321);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'enemy_targets_unit_fight', stratagem_id: sid, target_unit_id: 'U_CUSTODIAN_GUARD_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  assert.equal(String(g.flags('U_CUSTODIAN_GUARD_A').ork11e_fod_mode ?? ''), 'cus11e_duty_unto_death', 'Fight On Death marked (cus11e_duty_unto_death)');
  const rolls = ((g.fp().dice_log ?? []) as unknown[]).filter((d): d is Obj => d !== null && typeof d === 'object' && !Array.isArray(d) && String((d as Obj).context ?? '') === 'ork11e_fight_on_death');
  const after = fodStates('U_CUSTODIAN_GUARD_A');
  const destroyed = before.alive - after.alive + after.pending.length;
  console.log(`    Guard before ${JSON.stringify(before)} after ${JSON.stringify(after)}, rolls ${rolls.length}`);
  assert.equal(rolls.length, destroyed, `one D6 per destroyed model: ${rolls.length} vs ${destroyed}`);
  let kept = 0;
  for (const d of rolls) {
    if (d.kept) kept += 1;
    const raw = Number(d.rolls_raw[0]);
    const mod = Number(d.modifier);
    assert.equal(Boolean(d.kept), raw + mod >= 3, `roll ${raw}${mod >= 0 ? '+' : ''}${mod} kept=${d.kept} matches 3+`);
  }
  assert.equal(after.pending.length, kept, 'kept models listed as pending');
  assert.ok(
    Number(Fight.fodRoll(g.S, 'U_BLADE_CHAMPION_A', 0).mod) === 1 && Number(Fight.fodRoll(g.S, 'U_CUSTODIAN_GUARD_A', 0).mod) === 0 && Number(Fight.fodRoll(g.S, 'U_CUSTODIAN_GUARD_A', 0).pass) === 3,
    'fod_roll: +1 for a CHARACTER model, 3+ keeps',
  );
  // Gate: once the unit has been selected to fight, no longer offered (Godot only prints this one).
  g.S.stratagem_manager.usage_history = { '1': [], '2': [] };
  g.setFp((L) => {
    L.active_fighter_id = 'U_CUSTODIAN_GUARD_A';
    L.units_that_fought = [...(L.units_that_fought ?? []), 'U_CUSTODIAN_GUARD_A'];
  });
  const afterSel = g.can(1, sid, 'U_CUSTODIAN_GUARD_A', { window_id: 'enemy_targets_unit_fight', target_unit_ids: ['U_CUSTODIAN_GUARD_A'] });
  console.log(`    after selection: ${JSON.stringify(afterSel)}`);
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_CUSTODIAN_GUARD_A'), 'ork11e_fod_mode'), 'expiry: Fight On Death marker cleared');
});

// ---------------------------------------------------------------------------
test('H. SHIELD OF HONOUR (test_custodes_codex_fight.gd _section_shield_of_honour)', () => {
  const g = new Game();
  g.setDetachment(1, 'Guardians of the Throne');
  const sid = g.sid(1, CSV_SOH);
  assert.ok(sid !== '', 'loaded (Guardians of the Throne)');
  g.resetUsage();
  g.transition(PHASE_COMMAND);
  g.cus11eUnready();
  g.transition(PHASE_FIGHT);
  const pend = g.pending();
  assert.ok(String(pend.window_id ?? '') === 'fight_phase_start' && Number(pend.player ?? 0) === 1, `Fight phase entry opens fight_phase_start for P1 (active first): ${pend.window_id ?? ''}`);
  const targets = offerTargets(pend.offers ?? [], sid);
  assert.ok(targets.includes('U_CUSTODIAN_GUARD_A') && targets.includes('U_VIGILATORS_A'), `offered on INFANTRY within 6" of an enemy (Custodian Guard A, Vigilators): ${targets}`);
  assert.ok(!targets.includes('U_CONTEMPTOR_A'), 'not offered on the Contemptor (VEHICLE)');
  assert.ok(!targets.includes('U_CUSTODIAN_WARDENS_A'), 'not offered on the Wardens (no enemy within 6")');
  const cp0 = g.cp(1);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'fight_phase_start', stratagem_id: sid, target_unit_id: 'U_CUSTODIAN_GUARD_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  assert.ok(g.flags('U_CUSTODIAN_GUARD_A').cus11e_shield_of_honour === true, 'flag cus11e_shield_of_honour');
  g.declinePending();
  // Penalty: Boyz (engaged with the Guard) attacking another unit.
  const vsOther = Fight.shieldOfHonourPenalty(g.env, g.unit('U_BOYZ_B'), g.unit('U_VIGILATORS_A'));
  const vsSoh = Fight.shieldOfHonourPenalty(g.env, g.unit('U_BOYZ_B'), g.unit('U_CUSTODIAN_GUARD_A'));
  assert.notEqual(vsOther, '', `Boyz attacking another unit: penalised: ${vsOther}`);
  assert.equal(vsSoh, '', `Boyz attacking the SHIELD OF HONOUR unit: no penalty: ${vsSoh}`);
  const hb = Codex.applyHitBits(g.env, 0, g.unit('U_BOYZ_B'), g.unit('U_VIGILATORS_A'), true, []);
  const wb = Codex.applyWoundBits(g.env, 0, g.unit('U_BOYZ_B'), g.unit('U_VIGILATORS_A'), true, 4, 3, []);
  assert.ok((hb & Codex.HIT_MINUS_ONE) !== 0 && (wb & Codex.WOUND_MINUS_ONE) !== 0, `-1 to hit and -1 to wound bits: ${hb} / ${wb}`);
  assert.equal(Fight.shieldOfHonourPenalty(g.env, g.unit('U_WARBOSS_A'), g.unit('U_VIGILATORS_A')), '', 'not for an enemy not engaged with it (Warboss)');
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_CUSTODIAN_GUARD_A'), 'cus11e_shield_of_honour'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
/** The cus11e_step_unit_ready signal: FightPhase emits it with (kind, unit_id, inches). */
function stepReadyEvents(r: Obj): Obj[] {
  return ((r._events ?? []) as Obj[]).filter((e) => e.type === 'decision_required' && e.kind === 'codex_reactive_move').map((e) => e.data as Obj);
}

test('J. LIGHTNING WRATH (test_custodes_codex_fight.gd _section_lightning_wrath)', () => {
  const g = new Game();
  g.setDetachment(1, 'Dread Host');
  const sid = g.sid(1, CSV_LW);
  assert.ok(sid !== '', 'loaded (Dread Host)');
  g.freshFight(null, false);
  assert.equal(Number(g.fp().pile_in_step_11e), STEP_ACTIVE, `Pile In step active: ${g.fp().pile_in_step_11e}`);
  let piler = Number(g.fp().piling_in_player_11e);
  console.log(`    piling-in player: ${piler}`);
  if (piler !== 1) {
    g.exec({ type: 'END_PILE_IN', player: piler });
    g.declinePending();
    piler = Number(g.fp().piling_in_player_11e);
  }
  assert.equal(piler, 1, "P1's half of the Pile In step");
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_fight', { unit_id: 'U_CUSTODIAN_GUARD_A' })).includes(sid), 'not offered in another window');
  const r = g.exec({ type: 'CUS11E_SELECT_PILE_IN_UNIT', unit_id: 'U_CUSTODIAN_GUARD_A', player: 1 });
  const selectReady = stepReadyEvents(r);
  const pend = g.pending();
  assert.ok(r.success && String(pend.window_id ?? '') === 'unit_selected_to_pile_in' && Number(pend.player ?? 0) === 1, `CUS11E_SELECT_PILE_IN_UNIT opens unit_selected_to_pile_in for P1: ${r.error ?? ''} / ${pend.window_id ?? ''}`);
  assert.deepEqual(offerTargets(pend.offers ?? [], sid), ['U_CUSTODIAN_GUARD_A'], 'LIGHTNING WRATH offered on the selected unit');
  assert.equal(selectReady.length, 0, 'the move does not start before the answer');
  const cp0 = g.cp(1);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_pile_in', stratagem_id: sid, target_unit_id: 'U_CUSTODIAN_GUARD_A' });
  const readyEvents: Obj[] = [...selectReady, ...stepReadyEvents(use)];
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  const inches = Number(g.flags('U_CUSTODIAN_GUARD_A').cus11e_lightning_wrath ?? 0);
  assert.ok(inches >= 4 && inches <= 6, `pile-in distance D3+3 in 4..6 (${inches})`);
  assert.ok(readyEvents.length === 1 && String(readyEvents[0].kind) === 'pile_in' && Math.abs(Number(readyEvents[0].max_inches) - inches) < 0.01, `cus11e_step_unit_ready emitted with that distance: ${JSON.stringify(readyEvents)}`);
  assert.ok(Object.hasOwn(use, 'cus11e_step_unit_ready'), `result carries cus11e_step_unit_ready: ${keysOf(use)}`);
  const again = g.exec({ type: 'CUS11E_SELECT_PILE_IN_UNIT', unit_id: 'U_CUSTODIAN_GUARD_A', player: 1 });
  assert.ok(again.success && !hasPendingStratagemWindow(g.S), `re-selecting the unit does not re-open the window: ${again.error ?? ''}`);
  // Cap honoured: the effective pile-in cap is the stratagem's distance.
  const model = g.unit('U_CUSTODIAN_GUARD_A').models[0];
  const cap = fightEffectiveMoveCap(g.env, g.unit('U_CUSTODIAN_GUARD_A'), model, {}, '0', Math.max(3.0, Number(Fight.pileInInches(g.S, 'U_CUSTODIAN_GUARD_A'))));
  assert.ok(Math.abs(cap - inches) < 0.01, `effective pile-in cap = ${inches}": ${cap}`);
  assert.ok(!g.exec({ type: 'CUS11E_SELECT_PILE_IN_UNIT', unit_id: 'U_BOYZ_B', player: 2 }).success, 'the bad unit is refused for the other player');
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_CUSTODIAN_GUARD_A'), 'cus11e_lightning_wrath'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
test("K. EMPEROR'S DOMAIN (test_custodes_codex_fight.gd _section_emperors_domain)", () => {
  const g = new Game();
  g.setDetachment(1, 'Honoured Companions');
  const sid = g.sid(1, CSV_DOMAIN);
  assert.ok(sid !== '', 'loaded (Honoured Companions)');
  g.freshFight();
  // Walk to the Consolidate step: settle every owed fight, END_FIGHT.
  // phase.get_unfought_eligible_units(): the sequencer's eligible, unfought units (both players).
  const unfought = unfoughtEligible(g);
  console.log(`    unfought eligible: ${JSON.stringify(unfought)}`);
  g.setFp((L) => {
    let seq = L.sequencer_11e as FightSequencerState;
    for (const uid of unfought) seq = markFought(seq, uid, g.S);
    L.sequencer_11e = seq;
  });
  for (let i = 0; i < 4; i++) {
    if (Number(g.fp().consolidation_step_11e) === STEP_ACTIVE || g.phaseDone) break;
    g.exec({ type: 'END_FIGHT', player: Number(g.S.meta.active_player) });
    g.declinePending();
  }
  assert.equal(Number(g.fp().consolidation_step_11e), STEP_ACTIVE, `Consolidate step active: ${g.fp().consolidation_step_11e}`);
  const cons = Number(g.fp().consolidating_player_11e);
  if (cons !== 1) {
    g.exec({ type: 'END_CONSOLIDATION', player: cons });
    g.declinePending();
  }
  console.log(`    consolidating player ${g.fp().consolidating_player_11e}`);
  const r = g.exec({ type: 'CUS11E_SELECT_CONSOLIDATION_UNIT', unit_id: 'U_CUSTODIAN_GUARD_A', player: 1 });
  const pend = g.pending();
  assert.ok(r.success && String(pend.window_id ?? '') === 'unit_selected_to_consolidate', `CUS11E_SELECT_CONSOLIDATION_UNIT opens unit_selected_to_consolidate: ${r.error ?? ''} / ${pend.window_id ?? ''}`);
  assert.deepEqual(offerTargets(pend.offers ?? [], sid), ['U_CUSTODIAN_GUARD_A'], `EMPEROR'S DOMAIN offered on Custodian Guard A (obj_center within 3"): ${JSON.stringify(pend.offers ?? [])}`);
  assert.ok(!offerIds(g.offers(1, 'unit_selected_to_consolidate', { unit_id: 'U_VIGILATORS_A' })).includes(sid), 'not offered on the Vigilators (not TRUSTED SENTINEL)');
  const cm = new ConsolidationMove();
  const beforeMode = JSON.stringify(cm.selectMode(g.moveEnv() as never, 'U_CUSTODIAN_GUARD_A', g.S));
  const cp0 = g.cp(1);
  const use = g.exec({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_consolidate', stratagem_id: sid, target_unit_id: 'U_CUSTODIAN_GUARD_A' });
  assert.ok(use.success && g.cp(1) === cp0 - 1, `USE succeeds, CP -1: ${use.error ?? ''}`);
  assert.ok(g.flags('U_CUSTODIAN_GUARD_A').cus11e_emperors_domain === true, 'flag cus11e_emperors_domain');
  const afterMode = JSON.stringify(cm.selectMode(g.moveEnv() as never, 'U_CUSTODIAN_GUARD_A', g.S));
  console.log(`    consolidation mode before ${beforeMode} after ${afterMode}`);
  assert.ok(afterMode.toLowerCase().includes('objective'), `consolidation mode is objective with the stratagem: ${afterMode}`);
  assert.ok(!beforeMode.toLowerCase().includes('objective'), `engaged unit without it: engagement mode (Before Moving order): ${beforeMode}`);
  assert.equal(String((use.cus11e_step_unit_ready ?? {}).kind ?? ''), 'consolidate', `cus11e_step_unit_ready result for the consolidation: ${JSON.stringify(use.cus11e_step_unit_ready ?? {})}`);
  g.phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(g.flags('U_CUSTODIAN_GUARD_A'), 'cus11e_emperors_domain'), 'expiry at end of phase');
});

// ---------------------------------------------------------------------------
test('L. HONOURED INTERRED (test_custodes_codex_fight.gd _section_honoured_interred)', () => {
  const g = new Game();
  g.setDetachment(1, 'Might of the Moritoi');
  const sid = g.sid(1, CSV_HI);
  assert.ok(sid !== '', 'loaded (Might of the Moritoi)');
  assert.equal(((getStratagem(g.ctx, g.S, sid).timing ?? {}).windows ?? []).length, 0, 'no window (S panel)');
  g.resetUsage();
  g.transition(PHASE_MOVEMENT);
  assert.ok(!g.can(1, sid, 'U_CONTEMPTOR_A').can_use, 'refused in the Movement phase');
  g.transition(PHASE_SHOOTING);
  g.cus11eUnready();
  assert.ok(g.can(1, sid, 'U_CONTEMPTOR_A').can_use, `allowed in your Shooting phase (Contemptor): ${JSON.stringify(g.can(1, sid, 'U_CONTEMPTOR_A'))}`);
  assert.ok(!g.can(1, sid, 'U_CUSTODIAN_GUARD_A').can_use, 'refused on a non-DREADNOUGHT');
  assert.ok(g.can(1, sid, '').can_use, 'S panel probe (no target) allowed');
  g.S.meta.active_player = 2;
  assert.ok(!g.can(1, sid, 'U_CONTEMPTOR_A').can_use, "refused in the opponent's Shooting phase");
  g.S.meta.active_player = 1;
  const cp0 = g.cp(1);
  const res = useStratagem(g.ctx, g.S, new Tx(g.S), 1, sid, 'U_CONTEMPTOR_A') as Obj;
  assert.ok(res.success && g.cp(1) === cp0 - 1, `use succeeds, CP -1: ${res.error ?? ''}`);
  assert.ok(g.flags('U_CONTEMPTOR_A').cus11e_honoured_interred === true, 'aura source flag on the Contemptor');
  assert.equal(Fight.honouredInterredSource(g.S, g.unit('U_CUSTODIAN_GUARD_B')), 'U_CONTEMPTOR_A', 'Custodian Guard B (within 6") re-rolls hit 1s');
  assert.equal(Fight.honouredInterredSource(g.S, g.unit('U_CUSTODIAN_GUARD_A')), '', 'Custodian Guard A (7" away) not covered');
  assert.equal(Fight.honouredInterredSource(g.S, g.unit('U_CUSTODIAN_WARDENS_A')), '', 'Wardens (far) not covered');
  assert.equal(Fight.honouredInterredSource(g.S, g.unit('U_CONTEMPTOR_A')), 'U_CONTEMPTOR_A', 'the Dreadnought itself covered');
  assert.equal(Fight.honouredInterredSource(g.S, g.unit('U_MEGANOBZ_A')), '', 'enemy units never covered');
  const bits = Codex.applyHitBits(g.env, 0, g.unit('U_CUSTODIAN_GUARD_B'), g.unit('U_BOYZ_B'), false, []);
  assert.notEqual(bits & Codex.HIT_REROLL_ONES, 0, `hit bits gain REROLL_ONES (ranged): ${bits}`);
  g.phaseEnd(PHASE_SHOOTING);
  assert.ok(!Object.hasOwn(g.flags('U_CONTEMPTOR_A'), 'cus11e_honoured_interred'), 'expiry at end of phase');
  g.transition(PHASE_FIGHT);
  g.declinePending();
  g.S.meta.active_player = 2;
  assert.ok(g.can(1, sid, 'U_CONTEMPTOR_A').can_use, `allowed in the opponent's Fight phase: ${JSON.stringify(g.can(1, sid, 'U_CONTEMPTOR_A'))}`);
  g.S.meta.active_player = 1;
});
