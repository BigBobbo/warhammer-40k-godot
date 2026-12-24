// The board's AttackAssignmentDialog and a unit whose every melee weapon has [EXTRA ATTACKS] (the Kill Rig: Butcha
// Boyz, Savage Horns and Hooves, Saw Blades). Godot's _on_confirmed (AttackAssignmentDialog.gd:2782, T3-3) refuses
// Extra Attacks weapons alone, so such a unit could never fight from the dialog (Y6's fight e2e: Back was the only
// way out), while the engine and Godot's AI accept those attacks. Fixed in the board (Y4-20): with no regular melee
// weapon the Extra Attacks weapons are the attack; a unit that has a regular weapon still has to assign one first.
// Built from a Godot dialog golden (test/fixtures/godot-attack-dialog-goldens.json.gz): its attacker's melee
// weapons are re-tagged.
import { test } from 'node:test';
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
// a golden whose attacker has two melee weapons or more (one becomes the regular weapon in the second case)
const c = (G.cases as Dict[]).find((x) => melee(G.states[x.save].units[x.unit_id]).length >= 2) as Dict;

function open(tag: (w: Dict, i: number) => boolean): AttackAssignmentModel {
  const state = structuredClone(G.states[c.save]) as Dict;
  melee(state.units[c.unit_id]).forEach((w, i) => {
    if (tag(w, i)) w.special_rules = `${String(w.special_rules ?? '')}${w.special_rules ? ', ' : ''}extra attacks`;
  });
  const ctx = createEngineContext(engineTables(), { initialState: state as never });
  const targets: Dict = {};
  for (const tid of c.target_order as string[]) targets[tid] = c.targets[tid];
  return new AttackAssignmentModel(ctx, state, c.unit_id, targets);
}

test('every melee weapon [EXTRA ATTACKS] (the Kill Rig): Fight! sends them, no "IN ADDITION" block', () => {
  assert.ok(c, 'a golden with a two-weapon melee attacker');
  const m = open(() => true);
  assert.ok(m.extraAttacksWeapons.length >= 2);
  assert.equal(m.regularWeaponCount, 0);
  const out = m.confirmAssignments();
  assert.equal(m.warning, '');
  assert.ok(out !== null && out.length >= m.extraAttacksWeapons.length, JSON.stringify(out));
  for (const a of out!) assert.ok(c.target_order.includes(a.target), `${a.weapon} -> ${a.target}`);
});

test('a unit that has a regular weapon still has to assign it first (T3-3 kept)', () => {
  const m = open((_w, i) => i > 0);
  assert.ok(m.regularWeaponCount >= 1);
  m.assignments = []; // (the dialog opens with the regular weapon pre-assigned; the player cleared it)
  assert.equal(m.confirmAssignments(), null);
  assert.match(m.warning, /IN ADDITION/);
});
