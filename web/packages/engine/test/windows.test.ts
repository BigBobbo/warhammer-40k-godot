// The stratagem-window framework (src/engine/windows, BasePhase.gd:456-1347)
// driven through the core pipeline with a minimal phase wrapped by
// withStratagemWindows:
//   * a human seat's window pauses the phase; other actions and the other
//     player are refused (port of tests/test_ai_reactive_window_guard.gd's
//     invariant: nobody answers a human's window for them);
//   * an AI seat's window is answered by ctx.windowDecider (scripted from a
//     bundle for replay), only that player's CP moves;
//   * the FIRE OVERWATCH follow-up routes to the named snap_shooting
//     continuation (UnportedRuleError, 2.6);
//   * event windows: a destroyed unit raises unit_destroyed (closed with no
//     offers for a codex-free army); one with Deadly Demise stops at the
//     unported resolution (2.5).
// Plus the bundles' ai_window_decisions: every recorded window with a core
// offer opens in the TS framework, at the recorded position, with exactly the
// recorded core offers, and the scripted decision is applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../src/core/pipeline.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { PhaseHandler } from '../src/core/registry.ts';
import type { RecordedWindowDecision } from '../src/engine/windows/decider.ts';
import { Tx } from '../src/core/tx.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { UnitStatus } from '../src/state/schema.ts';
import {
  ScriptedWindowDecider,
  WindowDecisionDivergence,
  base,
  executeCoreFollowup,
  openStratagemWindow,
  openStratagemWindowBothPlayers,
  windowCtx,
  withStratagemWindows,
} from '../src/engine/windows/index.ts';
import type { WindowPhaseSpec } from '../src/engine/windows/index.ts';
import { makeCtx, factCtx, findFixture, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Facts, Obj } from './support/stratagem-goldens.ts';
import { existsSync } from 'node:fs';

function unit(id: string, owner: number, x: number, y: number, extra: Obj = {}): Obj {
  return {
    id, owner, status: UnitStatus.DEPLOYED, flags: {},
    meta: { name: id, keywords: ['INFANTRY'], stats: { wounds: 1 }, abilities: extra.abilities ?? [], weapons: [{ name: 'gun', type: 'Ranged', range: '24' }] },
    models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } }],
  };
}

function game(): Obj {
  return {
    meta: { phase: 7, active_player: 2, battle_round: 2 },
    players: { '1': { cp: 5 }, '2': { cp: 5 } },
    factions: {}, board: {}, phase_log: [],
    units: { P1_A: unit('P1_A', 1, 400, 400), P1_B: unit('P1_B', 1, 400, 900), P2_X: unit('P2_X', 2, 800, 400), P2_DD: unit('P2_DD', 2, 1400, 1400, { abilities: [{ name: 'Deadly Demise D3', type: 'Core' }] }) },
  };
}

/** P1_A sees P2_X; nobody is engaged; every unit has a gun. */
const RULES = {
  is_unit_engaged: () => false,
  unit_has_ranged_weapon_11e: () => true,
  snap_shooting_targets_11e: (id: string) => (id === 'P1_A' ? [{ unit_id: 'P2_X', label: 'P2_X', distance_inches: 9.5 }] : []),
};

const SPEC: WindowPhaseSpec = {
  phaseType: 7,
  resume: {
    _resume_end: (_w, rctx) => ({ success: true, changes: [{ op: 'set', path: 'meta.test_resumed', value: rctx.tag ?? true }] }),
  },
  executeFollowup: (w, player, windowId, followup) => executeCoreFollowup(w, player, windowId, followup),
};

/** A Movement phase stand-in: END_TEST opens movement_phase_end for both players; KILL destroys a unit. */
const INNER: PhaseHandler = {
  phase: 7,
  actionTypes: new Set(['END_TEST', 'KILL', 'NOOP']),
  validate: () => ({ valid: true }),
  process(ctx, state, action, tx) {
    const w = windowCtx(ctx, state, tx, SPEC);
    if (action.type === 'END_TEST') {
      const paused = openStratagemWindowBothPlayers(w, 'movement_phase_end', { phase: 'movement' }, '_resume_end');
      return { success: true, changes: paused ? [] : [{ op: 'set', path: 'meta.test_resumed', value: 'sync' }] };
    }
    if (action.type === 'KILL') return { success: true, changes: [{ op: 'set', path: `units.${String(action.unit_id)}.models.0.alive`, value: false }] };
    return { success: true, changes: [] };
  },
};

