// Oracle: the Space Wolves / Combat Doctrines picks of AIDecisionMaker._decide_command
// (AIDecisionMaker.gd:6582-6596: SWArmyRules11e.ai_command_action, else
// SWDetachments11e.ai_command_action) against every recorded AI doctrine
// decision of the recorded Space Marines / Space Wolves games
// (test/fixtures/replay-astartes, session R1). Each recorded
// SELECT_COMBAT_DOCTRINE / SKIP_COMBAT_DOCTRINE / USE_HOWLING_ONSLAUGHT action
// is that pick as Godot returned it (type, doctrine_key, _ai_description).
// From Godot's state right before the action, the engine's Command actions
// (the command_actions hooks) and codex swAiCommandAction must give the same
// action.
//
// The Howling Onslaught pick (SWDetachments11e) never occurs in these games (no
// Saga of the Great Wolf army): it is checked by the GUT port
// (sw11e-detachments-enhancements.test.ts D) and the hook goldens.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges } from '../src/core/diff.ts';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { CODEX_MODULES, CodexHooks, hasSwCommandAction, registerCodexModules, registerSpaceMarines, swAiCommandAction } from '../src/codex/index.ts';

// The Space Wolves armies of these games field Space Marines detachments (Assault Brethren: an extra
// Assault selection, SMDetachmentsB.doctrine_extra_selections): every codex module, Space Marines included
// (registered in CODEX_MODULES once session Z5's branch is in).
const MODULES = CODEX_MODULES.includes(registerSpaceMarines) ? CODEX_MODULES : [...CODEX_MODULES, registerSpaceMarines];

type Dict = { [key: string]: any };

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();
const PICKS = new Set(['SELECT_COMBAT_DOCTRINE', 'SKIP_COMBAT_DOCTRINE', 'USE_HOWLING_ONSLAUGHT']);

/** The state right before each wanted action index (the exporter's diff replay: phase events, then the action). */
function statesBefore(b: Dict, wanted: Set<number>): Map<number, Dict> {
  const out = new Map<number, Dict>();
  const state: Dict = structuredClone(b.initial_snapshot);
  const actions: Dict[] = b.actions;
  const events: Dict[] = b.phase_events;
  let ei = 0;
  for (let ai = 0; ai < actions.length; ai++) {
    while (ei < events.length && Number(events[ei].after_action_index) === ai - 1) {
      applyStateChanges(state, (events[ei].state_diffs ?? []) as unknown[]);
      ei += 1;
    }
    if (wanted.has(ai)) out.set(ai, structuredClone(state));
    applyStateChanges(state, (actions[ai].action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (actions[ai].unrecorded_diffs ?? []) as unknown[]);
  }
  return out;
}

let total = 0;
for (const f of files) {
  test(`SW AI Command picks match Godot: ${f}`, (t) => {
    const raw = JSON.parse(gunzipSync(readFileSync(new URL(f, DIR))).toString());
    const ctx = engineContextFor(fromBundle(raw, f), { codex: registerCodexModules(new CodexHooks(), MODULES) });
    const idx = (raw.actions as Dict[]).map((a, i) => [a, i] as const).filter(([a]) => PICKS.has(String(a.action?.type ?? ''))).map(([, i]) => i);
    const states = statesBefore(raw, new Set(idx));
    for (const i of idx) {
      const rec: Dict = raw.actions[i].action;
      const state = states.get(i)!;
      const player = Number(rec.player);
      const env = { ctx, state };
      const available = ctx.codex.concat('command_actions', env, player) as Dict[];
      assert.ok(hasSwCommandAction(available), `${f} action ${i}: the engine offers the Space Wolves Command actions`);
      const pick = swAiCommandAction(env, player, available);
      const want = { type: rec.type, doctrine_key: rec.doctrine_key, _ai_description: rec._ai_description };
      assert.deepEqual({ type: pick.type, doctrine_key: pick.doctrine_key, _ai_description: pick._ai_description }, want, `${f} action ${i} (R${state.meta.battle_round} P${player})`);
    }
    total += idx.length;
    t.diagnostic(`${idx.length} AI Command picks compared`);
  });
}

test('SW AI Command picks: coverage', () => {
  assert.ok(total >= 49, `${total} recorded picks compared`);
});
