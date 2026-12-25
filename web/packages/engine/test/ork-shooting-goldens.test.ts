// The Ork phase-side one-offs of the Shooting phase (codex/orks/phases/shooting.ts,
// wired at session Y4's sites by Z1) against Godot's
// (40k/tools/parity/export_ork_shooting_goldens.gd), on Godot test boards set
// to the Shooting phase:
//   Throat Slittas  SELECT_SHOOTER prompt, USE / DECLINE validation and
//                   processing, the AI atomic SHOOT auto-resolve (phase _rng)
//   Big Booms       ASSIGN_TARGET with a supa-kannon (rng_for_action + the
//                   concussive wave; GODOT DEFECT Z1-P1) and
//                   COMPLETE_SHOOTING_FOR_UNIT (D3 mortal wounds)
//   Hop Splat       CONFIRM_TARGETS with Unpredictable Genius 2/3 and several
//                   candidates (the window opens), then
//                   _ork11e_resume_after_hop_splat (declined / used)
// Compared: each step's result (Godot's keys, timestamp aside), the phase
// members Godot records, the window, the test-seed RNG counter and every
// unit's models (alive, current_wounds) after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { base as winBase, getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { SHOOTING_WINDOW_SPEC, shootingFor } from '../src/phases/shooting/phase.ts';
import type { ShootingPhase } from '../src/phases/shooting/phase.ts';
import * as I from '../src/phases/shooting/interactive.ts';
import { usageCount } from '../src/stratagems/registry.ts';
import { defaultLocals } from '../src/phases/shooting/locals.ts';
import { saveRng } from '../src/phases/base.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-ork-shooting-goldens.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;
const codex = registerCodexModules();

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

/** A result compared on Godot's keys (its wall-clock timestamp aside). */
function sameResult(ts: Obj, g: Obj, msg: string): void {
  const pick: Obj = {};
  for (const k of Object.keys(g)) if (k !== 'timestamp') pick[k] = k === 'changes' ? (ts.changes ?? []) : ts[k];
  const want: Obj = { ...g };
  delete want.timestamp;
  same(pick, want, msg);
}

function unitsView(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units)) out[uid] = { models: (s.units[uid].models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null })) };
  return out;
}

const saves = new Map<string, Obj>();
function save(name: string): Obj {
  if (!saves.has(name)) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${name}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
    assert.ok(r.ok, name);
    saves.set(name, r.state);
  }
  return cloneValue(saves.get(name)!);
}

/** Godot's moved models ({model_id: {x, y}} per unit, or for one unit). */
function place(s: Obj, uid: string, moved: Obj): void {
  for (const m of s.units[uid].models ?? []) if (moved[String(m.id)] !== undefined) m.position = cloneValue(moved[String(m.id)]);
}

interface Rig {
  s: Obj;
  tx: Tx;
  sp: ShootingPhase;
  seeds: SeedSource;
  ctx: ReturnType<typeof makeCtx>;
}

/** _new_phase: the board in the Shooting phase, the Node's _rng at test-seed counter 0, then `burn` make_rng(). */
function rig(s: Obj, active: number, aiPlayer: number, burn: number, seed: number): Rig {
  s.meta.phase = 8;
  s.meta.active_player = active;
  const seeds = new SeedSource({ testModeSeed: seed, counter: 0 });
  const locals = defaultLocals() as Obj;
  locals._rng = saveRng(seeds.make());
  for (let i = 0; i < burn; i++) seeds.make();
  s.phase_state = { base: cloneValue(BASE_DEFAULT), shooting: locals };
  const ctx = makeCtx({ codex, seeds, data: { ...DATA, loadout: loadoutCtx() }, seats: { isAi: (p: number) => p === aiPlayer, networked: false } });
  const tx = new Tx(s);
  return { s, tx, sp: shootingFor(ctx, s, tx), seeds, ctx };
}

const apply = (r: Rig, res: Obj): void => {
  if (res.success) r.tx.apply('result', (res.changes ?? []) as Change[]);
};

