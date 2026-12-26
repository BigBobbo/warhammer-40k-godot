// fixed: R1-5 — Scorched Earth's BURN_OBJECTIVE reaches the player and the AI. Faithful (Godot: MissionManager lost
// get_burnable_objectives_for_unit) the board offers no Burn button (shoot-all.test.ts pins it); with the fixed
// profile the engine answers real options (engine/src/missions/primary/burn.ts), so the board shows the Burn button and
// lists BURN_OBJECTIVE, and the AI's _evaluate_burn_objective_actions weighs it (burn_vp * 2 - shooting value).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rulesProfileChange } from '@w40k/engine/engine';
import { availableActionsFor, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';
import { evaluateBurnObjectiveActions } from '@w40k/ai/phases/shooting-actions';

const SHOOTER = 'U_CUSTODIAN_GUARD_D';

/** The smokescreen anchor (P2's Custodian Guard D can shoot) as a Scorched Earth game: an NML objective under its feet that P2 controls. */
function scorched(fixed: boolean): { s: ReturnType<typeof liveSessionFromBundle>; st: Dict } {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'smokescreen'), {
    seats: 'human',
    editEntry: fixed ? (e: Dict) => { for (const c of rulesProfileChange()) (e.meta as Dict).rules_profile = c.value; } : undefined,
  });
  const st = structuredClone(s.state) as Dict;
  const owner = Number(st.units[SHOOTER].owner);
  const pos = st.units[SHOOTER].models.find((m: Dict) => m.alive !== false && m.position).position;
  st.board.objectives = [...st.board.objectives, { id: 'obj_burn_test', position: { x: pos.x, y: pos.y }, zone: 'no_mans_land', radius_mm: 40 }];
  st.mission_manager = {
    ...st.mission_manager,
    current_mission: { ...(st.mission_manager?.current_mission ?? {}), id: 'scorched_earth', scoring_type: 'hold_and_burn', scoring_rules: { burn_nml_vp: 5, burn_enemy_vp: 10 } },
    objective_control_state: { ...(st.mission_manager?.objective_control_state ?? {}), obj_burn_test: owner },
  };
  return { s, st };
}

test('faithful: no Burn button, no BURN_OBJECTIVE offered (Godot)', () => {
  const { s, st } = scorched(false);
  assert.equal(F.shootingActionButtons(s.ctx, st, SHOOTER).burn, null);
});

test('fixed R1-5: the Burn button for the shooter, BURN_OBJECTIVE offered, and the AI weighs it', () => {
  const { s, st } = scorched(true);
  assert.ok(((st.meta as Dict).rules_profile?.fixed ?? []).includes('R1-5'), 'the fixed profile has R1-5');
  const b = F.shootingActionButtons(s.ctx, st, SHOOTER);
  assert.ok(b.burn, 'Burn button');
  // the best of the burnable objectives (the first at equal VP): the recording's own NML objectives the guard holds count too
  assert.match(b.burn!.label, /^BURN obj_\w+ \(NML, \+5 VP\)$/);
  assert.equal(b.burn!.action.type, 'BURN_OBJECTIVE');
  const offered = availableActionsFor(s.ctx, st).actions.filter((a) => a.type === 'BURN_OBJECTIVE' && a.actor_unit_id === SHOOTER);
  assert.ok(offered.some((a) => a.objective_id === 'obj_burn_test' && a.burn_vp === 5), JSON.stringify(offered.map((a) => a.objective_id)));
  assert.ok(offered.some((a) => a.objective_id === b.burn!.action.objective_id), 'the button is one of the offered burns');
  const lines: string[] = [];
  const pick = evaluateBurnObjectiveActions({ log: (l: string) => lines.push(l) } as never, st, new Map([['BURN_OBJECTIVE', offered]]), Number(st.units[SHOOTER].owner));
  assert.match(lines.join('\n'), /\[BurnObjective\] .* obj_burn_test: burn_vp=5/);
  // the pick follows Godot's weighing: burn when burn_vp * 2 beats the unit's shooting value
  const sv = Number(/shooting_value=([0-9.]+)/.exec(lines[0])![1]);
  if (10 - sv > 0) assert.ok(offered.some((a) => a.objective_id === pick.objective_id), 'a burn is picked');
  else assert.deepEqual(pick, {});
  // an objective worth enough VP is always burned over a shot
  const rich = [{ ...offered.find((a) => a.objective_id === 'obj_burn_test')!, burn_vp: Math.ceil(sv) + 1 }];
  const pick2 = evaluateBurnObjectiveActions({ log: () => undefined } as never, st, new Map([['BURN_OBJECTIVE', rich]]), 2);
  assert.equal(pick2.type, 'BURN_OBJECTIVE');
  assert.equal(pick2.objective_id, 'obj_burn_test');
});