const HANDLER = withStratagemWindows(INNER, SPEC);

function ctxFor(isAi: (p: number) => boolean, decider: ScriptedWindowDecider | null = null) {
  return makeCtx({ registry: new PhaseRegistry([HANDLER]), stratagemRules: RULES, seats: { isAi, networked: false }, windowDecider: decider });
}

test('a human window pauses the phase: other actions and the other player refused, decline resumes', () => {
  const ctx = ctxFor(() => false);
  const s = game();
  const r = dispatch(ctx, s, { type: 'END_TEST', player: 2 });
  assert.ok(r.success, r.error);
  const pend = base(s)._window_pending as Obj;
  assert.equal(pend.player, 1, 'P2 (active, own turn) has no FO offer; P1 waits');
  assert.equal(pend.window_id, 'movement_phase_end');
  assert.deepEqual(pend.offers.map((o: Obj) => [o.stratagem_id, o.targets.map((t: Obj) => t.unit_id)]), [['fire_overwatch_11e', ['P1_A']]]);
  assert.ok(r.events.some((e) => e.type === 'decision_required' && e.kind === 'stratagem_window' && e.player === 1));
  assert.equal(s.meta.test_resumed, undefined, 'the resume waits for the answer');
  const other = dispatch(ctx, s, { type: 'NOOP', player: 2 });
  assert.equal(other.success, false);
  assert.match(other.error ?? '', /Waiting for Player 1 to decide on a stratagem/);
  const hijack = dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: 2 });
  assert.equal(hijack.success, false);
  assert.match(hijack.error ?? '', /Player 1 decides this stratagem window, not Player 2/);
  const noSecondary = dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player: 1, stratagem_id: 'fire_overwatch_11e', target_unit_id: 'P1_A', context: {} });
  assert.match(noSecondary.error ?? '', /needs a unit choice/);
  const badSecondary = dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player: 1, stratagem_id: 'fire_overwatch_11e', target_unit_id: 'P1_A', context: { secondary_id: 'P1_B' } });
  assert.match(badSecondary.error ?? '', /not one of the offered choices/);
  assert.deepEqual([s.players['1'].cp, s.players['2'].cp], [5, 5], 'no CP moved');
  const dec = dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: 1 });
  assert.ok(dec.success, dec.error);
  assert.equal(s.meta.test_resumed, true, 'resumed after the decline');
  assert.deepEqual(base(s)._window_pending, {});
  assert.ok(dec.events.some((e) => e.type === 'stratagem_window_closed' && e.player === 1 && e.used === false));
});

test('using FIRE OVERWATCH in a human window pays CP and hands the snap_shooting follow-up to its (unported) continuation', () => {
  const ctx = ctxFor(() => false);
  const s = game();
  dispatch(ctx, s, { type: 'END_TEST', player: 2 });
  assert.throws(
    () => dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player: 1, stratagem_id: 'fire_overwatch_11e', target_unit_id: 'P1_A', context: { secondary_id: 'P2_X' } }),
    (e: unknown) => e instanceof UnportedRuleError && /snap_shooting/.test(e.message) && e.item.startsWith('2.6'),
  );
  assert.equal(s.players['1'].cp, 4, 'CP paid before the follow-up');
  assert.equal(s.stratagem_manager.usage_history['1'][0].stratagem_id, 'fire_overwatch_11e');
});

test('an AI window is answered by the scripted decider as its owner; only that player pays', () => {
  const decider = new ScriptedWindowDecider([
    { seq: 0, player: 1, window_id: 'movement_phase_end', decision: { use: false } },
  ]);
  const ctx = ctxFor(() => true, decider);
  const s = game();
  const r = dispatch(ctx, s, { type: 'END_TEST', player: 2 });
  assert.ok(r.success, r.error);
  assert.ok(decider.done, 'the recorded decision was consumed');
  assert.deepEqual(base(s)._window_pending, {}, 'nothing waits');
  assert.equal(s.meta.test_resumed, 'sync', 'the caller continued synchronously');
  const ev = r.events.find((e) => e.type === 'ai_window_decision');
  assert.ok(ev && ev.type === 'ai_window_decision' && ev.player === 1 && ev.windowId === 'movement_phase_end');
  assert.deepEqual([s.players['1'].cp, s.players['2'].cp], [5, 5]);
});