/** One recorded Throat Slittas case on board `s` (the golden's save with the case's moves, or a fixture save of that board). */
function runThroatSlittasCase(c: Obj, s: Obj, seed: number, tally: Obj, prefix = ''): void {
    const label = `${prefix}${c.unit_id} ${c.placement} ${c.branch}`;
    const r = rig(s, c.player, c.branch === 'ai' ? c.player : 0, 0, seed);
    same(r.sp.throatSlittasTargets(c.unit_id), c.targets, `${label}: targets`);
    if (c.branch === 'ai') {
      const res = r.sp.processShoot({ type: 'SHOOT', actor_unit_id: c.unit_id, payload: { assignments: [] } }) as Obj;
      sameResult(res, c.ai, `${label}: AI SHOOT`);
      assert.equal(r.seeds.counter, c.rng_counter, `${label}: RNG counter`);
      apply(r, res);
      same(r.sp.L.units_that_shot, c.units_that_shot, `${label}: units_that_shot`);
      if (res.throat_slittas) {
        tally.ai_resolved += 1;
        tally.mw += Number(res.mortal_wounds);
      }
    } else {
      const sel = r.sp.processSelectShooter({ type: 'SELECT_SHOOTER', actor_unit_id: c.unit_id, payload: {} }) as Obj;
      sameResult(sel, c.select, `${label}: SELECT_SHOOTER`);
      assert.equal(r.sp.L.throat_slittas_pending_unit, c.pending_unit, `${label}: pending unit`);
      const v = [
        r.sp.validateThroatSlittasDecision({ type: 'USE_THROAT_SLITTAS' }),
        r.sp.validateThroatSlittasDecision({ type: 'USE_THROAT_SLITTAS', actor_unit_id: 'NO_SUCH_UNIT' }),
        r.sp.validateThroatSlittasDecision({ type: 'DECLINE_THROAT_SLITTAS', actor_unit_id: c.unit_id }),
      ];
      same(v, c.validations, `${label}: validations`);
      if (c.decision !== undefined) {
        tally.prompted += 1;
        const a = { type: c.branch === 'use' ? 'USE_THROAT_SLITTAS' : 'DECLINE_THROAT_SLITTAS', actor_unit_id: c.unit_id };
        const res = (c.branch === 'use' ? r.sp.processUseThroatSlittas(a) : r.sp.processDeclineThroatSlittas(a)) as Obj;
        sameResult(res, c.decision, `${label}: ${a.type}`);
        apply(r, res);
        assert.equal(r.sp.L.throat_slittas_pending_unit, c.pending_after, `${label}: pending after`);
        assert.equal(r.sp.L.active_shooter_id, c.active_shooter_after, `${label}: active shooter after`);
        same(r.sp.L.units_that_shot, c.units_that_shot, `${label}: units_that_shot`);
        tally[c.branch === 'use' ? 'used' : 'declined'] += 1;
      }
      assert.equal(r.seeds.counter, c.rng_counter, `${label}: RNG counter`);
    }
    same(unitsView(r.s), c.units, `${label}: units after`);
    tally.cases += 1;
}

test('Throat Slittas matches Godot (prompt, USE / DECLINE, AI auto-resolve)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = (golden as Obj).throat_slittas;
  const seed = Number((golden as Obj).header.test_seed);
  const tally: Obj = { cases: 0, prompted: 0, used: 0, declined: 0, ai_resolved: 0, mw: 0 };
  for (const c of g.cases as Obj[]) {
    const s = save(g.save);
    place(s, c.unit_id, c.moved);
    runThroatSlittasCase(c, s, seed, tally);
  }
  console.log(`throat slittas: ${JSON.stringify(tally)}`);
  assert.ok(tally.prompted > 0 && tally.used > 0 && tally.declined > 0 && tally.ai_resolved > 0 && tally.mw > 0, 'every path reached');
});

// The board / e2e fixture tests/saves/ork11e_throat_slittas_pretrigger.w40ksave (Godot-built by
// tests/helpers/gen_ork11e_throat_slittas_fixture.gd: the golden's save with the "close" moves,
// saved in the Command phase): it IS the golden's "close" board, and each "close" case (use,
// decline, AI) played on it gives Godot's recorded results.
test('Throat Slittas fixture save (ork11e_throat_slittas_pretrigger) = the golden "close" board, and plays as Godot', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = (golden as Obj).throat_slittas;
  const seed = Number((golden as Obj).header.test_seed);
  const tally: Obj = { cases: 0, prompted: 0, used: 0, declined: 0, ai_resolved: 0, mw: 0 };
  const close = (g.cases as Obj[]).filter((c) => c.placement === 'close' && c.unit_id === 'MIR_U_KOMMANDOS_H');
  assert.equal(close.length, 3);
  for (const c of close) {
    const s = save('ork11e_throat_slittas_pretrigger.w40ksave');
    assert.equal(s.meta.phase, 6, 'saved in the Command phase (board: &phase=8)');
    for (const m of s.units[c.unit_id].models) if (c.moved[String(m.id)] !== undefined) same(m.position, c.moved[String(m.id)], `${c.unit_id} ${String(m.id)} position`);
    runThroatSlittasCase(c, s, seed, tally, 'fixture ');
  }
  assert.ok(tally.prompted === 2 && tally.used === 1 && tally.declined === 1 && tally.ai_resolved === 1, JSON.stringify(tally));
});

