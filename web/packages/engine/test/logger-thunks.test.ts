// Logger messages may be thunks (perf M5): formatted only when a logger keeps
// the line, with the same text; implementations given to createContext always
// receive strings; SILENT_LOGGER never formats.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, logText, SILENT_LOGGER, textLogger } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';

test('a string implementation sees the same text for a string and a thunk, data passed through', () => {
  const seen: unknown[][] = [];
  const impl = { debug: (...a: unknown[]) => void seen.push(['debug', ...a]), info: (...a: unknown[]) => void seen.push(['info', ...a]), warn: (...a: unknown[]) => void seen.push(['warn', ...a]), error: (...a: unknown[]) => void seen.push(['error', ...a]) };
  const ctx = createContext({ registry: new PhaseRegistry(), logger: impl });
  let built = 0;
  const n = 3;
  ctx.logger.debug('Unit X moved 3"');
  ctx.logger.debug(() => (built++, `Unit X moved ${n}"`));
  ctx.logger.info(() => 'with data', { k: 1 });
  ctx.logger.warn('w');
  ctx.logger.error(() => 'e');
  assert.equal(built, 1, 'the thunk ran once');
  assert.deepEqual(seen, [['debug', 'Unit X moved 3"'], ['debug', 'Unit X moved 3"'], ['info', 'with data', { k: 1 }], ['warn', 'w'], ['error', 'e']]);
  assert.equal(textLogger(impl), ctx.logger, 'one wrapper per implementation');
  assert.equal(textLogger(ctx.logger), ctx.logger, 'wrapping a wrapper is a no-op');
});

test('SILENT_LOGGER (the default) never formats a thunk', () => {
  const ctx = createContext({ registry: new PhaseRegistry() });
  assert.equal(ctx.logger, SILENT_LOGGER);
  let built = 0;
  ctx.logger.debug(() => String(++built));
  ctx.logger.info(() => String(++built));
  assert.equal(built, 0);
  assert.equal(logText(() => 'x'), 'x');
  assert.equal(logText('y'), 'y');
});