test('scripted decider: a window the bundle did not record next is a divergence', () => {
  const decider = new ScriptedWindowDecider([{ seq: 0, player: 2, window_id: 'fight_phase_end', decision: { use: false } }]);
  const ctx = ctxFor(() => true, decider);
  assert.throws(() => dispatch(ctx, game(), { type: 'END_TEST', player: 2 }), WindowDecisionDivergence);
});

// Strict scripted decider (Z5's harness gap): a recorded decision the engine's
// offers cannot honour throws instead of silently replaying a different game.
{
  const req = { player: 2, window_id: 'after_enemy_shooting', phase_type: 8, ctx: {} };
  const fo = { stratagem_id: 'fire_overwatch_11e', name: 'FIRE OVERWATCH', cp_cost: 1, targets: [{ unit_id: 'U_A', label: 'A' }] };
  const codex = { stratagem_id: 'dakkastorm', name: 'DAKKASTORM', cp_cost: 1, targets: [{ unit_id: 'U_B', label: 'B' }] };
  const use = (sid: string, tid: string) => ({ use: true, stratagem_id: sid, target_unit_id: tid });
  const rec = (decision: Obj, offers?: Obj[]): RecordedWindowDecision => ({ seq: 7, player: 2, window_id: 'after_enemy_shooting', decision: decision as RecordedWindowDecision['decision'], ...(offers === undefined ? {} : { offers }) });
  const divergence = (frag: string) => (e: unknown) => e instanceof WindowDecisionDivergence && e.message.includes(frag);

  test('scripted decider: Godot used a stratagem the engine did not offer -> divergence naming both offer lists', () => {
    const d = new ScriptedWindowDecider([rec(use('dakkastorm', 'U_B'), [fo, codex])]);
    assert.throws(() => d.decide(req, [fo], {} as never), (e: unknown) => divergence('did not offer')(e)
      && (e as Error).message.includes('engine offers: fire_overwatch_11e[U_A]')
      && (e as Error).message.includes('recorded offers: fire_overwatch_11e[U_A]; dakkastorm[U_B]'));
    // also without recorded offers, and in non-strict mode
    assert.throws(() => new ScriptedWindowDecider([rec(use('dakkastorm', 'U_B'))]).decide(req, [fo], {} as never), divergence('(not recorded)'));
    assert.throws(() => new ScriptedWindowDecider([rec(use('dakkastorm', 'U_B'), [fo, codex])], { strict: false }).decide(req, [fo], {} as never), divergence('did not offer'));
  });

  test('scripted decider: a recorded target missing from the engine offer -> divergence', () => {
    const d = new ScriptedWindowDecider([rec(use('fire_overwatch_11e', 'U_Z'))]);
    assert.throws(() => d.decide(req, [fo], {} as never), divergence('not a target of the engine'));
  });

  test('scripted decider: a different offer set -> divergence (strict) / recorded only (strict: false)', () => {
    assert.throws(() => new ScriptedWindowDecider([rec({ use: false }, [fo, codex])]).decide(req, [fo], {} as never), divergence('offers differ'));
    const lax = new ScriptedWindowDecider([rec({ use: false }, [fo, codex])], { strict: false });
    assert.deepEqual(lax.decide(req, [fo], {} as never), { use: false });
    assert.equal(lax.offerMismatches.length, 1);
  });

  test('scripted decider: matching offers and an offered choice are answered', () => {
    const d = new ScriptedWindowDecider([rec(use('fire_overwatch_11e', 'U_A'), [fo])]);
    assert.deepEqual(d.decide(req, [structuredClone(fo)], {} as never), use('fire_overwatch_11e', 'U_A'));
    assert.ok(d.done);
    assert.deepEqual(d.offerMismatches, []);
  });
}

test('an AI seat with no decider stops at the unported AI decision', () => {
  const ctx = ctxFor(() => true, null);
  assert.throws(() => dispatch(ctx, game(), { type: 'END_TEST', player: 2 }), (e: unknown) => e instanceof UnportedRuleError && e.item.startsWith('4'));
});

