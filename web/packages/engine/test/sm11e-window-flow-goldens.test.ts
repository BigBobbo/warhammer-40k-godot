// Parity oracle for the Codex: Space Marines stratagems no recorded window offers
// (.llm/sm-sw-parity-audit.md "depth gap": LAYERED CERAMITE, DUTY IS NEVER DONE,
// AGGRESSIVE DISEMBARKATION, TRANSHUMAN SWIFTNESS, HAIL OF VENGEANCE) and the
// AGGRESSIVE DISEMBARKATION flow through the Movement phase
// (MovementPhase._process_disembark_unit_after_windows, the resume of the
// unit_selected_to_move window opened by DISEMBARK_UNIT).
//
// Godot: 40k/tools/parity/export_sm11e_window_flow_goldens.gd (the M3a / M3b test
// fixtures, each window opened through the real phase; the state at the open
// window serialized into the golden).
//
//   samples  the TS loads Godot's state at the window and compares the window's
//            offers and, per row, ai_kind / eligible_targets / ai_score (the
//            window path) and the S-panel can_use + ai_score (LAYERED CERAMITE).
//   flows    the TS drives the same actions through its own Movement phase from
//            the same fixture and compares every step: success / error, the
//            pending window, both players' CP, the unit's flags, embarked_in and
//            model positions.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { SM_DISPATCHER } from '../src/codex/space_marines/codex.ts';
import { getPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { loadSave } from '../src/state/serializer.ts';
import { sanitizeForJson } from '../src/state/index.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { canUseStratagem, getWindowOffers, loadFactionStratagems } from '../src/stratagems/index.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { act, enterPhase, loadFixture, phaseCtx } from './support/sm11e.ts';

const GOLDEN = new URL('./fixtures/godot-sm11e-window-flow-goldens.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;
const D = SM_DISPATCHER;
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const UNDER_TEST = [
  'layered-ceramite-ironstorm-spearhead',
  'duty-is-never-done-gauntlet-task-force',
  'aggressive-disembarkation-gauntlet-task-force',
  'transhuman-swiftness-tacticus-attack-force',
  'hail-of-vengeance-devastator-brethren',
];

/** JSON-normalised (Godot 3.0 == JS 3; key order ignored for objects). */
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}
const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b));

function offersRec(offers: Obj[]): Obj[] {
  return offers.map((o) => ({ id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) }));
}

/** The Godot state at the window: GameState.load_from_snapshot (StratagemManager reloads both players' rows). */
function stateOf(sample: Obj, ctx: ReturnType<typeof phaseCtx>): Obj {
  // StateSerializer compresses a large save (base64 gzip).
  const r = loadSave(String(sample.state), { codec: nodeGzipCodec });
  assert.ok(r.ok, `${sample.name}: the state loads`);
  // Canonical (JSON) form: a raw loadSave keeps GodotPackedVector2Array terrain polygons.
  const state = sanitizeForJson((r as Obj).state) as Obj;
  // TerrainManager.terrain_features = [] (the Godot tests' staging): no terrain.
  state.board.terrain_features = [];
  // The Fight phase's 11e sequencer (FightPhase.sequencer_11e, phase-local in Godot): phase_state.fight.sequencer_11e.
  state.phase_state = { phase: Number(state.meta.phase) };
  if (sample.sequencer_11e !== null && sample.sequencer_11e !== undefined) state.phase_state.fight = { sequencer_11e: cloneValue(sample.sequencer_11e) };
  state.stratagem_manager = state.stratagem_manager ?? {};
  state.stratagem_manager.player_faction_stratagems = Object.fromEntries([1, 2].map((p) => [String(p), loadFactionStratagems(ctx, state, p).map((s) => String(s.id))]));
  return state;
}

