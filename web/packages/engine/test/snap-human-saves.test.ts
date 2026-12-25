// The HUMAN-defender path of the FIRE OVERWATCH snap shot (11e 15.08 / 15.09 / 05.03,
// phases/movement/end.ts) against Godot's MovementPhase
// (40k/tools/parity/export_snap_human_saves_goldens.gd): the pause after
// resolve_shoot_until_wounds (pending_save_data, _snap_saves), then per wound batch the
// defender's APPLY_SAVES (validation, the summary's set-diffs, a save Command Re-roll, the
// next batch or _snap_finish with its post-save [HAZARDOUS] and 15.09 AFTER SHOOTING), on Godot
// test boards in the Movement phase, RNG in test mode. The summary is fixed by the exporter
// (Godot's overlay rolls its dice unseeded in the UI); the engine gets the same one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { windowCtx } from '../src/engine/windows/state.ts';
import { MOVEMENT_WINDOW_SPEC } from '../src/phases/movement/spec.ts';
import { fromWindow } from '../src/phases/movement/context.ts';
import { movementDefaults, ml } from '../src/phases/movement/local.ts';
import { processSnapApplySaves, resolveSnapShootingFollowup, validateSnapApplySaves } from '../src/phases/movement/end.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { createContext } from '../src/engine/context.ts';
import type { WindowDecider } from '../src/engine/context.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { GodotRng } from '../src/rng/pcg32.ts';
import { resolveAllocateSaves } from '../src/damage/allocate-saves.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import { movementDeciderView } from './support/movement-decider.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-snap-human-saves.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}
const same = (a: unknown, b: unknown, msg: string): void => assert.deepEqual(norm(a), norm(b), msg);

function unitsView(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    out[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null })), flags: cloneValue(u.flags ?? {}) };
  }
  return out;
}

/** Godot's members dump (_window_followup_pending lives in the base section). */
function members(s: Obj): Obj {
  const l = ml(s) as Obj;
  return { _snap_saves: l._snap_saves ?? {}, pending_save_data: l.pending_save_data ?? [], _snap_after_shooting_units: l._snap_after_shooting_units ?? [], _window_followup_pending: s.phase_state.base._window_followup_pending };
}

test('FIRE OVERWATCH with a human defender: the pause and every APPLY_SAVES batch match Godot', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  const tally: Obj = { paused: 0, immediate: 0, batches: 0, rerolls: 0, multi: 0 };
  for (const b of g.boards as Obj[]) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${b.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
    assert.ok(r.ok, b.save);
    for (const c of b.cases as Obj[]) {
      const label = `${b.save} ${c.followup.shooter_unit_id} -> ${c.followup.target_unit_id}`;
      const s: Obj = cloneValue(r.state);
      s.meta.phase = 7;
      s.phase_state = { base: cloneValue(BASE_DEFAULT), movement: movementDefaults() };
      const seeds = new SeedSource({ testModeSeed: Number(g.header.test_seed), counter: 0 });
      const ctx = makeCtx({ codex, seeds, data: { ...DATA, loadout: loadoutCtx() }, settings: { autoAllocateWounds: false }, seats: { isAi: () => false, networked: false } });
      ctx.stratagemRules = liveStratagemRules(ctx);
      const tx = new Tx(s);
      const w = windowCtx(ctx, s, tx, MOVEMENT_WINDOW_SPEC);
      const m = fromWindow(w);
      const paused = resolveSnapShootingFollowup(m, c.player, cloneValue(c.followup));
      s.phase_state.base._window_followup_pending = paused;
      assert.equal(paused, c.paused, `${label}: paused`);
      assert.equal(seeds.counter, c.rng_counter, `${label}: RNG counter`);
      same(w.run.syncDiffs, c.sync_diffs, `${label}: window answer diffs`);
      same(members(s), c.members, `${label}: members`);
      same(movementDeciderView(ctx, s, String(c.followup.target_unit_id)), c.decider, `${label}: pending-window decider + cross-turn`);
      same(w.run.resultExtra, c.result_extra, `${label}: result extras`);
      same(unitsView(s), c.units, `${label}: units`);
      tally[paused ? 'paused' : 'immediate'] += 1;
      if ((c.steps as Obj[]).length > 1) tally.multi += 1;
      for (const st of c.steps as Obj[]) {
        const action = { type: 'APPLY_SAVES', player: c.defender, payload: { save_results_list: [cloneValue(st.summary)] } };
        same(validateSnapApplySaves(m, { ...action, player: c.player }), st.wrong_player, `${label}: another player's APPLY_SAVES`);
        same(validateSnapApplySaves(m, action), st.validation, `${label}: validation`);
        const before = seeds.counter;
        const res = processSnapApplySaves(m, action) as Obj;
        assert.equal(res.success, st.success, `${label}: success`);
        same(res.changes ?? [], st.changes, `${label}: changes`);
        same(res.save_data_list ?? [], st.save_data_list, `${label}: next batch`);
        same(res.dice ?? [], st.dice, `${label}: dice`);
        assert.equal(seeds.counter - before, st.draws, `${label}: RNG draws`);
        same(members(s), st.members, `${label}: members after`);
        same(movementDeciderView(ctx, s, String(c.followup.target_unit_id)), st.decider, `${label}: decider after`);
        same(unitsView(s), st.units, `${label}: units after`);
        same({ 1: s.players['1'], 2: s.players['2'] }, st.players, `${label}: players (CP)`);
        tally.batches += 1;
        if (st.summary.command_reroll) tally.rerolls += 1;
      }
      same(ml(s).dice_log ?? [], c.dice_log, `${label}: dice log`);
    }
  }
  console.log(`snap human saves: ${JSON.stringify(tally)}`);
  assert.ok(tally.paused > 0 && tally.immediate > 0 && tally.rerolls > 0 && tally.multi > 0, 'every path reached');
});

