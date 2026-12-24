// The deployment-ending placement through NetBoardSession (the game app's board session): its trial
// enters FIRST_TURN_ROLLOFF, whose onEnter seeds the phase RNG (initRng -> ctx.seeds.make()). The
// trial context had `new SeedSource()` with no seed, so the trial threw "SeedSource: no seed
// available" and the board refused every placement of the last unit (web Orks vs Custodes play-test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, NetBoardSession } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import * as S from '../src/setup.ts';
import { armyText, setupTables } from './support/tables.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [k: string]: any };

const inside = (poly: Dict[], x: number, y: number): boolean => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};

/** A DEPLOY_UNIT the given session accepts in the owner's zone (grid search), or null. */
function placement(trial: (a: Dict[]) => { valid: boolean }, state: Dict, unitId: string): Dict | null {
  const p = state.units[unitId].owner;
  const poly = state.board.deployment_zones.find((z: Dict) => z.player === p).poly;
  for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) {
    if (!inside(poly, x, y)) continue;
    const a = S.deployAction(state, unitId, x * 40, y * 40);
    if (trial([a]).valid) return a;
  }
  return null;
}

test('NetBoardSession: the last DEPLOY_UNIT of deployment is accepted by the trial (no seed error) and lands in FIRST_TURN_ROLLOFF', () => {
  const T = setupTables();
  const lay = S.setupOptions(T).layoutsFor('take_and_hold', 'disruption')[0];
  const { session: room } = S.newGameSession(T, {
    armies: { 1: { name: 'orks_taktikal', text: armyText('orks_taktikal') }, 2: { name: 'adeptus_custodes', text: armyText('adeptus_custodes') } },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: lay.deployments[0],
    terrain: lay.id,
    seed: 4242,
  });
  const s: LiveSession = room;
  // Drive the room until one unit is left to deploy (reserves for anything that does not fit).
  for (let i = 0; i < 200; i++) {
    const av = availableActionsFor(s.ctx, s.state).actions;
    const deps = av.filter((a) => a.type === 'DEPLOY_UNIT');
    const undeployed = new Set(deps.map((a) => String(a.unit_id)));
    if (s.phase === 1 && deps.length > 0 && Object.values(s.state.units as Dict).filter((u) => u.status === 0).length === 1 && undeployed.size === 1) break;
    let act: Dict | undefined;
    if (deps.length > 0) act = placement((a) => s.trial(a), s.state, String(deps[0].unit_id)) ?? S.deploymentExtras(s, s.state, String(deps[0].unit_id))[0];
    else act = av.find((a) => /CONFIRM|ROLL|CHOOSE|END_/.test(a.type));
    if (act?.type === 'CONFIRM_FORMATIONS' && !s.trial([act]).valid) act = av.filter((a) => a.type === 'DESIGNATE_WARLORD').find((w) => s.trial([w, act!]).valid) ?? act;
    assert.ok(act, `stuck in phase ${s.phase}`);
    const { description: _d, ...clean } = act!;
    assert.ok(s.dispatch(clean).success, String(clean.type));
  }
  assert.equal(s.phase, 1, 'still in DEPLOYMENT');
  const last = Object.keys(s.state.units).find((id) => s.state.units[id].status === 0)!;
  assert.ok(last, 'one unit left to deploy');
  // The game app's board session over that state.
  const client = { state: structuredClone(s.state) as Dict | null, decisions: new Map(), submit() {}, decide() {} };
  const net = new NetBoardSession(client as never, T as never, Number(s.state.units[last].owner));
  const a = placement((x) => net.trial(x), client.state!, last);
  assert.ok(a, `the board accepts a placement for the last unit ${last}`);
  const ts = net.trialState([a!]);
  assert.equal(ts.verdict.valid, true, ts.verdict.reason);
  assert.equal(Number(ts.state.meta.phase), 13, 'the trial reaches FIRST_TURN_ROLLOFF');
});
