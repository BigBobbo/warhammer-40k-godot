// W12-3 parity-audit row 27: Nowhere to Hide (Kommandos: +1 to Hit against a
// hidden unit). Godot: OrkAbilities11e.gd:763 (attack_mods: target_id != "" and
// group_has(actor_id, "nowhere_to_hide") and unit_is_hidden(target_id) ->
// hit_plus, source "Nowhere to Hide" / "target is hidden"); unit_is_hidden =
// every alive placed model hidden (TerrainManager.is_model_hidden: INFANTRY in
// a dense terrain area, not shot recently). Ranged AND melee (no phase gate).
// Web: src/codex/orks/abilities-combat.ts:270, read by the attack pipeline
// through F.ork11eAbMods / ork11eAbHitBits (ranged.ts, melee.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { HitModifier } from '../src/rules/modifiers.ts';
import { unitIsHidden } from '../src/codex/orks/abilities-helpers.ts';
import { attackMods } from '../src/codex/orks/abilities-combat.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const KOM = 'U_KOMMANDOS_A';
const CG = 'U_CUSTODIAN_GUARD_C';

/** Kommandos 4" from Custodian Guard C; with `ruin`, a dense ruins area under the Guard. */
function board(ruin: boolean): Dict {
  const s = T.reload();
  T.placeUnit(s, KOM, 20, 20, 1.2);
  T.placeUnit(s, CG, 20, 24, 2.0);
  if (ruin) {
    s.board.terrain_features = [
      { id: 'ruin_ntoh', type: 'ruins', piece_class: 'area', height_category: 'tall', traits: ['dense'], polygon: [{ x: 640, y: 900 }, { x: 960, y: 900 }, { x: 960, y: 1020 }, { x: 640, y: 1020 }], walls: [] },
    ];
  }
  return s;
}

test('Nowhere to Hide: the hidden-target read (a dense area hides the INFANTRY target)', () => {
  const hid = board(true);
  const open = board(false);
  assert.ok(T.abilityNames(hid, KOM).includes('Nowhere to Hide'), 'fixture: the Kommandos carry Nowhere to Hide');
  assert.equal(unitIsHidden(T.env(hid), CG), true, 'in the dense ruin: hidden');
  assert.equal(unitIsHidden(T.env(open), CG), false, 'no terrain: not hidden');
  T.flags(hid, CG).shot_recently = true;
  assert.equal(unitIsHidden(T.env(hid), CG), false, 'shot recently: not hidden');
});

test('Nowhere to Hide: attack_mods grants +1 to Hit vs a hidden unit only, ranged and melee', () => {
  const hid = board(true);
  const open = board(false);
  const prof = { name: 'Slugga', type: 'Ranged', range: 12 };
  const a = attackMods(T.env(hid), T.u(hid, KOM), T.u(hid, CG), prof, false, hid);
  assert.equal(a.hit_plus, true, 'ranged vs hidden: hit_plus');
  assert.ok(JSON.stringify(a.sources).includes('Nowhere to Hide') && JSON.stringify(a.sources).includes('target is hidden'), `source named ${JSON.stringify(a.sources)}`);
  const m = attackMods(T.env(hid), T.u(hid, KOM), T.u(hid, CG), { name: 'Choppas', type: 'Melee', range: 0 }, true, hid);
  assert.ok(m.hit_plus === true && JSON.stringify(m.sources).includes('Nowhere to Hide'), 'melee vs hidden: hit_plus too (no phase gate)');
  const b = attackMods(T.env(open), T.u(open, KOM), T.u(open, CG), prof, false, open);
  assert.ok(!JSON.stringify(b.sources).includes('Nowhere to Hide'), 'not hidden: no Nowhere to Hide');
  const noAb = board(true);
  T.removeAbility(noAb, KOM, 'Nowhere to Hide');
  const c = attackMods(T.env(noAb), T.u(noAb, KOM), T.u(noAb, CG), prof, false, noAb);
  assert.ok(!JSON.stringify(c.sources).includes('Nowhere to Hide'), 'without the ability: none');
});

