// REVIVE-SPOT and RULE-MOVE-END (.llm/defect-fix-plan.md): a model that heals back is set up clear of the others (01.02.03), and a move
// made by a rule does not end in a wall (13.06.01) or on another model (03.01).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { heal } from '../src/codex/heal.ts';
import { healDiffs } from '../src/codex/orks/abilities.ts';
import { healUnitDiffs } from '../src/codex/orks/stratagems/movement.ts';
import { autoFallBackDiffs } from '../src/codex/space_marines/abilities-b-effects.ts';
import { cloneValue } from '../src/core/diff.ts';
import { applyStateChanges } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { DEFAULT_SETTINGS } from '../src/engine/context.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import { modelOverlapsAnyWall, modelsOverlapPx, terrainFeatures } from '../src/phases/setup/placement.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { validateReactiveMove } from '../src/rules/reactive-move.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
const SAVE = new URL('../../../../40k/tests/saves/audit_baseline_postdeploy.w40ksave', import.meta.url);
const data = nodeEngineData();

function table(fixed: 'REVIVE-SPOT' | 'RULE-MOVE-END' | null) {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as Dict;
  delete st._serialization;
  const ctx = createEngineContext(data, { initialState: st as State, rng: { testModeSeed: 1, counter: 0 } } as never, { settings: { ...DEFAULT_SETTINGS, godotDefects: fixed ? godotDefectsWithout(fixed) : GODOT_FAITHFUL } });
  const units = Object.values(st.units as Dict) as Dict[];
  // a unit of several models that stands alone, and somebody to stand on
  const foot = (owner: number): Dict => units.find((u) => u.owner === owner && u.status === 2 && u.models[0].position && u.meta.keywords.includes('INFANTRY') && (owner === 2 || u.models.length === 4))!;
  const hit = (u: Dict): Dict | undefined => u.models.find((m: Dict) => m.alive && m.position && units.some((x) => x.models.some((o: Dict) => o !== m && o.alive !== false && o.position && !x.embarked_in && modelsOverlapPx(m, o))));
  return { st, ctx, units, foot, hit, env: { ctx, state: st } as never };
}

/** One model has fallen, and a friend of another unit has walked onto the place. */
function wake(fixed: boolean) {
  const t = table(fixed ? 'REVIVE-SPOT' : null);
  const u = t.foot(1);
  const last = u.models.at(-1) as Dict;
  last.alive = false;
  last.current_wounds = 0;
  const other = t.units.find((x) => x.owner === 1 && x !== u && x.status === 2 && !x.embarked_in && x.models[0].position)!;
  other.models[0].position = { ...last.position };
  const h = heal(t.env, t.st, u.id, 1, () => healDiffs(t.st, u.id, 1));
  assert.equal(h.revived, 1);
  applyStateChanges(t.st as never, h.diffs);
  assert.equal(last.alive, true);
  return { clash: t.hit(u) !== undefined };
}
test('GODOT DEFECT REVIVE-SPOT (faithful): the model wakes on top of another', () => assert.equal(wake(false).clash, true));
test('REVIVE-SPOT fixed (new games): it is set up clear of everybody', () => assert.equal(wake(true).clash, false));

/** A foot unit walks onto the middle of a wall. */
function ends(fixed: boolean): string[] {
  const t = table(fixed ? 'RULE-MOVE-END' : null);
  const u = t.foot(2);
  const from = Object.fromEntries((u.models as Dict[]).map((m, i) => [`${u.id}:${i}`, { x: m.position.x, y: m.position.y }]));
  const m = u.models[0] as Dict;
  let spot: Dict | null = null;
  for (let x = 40; x < 1720 && !spot; x += 10) for (let y = 40; y < 2360 && !spot; y += 10) if (modelOverlapsAnyWall(t.ctx, t.st as never, m, { x, y }, 0, []) && !modelOverlapsAnyWall(t.ctx, t.st as never, m, { x, y }, 0, u.meta.keywords)) spot = { x, y };
  assert.ok(spot, `a wall among ${terrainFeatures(t.st as never).length} pieces`);
  const to = { ...cloneValue(from), [`${u.id}:0`]: spot };
  const said = validateReactiveMove({ ctx: t.ctx, state: t.st, eng: { isUnitEngaged: () => false } } as never, 'normal', u.id, from as never, to as never, 100, {} as never, t.st);
  return (said.violations as string[]).filter((v) => /terrain/.test(v));
}
test('GODOT DEFECT RULE-MOVE-END (faithful): INFANTRY may end such a move in a wall', () => assert.deepEqual(ends(false), []));
test('RULE-MOVE-END fixed (new games): nobody may', () => assert.equal(ends(true).length, 1));

