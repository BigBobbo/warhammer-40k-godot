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
import { canUseStratagem, getAllWindowOffers, onPhaseEnd, registry, useStratagem } from '../src/stratagems/index.ts';
import { Tx } from '../src/core/tx.ts';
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
let expiries = 0;

for (const url of FILES) {
  const name = url.pathname.split('/').pop()!;
  test(`recorded Ork stratagem uses: ${name}`, () => {
    const b = readFixture(url);
    const decisions = ((b.ai_window_decisions ?? []) as Obj[]).filter((d) => d.decision?.use === true);
    const ats = decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) }));
    // The state right after Godot entered the next CHARGE phase (expiry of end_of_phase effects at END_SHOOTING).
    const events = (b.phase_events ?? []) as Obj[];
    const chargeAt = (d: Obj): { actions: number; events: number } | null => {
      for (let e = Number(d.phase_events_before); e < events.length; e++) if (Number(events[e].phase) === 9) return { actions: Number(events[e].after_action_index) + 1, events: e + 1 };
      return null;
    };
    const states = statesAt(b, [...ats, ...decisions.map(chargeAt).filter((x): x is { actions: number; events: number } => x !== null)]);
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
      // Expiry at END_SHOOTING (StratagemManager.on_phase_end -> _clear_stratagem_flags -> the dispatcher's clear):
      // use it through the framework, end the phase, and compare the target's effect flag with Godot's
      // state at the next CHARGE entry (Y5 follow-up: ork11e_dakkastorm must not survive the Shooting phase).
      if (Number(d.phase) === 8) {
        const after = structuredClone(states.get(`${d.next_action_index}:${d.phase_events_before}`)!);
        const tx = new Tx(after);
        const u = useStratagem(ctx, after, tx, Number(d.player), sid, d.decision.target_unit_id, context) as unknown as Obj;
        assert.ok(u.success, `${label}: use (${u.error})`);
        const flagKeys = eff.diffs.map((x) => String((x as Obj).path).split('.').pop()!).filter((k) => k.startsWith('ork11e_'));
        const tgt = eff.diffs.map((x) => String((x as Obj).path).split('.')[1]);
        for (const [i, uid] of tgt.entries()) assert.ok(Object.hasOwn(after.units[uid].flags ?? {}, flagKeys[i] ?? ''), `${label}: ${flagKeys[i]} set on ${uid}`);
        onPhaseEnd(ctx, after, new Tx(after), 8);
        const at = chargeAt(d);
        const godot = at ? states.get(`${at.actions}:${at.events}`) : undefined;
        for (const [i, uid] of tgt.entries()) {
          const k = flagKeys[i];
          if (!k) continue;
          assert.ok(!Object.hasOwn(after.units[uid].flags ?? {}, k), `${label}: ${k} cleared on ${uid} at END_SHOOTING`);
          if (godot) assert.ok(!Object.hasOwn(godot.units[uid]?.flags ?? {}, k), `${label}: Godot also has no ${k} on ${uid} at the CHARGE entry`);
        }
        assert.ok(!(after.stratagem_manager?.active_effects ?? []).some((e: Obj) => String(e.stratagem_id) === sid), `${label}: active effect expired`);
        expiries++;
      }
      uses++;
    }
  });
}

test('recorded Ork stratagem uses: some were replayed', () => {
  assert.ok(uses >= 5, `${uses} recorded Ork stratagem uses replayed`);
  assert.ok(expiries >= 5, `${expiries} END_SHOOTING expiries checked`);
  console.log(`recorded Ork stratagem uses replayed: ${uses}, END_SHOOTING expiries checked against Godot: ${expiries}`);
});
