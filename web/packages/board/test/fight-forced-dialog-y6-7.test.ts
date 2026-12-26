// GODOT DEFECT Y6-7 (faithful), the board side: a fight forced by an Engaging Consolidation (12.08) is not in the engine's
// offers while it runs, but Godot's FightController opens the AttackAssignmentDialog on attack_assignment_required, not
// from the list. cf_g01 phone seq 505 (engine/test/fixtures/ai2-fight-stall-seq505.json.gz): P2's Wazdakka Gutsmek is the
// running forced fighter, the offers are P1's CONSOLIDATE / END_CONSOLIDATION only; the board had no attack dialog for
// P2, whose attack_assignment decision the room waited on (the stall).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '@w40k/engine/replay';
import * as F from '../src/flows.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON

function at(fixed: boolean): { ctx: O; st: O; offers: O[] } {
  const d = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/ai2-fight-stall-seq505.json.gz', import.meta.url))).toString('utf8')) as O;
  const st = structuredClone(d.state) as O;
  st.meta.rules_profile = { fixed: fixed ? ['Y6-7'] : [] };
  const ctx = engineContextFor({ initialState: st as never }) as unknown as O;
  return { ctx, st, offers: ctx.registry.get(10).availableActions(ctx, st) as O[] };
}

test('Y6-7 faithful: the running forced fighter gets its attack dialog though the offers hide it', () => {
  const { ctx, st, offers } = at(false);
  assert.ok(!offers.some((a) => a.type === 'ASSIGN_ATTACKS_UI'), 'Godot\'s list: no ASSIGN_ATTACKS_UI');
  assert.deepEqual(F.fightAttackTargets(ctx as never, st, offers), { fighter: 'U_WAZDAKKA_GUTSMEK_A', targets: ['U_CUSTODIAN_GUARD_D'] });
});

test('Y6-7 fixed: the engine offers the attacks, the dialog opens from the offer', () => {
  const { ctx, st, offers } = at(true);
  assert.ok(offers.some((a) => a.type === 'ASSIGN_ATTACKS_UI' && a.unit_id === 'U_WAZDAKKA_GUTSMEK_A'));
  assert.deepEqual(F.fightAttackTargets(ctx as never, st, offers), { fighter: 'U_WAZDAKKA_GUTSMEK_A', targets: ['U_CUSTODIAN_GUARD_D'] });
});

test('no running fighter, no dialog (the Consolidate step itself)', () => {
  const { ctx, st, offers } = at(false);
  st.phase_state.fight.active_fighter_id = '';
  assert.equal(F.fightAttackTargets(ctx as never, st, offers), null);
});
