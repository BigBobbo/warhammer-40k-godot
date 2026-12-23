// core/board-share.ts: boardShare / boardShareShared / boardSource. Normal runs: the shared value
// itself, no copy, no-op. Under W40K_OWNED_FREEZE=1: a deep-frozen copy (an in-place write into a
// shared part throws), mapped back by boardSource; the values read are the same in both modes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boardShare, boardShareShared, boardSource } from '../src/core/board-share.ts';
import { ownedFreezeEnabled } from '../src/core/diff.ts';

type Dict = { [k: string]: any };

const unit = (): Dict => ({ owner: 1, flags: { grant: { damage: true } }, models: [{ id: 'm1', alive: true, pos: { x: 1, y: 2 } }] });

test('boardShare: the value itself outside the freeze gate; equal values either way; boardSource maps back', () => {
  const u = unit();
  const s = boardShare(u);
  assert.deepEqual(s, u);
  assert.equal(boardSource(s), u);
  assert.equal(boardSource(u), u, 'anything else maps to itself');
  for (const v of [null, 3, 'x', undefined]) assert.equal(boardShare(v), v);
  if (!ownedFreezeEnabled()) assert.equal(s, u, 'no copy in normal runs');
  else assert.ok(s !== u && Object.isFrozen(s) && !Object.isFrozen(u));
});

test('boardShareShared: a no-op outside the freeze gate', () => {
  if (ownedFreezeEnabled()) return; // the spawned test below covers the gate
  const u = unit();
  const c: Dict = { ...u, models: u.models.map((m: Dict) => ({ ...m })) };
  const flags = c.flags;
  boardShareShared(c, u);
  assert.equal(c.flags, flags);
  assert.equal(c.models[0].pos, u.models[0].pos);
});

test('W40K_OWNED_FREEZE=1: shared parts are frozen copies (a direct write throws), copied parts stay writable, the live value is untouched', () => {
  const here = fileURLToPath(new URL('../src/core/board-share.ts', import.meta.url));
  const script = `
    import { boardShare, boardShareShared, boardSource } from ${JSON.stringify(here)};
    const unit = () => ({ owner: 1, flags: { grant: { damage: true } }, models: [{ id: 'm1', alive: true, pos: { x: 1, y: 2 } }] });
    const tryWrite = (fn) => { try { fn(); return ''; } catch (e) { return e.constructor.name; } };
    // A whole shared unit.
    const live = unit();
    const shared = boardShare(live);
    const r1 = tryWrite(() => { shared.flags.grant.damage = false; });
    // A stamp-absorbing copy (unit + models shallow-copied, the rest shared).
    const live2 = unit();
    const copy = { ...live2, models: live2.models.map((m) => ({ ...m })) };
    boardShareShared(copy, live2);
    const r2 = tryWrite(() => { copy.flags.grant.damage = false; });   // the PRIME TARGET shape: throws
    const r3 = tryWrite(() => { copy.models[0].pos.x = 9; });          // nested in a copied model: throws
    const r4 = tryWrite(() => { copy.models[0].alive = false; });      // a copied model's own field: allowed
    const r5 = tryWrite(() => { copy.owner = 2; });                    // the copied unit's own field: allowed
    console.log(JSON.stringify({
      r1, r2, r3, r4, r5,
      liveGrant: live.flags.grant.damage, live2Grant: live2.flags.grant.damage, live2Alive: live2.models[0].alive, live2X: live2.models[0].pos.x,
      source: boardSource(shared) === live, flagsSource: boardSource(copy.flags) === live2.flags,
      equal: JSON.stringify(shared) === JSON.stringify(unit()), liveFrozen: Object.isFrozen(live) || Object.isFrozen(live2.flags),
    }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, W40K_OWNED_FREEZE: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.equal(out.r1, 'TypeError', 'a write into a shared unit throws');
  assert.equal(out.r2, 'TypeError', 'a write into a dict a shallow copy still shares throws');
  assert.equal(out.r3, 'TypeError');
  assert.equal(out.r4, '');
  assert.equal(out.r5, '');
  assert.equal(out.liveGrant, true);
  assert.equal(out.live2Grant, true);
  assert.equal(out.live2Alive, true, 'the copied model took the write, not the live one');
  assert.equal(out.live2X, 1);
  assert.equal(out.source, true);
  assert.equal(out.flagsSource, true);
  assert.equal(out.equal, true);
  assert.equal(out.liveFrozen, false);
});
