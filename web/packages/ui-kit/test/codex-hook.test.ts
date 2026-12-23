// The codex prompt hook (src/codex/index.ts) on real cf_g01 engine states: a
// registered module's request shows among the pending prompts and its answer is
// accepted by the engine; fromResult is tried first; a throwing module is skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { registerCodexPrompts, unregisterCodexPrompts } from '../src/codex/index.ts';
import { engineAccepts } from '../src/forms.ts';
import { pendingRequests, phaseRequests, requestFromResult } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const source = loadSource();
const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
const caps = new Map<number, State>();
replaySegments(source, Phase.COMMAND, { atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });

test('a registered module raises its prompt from the engine state and its answer dispatches (stand-in module: cf_g01 is codex-free, so it offers the phase\'s REPLACE_SECONDARY_MISSION)', () => {
  const offer = (ctx: Parameters<typeof engineAccepts>[0], s: State): Action | null => {
    const a = (pendingRequests(ctx, s).find((r) => r.dialog === 'SecondaryMissionReviewDialog')?.options[0]?.action ?? null) as Action | null;
    return a !== null && engineAccepts(ctx, s, a) ? a : null;
  };
  registerCodexPrompts({
    id: 'test-standin',
    requests: (ctx, s) => {
      const a = offer(ctx, s);
      return a ? [{ key: 'standin', dialog: 'CodexStandIn', variant: 'confirm', player: Number(a.player ?? s.meta.active_player), title: 'Codex prompt', options: [{ id: 'go', label: 'Do it', tone: 'primary', action: a }] }] : [];
    },
  });
  try {
    const s = [...caps.values()].find((st) => pendingRequests(human, st).some((r) => r.dialog === 'CodexStandIn'));
    assert.ok(s, 'a Command state where the module answers');
    const reqs = pendingRequests(human, s);
    const i = reqs.findIndex((r) => r.dialog === 'CodexStandIn');
    // The drawn-missions review opens first (CommandController.set_phase shows it at set-up); codex prompts come
    // next, before every one of the phase's own requests.
    const rv = reqs.findIndex((r) => r.dialog === 'SecondaryMissionReviewDialog');
    assert.ok(rv >= 0 && rv < i, 'the review first');
    const own = new Set(phaseRequests(human, s).map((r) => r.key));
    for (const [j, r] of reqs.entries()) if (own.has(r.key)) assert.ok(i < j, `codex prompts come before the phase's own (${r.dialog})`);
    const after = cloneValue(s) as State;
    assert.equal(dispatch(human, after, reqs[i].options[0].action).success, true);
  } finally {
    unregisterCodexPrompts('test-standin');
  }
});

test('fromResult is tried before the core result prompts; a throwing module is skipped', () => {
  const s = [...caps.values()][0];
  registerCodexPrompts({ id: 'test-broken', requests: () => { throw new Error('boom'); }, fromResult: () => { throw new Error('boom'); } });
  registerCodexPrompts({ id: 'test-result', fromResult: (_c, _s, _a, r) => (r.my_codex_pause === true ? { key: 'x', dialog: 'CodexPause', variant: 'confirm', player: 1, title: 'Codex', options: [] } : null) });
  try {
    assert.doesNotThrow(() => pendingRequests(human, s));
    assert.equal(requestFromResult(s, { type: 'X' }, { my_codex_pause: true }, human)?.dialog, 'CodexPause');
    assert.equal(requestFromResult(s, { type: 'X' }, { awaiting_reroll: true }, human)?.dialog, 'CommandRerollDialog', 'core prompts still answer');
  } finally {
    unregisterCodexPrompts('test-broken');
    unregisterCodexPrompts('test-result');
  }
});
