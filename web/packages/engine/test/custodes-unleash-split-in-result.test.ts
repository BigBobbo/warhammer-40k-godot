// Z4-2 fixed mode (unleash-split-in-result): UNLEASH THE LIONS (Custodes RULES.md:119, "Your unit is split into separate
// units, each containing one model. These new units each have a starting strength of 1."). GODOT DEFECT Z4-2 (copied):
// CommandPhase._handle_use_unleash_the_lions lets use_stratagem's codex apply split the unit IN PLACE, then runs the
// legacy 10e split over the leftover, and only that pass is the action's result (meta.starting_strength = 1 and
// meta.name "<name> (Lion 1)", recorded game g11 action 212): a replay / peer applying the recorded result never sees
// the split. Fixed: the codex split (and the CP) is the result, no legacy pass, each one-model unit has starting
// strength 1 and keeps its name.
//
// From Godot's own state before every recorded use (the bundles of custodes-unleash-command.test.ts, which replays the
// faithful result byte-for-byte): the in-place state after the action vs the state a peer gets by applying only the
// action's result to its copy of the state before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { freshSection } from '../src/phases/command/local.ts';
import { processCommand } from '../src/phases/command/phase.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { bundleUrl } from './support/bundle-path.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

/** The state before the first recorded USE_UNLEASH_THE_LIONS of g11 (diff replay of the bundle). */
function firstUse(): { action: Obj; before: Obj; counter: number; seed: number } {
  const url = bundleUrl('g11_cvc_take_and_hold_mirror_2_4011');
  assert.ok(url !== null);
  const b = readFixture(url);
  const state: Obj = cloneValue(b.initial_snapshot);
  const actions: Obj[] = b.actions;
  const events: Obj[] = b.phase_events;
  let ai = 0;
  let ei = 0;
  for (;;) {
    if (ei < events.length && Number(events[ei].after_action_index) === ai - 1) {
      applyStateChanges(state, (events[ei].state_diffs ?? []) as unknown[]);
      ei += 1;
      continue;
    }
    assert.ok(ai < actions.length, 'g11 uses UNLEASH THE LIONS');
    const a = actions[ai];
    if (a.action?.type === 'USE_UNLEASH_THE_LIONS') {
      const action = { ...a.action };
      delete action._replay_diffs;
      return { action, before: cloneValue(state), counter: Number(a.rng_test_counter_before ?? 0), seed: Number(b.seed?.rules_engine_test_mode_seed ?? 0) };
    }
    applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
    ai += 1;
  }
}

/** The in-place state after the action and the peer's state (before + the action's result only). */
function play(defects: ReadonlySet<GodotDefectId>): { live: Obj; peer: Obj; unitId: string; before: Obj } {
  const u = firstUse();
  const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() }, seeds: new SeedSource({ testModeSeed: u.seed, counter: u.counter }), settings: { godotDefects: defects } });
  const live: Obj = cloneValue(u.before);
  const tx = new Tx(live);
  tx.apply('phase_enter', [freshSection(ctx)]);
  const r = processCommand(ctx, live, u.action as never, tx);
  assert.ok(r.success, JSON.stringify(r));
  applyStateChanges(live, (r.changes ?? []) as unknown[]);
  const peer: Obj = cloneValue(u.before);
  applyStateChanges(peer, (r.changes ?? []) as unknown[]);
  return { live, peer, unitId: String(u.action.unit_id), before: u.before };
}

const lionsOf = (s: Obj, unitId: string): string[] => Object.keys(s.units).filter((id) => id === unitId || s.units[id].flags?.cus11e_unleashed_from === unitId).sort();
const alive = (u: Obj): number => (u.models as Obj[]).filter((m) => m.alive !== false).length;

test('Z4-2 faithful: the recorded result is only the legacy pass (a peer applying it does not split; "(Lion 1)")', () => {
  const { live, peer, unitId, before } = play(GODOT_FAITHFUL);
  const n = alive(before.units[unitId]);
  assert.ok(n >= 2);
  assert.equal(lionsOf(live, unitId).length, n, 'split in place');
  assert.deepEqual(lionsOf(peer, unitId), [unitId], "the peer's copy is not split");
  assert.match(String(live.units[unitId].meta.name), /\(Lion 1\)$/);
});

test('Z4-2 fixed: the split is the action\'s result: a peer applying it gets every one-model unit; starting strength 1; names kept', () => {
  const { live, peer, unitId, before } = play(godotDefectsWithout('Z4-2'));
  const n = alive(before.units[unitId]);
  const lions = lionsOf(live, unitId);
  assert.equal(lions.length, n, `split into ${n} units (${lions})`);
  assert.deepEqual(lionsOf(peer, unitId), lions, "the peer's copy has the same units");
  for (const id of lions) {
    assert.equal(alive(live.units[id]), 1, `${id}: one model`);
    assert.equal(Number(live.units[id].meta.starting_strength), 1, `${id}: starting strength 1 (RULES.md:119)`);
    assert.deepEqual(peer.units[id], live.units[id], `${id}: the peer's unit is the live one`);
  }
  assert.equal(live.units[unitId].meta.name, before.units[unitId].meta.name, 'the original keeps its name (no "(Lion 1)")');
  assert.ok(!Object.keys(live.units).some((id) => id.includes('_lion_')), 'no legacy 10e "_lion_<n>" unit');
  assert.deepEqual(peer.players, live.players, 'the CP spend is in the result too');
});
