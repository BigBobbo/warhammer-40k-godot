// logf: a log line built on demand — never formatted for the silent logger, identical otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SILENT_AI_LOG, logf } from '../src/memory.ts';
import { createAiMemory } from '../src/memory.ts';
import { createAiContext } from '../src/context.ts';

test('logf skips building the line for the silent logger', () => {
  let built = 0;
  logf(SILENT_AI_LOG, () => {
    built += 1;
    return 'x';
  });
  assert.equal(built, 0);
});

test('logf logs exactly the built line to a real logger', () => {
  const lines: string[] = [];
  logf((m) => lines.push(m), () => 'AIDecisionMaker: Deciding for phase 3');
  assert.deepEqual(lines, ['AIDecisionMaker: Deciding for phase 3']);
});

test('an AiContext without log / debug uses the silent logger', () => {
  const c = createAiContext({ mem: createAiMemory(), data: {} as never, abilityEffects: {} as never, engine: {} as never, state: {} as never, ports: {} as never });
  assert.equal(c.log, SILENT_AI_LOG);
  assert.equal(c.debug, SILENT_AI_LOG);
});
