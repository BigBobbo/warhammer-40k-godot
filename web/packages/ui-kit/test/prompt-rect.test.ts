// The prompt's footprint over the board, for the board's overlay-aware fit (Z2; Y6's "the Pile In prompt covers the
// board's bottom edge"): the HUD sets --uk-prompt-h on its root, dispatches a bubbling 'uk-prompt-rect' CustomEvent and
// calls events.onPromptRect on open, resize and close (null while none is shown, or while it hides for a board pick),
// deduplicated. happy-dom has no layout: the prompt panel's getBoundingClientRect is stubbed (the e2e reads real ones).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { applyStateChanges, applyStrictOps, cloneValue } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { fileURLToPath } from 'node:url';
import { mountHud } from '../src/hud.ts';
import { pendingRequests } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const G03 = fileURLToPath(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url));
type Rect = { top: number; bottom: number; left: number; right: number } | null;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function firstRecorded(source: ReplaySource, ctx: EngineContext, dialog: string): { state: State; req: DecisionRequest } {
  const state = cloneValue(source.initialState) as State;
  for (const s of source.steps) {
    for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
    if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
    const req = pendingRequests(ctx, state).find((r) => r.dialog === dialog);
    if (req !== undefined) return { state: cloneValue(state) as State, req };
  }
  throw new Error(`no recorded state raises ${dialog}`);
}

test('prompt rect: --uk-prompt-h, the bubbling uk-prompt-rect event and onPromptRect on open / resize / board pick / close; deduplicated; nothing after destroy', async () => {
  const source = loadSource(G03);
  const ctx = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const { state, req } = firstRecorded(source, ctx, 'CondemnChoiceDialog');
  const win = new Window({ width: 1440, height: 900 });
  // the laid-out prompt panel: 560 x h at the bottom centre (a stub: happy-dom does no layout)
  let h = 280;
  const proto = (win as unknown as { HTMLElement: { prototype: { getBoundingClientRect(): unknown } } }).HTMLElement.prototype;
  const orig = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList?.contains('uk-prompt-panel')) return { top: 900 - 12 - h, bottom: 900 - 12, left: 440, right: 1000, width: 560, height: h, x: 440, y: 900 - 12 - h };
    return orig.call(this);
  };
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const viaEvent: Rect[] = [];
  const viaHook: Rect[] = [];
  win.document.addEventListener('uk-prompt-rect', (e) => void viaEvent.push((e as unknown as CustomEvent<Rect>).detail));
  const model = { ctx, state, viewer: req.player, log: [], selectedUnitId: null };
  const hud = mountHud(host as unknown as HTMLElement, model, { onPromptRect: (r) => void viaHook.push(r), boardPick: () => {} });
  await tick();
  const open = { top: 900 - 12 - 280, bottom: 888, left: 440, right: 1000 };
  assert.ok(hud.panels.prompt.request() !== null, 'a prompt is up (g03 Command phase)');
  assert.deepEqual(viaEvent, [open], 'open: one event, bubbled to the document');
  assert.deepEqual(viaHook, [open]);
  assert.equal(hud.el.style.getPropertyValue('--uk-prompt-h'), '280px');
  // a game update re-mounts the same prompt: no new event
  hud.update(model);
  await tick();
  assert.equal(viaEvent.length, 1, 'deduplicated');
  // the prompt grows (a window resize re-measures)
  h = 400;
  win.dispatchEvent(new win.Event('resize'));
  await tick();
  assert.deepEqual(viaEvent.at(-1), { top: 900 - 12 - 400, bottom: 888, left: 440, right: 1000 });
  assert.equal(hud.el.style.getPropertyValue('--uk-prompt-h'), '400px');
  // Pick on board hides the prompt: no footprint
  (hud.el.querySelector('.uk-hud-prompt [data-uk-board-pick]') as unknown as HTMLElement).click();
  hud.update(model);
  await tick();
  assert.equal(viaEvent.at(-1), null, 'hidden for the board pick');
  assert.equal(hud.el.style.getPropertyValue('--uk-prompt-h'), '0px');
  // closed: no request
  const n = viaEvent.length;
  hud.prompt(null);
  await tick();
  hud.destroy();
  win.dispatchEvent(new win.Event('resize'));
  await tick();
  assert.ok(viaEvent.length >= n && viaEvent.slice(n).every((r) => r === null), 'only "none" after the board pick');
  const after = viaEvent.length;
  h = 100;
  win.dispatchEvent(new win.Event('resize'));
  await tick();
  assert.equal(viaEvent.length, after, 'nothing after destroy');
  proto.getBoundingClientRect = orig;
});
