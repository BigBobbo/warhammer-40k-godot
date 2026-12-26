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
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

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

// SIM-1 fixed (defect fix plan §E): the split units share the unit's meta.points (an integer share each, the
// remainder on the source), so the side's points total is the unit's, not (n - 1) x more. The same recorded uses,
// with the fix on: everything but the points is Godot's; the points sum to the source's.
for (const id of BUNDLES) {
  test(`USE_UNLEASH_THE_LIONS with SIM-1 fixed: the split units share the unit's points (${id})`, () => {
    const b = readFixture(bundleUrl(id)!);
    for (const u of uses(b)) {
      const ctx = withGodotDefectsFixed(makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() }, seeds: new SeedSource({ testModeSeed: Number(b.seed?.rules_engine_test_mode_seed ?? 0), counter: u.counter }) }), 'SIM-1');
      const s: Obj = cloneValue(u.before);
      const tx = new Tx(s);
      tx.apply('phase_enter', [freshSection(ctx)]);
      const action = { ...u.action };
      delete action._replay_diffs;
      const r = processCommand(ctx, s, action as never, tx);
      assert.ok(r.success, `#${u.index}: ${JSON.stringify(r)}`);
      applyStateChanges(s, (r.changes ?? []) as unknown[]);
      const src = String(action.unit_id);
      const total = Number(u.before.units[src].meta.points);
      assert.ok(total > 0, `#${u.index}: the source has points`);
      const parts = Object.keys(s.units).filter((k) => k === src || s.units[k].flags?.cus11e_unleashed_from === src);
      const want: Obj = u.after.units;
      assert.deepEqual(parts.sort(), Object.keys(want).filter((k) => k === src || want[k].flags?.cus11e_unleashed_from === src).sort(), `#${u.index}: the same split units as Godot`);
      assert.ok(parts.length >= 2, `#${u.index}: split into ${parts.length}`);
      const pts = parts.map((k) => Number(s.units[k].meta.points));
      assert.equal(pts.reduce((a, x) => a + x, 0), total, `#${u.index}: the parts' points sum to the unit's ${total} (${pts.join(', ')})`);
      const share = Math.floor(total / parts.length);
      for (const k of parts) if (k !== src) assert.equal(Number(s.units[k].meta.points), share, `#${u.index}: ${k} gets the share ${share}`);
      assert.equal(Number(s.units[src].meta.points), total - share * (parts.length - 1), `#${u.index}: the remainder stays on ${src}`);
      // everything else is Godot's split, unchanged
      const strip = (us: Obj): Obj => { const c = cloneValue(us); for (const k of parts) if (c[k]?.meta) delete c[k].meta.points; return c; };
      assert.deepEqual(strip(s.units), strip(want), `#${u.index}: units other than meta.points as Godot's`);
    }
  });
}
