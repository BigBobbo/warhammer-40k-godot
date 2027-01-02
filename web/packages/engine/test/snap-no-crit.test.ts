// SNAP-CRIT (.llm/defect-fix-plan.md): the 6s that hit in snap shooting are not critical hits (15.09), so Fire Overwatch sets off
// no [LETHAL HITS] or [SUSTAINED HITS].
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '../src/replay/index.ts';
import { SeedSource } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { FIXED_DEFECT_IDS } from '../src/engine/defects.ts';
import { resolveOverwatchShooting } from '../src/attack/overwatch.ts';
import { previewEnv } from '../src/preview/shooting.ts';
import { GodotRng } from '../src/rng/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dumped state JSON
type Obj = { [k: string]: any };
const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/g70-busta-out-of-reach-seq145.json.gz', import.meta.url))).toString()) as Obj;
const [WAGON, FOE] = ['U_BATTLEWAGON_A', 'U_ALLARUS_CUSTODIANS_A'];

/** 200 Overwatch volleys of the Battlewagon; what its to-hit rolls came to. */
function volleys(defect: string): { hits: number; sixes: number; crits: number; auto: number; extra: number } {
  const state = cloneValue(D.before.state) as Obj;
  state.meta.rules_profile = { fixed: FIXED_DEFECT_IDS.filter((id) => id !== defect) };
  state.board.terrain_features = [];
  for (const u of Object.values(state.units) as Obj[]) {
    if (u.id !== WAGON && u.id !== FOE) u.status = 0;
    u.attached_to = null;
    u.models.forEach((m: Obj, i: number) => { m.alive = u.id === WAGON || u.id === FOE; m.position = m.alive ? { x: (20 + i * 2) * 40, y: (u.id === WAGON ? 20 : 34) * 40 } : null; });
  }
  // every gun of the wagon with both abilities
  for (const w of state.units[WAGON].meta.weapons as Obj[]) Object.assign(w, { special_rules: 'lethal hits, sustained hits 1', keywords: ['LETHAL HITS', 'SUSTAINED HITS 1'], abilities: [{ id: 'lethal_hits' }, { id: 'sustained_hits', x: 1 }] });
  const ctx = engineContextFor({ initialState: cloneValue(state) } as never, { seeds: new SeedSource({ testModeSeed: 1509, counter: 0 }) } as never);
  const n = { hits: 0, sixes: 0, crits: 0, auto: 0, extra: 0 };
  for (let i = 0; i < 200; i++) {
    const board = cloneValue(state) as Obj;
    const r = resolveOverwatchShooting(previewEnv(ctx, board), WAGON, FOE, board, new GodotRng(BigInt(1000 + i))) as Obj;
    for (const d of r.dice as Obj[]) {
      if (d.context === 'to_hit') { n.hits += d.successes; n.sixes += (d.rolls_raw as number[]).filter((x) => x === 6).length; n.crits += d.critical_hits; n.extra += d.sustained_bonus_hits ?? 0; }
      if (d.context === 'to_wound') n.auto += d.lethal_hits_auto_wounds ?? 0;
    }
  }
  return n;
}

test('a snap shot hits on 6s, and those hits are not critical', () => {
  const now = volleys('');
  assert.ok(now.sixes > 100, `enough dice to tell: ${now.sixes} sixes`);
  assert.equal(now.hits, now.sixes);
  assert.deepEqual([now.crits, now.auto, now.extra], [0, 0, 0]);
});

test('with the Godot defect every snap hit is critical: Lethal and Sustained Hits come of it', () => {
  const old = volleys('SNAP-CRIT');
  assert.equal(old.crits, old.sixes);
  assert.equal(old.auto, old.sixes);
  assert.equal(old.extra, old.sixes);
});