function humanSnapPause(): { ctx: ReturnType<typeof createContext>; s: Obj; active: number; endEvents: Obj[] } {
  // cus11e_c5_reactive: the active player's GRETCHIN are snap-shot by the reacting Caladius (an AI
  // seat) at the end of the Movement phase; the active player is human and allocates the wounds.
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_c5_reactive.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok);
  const s: Obj = cloneValue(r.state);
  const active = Number(s.meta.active_player);
  const reactor = 3 - active;
  s.meta.phase = Phase.MOVEMENT;
  let asked = 0;
  const windowDecider: WindowDecider = {
    decide(win, offers) {
      const fo = (offers as Obj[]).find((o) => o.stratagem_id === 'fire_overwatch_11e');
      if (win.window_id !== 'movement_phase_end' || fo === undefined || asked > 0) return { use: false };
      const t = (fo.targets as Obj[]).find((x) => x.unit_id === 'U_CALADIUS_A');
      if (t === undefined) return { use: false };
      asked++;
      return { use: true, stratagem_id: 'fire_overwatch_11e', target_unit_id: 'U_CALADIUS_A', context: { secondary_id: 'U_GRETCHIN_C' } };
    },
  };
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: 515 }), settings: { autoAllocateWounds: false }, seats: { isAi: (p: number) => p === reactor, networked: false }, windowDecider });
  ctx.stratagemRules = liveStratagemRules(ctx);
  assert.ok(startPhase(ctx, s).success);
  const end = dispatch(ctx, s, { type: 'END_MOVEMENT', player: active });
  assert.ok(end.success, end.error);
  assert.equal(asked, 1, 'the AI used FIRE OVERWATCH');
  assert.equal(Number(s.meta.phase), Phase.MOVEMENT, 'the phase waits for the human defender');
  return { ctx, s, active, endEvents: end.events as unknown as Obj[] };
}

test('a human-seat game allocates FIRE OVERWATCH wounds through dispatch (END_MOVEMENT pauses, APPLY_SAVES per batch, then SHOOTING)', () => {
  const { ctx, s, active } = humanSnapPause();
  let batches = 0;
  const gretchinBefore = (s.units.U_GRETCHIN_C.models as Obj[]).filter((x) => x.alive !== false).length;
  // Other actions are refused while the defender owes the allocation.
  assert.equal(dispatch(ctx, s, { type: 'END_MOVEMENT', player: active }).success, false);
  while (Number(s.meta.phase) === Phase.MOVEMENT) {
    const pending = (ml(s).pending_save_data ?? []) as Obj[];
    assert.equal(pending.length, 1, 'one wound batch at a time');
    // The client's allocation overlay: the engine's own ALLOCATE_SAVES flow over the batch (default order).
    const al = resolveAllocateSaves({ ctx, state: cloneValue(s) }, pending[0] as never, active, {}, cloneValue(s), new GodotRng(1000 + batches));
    assert.ok(al.success, (al.errors ?? []).join('; '));
    const summary = { ...cloneValue(al.batch as Obj), diffs: cloneValue(al.diffs) };
    assert.equal((summary as { [k: string]: unknown }).is_allocation_11e, true);
    const res = dispatch(ctx, s, { type: 'APPLY_SAVES', player: active, payload: { save_results_list: [summary] } });
    assert.ok(res.success, res.error);
    batches++;
    assert.ok(batches <= 8);
  }
  assert.ok(batches >= 1, 'at least one batch was allocated by the human');
  assert.equal(Number(s.meta.phase), Phase.SHOOTING, 'the Movement phase completed after the allocation');
  assert.deepEqual(ml(s)._snap_saves ?? {}, {});
  const gretchinAfter = (s.units.U_GRETCHIN_C.models as Obj[]).filter((x) => x.alive !== false).length;
  assert.ok(gretchinAfter <= gretchinBefore);
});

