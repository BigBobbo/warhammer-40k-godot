// Phase 5.4: a new game built in the board (MainMenu picks), driven through
// every setup phase on the live engine to the first COMMAND; save / load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import * as S from '../src/setup.ts';
import { armyText, setupTables } from './support/tables.ts';

import type { Dict } from '../src/flows.ts';

function newGame(seed = 4242) {
  const T = setupTables();
  const o = S.setupOptions(T);
  const lay = o.layoutsFor('take_and_hold', 'disruption')[0];
  return S.newGameSession(T, {
    armies: { 1: { name: 'adeptus_custodes', text: armyText('adeptus_custodes') }, 2: { name: 'orks', text: armyText('orks') } },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: lay.deployments[0],
    terrain: lay.id,
    seed,
  });
}

const inside = (poly: Dict[], x: number, y: number): boolean => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};

/** A legal DEPLOY_UNIT in the owner's zone (grid search with engine trials), else the reserves extra. */
export function deployOrReserve(s: LiveSession, unitId: string): Dict {
  const p = s.state.units[unitId].owner;
  const poly = s.state.board.deployment_zones.find((z: Dict) => z.player === p).poly;
  for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) {
    if (!inside(poly, x, y)) continue;
    const a = S.deployAction(s.state, unitId, x * 40, y * 40);
    if (s.trial([a]).valid) return a;
  }
  const r = S.deploymentExtras(s, s.state, unitId)[0];
  assert.ok(r, `no legal deployment or reserves for ${unitId}`);
  return r;
}

function drive(s: LiveSession): string[] {
  const seen: string[] = [];
  for (let i = 0; i < 120 && s.phase !== 6; i++) {
    const av = availableActionsFor(s.ctx, s.state).actions;
    const dep = av.find((a) => a.type === 'DEPLOY_UNIT');
    // SCOUT (phase 4) lists BEGIN_/SKIP_SCOUT_MOVE per eligible unit (the Custodes list's
    // Witchseeker Squads have Scouts 7"); the driver declines each one.
    let act: Dict | undefined = dep ? deployOrReserve(s, String(dep.unit_id)) : av.find((a) => /CONFIRM|ROLL|CHOOSE|END_|SKIP_SCOUT_MOVE/.test(a.type));
    if (act?.type === 'CONFIRM_FORMATIONS' && !s.trial([act]).valid) act = av.filter((a) => a.type === 'DESIGNATE_WARLORD').find((w) => s.trial([w, act!]).valid) ?? act;
    assert.ok(act, `stuck in phase ${s.phase}: ${av.map((a) => a.type).join()}`);
    const { description: _d, ...clean } = act!;
    const r = s.dispatch(clean);
    assert.ok(r.success, `${clean.type}: ${r.error}`);
    seen.push(String(clean.type));
  }
  return seen;
}

test('setup options come from the engine tables (dispositions, deployments, layouts for a matchup)', () => {
  const o = S.setupOptions(setupTables());
  assert.deepEqual(o.dispositions.map((d) => d.id), ['take_and_hold', 'purge_the_foe', 'reconnaissance', 'priority_assets', 'disruption']);
  assert.ok(o.deployments.some((d) => d.id === 'hammer_anvil'));
  const l = o.layoutsFor('take_and_hold', 'disruption');
  assert.deepEqual(l.map((x) => x.id), ['a', 'b', 'c'].map((x) => `ec14_take_and_hold_vs_disruption_${x}`), 'the official boards of the matchup');
});