/** Two foes face each other; a friend stands right where the straight way back ends. */
function back(fixed: boolean) {
  const t = table(fixed ? 'RULE-MOVE-END' : null);
  const [me, foe] = [t.foot(2), t.foot(1)];
  for (const u of t.units) for (const m of u.models) m.position = null; // an empty table but for the three
  for (const u of [me, foe]) u.models.forEach((m: Dict, i: number) => { m.alive = i === 0; });
  me.models[0].position = { x: 880, y: 1200 };
  foe.models[0].position = { x: 880, y: 1120 };
  const friend = t.units.find((x) => x.owner === 2 && x !== me && x.models.length === 1 && x.status === 2)!;
  Object.assign(friend.models[0], { position: { x: 880, y: 1200 + 6 * 40 }, alive: true });
  t.st.board.terrain_features = [];
  const d = autoFallBackDiffs(t.env, me.id, 6);
  applyStateChanges(t.st as never, d.diffs);
  return { moved: d.moved, clash: modelsOverlapPx(me.models[0], friend.models[0]) };
}
test('GODOT DEFECT RULE-MOVE-END (faithful): Tactical Fluidity falls back onto a friend', () => assert.deepEqual(back(false), { moved: 6, clash: true }));
test('RULE-MOVE-END fixed (new games): it stops short of the friend', () => { const b = back(true); assert.equal(b.clash, false); });

/** One of two men fell in the middle of a wall (he stood there or fought there), the other stands clear beside it. Where does the fallen one come back? */
function wakeInWall(fixed: boolean): boolean {
  const t = table(fixed ? 'RULE-MOVE-END' : null);
  const u = t.units.find((x) => x.models.length > 1 && x.status === 2 && x.models[0].position && x.meta.keywords.includes('INFANTRY') && !x.meta.keywords.includes('CHARACTER'))!;
  for (const x of t.units) for (const m of x.models) m.position = null;
  const [up, down] = u.models as Dict[];
  u.models.forEach((m: Dict, i: number) => { m.alive = i === 0; });
  const walled = (m: Dict, p: Dict): boolean => modelOverlapsAnyWall(t.ctx, t.st as never, m, p as never, 0, []);
  let found = false;
  for (let x = 200; x < 1560 && !found; x += 10) for (let y = 200; y < 2200 && !found; y += 10) {
    if (walled(down, { x, y }) && !modelOverlapsAnyWall(t.ctx, t.st as never, down, { x, y }, 0, u.meta.keywords) && !walled(up, { x: x + 80, y })) {
      Object.assign(down, { position: { x, y }, current_wounds: 0 });
      up.position = { x: x + 80, y };
      found = true;
    }
  }
  assert.ok(found, 'a wall with room beside it');
  up.current_wounds = up.wounds;
  const h = healUnitDiffs(t.env, u.id, 1);
  assert.equal(h.revived, 1);
  applyStateChanges(t.st as never, h.diffs);
  return walled(down, down.position);
}
test('GODOT DEFECT RULE-MOVE-END (faithful): INFANTRY may come back in a wall', () => assert.equal(wakeInWall(false), true));
test('RULE-MOVE-END fixed (new games): they come back beside it', () => assert.equal(wakeInWall(true), false));
