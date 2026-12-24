// GODOT DEFECT Y6-18: FightPhase._validate_select_fighter does not check awaiting_counter_offensive, so a fighter
// can be selected (and fight) while the COUNTER-OFFENSIVE offer is open; the offer then stays open with a stale unit
// list (Y1 net human-game g70 seq 370-375: Stormboyz fought under an open offer that still listed them, AI4).
// Fixed profile: SELECT_FIGHTER is refused until the offer is used or declined. State: AI2's sweep, the offer open
// for Player 2 (test/fixtures/y6-co-dead-bodyguard.json.gz).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dispatch } from '../src/core/index.ts';
import type { Action, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON

function load(fixed: boolean): { st: State; ctx: ReturnType<typeof engineContextFor> } {
  const d = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y6-co-dead-bodyguard.json.gz', import.meta.url))).toString('utf8')) as O;
  const st = structuredClone(d.before.state) as O;
  st.meta.rules_profile = { fixed: fixed ? ['Y6-18'] : [] };
  return { st: st as State, ctx: engineContextFor({ initialState: st as State }) };
}

const SELECT = { type: 'SELECT_FIGHTER', unit_id: 'U_SHIELD_CAPTAIN_B', player: 2 } as Action;

test('Y6-18: SELECT_FIGHTER while the COUNTER-OFFENSIVE offer is open: accepted (Godot-faithful), refused (fixed)', () => {
  const f = load(false);
  assert.equal((f.st.phase_state as O).fight.awaiting_counter_offensive, true);
  const vf = f.ctx.registry.get(Number(f.st.meta.phase))!.validate(f.ctx, structuredClone(f.st), SELECT);
  assert.ok(vf.valid, JSON.stringify(vf));

  const x = load(true);
  const vx = x.ctx.registry.get(Number(x.st.meta.phase))!.validate(x.ctx, structuredClone(x.st), SELECT);
  assert.ok(!vx.valid && /Waiting for Player 2's COUNTER-OFFENSIVE decision/.test((vx.errors ?? []).join(' ')), JSON.stringify(vx));
});

test('Y6-18 fixed: once the offer is declined, the selection is accepted', () => {
  const x = load(true);
  const rd = dispatch(x.ctx, x.st, { type: 'DECLINE_COUNTER_OFFENSIVE', player: 2 } as Action);
  assert.ok(rd.success, JSON.stringify(rd.errors ?? rd.error));
  const st = x.st as O; // dispatch writes the state in place
  assert.equal(st.phase_state.fight.awaiting_counter_offensive, false);
  const ctx = engineContextFor({ initialState: st as State });
  const units = Object.entries(st.units as O).filter(([, u]) => (u as O).owner === 2).map(([id]) => id);
  const ok = units.filter((uid) => ctx.registry.get(Number(st.meta.phase))!.validate(ctx, structuredClone(st) as State, { type: 'SELECT_FIGHTER', unit_id: uid, player: 2 } as Action).valid);
  assert.ok(ok.includes('U_SHIELD_CAPTAIN_B'), JSON.stringify(ok));
});
