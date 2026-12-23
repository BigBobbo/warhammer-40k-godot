// Custodes stratagem expiry at the end of a phase (StratagemManager.on_phase_end
// -> _clear_expired_effects -> _clear_stratagem_flags -> CustodesCodexOther.clear,
// ported as stratagems/effects.ts onPhaseEnd + the codex hook `clear`) against
// every phase change recorded in the Custodes replay bundles: from Godot's
// state just before the change, every diff the port's onPhaseEnd produces is
// one Godot recorded for that change, and every Custodes stratagem flag Godot
// removed there (FURY OF THE EMPEROR at the CHARGE -> FIGHT change, ...) is
// removed by the port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { onPhaseEnd } from '../src/stratagems/effects.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { bundleUrl } from './support/bundle-path.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const BUNDLES = [
  'g03_cvo_disruption_vs_purge_the_foe_2_4003',
  'g11_cvc_take_and_hold_mirror_2_4011',
  'g13_cvc_take_and_hold_vs_priority_assets_2_4013',
];

/** The flags the Custodes stratagem groups set (src/codex/custodes/stratagems/*.ts FLAG_* constants). */
const CUS_STRAT_FLAGS = (() => {
  const out = new Set<string>();
  for (const f of ['fight', 'shooting', 'movement', 'other']) {
    const src = readFileSync(new URL(`../src/codex/custodes/stratagems/${f}.ts`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/const FLAG_[A-Z0-9_]+ = '([a-z0-9_]+)'/g)) out.add(m[1]);
  }
  return out;
})();

const key = (c: Obj): string => JSON.stringify([c.op, c.path, c.value ?? null]);
const isCusFlagRemoval = (c: Obj): boolean => {
  const m = /^units\.[^.]+\.flags\.([a-z0-9_]+)$/.exec(String(c.path ?? ''));
  return c.op === 'remove' && m !== null && CUS_STRAT_FLAGS.has(m[1]);
};

for (const id of BUNDLES) {
  test(`Custodes stratagem effects expire at phase end as Godot recorded: ${id}`, () => {
    const b = readFixture(bundleUrl(`${id}.json.gz`)!) as Obj;
    const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() } });
    const state: Obj = cloneValue(b.initial_snapshot);
    const actions: Obj[] = b.actions;
    const events: Obj[] = b.phase_events;
    let ai = 0;
    let ei = 0;
    let changes = 0;
    let cusRemovals = 0;
    for (;;) {
      if (ei < events.length && Number(events[ei].after_action_index) === ai - 1) {
        const ev = events[ei];
        const recorded = (ev.state_diffs ?? []) as Obj[];
        const from = Number(state.meta?.phase);
        if (from !== Number(ev.phase)) {
          const s = cloneValue(state);
          const tx = new Tx(s);
          const mine = onPhaseEnd(ctx, s, tx, from) as Obj[];
          const godot = new Set(recorded.map(key));
          for (const c of mine) assert.ok(godot.has(key(c)), `${id} event ${ei} (phase ${from} -> ${ev.phase}): ${key(c)} not recorded by Godot`);
          const ours = new Set(mine.map(key));
          for (const c of recorded.filter(isCusFlagRemoval)) {
            assert.ok(ours.has(key(c)), `${id} event ${ei} (phase ${from} -> ${ev.phase}): Godot's ${key(c)} missing`);
            cusRemovals += 1;
          }
          changes += 1;
        }
        applyStateChanges(state, recorded as unknown[]);
        ei += 1;
        continue;
      }
      if (ai >= actions.length) break;
      const a = actions[ai];
      applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
      applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
      ai += 1;
    }
    console.log(`${id}: ${changes} phase changes, ${cusRemovals} Custodes stratagem flag removals`);
    assert.ok(changes > 0);
    if (id.startsWith('g13')) assert.ok(cusRemovals >= 2, 'both FURY OF THE EMPEROR expiries');
  });
}