test('the human defender can answer each FIRE OVERWATCH save batch with ALLOCATE_SAVES (engine allocation), = APPLY_SAVES of the same allocation', () => {
  const { ctx, s, active } = humanSnapPause();
  const reactor = 3 - active;
  // Only the defender, and only while a batch waits.
  assert.equal(dispatch(ctx, cloneValue(s), { type: 'ALLOCATE_SAVES', player: reactor, payload: {} }).success, false, 'the reactor cannot allocate');
  let batches = 0;
  while (Number(s.meta.phase) === Phase.MOVEMENT) {
    // Twin: the same allocation (the same seed stream) applied as the overlay's APPLY_SAVES.
    const twin = cloneValue(s);
    const action = { type: 'ALLOCATE_SAVES', player: active, payload: {} };
    const counter = (ctx.seeds as SeedSource).counter;
    const twinSeeds = new SeedSource({ testModeSeed: 515, counter });
    const pending = (ml(twin).pending_save_data ?? []) as Obj[];
    const al = resolveAllocateSaves({ ctx, state: cloneValue(twin) }, pending[0] as never, active, {}, cloneValue(twin), twinSeeds.forAction(action as never));
    assert.ok(al.success, (al.errors ?? []).join('; '));
    const summary = { ...cloneValue(al.batch as Obj), diffs: cloneValue(al.diffs) };
    const res = dispatch(ctx, s, action as never);
    assert.ok(res.success, res.error);
    const twinCtx = { ...ctx, seeds: twinSeeds };
    const tr = dispatch(twinCtx as never, twin, { type: 'APPLY_SAVES', player: active, payload: { save_results_list: [summary] } });
    assert.ok(tr.success, tr.error);
    // Identical but for the phase log's record of the action itself (the action as sent).
    const strip = (x: Obj): Obj => ({ ...x, phase_log: (x.phase_log as Obj[]).map((e) => ({ ...e, type: undefined, payload: undefined })) });
    assert.deepEqual(strip(s), strip(twin), `batch ${batches + 1}: ALLOCATE_SAVES = APPLY_SAVES of the same allocation`);
    batches++;
    assert.ok(batches <= 8);
  }
  assert.ok(batches >= 1);
  assert.equal(Number(s.meta.phase), Phase.SHOOTING, 'the Movement phase completed after the allocation');
  assert.deepEqual(ml(s)._snap_saves ?? {}, {});
  // Outside a snap shot ALLOCATE_SAVES is not a Movement action.
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_c5_reactive.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  const idle: Obj = cloneValue(r.state);
  idle.meta.phase = Phase.MOVEMENT;
  assert.ok(startPhase(ctx, idle).success);
  assert.equal(dispatch(ctx, idle, { type: 'ALLOCATE_SAVES', player: active, payload: {} }).success, false);
});

test('the human defender\'s saves decision is surfaced as in Shooting: saves_required (decider) + pending_save_data, answered by ALLOCATE_SAVES (incl. the room\'s auto-timeout form)', () => {
  const { ctx, s, active, endEvents } = humanSnapPause();
  // MovementPhase.saves_required (Godot's signal): the room opens a `saves` decision for the decider from it.
  const sr = endEvents.filter((e) => e.type === 'phase_signal' && e.name === 'saves_required');
  assert.equal(sr.length, 1, JSON.stringify(endEvents.map((e) => e.name ?? e.type)));
  assert.equal(Number(sr[0].data.decider), active, 'the decider is the human defender');
  assert.equal((sr[0].data.save_data_list as Obj[]).length, 1);
  let batches = 0;
  while (Number(s.meta.phase) === Phase.MOVEMENT) {
    // The decision stays open while a phase_state section holds pending_save_data.
    assert.equal(((s.phase_state?.movement?.pending_save_data ?? []) as Obj[]).length, 1, 'phase_state.movement.pending_save_data holds the waiting batch');
    // TS-only: MOVEMENT's availableActions offers only the defender's ALLOCATE_SAVES (mirror of Shooting's lock), and it validates.
    const offered = (ctx.registry.get(Phase.MOVEMENT) as unknown as { availableActions: (c: unknown, st: Obj) => Obj[] }).availableActions(ctx, cloneValue(s));
    assert.deepEqual(offered.map((a) => [a.type, a.player]), [['ALLOCATE_SAVES', active]]);
    assert.equal(ctx.registry.get(Phase.MOVEMENT)!.validate(ctx, s, offered[0] as never).valid, true);
    // The room's timeout answer: { type: ALLOCATE_SAVES, player, payload: {}, auto_timeout: true }.
    const r = dispatch(ctx, s, { type: 'ALLOCATE_SAVES', player: active, payload: {}, auto_timeout: true } as never);
    assert.ok(r.success, r.error);
    batches++;
    if (Number(s.meta.phase) === Phase.MOVEMENT) {
      const next = (r.events as unknown as Obj[]).filter((e) => e.type === 'phase_signal' && e.name === 'saves_required');
      assert.equal(next.length, 1, 'every further batch re-emits saves_required');
    }
    assert.ok(batches <= 8);
  }
  assert.equal(Number(s.meta.phase), Phase.SHOOTING);
});