test('Big Booms matches Godot (supa-kannon assignment wave, mortal wounds at the end of the activation)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = (golden as Obj).big_booms;
  const seed = Number((golden as Obj).header.test_seed);
  const tally: Obj = { cases: 0, waves: 0, struck: 0, mw_diffs: 0 };
  for (const c of g.cases as Obj[]) {
    const label = `${c.variant} burn ${c.burn}`;
    const s = save(g.save);
    const u = s.units[c.shooter];
    u.meta.abilities = [...(u.meta.abilities ?? []), { name: 'Big Booms' }];
    u.meta.weapons = [...(u.meta.weapons ?? []), { name: 'Supa-kannon', type: 'Ranged' }];
    if (c.variant === 'top_level') u.abilities = [{ name: 'Big Booms' }];
    for (const eid of Object.keys(c.moved)) place(s, eid, c.moved[eid]);
    const r = rig(s, c.player, 0, c.burn, seed);
    r.sp.L.active_shooter_id = c.shooter;
    const mid = String(s.units[c.shooter].models[0].id ?? 'm1');
    const res = I.processAssignTarget(r.sp, { type: 'ASSIGN_TARGET', actor_unit_id: c.shooter, payload: { weapon_id: 'supa-kannon', target_unit_id: c.target, model_ids: [mid] } }) as Obj;
    sameResult(res, c.assign, `${label}: ASSIGN_TARGET`);
    assert.equal(r.seeds.counter, c.counter_after_assign, `${label}: RNG counter after the assignment`);
    same(r.sp.L._big_booms_pending, c.pending, `${label}: _big_booms_pending`);
    const done = r.sp.processCompleteShootingForUnit({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: c.shooter }) as Obj;
    assert.equal(done.success, c.complete_success, `${label}: complete success`);
    same(done.changes ?? [], c.complete_changes, `${label}: complete changes`);
    assert.equal(r.seeds.counter, c.rng_counter, `${label}: RNG counter`);
    same(r.sp.L._big_booms_pending, c.pending_after, `${label}: pending after`);
    apply(r, done);
    same(unitsView(r.s), c.units, `${label}: units after`);
    tally.cases += 1;
    if (c.pending.length > 0) {
      tally.waves += 1;
      tally.struck += c.pending[0].struck_unit_ids.length;
      tally.mw_diffs += c.complete_changes.length - 2;
    }
  }
  console.log(`big booms: ${JSON.stringify(tally)}`);
  assert.ok(tally.waves > 0 && tally.struck > 0 && tally.mw_diffs > 0 && tally.cases > tally.waves, 'every path reached');
});

test('Hop Splat window matches Godot (CONFIRM_TARGETS pause, resume declined / used)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = (golden as Obj).hop_splat;
  const seed = Number((golden as Obj).header.test_seed);
  const tally: Obj = { cases: 0, paused: 0, declined_hits: 0, not_paused: 0 };
  for (const c of g.cases as Obj[]) {
    const label = `burn ${c.burn} ${c.answer}`;
    const s = save(g.save);
    for (const cid of Object.keys(g.added_units)) s.units[cid] = cloneValue(g.added_units[cid]);
    s.players[String(3 - c.player)].cp = g.defender_cp;
    for (const eid of Object.keys(c.moved)) place(s, eid, c.moved[eid]);
    const r = rig(s, c.player, 0, c.burn, seed);
    r.sp.L.active_shooter_id = c.shooter;
    r.sp.L.pending_assignments = [cloneValue(c.assignment)];
    const res = I.processConfirmTargets(r.sp, { type: 'CONFIRM_TARGETS', actor_unit_id: c.shooter, payload: {} }) as Obj;
    sameResult(res, c.confirm, `${label}: CONFIRM_TARGETS`);
    assert.equal(hasPendingStratagemWindow(r.s), c.window_pending, `${label}: window pending`);
    if (c.window_pending) same(getPendingStratagemWindow(r.s), c.window, `${label}: window`);
    assert.equal(r.seeds.counter, c.counter_after_confirm, `${label}: RNG counter after CONFIRM_TARGETS`);
    apply(r, res);
    if (c.window_pending) {
      const rctx = cloneValue(winBase(r.s)._window_resume_ctx);
      same(rctx, c.resume_ctx, `${label}: resume ctx`);
      const w = r.sp.w;
      const r2 = SHOOTING_WINDOW_SPEC.resume!._ork11e_resume_after_hop_splat(w, rctx, { used: c.answer === 'used' }) as Obj;
      sameResult(r2, c.resume, `${label}: resume`);
      apply(r, r2);
      tally.paused += 1;
      if (c.answer === 'declined' && (c.resume.changes ?? []).length > 0) tally.declined_hits += 1;
    } else tally.not_paused += 1;
    assert.equal(r.seeds.counter, c.rng_counter, `${label}: RNG counter`);
    same(unitsView(r.s), c.units, `${label}: units after`);
    tally.cases += 1;
  }
  console.log(`hop splat: ${JSON.stringify(tally)}`);
  assert.ok(tally.paused > 0 && tally.declined_hits > 0 && tally.not_paused > 0, 'every path reached');
});

