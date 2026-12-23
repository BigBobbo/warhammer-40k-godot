// USE_UNLEASH_THE_LIONS through the Command phase port (CommandPhase.gd
// _handle_use_unleash_the_lions + StratagemManager.use_stratagem + the
// CustodesCodexOther split) against every recorded use in the Custodes replay
// bundles: from Godot's own state before the action, the port's process +
// apply must give Godot's state after it (both state hashes' views, plus the
// stratagem manager without the wall-clock timestamp). Per-action check: the
// Command segment replay itself stops earlier, entering the phase, at
// MissionManager.on_turn_start_11e (item 2.10, session Y1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { computeStateHash } from '../src/state/hash.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { freshSection } from '../src/phases/command/local.ts';
import { processCommand, validateCommand } from '../src/phases/command/phase.ts';
import { commandAvailableActions } from '../src/phases/command/actions.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { bundleUrl } from './support/bundle-path.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const BUNDLES = ['g11_cvc_take_and_hold_mirror_2_4011', 'g13_cvc_take_and_hold_vs_priority_assets_2_4013', 'g03_cvo_disruption_vs_purge_the_foe_2_4003'];

/** Godot's state before and after every USE_UNLEASH_THE_LIONS action of a bundle (diff replay). */
function uses(b: Obj): Array<{ index: number; action: Obj; before: Obj; after: Obj; counter: number }> {
  const out: Array<{ index: number; action: Obj; before: Obj; after: Obj; counter: number }> = [];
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
    if (ai >= actions.length) break;
    const a = actions[ai];
    const isUse = a.action?.type === 'USE_UNLEASH_THE_LIONS';
    const before = isUse ? cloneValue(state) : null;
    applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
    if (isUse) out.push({ index: ai, action: a.action, before: before!, after: cloneValue(state), counter: Number(a.rng_test_counter_before ?? 0) });
    ai += 1;
  }
  return out;
}

const noStamp = (sm: Obj): Obj => {
  const c = cloneValue(sm ?? {});
  for (const k of Object.keys(c.usage_history ?? {})) for (const r of c.usage_history[k]) delete r.timestamp;
  return c;
};

for (const id of BUNDLES) {
  test(`USE_UNLEASH_THE_LIONS reproduces Godot's recorded state: ${id}`, () => {
    const url = bundleUrl(id);
    assert.ok(url !== null);
    const b = readFixture(url);
    const all = uses(b);
    assert.ok(all.length > 0, 'the bundle uses UNLEASH THE LIONS');
    for (const u of all) {
      const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() }, seeds: new SeedSource({ testModeSeed: Number(b.seed?.rules_engine_test_mode_seed ?? 0), counter: u.counter }) });
      const s: Obj = cloneValue(u.before);
      const tx = new Tx(s);
      tx.apply('phase_enter', [freshSection(ctx)]);
      const action = { ...u.action };
      delete action._replay_diffs;
      const offered = commandAvailableActions(ctx, s).filter((a) => a.type === 'USE_UNLEASH_THE_LIONS').map((a) => a.unit_id);
      assert.ok(offered.includes(action.unit_id), `#${u.index}: offered (${offered})`);
      const v = validateCommand(ctx, s, action as never);
      assert.ok(v.valid, `#${u.index}: valid ${JSON.stringify(v)}`);
      const r = processCommand(ctx, s, action as never, tx);
      assert.ok(r.success, `#${u.index}: ${JSON.stringify(r)}`);
      applyStateChanges(s, (r.changes ?? []) as unknown[]);
      delete s.phase_state;
      const want = cloneValue(u.after);
      delete want.phase_state;
      assert.deepEqual(r.changes, u.action._replay_diffs, `#${u.index}: the action's recorded changes`);
      assert.equal(computeStateHash(s), computeStateHash(want), `#${u.index}: state hash`);
      assert.deepEqual(s.units, want.units, `#${u.index}: units`);
      assert.deepEqual(noStamp(s.stratagem_manager), noStamp(want.stratagem_manager), `#${u.index}: stratagem manager`);
    }
  });
}
