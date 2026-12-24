// The board's AttackAssignmentDialog and a unit whose every melee weapon has [EXTRA ATTACKS] (the Kill Rig: Butcha
// Boyz, Savage Horns and Hooves, Saw Blades). GODOT DEFECT Z1-KR1 (ledger Y4-20): Godot's _on_confirmed
// (AttackAssignmentDialog.gd:2782, T3-3) refuses Extra Attacks weapons alone, so such a unit can never fight from the
// dialog, while the engine and Godot's AI accept those attacks (Y6 test/fight-extra-attacks-only.test.ts).
// Fixed (a game whose meta.rules_profile plays Z1-KR1 fixed): 24.11 selects all [EXTRA ATTACKS] weapons and another
// melee weapon "if possible" (txt:3705-3720), so with none the unit fights with them; a unit that has a regular
// weapon still has to assign one. Faithful (the default, every Godot save): Godot's refusal, as the dialog goldens
// (test/attack-dialog-goldens.test.ts, ork11e_ab_fight U_KILL_RIG_A: confirm payload []) keep asserting.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createEngineContext } from '@w40k/engine/engine-context';
import { AttackAssignmentModel } from '../src/attack-dialog.ts';
import { engineTables } from './support/cf-g01.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON
type Dict = { [k: string]: any };

function untype(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(untype);
  if (v !== null && typeof v === 'object') {
    const o = v as Dict;
    if (typeof o.__type === 'string' && 'value' in o) return untype(o.value);
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, untype(x)]));
  }
  return v;
}

const G = untype(JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-dialog-goldens.json.gz', import.meta.url))).toString('utf8'))) as Dict;
const melee = (u: Dict): Dict[] => ((u.meta?.weapons ?? []) as Dict[]).filter((w) => String(w.type ?? '').toLowerCase() === 'melee');
const KILL_RIG = (G.cases as Dict[]).find((x) => x.unit_id === 'U_KILL_RIG_A') as Dict;
// a golden whose attacker has two melee weapons or more (one stays the regular weapon in the last case)
const TWO = (G.cases as Dict[]).find((x) => melee(G.states[x.save].units[x.unit_id]).length >= 2) as Dict;

function open(c: Dict, fixed: boolean, tag?: (w: Dict, i: number) => boolean): AttackAssignmentModel {
  const state = structuredClone(G.states[c.save]) as Dict;
  if (fixed) state.meta.rules_profile = { fixed: ['Z1-KR1'] };
  if (tag) {
    melee(state.units[c.unit_id]).forEach((w, i) => {
      if (tag(w, i)) w.special_rules = `${String(w.special_rules ?? '')}${w.special_rules ? ', ' : ''}extra attacks`;
    });
  }
  const ctx = createEngineContext(engineTables(), { initialState: state as never });
  const targets: Dict = {};
  for (const tid of c.target_order as string[]) targets[tid] = c.targets[tid];
  return new AttackAssignmentModel(ctx, state, c.unit_id, targets);
}

describe('fixed: Z1-KR1', () => {
  test('the Kill Rig (Godot golden ork11e_ab_fight): Fight! sends Butcha Boyz, Savage Horns and Hooves and Saw Blades', () => {
    assert.ok(KILL_RIG, 'the Kill Rig golden');
    const m = open(KILL_RIG, true);
    assert.equal(m.regularWeaponCount, 0);
    assert.equal(m.extraAttacksWeapons.length, 3);
    const out = m.confirmAssignments();
    assert.equal(m.warning, '');
    assert.ok(out !== null);
    assert.deepEqual([...new Set(out!.map((a) => a.weapon))].sort(), ['butcha_boyz_melee', 'saw_blades_melee', 'savage_horns_and_hooves_melee'].sort(), JSON.stringify(out));
    for (const a of out!) assert.ok((KILL_RIG.target_order as string[]).includes(a.target), `${a.weapon} -> ${a.target}`);
  });
  test('any unit whose melee weapons are all re-tagged [EXTRA ATTACKS]: Fight! sends them', () => {
    const m = open(TWO, true, () => true);
    assert.equal(m.regularWeaponCount, 0);
    const out = m.confirmAssignments();
    assert.equal(m.warning, '');
    assert.ok(out !== null && out.length >= m.extraAttacksWeapons.length, JSON.stringify(out));
  });
  test('a unit that has a regular weapon still has to assign it first (T3-3 kept)', () => {
    const m = open(TWO, true, (_w, i) => i > 0);
    assert.ok(m.regularWeaponCount >= 1);
    m.assignments = []; // (the dialog opens with the regular weapon pre-assigned; the player cleared it)
    assert.equal(m.confirmAssignments(), null);
    assert.match(m.warning, /IN ADDITION/);
  });
});

test('Godot-faithful (the default): the Kill Rig is refused, as Godot', () => {
  const m = open(KILL_RIG, false);
  assert.equal(m.confirmAssignments(), null);
  assert.match(m.warning, /IN ADDITION/);
});
