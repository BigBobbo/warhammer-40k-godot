// The browser 40k scenario's shared code in Node (the Chromium run is
// scripts/browser-calc-scenario.ts): a calc live table through the browser-safe
// engine context enters COMMAND and ends COMMAND and MOVEMENT through the real
// pipeline, deterministically; the first refused step names the unported phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import { Phase } from '@w40k/engine/state';
import { runCalcEngineScenario } from '../src/testing/calc-engine-scenario.ts';

const GEN = fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
const files = {} as { [F in EngineDataFile]: unknown };
for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GEN + f, 'utf8'));
const table = (n: string) => JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL(`./fixtures/calc-live-${n}.json.gz`, import.meta.url))))));

for (const n of ['orks-vs-custodes', 'ironhands-vs-wolves']) {
  test(`calc live table ${n} -> createEngineContext: COMMAND entered, COMMAND and MOVEMENT (at least) ended through the pipeline, deterministic`, () => {
    const a = runCalcEngineScenario(table(n), files);
    assert.deepEqual(a.steps.slice(0, 3).map((s) => [s.action, s.success, s.phase]), [['START_PHASE', true, Phase.COMMAND], ['END_COMMAND', true, Phase.MOVEMENT], ['END_MOVEMENT', true, Phase.SHOOTING]]);
    const last = a.steps.at(-1)!;
    if (!last.success) assert.match(String(last.error), /no handler|not ported|unported/i, String(last.error));
    assert.deepEqual(runCalcEngineScenario(table(n), files), a);
  });
}
