// The unit_selected_to_fight ka'tah window (RENDAX, CustodesKatah.window_offers
// -> src/codex/custodes/katah.ts windowOffers) at EVERY recorded SELECT_FIGHTER
// of the Custodes replay bundles, both directions: where Godot opened the
// window (a recorded AI decision) the port offers the same ka'tah, and where
// Godot opened none the port offers nothing. (custodes-window-oracle only
// visits the windows Godot opened.) From Godot's state before the action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { fromBundle } from '../src/replay/source.ts';
import * as K from '../src/codex/custodes/katah.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const DIR = new URL('./fixtures/replay/', import.meta.url);
const files = readdirSync(DIR).filter((f) => /^g\d+_(cvc|cvo|ovc)_.*\.json\.gz$/.test(f));

for (const f of files) {
  test(`unit_selected_to_fight ka'tah offers at every SELECT_FIGHTER match Godot: ${f}`, () => {
    const b = readFixture(new URL(f, DIR)) as Obj;
    const ctx = engineContextFor(fromBundle(b as never) as never);
    const state: Obj = cloneValue(b.initial_snapshot);
    const W = b.ai_window_decisions as Obj[];
    let ai = 0;
    let ei = 0;
    const tally = { selections: 0, offered: 0 };
    for (;;) {
      if (ei < b.phase_events.length && Number(b.phase_events[ei].after_action_index) === ai - 1) {
        applyStateChanges(state, b.phase_events[ei].state_diffs ?? []);
        ei += 1;
        continue;
      }
      if (ai >= b.actions.length) break;
      const a = b.actions[ai];
      if (a.action.type === 'SELECT_FIGHTER') {
        const uid = String(a.action.unit_id ?? a.action.actor_unit_id);
        const owner = Number(state.units[uid].owner);
        const mine = K.windowOffers({ ctx, state }, owner, 'unit_selected_to_fight', { phase: 'fight', unit_id: uid }).map((o) => String(o.name));
        const rec = W.filter((w) => Number(w.next_action_index) === ai && w.ctx?.window_id === 'unit_selected_to_fight' && w.ctx?.unit_id === uid);
        const godot = rec.flatMap((w) => (w.offers as Obj[]).filter((o) => o.kind === 'katah').map((o) => String(o.name)));
        assert.deepEqual(mine, godot, `${f} action ${ai} SELECT_FIGHTER ${uid} (P${owner})`);
        tally.selections += 1;
        if (godot.length > 0) tally.offered += 1;
      }
      applyStateChanges(state, a.action?._replay_diffs ?? []);
      applyStateChanges(state, a.unrecorded_diffs ?? []);
      ai += 1;
    }
    console.log(`${f}: ${JSON.stringify(tally)}`);
  });
}