test('SM window-flow goldens: the five never-offered stratagems are covered, with non-zero scores', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const csvs = new Set<string>();
  let nonzero = 0;
  for (const s of g.samples as Obj[]) {
    for (const r of s.rows as Obj[]) {
      csvs.add(String(r.csv));
      for (const a of r.ai) if (Number(a.score) !== 0) nonzero++;
      for (const a of r.panel ?? []) if (Number(a.score) !== 0) nonzero++;
    }
  }
  assert.deepEqual([...csvs].sort(), [...UNDER_TEST].sort(), 'every stratagem under test is sampled');
  const opened = (g.samples as Obj[]).filter((s) => s.pending.window_id !== '').map((s) => `${s.pending.window_id}:${s.rows[0].csv}`);
  for (const csv of UNDER_TEST.filter((c) => !c.startsWith('layered-ceramite'))) assert.ok(opened.some((o) => o.endsWith(csv)), `a window offering ${csv} was opened`);
  assert.ok(nonzero >= 10, `${nonzero} non-zero scores`);
  assert.equal(g.flows.length, 2);
});

for (const sample of (golden?.samples ?? []) as Obj[]) {
  test(`SM window-flow goldens: ${sample.name} (${sample.window_id || 'S panel'}) matches Godot`, () => {
    const ctx = phaseCtx();
    const state = stateOf(sample, ctx);
    const env: HookEnv = { ctx, state };
    const p = Number(sample.player);
    const w = String(sample.window_id);
    const bad: string[] = [];
    if (w !== '') {
      const offers = offersRec(getWindowOffers(ctx, state, p, w, cloneValue(sample.ctx)) as Obj[]);
      assert.deepEqual(offers, sample.offers, 'SM.get_window_offers');
      if (sample.pending.window_id !== '') {
        assert.equal(sample.pending.window_id, w);
        assert.deepEqual(offers, sample.pending.offers, "the opened window's offers (what the StratagemDialog lists)");
      }
    }
    const strats = loadFactionStratagems(ctx, state, p);
    for (const row of sample.rows as Obj[]) {
      const st = strats.find((s) => String(s.csv_id) === row.csv);
      assert.ok(st !== undefined, `${row.csv} loaded for P${p}`);
      assert.equal(String(st.id), row.sid, `${row.csv} id`);
      if (D.aiKind(st) !== row.kind) bad.push(`${row.csv} kind: TS ${D.aiKind(st)} != Godot ${row.kind}`);
      if (w !== '') {
        const el = D.eligibleTargets(env, st, p, w, cloneValue(sample.ctx));
        if (JSON.stringify(norm(el)) !== JSON.stringify(norm(row.eligible))) bad.push(`${row.csv} eligible: TS ${JSON.stringify(el)} != Godot ${JSON.stringify(row.eligible)}`);
        for (const a of row.ai as Obj[]) {
          const sc = Number(D.aiScore(env, st, p, a.t, w, cloneValue(sample.ctx)));
          if (!close(sc, Number(a.score))) bad.push(`${row.csv} ai_score(${a.t}): TS ${sc} != Godot ${a.score}`);
        }
      }
      if (row.panel !== undefined) {
        const probe = Boolean(canUseStratagem(ctx, state, p, row.sid).can_use);
        if (probe !== row.panel_probe) bad.push(`${row.csv} S-panel probe: TS ${probe} != Godot ${row.panel_probe}`);
        const phaseName = sample.name.includes('_fight') ? 'fight' : 'shooting';
        for (const a of row.panel as Obj[]) {
          const can = Boolean(canUseStratagem(ctx, state, p, row.sid, a.t).can_use);
          if (can !== a.can_use) bad.push(`${row.csv} can_use(${a.t}): TS ${can} != Godot ${a.can_use}`);
          const sc = Number(D.aiScore(env, st, p, a.t, '', { phase: phaseName }));
          if (!close(sc, Number(a.score))) bad.push(`${row.csv} panel ai_score(${a.t}): TS ${sc} != Godot ${a.score}`);
        }
      }
    }
    assert.deepEqual(bad, []);
  });
}

