// getEligibleTargets on Godot's _snap_board_unengaged copy with { visibilityBoard: board }
// (visibility read from the board itself, where the tracked-state epoch memo applies) answers
// exactly what it answers with the copy alone, and leaves the board exactly as the copy-only
// call does (the copy's loadout stamps stay on the copy). FIRE OVERWATCH offers use it.
// Checked on recorded game states, every unit as the actor, with some units forced engaged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createAttackEnv } from '../src/attack/env.ts';
import { snapBoardUnengaged } from '../src/attack/overwatch.ts';
import { cloneValue } from '../src/core/index.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../src/rules/attached.ts';
import { getEligibleTargets } from '../src/rules/targeting.ts';
import { engineContextFor, fromBundle, nodeLoadoutContext, stateHash } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const BUNDLES = ['g03_cvo_disruption_vs_purge_the_foe_2_4003', 'g12_ovo_take_and_hold_vs_disruption_1_4012'];

test('visibilityBoard: same targets and same side effects as get_eligible_targets on _snap_board_unengaged alone (every unit, recorded states, engaged units forced)', () => {
  let compared = 0;
  let nonEmpty = 0;
  for (const name of BUNDLES) {
    const bundle: Obj = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/replay/${name}.json.gz`, import.meta.url))).toString('utf8'));
    const ctx = engineContextFor(fromBundle(bundle, name));
    for (const k of ['300', '500', '700']) {
      const snap = bundle.snapshots[k];
      if (snap === undefined) continue;
      const board = cloneValue(snap) as Obj;
      // Force a few units engaged so the engaged-shooter rules (pistols, Big Guns Never Tire) are exercised.
      const ids = Object.keys(board.units);
      ids.forEach((id, i) => {
        if (i % 3 === 0) board.units[id].flags = { ...(board.units[id].flags ?? {}), in_engagement: true };
      });
      const env = createAttackEnv(ctx, board, nodeLoadoutContext());
      const twin = cloneValue(board) as Obj;
      const envTwin = createAttackEnv(ctx, twin, nodeLoadoutContext());
      for (const uid of ids) {
        const comps = attachedUnitComponentIds(attachedUnitTargetId(uid, board), board).map(String);
        const viaCopy = getEligibleTargets(uid, snapBoardUnengaged(twin, comps), envTwin.targeting);
        const viaOption = getEligibleTargets(uid, snapBoardUnengaged(board, comps), env.targeting, false, null, { visibilityBoard: board });
        assert.deepEqual(viaOption, viaCopy, `${name}@${k} ${uid}`);
        // The snap-shooting call shape (Y3's keysOnly + visibilityBoard): same eligible keys, in order.
        const keysOnly = getEligibleTargets(uid, snapBoardUnengaged(board, comps), env.targeting, false, null, { keysOnly: true, visibilityBoard: board });
        assert.deepEqual(Object.keys(keysOnly), Object.keys(viaCopy), `${name}@${k} ${uid} keysOnly`);
        compared += 1;
        if (Object.keys(viaCopy).length > 0) nonEmpty += 1;
      }
      assert.equal(stateHash(board), stateHash(twin), `${name}@${k}: same side effects as the copy-only call`);
      assert.deepEqual(board, twin, `${name}@${k}: same board, field for field`);
    }
  }
  assert.ok(compared > 100 && nonEmpty > 10, `compared ${compared}, with targets ${nonEmpty}`);
});
