// Perf memos (not in Godot) must answer exactly as the uncached code:
// - rules/attached.ts attachedUnitTargetId's forward index (tracked states, per epoch);
// - weapons/catalog.ts profileFromWeapon's per-weapon-dict memo (validated by every field it reads).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyChanges, cloneValue, trackState } from '../src/core/index.ts';
import { attachedUnitTargetId } from '../src/rules/attached.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import { fromBundle } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';

type Obj = { [key: string]: any };

function board(): Obj {
  return {
    units: {
      U_BG: { owner: 1, models: [{ alive: true }], attachment_data: { attached_characters: ['U_C1', 'U_C2'] } },
      U_BG2: { owner: 1, models: [{ alive: true }], attachment_data: { attached_characters: ['U_C2'] } },
      U_C1: { owner: 1, models: [{ alive: true }] },
      U_C2: { owner: 1, models: [{ alive: true }] },
      U_C3: { owner: 1, models: [{ alive: true }], attached_to: 'U_BG' },
      U_SOLO: { owner: 2, models: [{ alive: true }] },
    },
  };
}

test('attachedUnitTargetId: the tracked-state index answers as the scan, and follows applied batches', () => {
  const tracked = board();
  trackState(tracked);
  const ids = ['U_BG', 'U_BG2', 'U_C1', 'U_C2', 'U_C3', 'U_SOLO', 'U_MISSING'];
  const check = (label: string): void => {
    const plain = cloneValue(tracked); // untracked: the scan
    for (const id of ids) assert.equal(attachedUnitTargetId(id, tracked), attachedUnitTargetId(id, plain), `${label}: ${id}`);
  };
  check('initial');
  assert.equal(attachedUnitTargetId('U_C2', tracked), 'U_BG', 'the first bodyguard in key order');
  // The first bodyguard dies: the next one listing the character heads it.
  applyChanges(tracked, [{ op: 'set', path: 'units.U_BG.models.0.alive', value: false }] as never);
  check('U_BG dead');
  assert.equal(attachedUnitTargetId('U_C2', tracked), 'U_BG2');
  // A forward list rewritten through a batch.
  applyChanges(tracked, [{ op: 'set', path: 'units.U_BG2.attachment_data', value: { attached_characters: ['U_SOLO'] } }] as never);
  check('U_BG2 relisted');
  assert.equal(attachedUnitTargetId('U_SOLO', tracked), 'U_BG2');
  assert.equal(attachedUnitTargetId('U_C2', tracked), 'U_C2');
});

test('attachedUnitTargetId: index = scan for every unit at every state of a recorded game', () => {
  const dir = new URL('./fixtures/replay/', import.meta.url);
  const f = readdirSync(fileURLToPath(dir)).filter((x) => x.startsWith('cf_g01'))[0];
  const src = fromBundle(readReplayFile(fileURLToPath(new URL(f, dir))) as Obj, f);
  const s = cloneValue(src.initialState) as Obj;
  trackState(s);
  let checks = 0;
  for (let i = 0; i < src.steps.length; i += 7) {
    for (let j = i; j < Math.min(i + 7, src.steps.length); j++) for (const b of src.steps[j].batches ?? []) applyChanges(s, b.changes);
    const plain = cloneValue(s);
    for (const id of Object.keys(s.units ?? {})) {
      assert.equal(attachedUnitTargetId(id, s), attachedUnitTargetId(id, plain), `step ${i}: ${id}`);
      checks++;
    }
  }
  assert.ok(checks > 1000, `${checks} checks`);
});

function weaponBoard(): Obj {
  return {
    units: {
      U_A: {
        meta: {
          weapons: [
            { name: 'Bolt rifle', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '4', ap: '-1', damage: '1', special_rules: 'assault, heavy', abilities: [] },
            { name: 'Power fist', type: 'Melee', range: 'Melee', attacks: 'D3+1', weapon_skill: '3', strength: '8', ap: '-2', damage: 'D6', special_rules: '', abilities: [{ id: 'lethal_hits' }], keywords: [] },
            { name: 'Plasma gun', type: 'Ranged', range: '24', attacks: '1', ballistic_skill: '3', strength: '7', ap: '-2', damage: '1', special_rules: 'rapid fire 1, hazardous', keywords: [] },
          ],
        },
      },
    },
  };
}

test('getWeaponProfile: repeated calls equal fresh builds, return fresh objects, and see in-place weapon edits', () => {
  const b = weaponBoard();
  const fresh = (id: string) => getWeaponProfile(id, cloneValue(b));
  for (const id of ['bolt_rifle', 'power_fist', 'plasma_gun']) {
    const first = getWeaponProfile(id, b);
    const second = getWeaponProfile(id, b);
    const third = getWeaponProfile(id, b);
    assert.deepEqual(second, third, `${id}: memo hit = memo hit`);
    assert.deepEqual(third, fresh(id), `${id}: memo = a build on a copy (same weapon state)`);
    assert.notEqual(second, third, 'a fresh profile object per call');
    if (Array.isArray((third as Obj).abilities) && (third as Obj).abilities.length > 0) assert.notEqual((second as Obj).abilities[0], (third as Obj).abilities[0], 'abilities deep-copied');
    void first;
  }
  // The plasma gun's own keywords were filled by the first build (D-CAT-3): later builds read them.
  assert.ok((b.units.U_A.meta.weapons[2].keywords as unknown[]).length > 0);
  // In-place edits of the weapon dict (a nested set) are seen.
  const fist = b.units.U_A.meta.weapons[1];
  getWeaponProfile('power_fist', b);
  fist.abilities[0].id = 'devastating_wounds';
  assert.deepEqual(getWeaponProfile('power_fist', b), fresh('power_fist'));
  assert.equal(((getWeaponProfile('power_fist', b) as Obj).abilities[0] as Obj).id, 'devastating_wounds');
  fist.damage = '3';
  assert.equal((getWeaponProfile('power_fist', b) as Obj).damage, 3);
  // A caller mutating its profile does not reach the memo.
  const p = getWeaponProfile('bolt_rifle', b) as Obj;
  p.range = 999;
  p.abilities.push({ id: 'x' });
  assert.deepEqual(getWeaponProfile('bolt_rifle', b), fresh('bolt_rifle'));
});