// ---------------------------------------------------------------------------
// The AGGRESSIVE DISEMBARKATION flow (MovementPhase._process_disembark_unit ->
// unit_selected_to_move -> _resume_after_selected_to_move -> the disembark).
// ---------------------------------------------------------------------------

/** _stage + _phase(PHASE_MOVEMENT) of the exporter: the fixture, the SM detachments, usage reset, Command then Movement, pending windows declined. */
function stageFlow(flow: Obj, ctx: ReturnType<typeof phaseCtx>): Obj {
  const S = loadFixture(String(flow.fixture));
  const f = S.factions['1'];
  f.detachment = flow.detachments[0];
  f.detachments = [...flow.detachments];
  S.stratagem_manager.player_faction_stratagems['1'] = loadFactionStratagems(ctx, S, 1).map((s) => String(s.id));
  S.board.terrain_features = [];
  const reset = (): void => {
    S.stratagem_manager.usage_history = { '1': [], '2': [] };
    S.stratagem_manager.active_effects = [];
    S.players['1'].cp = 6;
    S.players['2'].cp = 6;
  };
  reset();
  reset(); // _phase's own _reset_usage
  enterPhase(ctx, S, PHASE_COMMAND);
  declinePending(ctx, S);
  enterPhase(ctx, S, PHASE_MOVEMENT);
  declinePending(ctx, S);
  return S;
}

function declinePending(ctx: ReturnType<typeof phaseCtx>, S: Obj): void {
  for (let n = 0; n < 8; n++) {
    const w = getPendingStratagemWindow(S) as Obj | null;
    if (w === null || w === undefined || Object.keys(w).length === 0) return;
    act(ctx, S, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id ?? '') });
  }
}

function stepRec(S: Obj, r: Obj): Obj {
  const pend = (getPendingStratagemWindow(S) ?? {}) as Obj;
  const u = S.units.U_INTERCESSOR_SQUAD_A;
  return {
    success: Boolean(r.success),
    error: String(r.error ?? ''),
    pending: {
      window_id: String(pend.window_id ?? ''),
      player: Number(pend.player ?? 0),
      move_type: String(pend.ctx?.move_type ?? ''),
      unit_id: String(pend.ctx?.unit_id ?? ''),
      offers: offersRec((pend.offers ?? []) as Obj[]),
    },
    cp: [Number(S.players['1'].cp), Number(S.players['2'].cp)],
    flags: u.flags ?? {},
    embarked_in: u.embarked_in ?? null,
    positions: (u.models as Obj[]).map((m) => (m.position === null || m.position === undefined ? null : [Number(m.position.x), Number(m.position.y)])),
  };
}

for (const flow of (golden?.flows ?? []) as Obj[]) {
  test(`SM window-flow goldens: ${flow.name} through the Movement phase matches Godot`, () => {
    const ctx = phaseCtx();
    const S = stageFlow(flow, ctx);
    for (const step of flow.steps as Obj[]) {
      const r = act(ctx, S, cloneValue(step.action)) as Obj;
      const got = stepRec(S, r);
      const where = `${flow.name} ${step.name}`;
      assert.equal(got.success, step.success, `${where}: success (${got.error})`);
      assert.equal(got.error, step.error, `${where}: error`);
      assert.deepEqual(got.pending, step.pending, `${where}: the pending window`);
      assert.deepEqual(got.cp, step.cp, `${where}: CP`);
      assert.deepEqual(norm(got.flags), norm(step.flags), `${where}: the unit's flags`);
      assert.equal(got.embarked_in, step.embarked_in, `${where}: embarked_in`);
      assert.equal(got.positions.length, step.positions.length, `${where}: models`);
      got.positions.forEach((p: number[] | null, i: number) => {
        const q = step.positions[i] as number[] | null;
        if (p === null || q === null) assert.equal(p, q, `${where}: model ${i} position`);
        else assert.ok(Math.abs(p[0] - q[0]) < 1e-3 && Math.abs(p[1] - q[1]) < 1e-3, `${where}: model ${i} at ${p} (Godot ${q})`);
      });
    }
  });
}