test("SWIFT AS THE EAGLE / GO GET 'EM! post-shooting prompt matches Godot (unreachable at 11e as shipped; USE / DECLINE when pending)", { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = (golden as Obj).swift;
  const seed = Number((golden as Obj).header.test_seed);
  const tally: Obj = { cases: 0, offered: 0, used: 0, declined: 0 };
  const swiftMembers = (L: Obj): Obj => ({
    awaiting_swift_as_eagle: L.awaiting_swift_as_eagle,
    swift_as_eagle_pending_unit: L.swift_as_eagle_pending_unit,
    swift_as_eagle_move_inches: L.swift_as_eagle_move_inches,
    swift_as_eagle_pending_strat: L.swift_as_eagle_pending_strat,
  });
  for (const c of g.cases as Obj[]) {
    const label = `${c.gate} ${c.variant} burn ${c.burn} ${c.answer}`;
    const s = save(g.save);
    if (c.variant === 'battle_shocked') for (const t of c.targets) s.units[t].flags.battle_shocked = true;
    const r = rig(s, c.player, 0, c.burn, seed);
    r.sp.L.active_shooter_id = c.shooter;
    r.sp.L.confirmed_assignments = (c.targets as string[]).map((t) => ({ weapon_id: 'big_shoota', target_unit_id: t, model_ids: ['m1'] }));
    const done = r.sp.processCompleteShootingForUnit({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: c.shooter }) as Obj;
    sameResult(done, c.complete, `${label}: COMPLETE_SHOOTING_FOR_UNIT`);
    assert.equal(r.seeds.counter, c.counter_after_complete, `${label}: RNG counter after the activation`);
    apply(r, done);
    if (c.gate === 'forced_pending') {
      Object.assign(r.sp.L, { awaiting_swift_as_eagle: true, swift_as_eagle_pending_unit: String(c.targets[0]), swift_as_eagle_move_inches: 1 + Number(c.burn), swift_as_eagle_pending_strat: 'SWIFT AS THE EAGLE' });
    }
    same(swiftMembers(r.sp.L), c.members, `${label}: members`);
    if (done.swift_as_eagle_available) tally.offered += 1;
    same([I.validateSwiftAsTheEagle(r.sp), I.validateSwiftAsTheEagle(r.sp)], c.validations, `${label}: validations`);
    if (c.decision !== undefined) {
      const res = (c.answer === 'use' ? I.processUseSwiftAsTheEagle(r.sp) : I.processDeclineSwiftAsTheEagle(r.sp)) as Obj;
      sameResult(res, c.decision, `${label}: ${c.answer}`);
      apply(r, res);
      same(swiftMembers(r.sp.L), c.members_after, `${label}: members after`);
      tally[c.answer === 'use' ? 'used' : 'declined'] += 1;
    }
    assert.equal(r.seeds.counter, c.rng_counter, `${label}: RNG counter`);
    same({ 1: r.s.players['1'].cp, 2: r.s.players['2'].cp }, { 1: c.players['1'].cp, 2: c.players['2'].cp }, `${label}: CP`);
    for (const p of [1, 2]) assert.equal(usageCount(r.s, p), (c.usage[String(p)] ?? []).length, `${label}: P${p} stratagem usage`);
    same(unitsView(r.s), c.units, `${label}: units after`);
    tally.cases += 1;
  }
  console.log(`swift as the eagle: ${JSON.stringify(tally)}`);
  assert.ok(tally.offered === 0 && tally.used > 0 && tally.declined > 0, 'never offered at 11e; USE and DECLINE reached');
});

test("FactionAbilityManager.unit_counts_as_10 (GO GET 'EM! best of two D6): the counts-as-10 flag or 10+ alive models", () => {
  const m = (alive: boolean): Obj => ({ alive });
  assert.equal(I.unitCountsAs10({ models: Array.from({ length: 10 }, () => m(true)) }), true);
  assert.equal(I.unitCountsAs10({ models: [...Array.from({ length: 9 }, () => m(true)), m(false)] }), false);
  assert.equal(I.unitCountsAs10({ flags: { effect_counts_as_10: true }, models: [m(true)] }), true);
});
