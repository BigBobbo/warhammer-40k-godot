// The Custodes stratagem follow-ups the phases execute, against Godot's own
// executors (40k/tools/parity/export_custodes_phase_followup_goldens.gd) on
// the Godot test board tests/saves/cus11e_c5_reactive (Orks active, every
// Custodes unit, several test seeds):
//   NO ESCAPE        MovementPhase._cus11e_followup_reactive_charge  (src/phases/movement/custodes.ts)
//   RAPID REACTIONS  MovementPhase._cus11e_followup_shoot            (src/phases/movement/custodes.ts)
//   SELFLESS SERVICE ChargePhase._cus11e_begin_selfless_service      (src/phases/charge/phase.ts)
// Compared: the executor's return, the RNG draws, the dice log, the window
// answer's diffs, every unit's flags + model alive / position after, and the
// pending Heroic Intervention charge (minus Godot's wall-clock declared_at).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { BASE_DEFAULT, CHARGE_DEFAULT } from '../src/phases/state.generated.ts';
import { windowCtx } from '../src/engine/windows/state.ts';
import { MOVEMENT_WINDOW_SPEC } from '../src/phases/movement/spec.ts';
import { movementDefaults } from '../src/phases/movement/local.ts';
import { CHARGE_WINDOW_SPEC } from '../src/phases/charge/phase.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-custodes-phase-followups.json.gz', import.meta.url);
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
    out[uid] = { flags: cloneValue(u.flags ?? {}), models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, position: m.position ?? null })) };
  }
  return out;
}

test('Custodes phase follow-ups match Godot (NO ESCAPE, RAPID REACTIONS, SELFLESS SERVICE)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const r = loadSave(readFileSync(new URL(`tests/saves/${g.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok);
  const tally: Obj = { no_escape: 0, rapid: 0, selfless: 0, moved: 0, shots: 0, paused: 0 };
  for (const c of g.cases as Obj[]) {
    const label = `${c.kind} ${c.unit_id} seed ${c.seed}${c.kind === 'rapid' ? ` -> ${c.followup.forced_target_id}` : ''}`;
    const s: Obj = cloneValue(r.state);
    applyStateChanges(s, cloneValue(g.pokes));
    const selfless = c.kind === 'selfless';
    s.meta.phase = selfless ? 9 : 7;
    s.phase_state = { base: cloneValue(BASE_DEFAULT), movement: movementDefaults(), charge: { ...cloneValue(CHARGE_DEFAULT), _declaration_seq: 0, _deferred_objective_check: false } };
    const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() }, seeds: new SeedSource({ testModeSeed: c.seed, counter: c.counter_before }) });
    const tx = new Tx(s);
    const spec = selfless ? CHARGE_WINDOW_SPEC : MOVEMENT_WINDOW_SPEC;
    const w = windowCtx(ctx, s, tx, spec);
    const paused = spec.executeFollowup!(w, 2, selfless ? 'charge_phase_end' : 'enemy_ended_move', cloneValue(c.followup), {});
    assert.equal(paused, c.paused, `${label}: paused`);
    assert.equal(ctx.seeds.counter, c.counter_after, `${label}: RNG draws`);
    const local = selfless ? s.phase_state.charge : s.phase_state.movement;
    same(local.dice_log, c.dice_log, `${label}: dice log`);
    same(w.run.syncDiffs, c.sync_diffs, `${label}: window answer diffs`);
    same(unitsView(s), c.units, `${label}: units after`);
    if (selfless) {
      const pend = cloneValue(local.heroic_intervention_pending_charge ?? {});
      delete pend.declared_at;
      same({ unit_id: local.heroic_intervention_unit_id, player: local.heroic_intervention_player, pending: pend, selfless_pending: local._cus11e_selfless_pending }, c.hi, `${label}: pending charge`);
      // the room waits on the seat of an open decision: a human's charge move has to be one, in whoever's turn it is
      const asked = (tx.events as unknown as Obj[]).filter((e) => e.type === 'decision_required' && e.kind === 'heroic_intervention');
      assert.deepEqual(asked.map((e) => e.player), c.paused ? [2] : [], `${label}: the move is asked of its player`);
    }
    tally[c.kind] += 1;
    if (c.kind === 'no_escape' && c.sync_diffs.length > 0) tally.moved += 1;
    if (c.kind === 'rapid' && c.dice_log.length > 0) tally.shots += 1;
    if (c.paused) tally.paused += 1;
  }
  console.log(`custodes phase follow-ups: ${JSON.stringify(tally)}`);
  assert.ok(tally.moved > 0 && tally.shots > 0 && tally.paused > 0, 'every executor reached its effect');
});
