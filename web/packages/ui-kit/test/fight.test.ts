// The defender's melee saves prompt from the STATE (src/fight.ts): cf_g01's recorded melee attack (SELECT_FIGHTER ..
// ROLL_DICE, actions #320-#323) replayed with both seats human pauses on awaiting_melee_saves; a hot-seat / online
// seat has no result payload, so pendingRequests must offer the defender's WoundAllocation (ALLOCATE_SAVES), and
// once rolled it is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, dispatch } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { SeedSource } from '@w40k/engine/rng';
import { pendingRequests } from '../src/prompt.ts';
import { meleeSavesRequest } from '../src/fight.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state sections)
type Dict = { [key: string]: any };

test('melee saves: the defender gets WoundAllocation from the state while the fight waits on its saves', () => {
  const source = loadSource();
  const k = source.steps.findIndex((s, i) => s.action?.type === 'SELECT_FIGHTER' && source.steps[i + 1]?.action?.type === 'ASSIGN_ATTACKS');
  assert.ok(k > 0, 'a recorded melee attack');
  // the engine's own state at the hash point before SELECT_FIGHTER (its fight sequencer built: the segment replay)
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  assert.ok(caps.has(k - 1), 'the FIGHT segment reaches the attack');
  const g = cloneValue(caps.get(k - 1)!) as State;
  const ctx = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: source.rng?.testModeSeed, counter: source.steps[k - 1].rngCounterAfter ?? 0 }) });
  let paused = false;
  const declineWindows = (): void => {
    for (let j = 0; j < 6; j++) {
      const w = (g.phase_state as unknown as Dict)?.base?._window_pending;
      if (!w || Object.keys(w).length === 0) return;
      assert.equal(dispatch(ctx, g, { type: 'DECLINE_WINDOW_STRATAGEM', player: w.player }).success, true);
    }
  };
  // the recorded SELECT_FIGHTER, ASSIGN_ATTACKS, CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE, then (a human attacker: staged)
  // Continue to wounds / saves until the defender's saves are due
  for (let i = k; i < k + 4; i++) {
    const a = source.steps[i].action!;
    declineWindows();
    const r = dispatch(ctx, g, a);
    assert.equal(r.success, true, `${a.type}: ${String(r.error ?? '')}`);
  }
  for (let i = 0; i < 6 && !paused; i++) {
    declineWindows();
    paused = (g.phase_state as { fight?: { awaiting_melee_saves?: boolean } }).fight?.awaiting_melee_saves === true;
    if (paused) break;
    const stage = String((g.phase_state as unknown as Dict).fight?.staged_fight_state?.stage ?? '');
    const t = stage === 'hits_pending' ? 'CONTINUE_TO_WOUNDS' : stage === 'wounds_pending' ? 'CONTINUE_TO_SAVES' : '';
    if (t === '') break;
    assert.equal(dispatch(ctx, g, { type: t, player: Number((g.meta as unknown as Dict).active_player) }).success, true, t);
  }
  assert.ok(paused, 'the fight waits on the defender\'s melee saves');
  const req = meleeSavesRequest(ctx, g)!;
  assert.ok(req, 'a melee saves prompt');
  const target = String((g.phase_state as unknown as Dict).fight.pending_melee_save_data[0].target_unit_id);
  const defender = Number((g.units as unknown as Dict)[target].owner);
  assert.equal(req.player, defender);
  assert.deepEqual(req.options[0].action, { type: 'ALLOCATE_SAVES', player: defender, payload: {} });
  assert.ok(pendingRequests(ctx, g).some((x) => x.dialog === 'WoundAllocation' && x.player === defender), 'pendingRequests carries it');
  const d = dispatch(ctx, g, req.options[0].action as never);
  assert.equal(d.success, true, String(d.error ?? ''));
  assert.equal(meleeSavesRequest(ctx, g), null, 'rolled: no prompt');
});