test('event windows: a destroyed unit raises unit_destroyed (no offers: closed); Deadly Demise then resolves (BasePhase._resolve_deadly_demise_if_applicable)', () => {
  const ctx = ctxFor(() => false);
  const s = game();
  const r = dispatch(ctx, s, { type: 'KILL', player: 2, unit_id: 'P1_B' });
  assert.ok(r.success, r.error);
  assert.deepEqual(base(s)._ev_deferred, []);
  assert.deepEqual(base(s)._ev_destroyed_open, {}, 'the window closed (no offers)');
  assert.deepEqual(base(s)._window_pending, {});
  // RulesEngine.make_rng() in RNG test mode (the Deadly Demise trigger roll).
  const ddCtx = makeCtx({ registry: new PhaseRegistry([HANDLER]), stratagemRules: RULES, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 7 }) });
  const before = ddCtx.seeds.counter;
  const dd = dispatch(ddCtx, s, { type: 'KILL', player: 2, unit_id: 'P2_DD' });
  assert.ok(dd.success, dd.error);
  assert.ok(ddCtx.seeds.counter > before, 'the Deadly Demise trigger roll was made (RulesEngine.make_rng)');
  assert.deepEqual(base(s)._window_pending, {});
});

test('open_stratagem_window while one is pending: a resume-less (event) window is deferred, a hook window is refused', () => {
  const ctx = ctxFor(() => false);
  const s = game();
  dispatch(ctx, s, { type: 'END_TEST', player: 2 });
  const tx = new Tx(s);
  const w = windowCtx(ctx, s, tx, SPEC);
  assert.equal(openStratagemWindow(w, 2, 'unit_destroyed', { unit_id: 'X' }, ''), false);
  assert.equal((base(s)._ev_deferred as Obj[]).length, 1);
  assert.equal(openStratagemWindow(w, 2, 'fight_phase_end', {}, '_resume_end'), false);
  assert.equal(base(s)._window_resume_method, '_resume_end', 'the pending resume is not clobbered');
});

// ── the bundles' recorded AI windows ───────────────────────────────────
const GOLDEN_URL = new URL('./fixtures/godot-stratagem-offer-goldens.json.gz', import.meta.url);
const G = existsSync(GOLDEN_URL) ? readFixture(GOLDEN_URL) : null;
const CORE_IDS = new Set(['fire_overwatch_11e']);

for (const rec of (G?.bundles ?? []) as Obj[]) {
  test(`recorded AI windows reopen with the same core offers: ${rec.file}`, () => {
    const b = readFixture(findFixture(rec.file)!);
    const decisions: Obj[] = b.ai_window_decisions;
    const samples = new Map<number, Obj>();
    for (const s of rec.samples as Obj[]) if (s.at.kind === 'decision') samples.set(Number(s.at.seq), s);
    const states = statesAt(b, decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) })));
    let opened = 0;
    let used = 0;
    let candidates = 0;
    for (const d of decisions) {
      const coreOffers = (d.offers as Obj[]).filter((o) => CORE_IDS.has(String(o.stratagem_id)));
      if (coreOffers.length === 0) continue;
      const sample = samples.get(Number(d.seq));
      assert.ok(sample, `seq ${d.seq}: no golden sample (facts) for a core window`);
      const state = structuredClone(states.get(`${d.next_action_index}:${d.phase_events_before}`)!);
      const decider = new ScriptedWindowDecider([{ ...d, offers: coreOffers } as unknown as RecordedWindowDecision]);
      const ctx = factCtx(sample.facts as Facts, { seats: { isAi: () => true, networked: false }, windowDecider: decider });
      // The codex rule offers are prepended in Godot: with no codex registered only the core ones remain.
      const tx = new Tx(state);
      const w = windowCtx(ctx, state, tx, { phaseType: Number(d.phase_type), executeFollowup: () => false });
      const cp0 = Number(state.players[String(d.player)].cp);
      const decision = d.decision as Obj;
      const coreDecision = !decision.use || CORE_IDS.has(String(decision.stratagem_id));
      if (!coreDecision) continue;
      candidates += 1;
      openStratagemWindow(w, Number(d.player), String(d.window_id), structuredClone(d.ctx), '');
      assert.ok(decider.done, `seq ${d.seq}: the ${d.window_id} window for P${d.player} did not open in TS`);
      assert.deepEqual(decider.offerMismatches, [], `seq ${d.seq}: offers differ from the recorded ones`);
      opened += 1;
      if (decision.use) {
        used += 1;
        assert.equal(Number(state.players[String(d.player)].cp), cp0 - 1, `seq ${d.seq}: CP paid`);
        const last = state.stratagem_manager.usage_history[String(d.player)].at(-1);
        assert.equal(last.stratagem_id, decision.stratagem_id);
        assert.equal(last.target_unit_id, decision.target_unit_id);
      }
    }
    assert.equal(opened, candidates);
    if (rec.file.startsWith('cf_')) assert.ok(opened > 0 && used > 0, `codex-free bundle: ${opened} windows, ${used} uses`);
  });
}