test('new game -> FORMATIONS -> roll-off -> deployment (engine-validated) -> first-turn roll-off -> COMMAND; save / load replays it', () => {
  const { session: s, problems } = newGame();
  assert.deepEqual(problems, []);
  assert.equal(s.phase, 0, 'FORMATIONS entered');
  assert.equal(s.state.board.objectives.length, 6, 'page 15 of the Event Companion: two home, two expansion, two central');
  assert.deepEqual(s.state.meta.dispositions_11e, { '1': 'take_and_hold', '2': 'disruption' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  assert.ok(Object.values(s.state.units).every((u: any) => u.status === 0), 'every unit undeployed');
  // an illegal deployment: outside the zone
  const seen = drive(s);
  assert.equal(s.phase, 6, 'reached the first COMMAND');
  for (const t of ['CONFIRM_FORMATIONS', 'ROLL_OFF_DEPLOYMENT', 'CHOOSE_DEPLOYMENT', 'DEPLOY_UNIT', 'ROLL_OFF_FIRST_TURN', 'CONFIRM_FIRST_TURN']) assert.ok(seen.includes(t), `${t} in ${seen.join()}`);
  // the armies have Scouts units: their moves are offered, and declined, in SCOUT
  assert.ok(seen.includes('SKIP_SCOUT_MOVE'), `SKIP_SCOUT_MOVE in ${seen.join()}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  assert.ok(Object.values(s.state.units).every((u: any) => [2, 7].includes(u.status)), 'deployed or in reserves');

  const save = JSON.parse(JSON.stringify(S.saveGame(s, 'test')));
  assert.equal(save.format, S.SAVE_FORMAT);
  assert.equal(save.history.length, s.history.length);
  const l = S.loadGame(setupTables(), save);
  assert.equal(l.hash, s.hash, 'loaded game has the same state hash');
  assert.equal(l.phase, 6);
  assert.throws(() => S.loadGame(setupTables(), { ...save, hash: 1 }), /state hash/);
});

test('deployment: outside the zone the engine refuses with its reason; formations are coherent rows', () => {
  const { session: s } = newGame();
  drive2Deployment(s);
  const av = availableActionsFor(s.ctx, s.state).actions;
  const u = String(av.find((a) => a.type === 'DEPLOY_UNIT')!.unit_id);
  const bad = s.trial([S.deployAction(s.state, u, 880, 1200)]);
  assert.equal(bad.valid, false);
  assert.match(bad.reason, /zone|deployment/i);
  const pos = S.formationPositions(s.state, u, 400, 400);
  assert.equal(pos.length, s.state.units[u].models.length);
});

function drive2Deployment(s: LiveSession): void {
  for (let i = 0; i < 20 && s.phase !== 1; i++) {
    const av = availableActionsFor(s.ctx, s.state).actions;
    let act: Dict | undefined = av.find((a) => /CONFIRM|ROLL|CHOOSE/.test(a.type));
    if (act?.type === 'CONFIRM_FORMATIONS' && !s.trial([act]).valid) act = av.filter((a) => a.type === 'DESIGNATE_WARLORD').find((w) => s.trial([w, act!]).valid) ?? act;
    const { description: _d, ...clean } = act!;
    assert.ok(s.dispatch(clean).success);
  }
  assert.equal(s.phase, 1, 'DEPLOYMENT');
}

test('buildNewGame extraConfig: MainMenu P2-85 Fixed secondaries in game_config reach the secondaries set-up (the two missions active, fixed mode)', () => {
  const tables = setupTables();
  const base = { armies: { 1: { name: 'adeptus_custodes', text: armyText('adeptus_custodes') }, 2: { name: 'orks', text: armyText('orks') } }, dispositions: { 1: 'take_and_hold', 2: 'disruption' }, deployment: 'hammer_anvil', terrain: '', seed: 7 };
  const tactical = S.buildNewGame(tables, base).state;
  const fixed = S.buildNewGame(tables, { ...base, extraConfig: { player1_secondary_mode: 'fixed', player1_fixed_missions: ['assassination', 'bring_it_down'], player2_secondary_mode: 'tactical', player2_fixed_missions: [] } }).state;
  assert.equal(((fixed.meta as Dict).game_config as Dict).player1_secondary_mode, 'fixed', 'kept in meta.game_config');
  // SecondaryMissionManager's player_state (state.secondary_missions)
  const ps = (st: Dict, p: number): Dict => (((st.secondary_missions as Dict).player_state as Dict)[String(p)] as Dict);
  assert.equal(ps(fixed, 1).mode, 'fixed');
  assert.deepEqual((ps(fixed, 1).active as Dict[]).map((m) => String(m.id)).sort(), ['assassination', 'bring_it_down'], 'P1 plays the two fixed missions');
  assert.notEqual(ps(fixed, 2).mode, 'fixed', 'P2 stays tactical');
  assert.notEqual(ps(tactical, 1).mode, 'fixed', 'without extraConfig: tactical');
});
