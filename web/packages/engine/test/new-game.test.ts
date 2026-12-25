// New-game state init (src/phases/setup/new-game.ts) and one game driven
// through every setup phase with the engine pipeline: FORMATIONS -> ROLL_OFF
// -> DEPLOYMENT -> REDEPLOYMENT (auto) -> FIRST_TURN_ROLLOFF -> SCOUT (auto)
// -> COMMAND (not ported: the transition stops there).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GENERATED_DIR } from '../src/data/build.ts';
import { DeploymentZones, TerrainLayouts } from '../src/data/index.ts';
import type { DeploymentZoneFiles, TerrainLayoutFiles } from '../src/data/index.ts';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { SETUP_PHASE_HANDLERS } from '../src/phases/setup/index.ts';
import { CARD_DATA_VERSION, LAYOUT_SOURCE, newGameState } from '../src/phases/setup/new-game.ts';
import { stateHash } from '../src/replay/index.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { restoreComplexTypes } from '../src/state/serializer.ts';

type Obj = { [k: string]: any };
const gen = (n: string): any => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
const zones = new DeploymentZones(gen('zones-deployment.json') as DeploymentZoneFiles);
const layouts = new TerrainLayouts(gen('terrain-layouts.json') as TerrainLayoutFiles);

function army(player: number, prefix: string): Obj {
  const u = (id: string, n: number, extra: Obj = {}): Obj => ({
    id,
    squad_id: id,
    meta: { name: id, keywords: ['INFANTRY'], abilities: [], points: 100, stats: { move: 6 }, ...extra },
    models: Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, alive: true, base_mm: 32, base_type: 'circular', position: null, wounds: 1, current_wounds: 1 })),
  });
  return {
    faction: { name: `Test ${player}`, points: 1000 },
    units: { [`${prefix}_A`]: u(`${prefix}_A`, 3), [`${prefix}_B`]: u(`${prefix}_B`, 1, { keywords: ['CHARACTER', 'INFANTRY'], leader_data: { can_lead: ['INFANTRY'] } }) },
  };
}

test('new game: board.layout_source / board.card_data_version are set and outside the state hash', () => {
  const s = newGameState({ gameId: 'g', createdAt: 0, zones, layouts, deploymentType: 'hammer_anvil', terrainLayout: 'take_and_hold_mirror_1', armies: { 1: army(1, 'P1'), 2: army(2, 'P2') }, gameConfig: { player1_type: 'AI', player2_type: 'AI' } });
  assert.equal(s.board.layout_source, LAYOUT_SOURCE);
  assert.equal(s.board.card_data_version, CARD_DATA_VERSION);
  assert.equal(LAYOUT_SOURCE, 'godot-terrain_layouts');
  assert.equal(CARD_DATA_VERSION, '40kdc-1.0.19');
  assert.equal(s.board.terrain_layout, 'take_and_hold_mirror_1');
  assert.ok(s.board.terrain_features.length > 0);
  assert.equal(s.board.terrain.length, s.board.terrain_features.length);
  assert.deepEqual(s.board.deployment_zones, zones.getZones('hammer_anvil'));
  assert.deepEqual(Object.keys(s.units), ['P1_A', 'P1_B', 'P2_A', 'P2_B']);
  assert.equal(s.units.P2_A.owner, 2);
  assert.equal(s.units.P2_A.status, UnitStatus.UNDEPLOYED);
  assert.equal(s.meta.phase, Phase.FORMATIONS);

  const without = JSON.parse(JSON.stringify(s));
  delete without.board.layout_source;
  delete without.board.card_data_version;
  assert.equal(stateHash(s), stateHash(without), 'the two board fields do not change the state hash');

  // ...and on a real Godot state: the asym-1001 bundle's initial snapshot keeps Godot's hash.
  const b = parseGodotJson(gunzipSync(readFileSync(new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url))).toString('utf8')) as Obj;
  const init = restoreComplexTypes(b.initial_snapshot) as Obj;
  init.board.layout_source = LAYOUT_SOURCE;
  init.board.card_data_version = CARD_DATA_VERSION;
  assert.equal(stateHash(init), Number(b.initial_state_hash));
});

test('new game: every setup phase through the pipeline, up to the COMMAND transition', () => {
  const s = newGameState({ gameId: 'g', createdAt: 0, zones, layouts, deploymentType: 'hammer_anvil', terrainLayout: 'take_and_hold_mirror_1', armies: { 1: army(1, 'P1'), 2: army(2, 'P2') } });
  const ctx = createContext({ registry: new PhaseRegistry(SETUP_PHASE_HANDLERS), seeds: new SeedSource({ testModeSeed: 5 }) });
  const ok = (a: Obj): void => {
    const r = dispatch(ctx, s, a as never);
    assert.equal(r.success, true, `${a.type}: ${r.error}`);
  };
  startPhase(ctx, s);
  assert.equal(s.meta.phase, Phase.FORMATIONS);
  ok({ type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'P1_B', bodyguard_id: 'P1_A', player: 1 });
  ok({ type: 'CONFIRM_FORMATIONS', player: 1 });
  ok({ type: 'DECLARE_RESERVES', unit_id: 'P2_A', reserve_type: 'strategic_reserves', player: 2 });
  ok({ type: 'CONFIRM_FORMATIONS', player: 2 });
  assert.equal(s.meta.phase, Phase.ROLL_OFF);
  assert.equal(s.units.P1_B.attached_to, 'P1_A');
  assert.equal(s.units.P2_A.status, UnitStatus.IN_RESERVES);
  assert.equal(ctx.seeds.counter, 1, 'RollOffPhase._init drew one test-mode generator');
  ok({ type: 'ROLL_OFF_DEPLOYMENT', dice_roll: [2, 5] });
  ok({ type: 'CHOOSE_DEPLOYMENT', choice: 'second', player: 2 });
  assert.equal(s.meta.phase, Phase.DEPLOYMENT);
  assert.equal(s.meta.active_player, 1, 'P1 is the Defender: deploys first');
  // P1_A carries its attached P1_B (P1-66 auto-placement).
  ok({ type: 'DEPLOY_UNIT', unit_id: 'P1_A', model_positions: [{ x: 400, y: 200 }, { x: 460, y: 200 }, { x: 520, y: 200 }], model_rotations: [0, 0, 0] });
  assert.equal(s.units.P1_B.status, UnitStatus.DEPLOYED);
  assert.notEqual(s.units.P1_B.models[0].position, null);
  assert.equal(s.meta.active_player, 2);
  ok({ type: 'DEPLOY_UNIT', unit_id: 'P2_B', model_positions: [{ x: 800, y: 2200 }], model_rotations: [0] });
  // all deployed: DEPLOYMENT -> REDEPLOYMENT (auto) -> FIRST_TURN_ROLLOFF
  assert.equal(s.meta.phase, Phase.FIRST_TURN_ROLLOFF);
  assert.equal(ctx.seeds.counter, 2);
  ok({ type: 'ROLL_OFF_FIRST_TURN', dice_roll: [6, 1] });
  ok({ type: 'CONFIRM_FIRST_TURN' });
  // SCOUT (no Scouts: auto) -> COMMAND, which has no handler yet.
  assert.equal(s.meta.phase, Phase.COMMAND);
  assert.equal(s.meta.first_turn_player, 1);
  assert.equal(s.meta.active_player, 1);
  assert.ok(Array.isArray(s.history) && s.history.length >= 4, 'each completed phase committed its log');
  assert.equal(s.phase_state.roll_off, undefined, 'phase_state sections are removed on exit');
});
