// snapShootingTargets11e on a stamp-safe view (data/loadout/view.ts stampSafeView) reads visibility
// from the view's source state (stampSafeViewSource), which may be the tracked live state. Godot runs
// the query on GameState.create_snapshot(), a full deep copy. Checked on recorded game states, every
// unit as the shooter: the targets equal those on a full deep copy, and the source state is left
// byte-identical (the view's loadout stamps stay on its copies; visibility writes nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createAttackEnv } from '../src/attack/env.ts';
import { snapShootingTargets11e } from '../src/attack/overwatch.ts';
import { cloneValue } from '../src/core/index.ts';
import { stampSafeView, stampSafeViewSource } from '../src/data/loadout/view.ts';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const BUNDLES = ['g03_cvo_disruption_vs_purge_the_foe_2_4003', 'g12_ovo_take_and_hold_vs_disruption_1_4012'];

test('snap targets on a stamp-safe view (visibility from its source) = on a full deep copy; the source is left unchanged', () => {
  let compared = 0;
  let nonEmpty = 0;
  for (const name of BUNDLES) {
    const bundle: Obj = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/replay/${name}.json.gz`, import.meta.url))).toString('utf8'));
    const ctx = engineContextFor(fromBundle(bundle, name));
    for (const k of ['200', '300', '400', '500', '600', '700']) {
      const snap = bundle.snapshots[k];
      if (snap === undefined) continue;
      const live = cloneValue(snap) as Obj;
      const before = JSON.stringify(live);
      for (const uid of Object.keys(live.units)) {
        const view = stampSafeView(live);
        if (view !== live) assert.equal(stampSafeViewSource(view), live);
        const got = snapShootingTargets11e(createAttackEnv(ctx, view, nodeLoadoutContext()), uid, view);
        const deep = cloneValue(live) as Obj; // Godot's create_snapshot()
        const want = snapShootingTargets11e(createAttackEnv(ctx, deep, nodeLoadoutContext()), uid, deep);
        assert.deepEqual(got, want, `${name}@${k} ${uid}`);
        compared++;
        if (want.length > 0) nonEmpty++;
      }
      assert.equal(JSON.stringify(live), before, `${name}@${k}: the source state was written`);
    }
  }
  assert.ok(compared > 100 && nonEmpty > 10, `${compared} shooters compared, ${nonEmpty} with targets`);
});
