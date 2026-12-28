// src/ui/phone-habits.ts: the screen lock follows the game and the page's visibility; coming back is told how long the
// page was away; the Home Screen hint only where it helps.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dismissHint, hintDismissed, homeScreenWay, keepAwake, onReturn } from '../src/ui/phone-habits.ts';

const doc = new EventTarget() as EventTarget & { visibilityState: string };
doc.visibilityState = 'visible';
Object.assign(globalThis, { document: doc, window: new EventTarget() });
const show = (v: string): void => {
  doc.visibilityState = v;
  doc.dispatchEvent(new Event('visibilitychange'));
};
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

test('keepAwake: on in a game, asked again when the page is back, off when the game ends or is left', async () => {
  let held = 0;
  let asked = 0;
  let drop = (): void => undefined;
  const nav = { wakeLock: { request: async () => {
    asked++;
    held++;
    const l = new EventTarget() as EventTarget & { release(): Promise<void> };
    l.release = async () => void (held--, l.dispatchEvent(new Event('release')));
    drop = () => void l.release();
    return l as never;
  } } };
  let playing = true;
  const a = keepAwake(() => playing, () => undefined, nav);
  await tick();
  assert.deepEqual([held, asked], [1, 1]);
  await a.sync();
  assert.equal(asked, 1, 'one lock, not one per call');
  drop(); // the browser takes it away as it hides the page
  show('hidden');
  await tick();
  assert.deepEqual([held, asked], [0, 1]);
  show('visible');
  await tick();
  assert.deepEqual([held, asked], [1, 2]);
  playing = false;
  await a.sync();
  assert.equal(held, 0, 'the game is over');
  playing = true;
  await a.sync();
  a.stop();
  await tick();
  show('visible');
  await tick();
  assert.deepEqual([held, asked], [0, 3], 'left: released, never asked again');
});

test('keepAwake: a browser without it, or that refuses, is logged once and nothing else', async () => {
  const lines: string[] = [];
  await keepAwake(() => true, (l) => lines.push(l), {}).sync();
  const b = keepAwake(() => true, (l) => lines.push(l), { wakeLock: { request: () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) } });
  await tick();
  await b.sync();
  assert.deepEqual(lines, ['screen wake lock not available: NotAllowedError']);
  b.stop();
});

test('onReturn: the time away, the network coming back, and nothing after stopping', async () => {
  const got: number[] = [];
  const stop = onReturn((ms) => got.push(ms));
  show('visible');
  assert.deepEqual(got, [], 'never away');
  show('hidden');
  await new Promise((r) => setTimeout(r, 30));
  show('visible');
  assert.ok(got.length === 1 && got[0] >= 25);
  (globalThis.window as unknown as EventTarget).dispatchEvent(new Event('online'));
  assert.equal(got[1], 0);
  stop();
  show('hidden');
  show('visible');
  assert.equal(got.length, 2);
});

test('homeScreenWay: iPhones and iPads by hand, Chromium by its prompt, never on a desktop or once installed', () => {
  const v = { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', touchPoints: 5, standalone: false, canPrompt: false, coarse: true };
  assert.equal(homeScreenWay(v), 'ios');
  assert.equal(homeScreenWay({ ...v, standalone: true }), null);
  assert.equal(homeScreenWay({ ...v, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), 'ios', 'an iPad');
  assert.equal(homeScreenWay({ ...v, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', touchPoints: 0, coarse: false }), null);
  assert.equal(homeScreenWay({ ...v, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7)' }), null, 'no prompt yet');
  assert.equal(homeScreenWay({ ...v, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7)', canPrompt: true }), 'prompt');
  const m = new Map<string, string>();
  const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => void m.set(k, x) };
  assert.equal(hintDismissed(kv), false);
  dismissHint(kv);
  assert.equal(hintDismissed(kv), true);
});
