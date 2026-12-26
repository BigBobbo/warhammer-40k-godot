// GODOT DEFECT D-VS-1 at the shooter gate (ShootingPhase._can_unit_shoot), faithful and fixed.
// Godot lets an engaged non-MONSTER/VEHICLE unit shoot only when it has a [PISTOL]. At 11e the Orks' Slugga is a
// [CLOSE-QUARTERS] weapon (24.27: [PISTOL] is [CLOSE-QUARTERS]), so engaged Boyz are never offered SELECT_SHOOTER.
// Fixed (10.06 close-quarters shooting, docs/rules/40k_11th_edition_core_rules.txt:1522-1531): an engaged unit with a
// [CLOSE-QUARTERS] weapon (or a codex close-quarters grant) can be selected and shoots it at the unit it is engaged with.
// Data: ork11e_orks_active (Orks P1 vs Custodes P2), terrain cleared and units placed by hand (TEST SETUP).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScenarioRun } from './support/scenarios/harness.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { generateWeaponId } from '../src/data/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [k: string]: any };
const IN = 40;
const BOYZ = 'U_BOYZ_B';
const TARGET = 'U_CUSTODIAN_GUARD_C';

/** The engaged Boyz (base to base above the Custodian Guard Gamma) at the start of the Orks' Shooting phase. */
function engagedBoyz(fixed: boolean): { r: ScenarioRun; st: Dict } {
  const r = new ScenarioRun({ id: 'w13-dvs1', fixture: 'ork11e_orks_active', rng_seed: 1, steps: [] } as never);
  const run = r as unknown as { ctx: Dict; state: Dict };
  const st = run.state;
  if (st.board) for (const k of Object.keys(st.board)) if (/terrain/i.test(k) && Array.isArray(st.board[k])) st.board[k] = [];
  let n = 0;
  for (const u of Object.values<Dict>(st.units)) {
    const x0 = u.owner === 1 ? 1 * IN : 43 * IN;
    for (const m of u.models ?? []) if (m.position) m.position = { x: x0, y: (2 + (n++ % 50)) * IN + 0.5 * IN };
  }
  const place = (uid: string, x0: number, y: number, gap: number): void => {
    let i = 0;
    for (const m of st.units[uid].models) if (m.alive !== false && m.position) m.position = { x: (x0 + gap * i++) * IN, y: y * IN };
  };
  place(TARGET, 18, 20, 2);
  place(BOYZ, 17, 18.4, 1.5);
  if (fixed) {
    st.meta.rules_profile = { fixed: ['D-VS-1'] };
    withGodotDefectsFixed(run.ctx as never, 'D-VS-1');
  }
  r.transition(8);
  return { r, st: run.state };
}
const selectable = (r: ScenarioRun, st: Dict): boolean =>
  availableActions(shootingFor((r as unknown as { ctx: Dict }).ctx as never, st as never, null)).some((a) => a.type === 'SELECT_SHOOTER' && a.actor_unit_id === BOYZ);

test('faithful (Godot, D-VS-1): engaged Boyz with only [CLOSE-QUARTERS] Sluggas cannot be selected to shoot', () => {
  const { r, st } = engagedBoyz(false);
  assert.equal(Number(st.meta.phase), 8);
  assert.equal(st.units[BOYZ].flags.in_engagement, true, 'the Boyz are engaged (phase-enter engagement flags)');
  assert.equal(selectable(r, st), false);
});

// fixed: D-VS-1. 10.06: an engaged unit can shoot its [CLOSE-QUARTERS] weapons at the units it is engaged with.
test('fixed: D-VS-1 (10.06: the engaged Boyz are selected and assign their Sluggas to the Custodian Guard they fight)', () => {
  const { r, st } = engagedBoyz(true);
  assert.equal(st.units[BOYZ].flags.in_engagement, true);
  assert.equal(selectable(r, st), true, 'SELECT_SHOOTER offered for the engaged Boyz');
  const sel = r.execute({ type: 'SELECT_SHOOTER', actor_unit_id: BOYZ });
  assert.equal(sel.success, true, JSON.stringify(sel.errors ?? sel.error));
  // the Unit Selected To Shoot stratagem window (not under test): declined
  const dec = r.execute({ type: 'DECLINE_WINDOW_STRATAGEM', player: 1 });
  assert.equal(dec.success, true, JSON.stringify(dec.errors ?? dec.error));
  const slugga = generateWeaponId('Slugga', 'Ranged');
  const T = shootingFor((r as unknown as { ctx: Dict }).ctx as never, r.state as never, null).targeting as Dict;
  const uw = T.getUnitWeapons(BOYZ, r.state) as Dict;
  const ids = Object.keys(uw).filter((k) => uw[k].includes(slugga));
  assert.ok(ids.length > 0, 'Slugga bearers');
  const as = r.execute({ type: 'ASSIGN_TARGET', actor_unit_id: BOYZ, payload: { weapon_id: slugga, target_unit_id: TARGET, model_ids: ids } });
  assert.equal(as.success, true, JSON.stringify(as.errors ?? as.error));
});