test('Nowhere to Hide: the shooting pipeline (auto and interactive) applies +1 to Hit vs the hidden unit', () => {
  const hid = board(true);
  const open = board(false);
  // Control: the same ruin (so the same 11e cover: BS worsened to 6+), Kommandos without the ability.
  const ctl = board(true);
  T.removeAbility(ctl, KOM, 'Nowhere to Hide');
  const wid = T.rangedWeapon(hid, KOM, 'slugga');
  assert.ok(wid !== '', 'Kommandos have a Slugga');
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    const a = T.block(fn(cloneValue(hid), KOM, T.assign(hid, KOM, wid, CG), 3), 'to_hit');
    const b = T.block(fn(cloneValue(open), KOM, T.assign(open, KOM, wid, CG), 3), 'to_hit');
    const c = T.block(fn(cloneValue(ctl), KOM, T.assign(ctl, KOM, wid, CG), 3), 'to_hit');
    assert.ok(T.ledgerHas(a, 'Nowhere to Hide') && T.ledgerHas(a, 'target is hidden'), `${name}: the hit ledger names Nowhere to Hide ${JSON.stringify(a.modifier_ledger)}`);
    assert.ok((Number(a.modifiers_applied) & HitModifier.PLUS_ONE) !== 0, `${name}: +1 to Hit applied (${a.modifiers_applied})`);
    assert.deepEqual(a.rolls_modified, (a.rolls_raw as number[]).map((r) => r + 1), `${name}: every hit roll +1`);
    assert.ok(!T.ledgerHas(b, 'Nowhere to Hide') && (Number(b.modifiers_applied) & HitModifier.PLUS_ONE) === 0, `${name}: not hidden -> no +1 ${JSON.stringify(b.modifier_ledger)}`);
    assert.deepEqual(b.rolls_modified, b.rolls_raw, `${name}: not hidden -> unmodified rolls`);
    assert.ok(!T.ledgerHas(c, 'Nowhere to Hide') && (Number(c.modifiers_applied) & HitModifier.PLUS_ONE) === 0, `${name}: no ability -> no +1`);
    // Same seed, same dice, same cover (6+): the +1 turns the raw 5s into hits.
    assert.deepEqual(a.rolls_raw, c.rolls_raw, `${name}: same dice`);
    assert.equal(String(a.threshold), String(c.threshold), `${name}: same threshold (${a.threshold})`);
    assert.ok(Number(a.successes) > Number(c.successes), `${name}: more hits with Nowhere to Hide (${a.successes} vs ${c.successes})`);
  }
});

test('Nowhere to Hide: the melee pipeline applies +1 to Hit vs the hidden unit', () => {
  const hid = board(true);
  const open = board(false);
  for (const s of [hid, open]) {
    T.setTurn(s, 2, 1, T.PHASE_FIGHT);
    T.placeUnit(s, KOM, 20, 22.6, 1.2); // base contact range of the Guard row
  }
  const w = T.meleeWeapon(hid, KOM);
  assert.ok(w !== '', 'Kommandos have a melee weapon');
  const a = T.melee(cloneValue(hid), KOM, CG, w, 3);
  const b = T.melee(cloneValue(open), KOM, CG, w, 3);
  const ha = T.block(a, 'hit_roll_melee');
  const hb = T.block(b, 'hit_roll_melee');
  assert.ok(Object.keys(ha).length > 0, `a melee hit block exists ${JSON.stringify((a.dice ?? []).map((d: Dict) => d.context))}`);
  assert.ok(T.ledgerHas(ha, 'Nowhere to Hide') && T.ledgerHas(ha, 'target is hidden'), `melee hit ledger names Nowhere to Hide ${JSON.stringify(ha.modifier_ledger)}`);
  assert.ok(!T.ledgerHas(hb, 'Nowhere to Hide'), 'melee, not hidden: none');
});
