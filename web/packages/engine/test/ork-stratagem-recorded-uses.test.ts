// Checklist 3.2: every Ork codex stratagem the recorded AI-vs-AI games used
// (bundle ai_window_decisions with use: true), replayed through the TS
// stratagem framework from Godot's own state at the decision: the window
// re-offers the recorded target, the use is valid, and its effect diffs and the
// CP payment are exactly the writes Godot recorded in the action that carried
// the decision (`_replay_diffs`). Interim oracle while the game phases (2.11-
// 2.15) are unported; the full check is the per-phase segment replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { canUseStratagem, getAllWindowOffers, registry } from '../src/stratagems/index.ts';
import { applyStratagemEffects } from '../src/stratagems/apply.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { ORK_CODEX_DISPATCHER } from '../src/codex/orks/stratagems/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA, makeCtx, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const DIRS = ['replay/', 'replay-extra/'].map((d) => new URL(`./fixtures/${d}`, import.meta.url));
const FILES: URL[] = [];
for (const d of DIRS) if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.json.gz') && !f.startsWith('cf_')) FILES.push(new URL(f, d));
const loadout = loadoutCtx();
let uses = 0;

for (const url of FILES) {
  const name = url.pathname.split('/').pop()!;
  test(`recorded Ork stratagem uses: ${name}`, () => {
    const b = readFixture(url);
    const decisions = ((b.ai_window_decisions ?? []) as Obj[]).filter((d) => d.decision?.use === true);
    const ats = decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) }));
    const states = statesAt(b, ats);
    for (const d of decisions) {
      const state = structuredClone(states.get(`${d.next_action_index}:${d.phase_events_before}`)!);
      const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout }, seeds: new SeedSource({ testModeSeed: Number(b.seed?.rules_engine_test_mode_seed ?? 0), counter: Number(d.rng_test_counter ?? 0) }) });
      const reg = registry(ctx, state).stratagems;
      const sid = String(d.decision.stratagem_id);
      if (!Object.hasOwn(reg, sid) || !ORK_CODEX_DISPATCHER.handles(reg[sid])) continue;
      const label = `${name} decision #${d.seq} ${sid} -> ${d.decision.target_unit_id}`;
      // The window re-offers the recorded target.
      const offers = getAllWindowOffers(ctx, state, Number(d.player), String(d.window_id), structuredClone(d.ctx)) as Obj[];
      const offer = offers.find((o) => o.stratagem_id === sid);
      assert.ok(offer && offer.targets.some((t: Obj) => t.unit_id === d.decision.target_unit_id), `${label}: re-offered`);
      const context = { ...structuredClone(d.ctx), ...(d.decision.context ?? {}) };
      const v = canUseStratagem(ctx, state, Number(d.player), sid, d.decision.target_unit_id, context);
      assert.ok(v.can_use, `${label}: can_use (${v.reason})`);
      // Effect diffs + CP payment are in the recorded action's diffs.
      const recorded = (b.actions[Number(d.next_action_index)].action._replay_diffs ?? []) as Obj[];
      const has = (x: Obj): boolean => recorded.some((r) => JSON.stringify(r) === JSON.stringify(x));
      const eff = applyStratagemEffects(ctx, state, sid, d.decision.target_unit_id, reg[sid], context);
      assert.ok(eff.diffs.length > 0, `${label}: effect diffs`);
      for (const x of eff.diffs) assert.ok(has(x as Obj), `${label}: effect diff ${JSON.stringify(x)} recorded by Godot`);
      const p = String(d.player);
      const cpAfter = Number(state.players[p].cp) - Number(reg[sid].cp_cost ?? 1);
      assert.ok(has({ op: 'set', path: `players.${p}.cp`, value: cpAfter }), `${label}: CP ${state.players[p].cp} -> ${cpAfter} recorded by Godot`);
      uses++;
    }
  });
}

test('recorded Ork stratagem uses: some were replayed', () => {
  assert.ok(uses >= 5, `${uses} recorded Ork stratagem uses replayed`);
  console.log(`recorded Ork stratagem uses replayed: ${uses}`);
});
