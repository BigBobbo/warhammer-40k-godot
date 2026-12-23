// WHERE D'YA FINK YOU'RE GOING? (Codex: Orks 11e, Da Big Hunt) forces the fleeing unit's desperate escape; the
// phase then logs its hazard rolls (MovementPhase._ork11e_log_where_dya_fink_hazards, MovementPhase.gd:6809-6823):
// a dice_log entry {type: "Desperate escape (WHERE D'YA FINK?)", rolls, result} and a GameEventLog line for the
// fleeing unit's owner. Scenario ork11e_where_dya_fink step 28 expects 5 rolls (one per Allarus model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario } from './support/scenarios/harness.ts';

type Dict = { [k: string]: any };

test("WHERE D'YA FINK: the forced desperate escape writes its hazard rolls to the dice log and the owner's game log", () => {
  const run = new ScenarioRun({ id: 'wdf', fixture: 'ork11e_orks_reactive', rng_seed: 42, transition_to_phase: 7, steps: [] } as unknown as Scenario, null);
  const st = run.state as Dict;
  st.units.U_BEAST_SNAGGA_BOYZ_A.flags = { ...(st.units.U_BEAST_SNAGGA_BOYZ_A.flags ?? {}), ork11e_where_dya_fink: true };
  const lines: string[] = [];
  const keep = (m: unknown): void => { lines.push(typeof m === 'function' ? String((m as () => unknown)()) : String(m)); };
  (run.ctx as Dict).logger = { debug: () => undefined, info: keep, warn: () => undefined, error: () => undefined };
  const r = run.execute({ type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1 }) as Dict;
  assert.equal(r.success, true, String(r.error ?? ''));
  const mv = st.phase_state.movement as Dict;
  const md = mv.active_moves.U_ALLARUS_CUSTODIANS_A as Dict;
  assert.equal(md.fall_back_mode, 'desperate_escape');
  assert.equal(md.fall_back_mode_forced_by, "WHERE D'YA FINK YOU'RE GOING?");
  const entries = (mv.dice_log as Dict[]).filter((d) => String(d.type).startsWith("Desperate escape (WHERE D'YA FINK?)"));
  assert.equal(entries.length, 1);
  const alive = (st.units.U_ALLARUS_CUSTODIANS_A.models as Dict[]).length;
  assert.equal(entries[0].rolls.length, 5, 'one hazard roll per Allarus model');
  assert.equal(alive, 5);
  assert.equal(entries[0].unit_name, 'Allarus Custodians');
  assert.match(entries[0].result, /^\d+ failed — \d+ mortal wound\(s\)$/);
  assert.ok(lines.some((l) => /^\[GameEventLog P1\] WHERE D'YA FINK YOU'RE GOING\?: Allarus Custodians must make a desperate escape — hazard rolls \[.*\] — \d+ failed, \d+ mortal wound\(s\)$/.test(l)), lines.filter((l) => l.includes('FINK')).join('\n'));
});
