// GODOT DEFECT Y6-7: a fight forced by an Engaging Consolidation (12.08) hides its own activation. _forced_fights_pending_11e
// is sequencer.has_eligible, false once the forced fighter is SELECTED, so while its activation runs the Consolidate-step
// branch of get_available_actions lists only the consolidating player's CONSOLIDATE / END_CONSOLIDATION (and validates
// them). Fixed: a running activation is a pending forced fight — its attacks are offered, the consolidation waits.
// State: AI2's human game cf_g01 --human 2 --active --viewport phone, faithful, seq 505 (P1 consolidating; Custodian Guard
// D consolidated into Wazdakka Gutsmek; P2 SELECT_FIGHTER Wazdakka accepted, attack_assignment opened for P2 — the room
// then refused P1's CONSOLIDATE while the board offered P2 nothing: the stall).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dispatch } from '../src/core/index.ts';
import type { Action, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { SeedSource } from '../src/rng/seeds.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON
const WAZ = 'U_WAZDAKKA_GUTSMEK_A';
const CGD = 'U_CUSTODIAN_GUARD_D';

function setup(fixed: boolean): { st: State; ctx: ReturnType<typeof engineContextFor>; offers: () => string[]; valid: (a: O) => boolean } {
  const d = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/ai2-fight-stall-seq505.json.gz', import.meta.url))).toString('utf8')) as O;
  const st = structuredClone(d.state) as O;
  st.meta.rules_profile = { fixed: fixed ? ['Y6-7'] : [] };
  const ctx = engineContextFor({ initialState: st as State }, { seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) } as never);
  const h = ctx.registry.get(Number(st.meta.phase))! as unknown as { availableActions(c: unknown, s: unknown): O[]; validate(c: unknown, s: unknown, a: unknown): { valid: boolean } };
  return {
    st: st as State,
    ctx,
    offers: () => h.availableActions(ctx, st).map((a) => `${a.type}${a.unit_id ? ` ${a.unit_id}` : a.player ? ` P${a.player}` : ''}`),
    valid: (a) => h.validate(ctx, st, a).valid,
  };
}

const FIGHT: O[] = [
  { type: 'ASSIGN_ATTACKS', unit_id: WAZ, target_id: CGD, weapon_id: 'fixits_wrench_melee', player: 2 },
  { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 2 },
  { type: 'ROLL_DICE', player: 2 },
];

test('Y6-7 faithful: while the forced fight runs only P1\'s consolidation is listed (Godot\'s list); the fight still validates', () => {
  const s = setup(false);
  assert.equal((s.st as O).phase_state.fight.active_fighter_id, WAZ);
  assert.deepEqual(s.offers(), [`CONSOLIDATE U_CUSTODIAN_GUARD_E`, `CONSOLIDATE U_PROSECUTORS_A`, 'END_CONSOLIDATION P1']);
  assert.equal(s.valid({ type: 'END_CONSOLIDATION', player: 1 }), true, 'Godot: the consolidating player may end the step mid-activation');
  for (const a of FIGHT) {
    const r = dispatch(s.ctx, s.st, a as Action);
    assert.equal(r.success, true, `${a.type}: ${r.error ?? ''}`);
  }
  assert.equal((s.st as O).phase_state.fight.active_fighter_id, '', 'the activation ended');
  assert.deepEqual(s.offers(), [`CONSOLIDATE U_CUSTODIAN_GUARD_E`, `CONSOLIDATE U_PROSECUTORS_A`, 'END_CONSOLIDATION P1'], 'P1 consolidates on');
});

test('Y6-7 fixed: the running forced fight is offered and P1\'s consolidation waits for it, then goes on', () => {
  const s = setup(true);
  assert.deepEqual(s.offers(), [`ASSIGN_ATTACKS_UI ${WAZ}`, `CANCEL_FIGHTER_SELECTION ${WAZ}`]);
  assert.equal(s.valid({ type: 'END_CONSOLIDATION', player: 1 }), false, 'END_CONSOLIDATION refused mid forced fight (12.08)');
  assert.equal(s.valid({ type: 'CONSOLIDATE', unit_id: 'U_CUSTODIAN_GUARD_E', player: 1, movements: {} }), false);
  assert.equal(s.valid({ type: 'END_FIGHT', player: 1 }), false);
  for (const a of FIGHT) {
    const r = dispatch(s.ctx, s.st, a as Action);
    assert.equal(r.success, true, `${a.type}: ${r.error ?? ''}`);
  }
  assert.equal((s.st as O).phase_state.fight.active_fighter_id, '');
  assert.deepEqual(s.offers(), [`CONSOLIDATE U_CUSTODIAN_GUARD_E`, `CONSOLIDATE U_PROSECUTORS_A`, 'END_CONSOLIDATION P1'], 'after the fight P1 consolidates on');
});
