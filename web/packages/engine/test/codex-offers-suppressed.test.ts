// Godot's static `offers_suppressed` (ScenarioRunner switch) on SWAbilities11e
// (window_offers :1290, unit_has_fought_entries :1582) and CustodesAbilities
// (window_offers :869) is ctx.settings.offersSuppressed: with it set, the
// datasheet-ability cards are not offered at all (Godot returns []). Pinned on
// recorded windows (test/fixtures/replay-astartes) where the cards ARE offered without it (Space Wolves vs
// Custodes). Hammer Blow's unit_has_fought_entries: sw11e-abilities.test.ts test 20.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import * as SWC from '../src/codex/space_wolves/abilities-cards.ts';
import * as CUS from '../src/codex/custodes/abilities.ts';
import { statesAt } from './support/stratagem-goldens.ts';

type Dict = { [k: string]: any };
const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();

/** Every recorded AI window decision whose recorded offers include a `prefix` card, with Godot's state at it. */
function* decisionsOffering(prefix: string): Generator<{ name: string; src: ReturnType<typeof fromBundle>; d: Dict; st: Dict }> {
  for (const f of FILES) {
    const raw = JSON.parse(gunzipSync(readFileSync(new URL(f, DIR))).toString()) as Dict;
    const decisions = ((raw.ai_window_decisions ?? []) as Dict[]).filter((d) => JSON.stringify(d.offers ?? []).includes(prefix));
    if (decisions.length === 0) continue;
    const src = fromBundle(raw, f);
    const states = statesAt(raw, decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) })));
    for (const d of decisions) {
      const st = states.get(`${d.next_action_index}:${d.phase_events_before}`);
      if (st !== undefined) yield { name: f, src, d, st };
    }
  }
}

for (const [label, mod, prefix] of [['SWAbilities11e', SWC, 'sw11e_ab_'], ['CustodesAbilities', CUS, 'cus11e_ab_']] as const) {
  test(`offersSuppressed: ${label}.window_offers offers nothing (Godot offers_suppressed), on recorded windows where it offers cards`, () => {
    let pinned = 0;
    for (const { src, d, st } of decisionsOffering(prefix)) {
      const ctx = engineContextFor(src);
      // A phase_start window is asked right after set_phase: the recorded state before the step is still in the phase
      // being left, so it is asked here with meta.phase = the phase entered (the step's own phase) — the transition's
      // other writes are not needed for these cards' targets (High King of Fenris: a unit in strategic reserves).
      if (String(d.window_id) === 'phase_start') st.meta.phase = Number(src.steps.find((x) => x.kind === 'action' && x.actionIndex === Number(d.next_action_index))?.phase ?? st.meta.phase);
      const env = { ctx, state: st };
      const on = mod.windowOffers(env, Number(d.player), String(d.window_id), structuredClone((d.ctx ?? {}) as Dict));
      if (on.length === 0) continue; // a phase-start window needs the transition hooks first (the window oracles cover it)
      ctx.settings.offersSuppressed = true;
      assert.deepEqual(mod.windowOffers(env, Number(d.player), String(d.window_id), structuredClone((d.ctx ?? {}) as Dict)), [], `${d.window_id}: suppressed`);
      if (++pinned >= 5) break;
    }
    assert.ok(pinned > 0, `${label}: a recorded window with cards`);
  });
}
