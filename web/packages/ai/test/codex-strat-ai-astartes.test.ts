// The AI's codex stratagem scorers (AIDecisionMaker._codex_for_strat -> ai_kind / ai_score)
// for Space Marines and Space Wolves rows: CODEX_STRAT_AI delegates custom:sm11e /
// custom:sw11e to the engine's SMCodex11e / SWCodex11e dispatchers, so no registered row
// stops a play-out with NotPortedError. The scores themselves are checked against Godot
// by the engine's sm11e-ai-score-goldens / sw11e-stratagem-goldens tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave, sanitizeForJson } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { CODEX_MODULES, CodexHooks, registerCodexModules, SM_DISPATCHER, SW_DISPATCHER } from '@w40k/engine/codex';
import { PhaseRegistry } from '@w40k/engine/core';
import { createContext } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { withCommandPhaseService } from '@w40k/engine/phases/command';
import { CODEX_STRAT_AI, defaultWindowCodexAi } from '../src/reactive/codex-ai.ts';
import { engineDataTables } from './support/engine-data.ts';
import type { AiContext } from '../src/context.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

function loadFixture(name: string): Obj {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`fixture ${name}: ${JSON.stringify(r)}`);
  return sanitizeForJson(r.state) as Obj;
}

test('CODEX_STRAT_AI: every codex marker has its dispatcher (Ork, Custodes, Space Wolves, Space Marines)', () => {
  assert.deepEqual([...CODEX_STRAT_AI.keys()].sort(), ['custom:custodes11e', 'custom:ork11e', 'custom:sm11e', 'custom:sw11e']);
});

for (const [label, marker, D, fixture] of [
  ['Space Marines', 'custom:sm11e', SM_DISPATCHER, 'sm11e_m4a_shoot'],
  ['Space Wolves', 'custom:sw11e', SW_DISPATCHER, 'sw11e_s2_wolves_active'],
] as const) {
  test(`codexForStrat: every registered ${label} row is scored by the engine dispatcher (no NotPortedError)`, () => {
    const ai = defaultWindowCodexAi();
    const state = loadFixture(fixture);
    // As the live engine context (replay engineContextFor): the data tables, every codex module, the CommandPhase service.
    const engine = withCommandPhaseService(createContext({ registry: new PhaseRegistry(), data: { ...engineDataTables(), loadout: nodeLoadoutContext() } as never, codex: registerCodexModules(new CodexHooks(), [...CODEX_MODULES]) }));
    const c = { engine, gameState: { state } } as unknown as AiContext;
    const units = Object.keys(state.units).sort();
    const ids = D.allRegisteredIds();
    assert.ok(ids.length >= 12, `${ids.length} ${label} rows`);
    let scored = 0;
    for (const csv of ids) {
      const strat = { id: csv, csv_id: csv, name: csv.toUpperCase(), effects: [{ type: marker }] };
      const cx = ai.codexForStrat(strat);
      assert.ok(cx !== null, `${csv}: a codex AI`);
      assert.equal(cx.aiKind(c, strat), D.aiKind(strat), `${csv} ai_kind`);
      assert.ok(['offensive', 'defensive', 'utility'].includes(cx.aiKind(c, strat)), `${csv} ai_kind ${cx.aiKind(c, strat)}`);
      for (const uid of units) {
        for (const phase of ['command', 'shooting', 'fight']) {
          const env = { ctx: engine, state };
          const want = D.aiScore(env, strat, Number(state.units[uid].owner), uid, '', { phase });
          const got = cx.aiScore(c, strat, Number(state.units[uid].owner), uid, '', { phase });
          assert.ok(Number.isFinite(got) && got === want, `${csv} -> ${uid} (${phase}): ${got} vs dispatcher ${want}`);
          scored++;
        }
      }
    }
    assert.ok(scored > 0);
  });
}
