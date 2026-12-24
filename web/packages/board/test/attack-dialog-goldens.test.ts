// Parity: the board's melee AttackAssignmentDialog model (src/attack-dialog.ts) against Godot's real
// dialog. Oracle: test/fixtures/godot-attack-dialog-goldens.json.gz, written by
// 40k/tools/parity/export_attack_dialog_goldens.gd (every Godot test save, every unit with an eligible
// melee target there; see its header). Per case: the plan it opens on (sections, assignments in
// resolution order, per-component targets, the labels and the order / display text), All to Target
// and Best Weapons with each target selected, Split… per section, and the confirm payload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createEngineContext } from '@w40k/engine/engine-context';
import { fightEligibleMeleeTargets } from '@w40k/engine/phases/fight';
import { AttackAssignmentModel } from '../src/attack-dialog.ts';
import { engineTables } from './support/cf-g01.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [k: string]: any };

/** Godot typed values the writer spells as {_type: ...} -> the dicts the engine state uses. */
function untype(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(untype);
  if (v !== null && typeof v === 'object') {
    const o = v as Dict;
    if (o._type === 'Vector2') return { x: o.x, y: o.y };
    const out: Dict = {};
    for (const k of Object.keys(o)) out[k] = untype(o[k]);
    return out;
  }
  return v;
}

// The writer spells floats with a '.', which JSON.parse reads as the same numbers (no non-finite values here).
const G = untype(JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-dialog-goldens.json.gz', import.meta.url))).toString('utf8'))) as Dict;

function open(c: Dict): { model: AttackAssignmentModel; state: Dict } {
  const state = structuredClone(G.states[c.save]) as Dict;
  const ctx = createEngineContext(engineTables(), { initialState: state as never });
  const targets: Dict = {};
  for (const tid of c.target_order as string[]) targets[tid] = c.targets[tid];
  return { model: new AttackAssignmentModel(ctx, state, c.unit_id, targets), state };
}

/** The AssignmentsDisplay RichTextLabel's parsed text (_update_assignments_display). */
function displayText(m: AttackAssignmentModel): string {
  const v = m.assignmentsView();
  let s = v.extra.map((l) => `${l}\n`).join('');
  if (v.total !== '') {
    s += v.total + (v.wasted !== '' ? `   ${v.wasted}` : '') + '\n';
    if (v.overkill !== '') s += `${v.overkill}\n`;
  }
  return s;
}

function snap(m: AttackAssignmentModel): Dict {
  const s = m.snapshot();
  return {
    groups: s.groups,
    assignments: s.assignments,
    order_rows: m.assignmentsView().rows.map((r) => r.text),
    summaries: m.groups.map((_, gi) => m.groupSummaryText(gi)),
    target_buttons: m.groups.map((_, gi) => m.groupTargetButtonText(gi)),
    display: displayText(m),
  };
}

function same(actual: Dict, golden: Dict, what: string): void {
  for (const k of ['groups', 'assignments', 'order_rows', 'summaries', 'target_buttons', 'display']) assert.deepEqual(actual[k], golden[k], `${what}: ${k}`);
}

const cases = G.cases as Dict[];

test('the golden covers attached units, multi-target activations, split sections and Extra Attacks', () => {
  assert.ok(cases.length >= 100, `${cases.length} cases`);
  assert.ok(cases.some((c) => Object.keys(c.open.component_targets).length > 1), 'an attached unit (several components)');
  assert.ok(cases.some((c) => c.target_order.length > 1), 'several eligible targets');
  assert.ok(cases.some((c) => c.open.groups.some((g: Dict) => g.split)), 'a plan that splits a section');
  assert.ok(cases.some((c) => c.open.extra_attacks > 0), 'Extra Attacks weapons');
});

for (const c of cases) {
  test(`${c.save} ${c.unit_id}`, () => {
    const { model, state } = open(c);
    // the eligible targets the engine's FightPhase port gives agree with Godot's (keys, in order)
    const ctx = createEngineContext(engineTables(), { initialState: state as never });
    assert.deepEqual(Object.keys(fightEligibleMeleeTargets(ctx, state as never, c.unit_id)), c.target_order, 'eligible targets');
    const o = c.open;
    assert.equal(model.title, o.title, 'title');
    assert.deepEqual(model.componentTargets, o.component_targets, 'component targets');
    assert.equal(model.eligibleCountText(), o.eligible_label, 'EligibleCountLabel');
    assert.equal(model.sittingOutText(), o.sitting_out, 'SittingOutNote');
    assert.equal(model.groupsHeaderText(), o.groups_header, 'GroupsHeader');
    assert.equal(model.componentsDisagreeOnTargets() ? 'This unit\'s sections are locked with different enemies — each can only attack what IT is in Engagement Range of, so a section may not follow the target picked above.' : '', o.split_note, 'SplitEngagementNote');
    assert.equal(model.extraAttacksWeapons.length, o.extra_attacks, 'Extra Attacks weapons');
    same(snap(model), o, 'open (Best Weapons plan)');
    (c.target_order as string[]).forEach((tid, ti) => {
      const a = open(c).model;
      a.selectTarget(tid);
      a.allToTarget();
      same(snap(a), c.all_to_target[ti], `All to Target ${tid}`);
      const b = open(c).model;
      b.selectTarget(tid);
      b.bestWeapons();
      same(snap(b), c.best[ti], `Best Weapons ${tid}`);
    });
    for (const gi of Object.keys(c.split)) {
      const s = open(c).model;
      s.toggleSplit(Number(gi));
      same(snap(s), c.split[gi], `Split… section ${gi}`);
    }
    const cm = open(c).model;
    const conf = cm.confirmAssignments() ?? [];
    const payload = conf.map((a) => ({ attacker: a.attacker, weapon: a.weapon, target: a.target, models: a.models ?? [], has_models: a.models !== undefined }));
    if (cm.regularWeaponCount === 0 && cm.extraAttacksWeapons.length > 0) {
      // Y4-20 (fixed in the board): Godot's _on_confirmed refuses Extra Attacks weapons alone (T3-3), so its golden
      // payload for a unit with ONLY Extra Attacks weapons (the Kill Rig) is empty and the unit can never fight. The
      // board sends those weapons instead: one assignment per Extra Attacks weapon, at an eligible target.
      assert.deepEqual(c.confirm, [], 'Godot: Extra Attacks alone refused');
      assert.equal(cm.warning, '');
      assert.deepEqual([...new Set(payload.map((a) => a.weapon))].length, cm.extraAttacksWeapons.length, 'every Extra Attacks weapon sent');
      for (const a of payload) assert.ok((c.target_order as string[]).includes(a.target), `${a.weapon} -> ${a.target}`);
    } else assert.deepEqual(payload, c.confirm, 'confirm payload');
  });
}
