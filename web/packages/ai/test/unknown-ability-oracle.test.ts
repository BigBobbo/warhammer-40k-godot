// decide_window_stratagem's datasheet-ability scoring for an ability offer no codex ability module
// handles: Godot scores it with OrkAbilities11e.ai_score (AIDecisionMaker.gd:27031: CustodesAbilities
// when it handles the id, else OrkAbilities11e; the SW / SM modules override only their own ids),
// which is 0.0 for an unknown id, so the window is declined. Golden:
// 40k/tools/parity/export_ai_unknown_ability_goldens.gd -> fixtures/godot-ai-unknown-ability.json.gz
// (cus11e_c5_reactive, 4 unknown ids x 3 windows x 3 Ork targets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { cloneValue, type State } from '@w40k/engine/core';
import { parseGodotJson } from '@w40k/engine/state';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { orks } from '@w40k/engine/codex';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { configLayers } from '../src/data.ts';
import { decideWindowStratagem } from '../src/reactive/window.ts';
import { defaultWindowCodexAi } from '../src/reactive/codex-ai.ts';
import { cfContext, diffDecision, type Obj } from './support/cf-oracle.ts';
import { loadAiData } from './support/setup-oracle.ts';

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL('./fixtures/godot-ai-unknown-ability.json.gz', import.meta.url)))))) as Obj;

test('an ability offer no codex module handles is scored as Godot does (OrkAbilities11e.ai_score: 0.0, declined)', () => {
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const state = cloneValue(golden.state) as State;
  const engine = engineContextFor({ initialState: state }, { data: { loadout: nodeLoadoutContext() } as never });
  const fails: string[] = [];
  for (const cs of golden.cases as Obj[]) {
    const c = cfContext(mem, data, engine, state);
    const score = orks.orkAbilitiesActivated.aiScore({ ctx: engine, state }, cs.player, cs.sid, cs.target, cs.window_id, cloneValue(cs.ctx));
    if (score !== cs.ork_ai_score) fails.push(`${cs.sid}: OrkAbilities11e.ai_score ts ${score} vs godot ${cs.ork_ai_score}`);
    let mine: Obj;
    try {
      mine = decideWindowStratagem(c, cs.player, cs.window_id, cloneValue(cs.offers), cloneValue(cs.ctx), defaultWindowCodexAi());
    } catch (e) {
      fails.push(`${cs.sid} in ${cs.window_id} -> ${cs.target}: threw ${(e as Error).message}`);
      continue;
    }
    const d = diffDecision(mine, cs.decision);
    if (d !== '') fails.push(`${cs.sid} in ${cs.window_id} -> ${cs.target}: ${d}`);
  }
  assert.deepEqual(fails, []);
  assert.equal((golden.cases as Obj[]).length, 36);
});
