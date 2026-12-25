// The two hottest AI log lines in what-if play-outs ([TEMPO] in calculateTempoModifier,
// [FIX_SECURED_AWARE] objective holds in evaluateAllObjectives) are built lazily (logf): with a
// logger attached they are logged exactly as before (the AI replay logs of cf_g01 are
// byte-identical: 12,185 lines, 627 of these); with the silent logger the line is never formatted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { calculateTempoModifier } from '../src/eval/strategy.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

const BUNDLE = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const SOURCE = fromBundle(BUNDLE, 'cf_g01');
const DATA = loadAiData();

function ctx(log?: (m: string) => void) {
  const engine = engineContextFor(SOURCE);
  const state = cloneValue(BUNDLE.final_snapshot) as State;
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  return { c: createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state, ports: enginePorts(engine, state, nodeLoadoutContext()), ...(log ? { log } : {}) }), state };
}

test('[TEMPO] is logged with a sink attached, same value either way', () => {
  const lines: string[] = [];
  const a = ctx((m) => lines.push(m));
  const withSink = calculateTempoModifier(a.c, a.state as never, 1);
  assert.ok(lines.some((l) => l.startsWith('AIDecisionMaker: [TEMPO] VP: ')), lines.join('\n'));
  const b = ctx();
  assert.equal(calculateTempoModifier(b.c, b.state as never, 1), withSink);
});
