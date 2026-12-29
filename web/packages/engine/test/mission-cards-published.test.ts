// GODOT DEFECT MISSION-CARDS: the primary missions and Forward Position as the published cards print them (Warhammer Event
// Companion v1.4) against Godot's own reading of them, on an official board. New web games play the published ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { FIXED_DEFECT_IDS } from '../src/engine/defects.ts';
import { OFFICIAL_BOARDS } from '../src/data/terrain/index.ts';
import { newGameState } from '../src/phases/setup/new-game.ts';
import { areaInTerritory, areaObjective, officialAreas } from '../src/missions/areas.ts';
import { buildObjectives } from '../src/missions/objectives.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import * as P from '../src/missions/primary/index.ts';
import { noteDestroyedBy, onMovesEnded } from '../src/missions/primary/published.ts';
import { primaryCards } from '../src/missions/primary/state.ts';
import { checkEnemyHomeObjective, checkEnemyHomeOrEachExpansion } from '../src/missions/secondary/conditions.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const data = nodeEngineData();
const BOARD = 'ec14_reconnaissance_vs_reconnaissance_a';
const DECKS = ['take_and_hold', 'purge_the_foe', 'disruption', 'reconnaissance', 'priority_assets'];
const at = (x: number, y: number): { x: number; y: number } => ({ x: x * 40, y: y * 40 });

/** A game in player 1's Shooting phase where player 1 plays `card`; `fixed`: the published cards. */
class Game {
  readonly s: Dict;
  readonly ctx: Dict;
  constructor(card: string, fixed = true, round = 2) {
    this.ctx = createContext({ data, registry: new PhaseRegistry(), logger: { debug() {}, info() {}, warn() {}, error() {} } } as never) as Dict;
    this.s = newGameState({ zones: data.deploymentZones, layouts: data.terrainLayouts, terrainLayout: BOARD, deploymentType: OFFICIAL_BOARDS[BOARD].recommended_deployments[0], armies: {} } as never) as Dict;
    this.s.board.objectives = buildObjectives(this.s, '', data.terrainLayouts.load(BOARD).layout_objectives);
    this.s.meta = { ...this.s.meta, phase: Phase.SHOOTING, active_player: 1, battle_round: round, edition: 11, rules_profile: { fixed: fixed ? ['MISSION-CARDS'] : [] } };
    this.s.units = {};
    const [own, foe] = DECKS.flatMap((a) => DECKS.map((b) => [a, b])).find(([a, b]) => primaryCards(this.ctx as never).getCard(a, b).id === card)!;
    P.initializeDispositions11e(this.ctx as never, this.s as never, this.tx(), own, foe);
  }
  tx(): Tx { return new Tx(this.s as never); }
  add(id: string, owner: number, p: { x: number; y: number }, extra: Dict = {}): this {
    this.s.units[id] = { id, owner, status: 2, flags: {}, attached_to: null, embarked_in: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'], stats: { objective_control: 2, move: 6, toughness: 4, save: 3, wounds: 1 }, weapons: [] }, models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { ...p } }], ...extra };
    return this;
  }
  objective(zone: string, designation = ''): Dict { return this.s.board.objectives.find((o: Dict) => o.zone === zone && (designation === '' || o.designation === designation)); }
  /** Standing in the middle of the objective's terrain area. */
  on(zone: string, designation = '', nudge = 0): { x: number; y: number } { const o = this.objective(zone, designation); return { x: o.position.x + nudge, y: o.position.y }; }
  control(): void { this.tx().apply('test', checkAllObjectives(this.s, this.ctx as never, { phaseEnd: true }).changes); }
  turnStart(): this { this.control(); P.onTurnStart11e(this.ctx as never, this.s as never, this.tx(), 1); return this; }
  startable(unit: string): Dict[] { return shootingFor(this.ctx as never, structuredClone(this.s) as never, null).startable11eActions(unit) as Dict[]; }
  /** The unit starts the card's action, naming `target` (none: whichever comes first). */
  start(unit: string, target = ''): Dict {
    const id = this.startable(unit)[0]?.id ?? '';
    const tx = this.tx();
    const sp = shootingFor(this.ctx as never, this.s as never, tx);
    const a = { type: 'START_ACTION', actor_unit_id: unit, player: 1, payload: { action_id: id, ...(target ? { target_id: target } : {}) } };
    const ok = sp.validateStartAction(a) as Dict;
    if (!ok.valid) return ok;
    const r = sp.processStartAction(a) as Dict;
    tx.apply('test', r.changes ?? r.diffs ?? []);
    return { ...r, valid: r.success };
  }
  move(unit: string, p: { x: number; y: number }): void {
    const tx = this.tx();
    tx.apply('test', [{ op: 'set', path: `units.${unit}.models.0.position`, value: p }]);
    tx.apply('test', onMovesEnded(this.ctx as never, this.s as never, tx));
  }
  destroy(unit: string, by: string): void {
    this.tx().apply('test', [{ op: 'set', path: `units.${unit}.models.0.alive`, value: false }]);
    this.tx().apply('test', noteDestroyedBy(this.s as never, unit, by));
  }
  /** The end of the turn: the VP player 1's primary mission paid. */
  end(): number {
    const before = this.s.players['1'].primary_vp ?? 0;
    P.completeActions11e(this.ctx as never, this.s as never, this.tx(), 1);
    this.control();
    P.scorePrimaryEot11e(this.ctx as never, this.s as never, this.tx(), 1);
    return this.s.players['1'].primary_vp - before;
  }
  command(): number {
    const before = this.s.players['1'].primary_vp ?? 0;
    this.control();
    P.scorePrimaryObjectives11e(this.ctx as never, this.s as never, this.tx());
    return this.s.players['1'].primary_vp - before;
  }
}
const NML = 'no_mans_land';
const FAR = at(1, 1);

test('new web games play the published cards', () => assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('MISSION-CARDS')));

test('Determined Acquisition: 2VP once for newly controlled objectives, and the home objective never counts', () => {
  const run = (fixed: boolean, where: [string, string][], round = 2): number => {
    const g = new Game('determined_acquisition', fixed, round).turnStart();
    where.forEach(([z, d], i) => g.add(`U${i}`, 1, g.on(z, d)));
    return g.end();
  };
  assert.equal(run(true, [[NML, 'central'], [NML, 'expansion']]), 2);
  assert.equal(run(false, [[NML, 'central'], [NML, 'expansion']]), 4, "Godot's reading");
  assert.equal(run(true, [['player1', '']]), 0);
  assert.equal(run(false, [['player1', '']]), 2, "Godot's reading");
  const hold = (fixed: boolean, zone: string): number => { const g = new Game('determined_acquisition', fixed).add('U', 1, new Game('determined_acquisition').on(zone)); return g.command(); };
  assert.equal(hold(true, 'player1'), 0);
  assert.equal(hold(false, 'player1'), 3, "Godot's reading");
  assert.equal(hold(true, 'player2'), 6, "3VP, and 3VP more within the opponent's territory");
});

test('Purge and Secure: a kill pays for where the destroyed unit started the turn, or where the destroying unit stands', () => {
  const run = (fixed: boolean, foeStart: Dict, foeEnd: Dict, killer: Dict): number => {
    const g = new Game('purge_and_secure', fixed, 1).add('U', 1, killer as never).add('E', 2, foeStart as never).turnStart();
    g.s.units.E.models[0].position = { ...foeEnd };
    g.destroy('E', 'U');
    return g.end();
  };
  const obj = new Game('purge_and_secure').on(NML, 'central');
  assert.equal(run(true, FAR, FAR, obj), 3, 'the destroying unit was within range');
  assert.equal(run(false, FAR, FAR, obj), 0, "Godot's reading");
  assert.equal(run(true, obj, FAR, FAR), 3, 'it started the turn within range');
  assert.equal(run(true, obj, obj, obj), 3, 'one or the other: 3VP once');
  assert.equal(run(true, FAR, obj, FAR), 0, 'it only died there');
  assert.equal(run(true, FAR, FAR, FAR), 0);
});

test('Secure Asset: 4VP for the action only; it needs control at the end of the turn, and is once per turn', () => {
  const g = (fixed = true): Game => { const x = new Game('secure_asset', fixed, 1); return x.add('U', 1, x.on(NML, 'central')).add('V', 1, x.on(NML, 'expansion')).turnStart(); };
  assert.equal(g().end(), 0, 'standing there pays nothing');
  assert.equal(g(false).end(), 4, "Godot's reading");
  const done = g();
  const mid = done.objective(NML, 'central').id;
  assert.deepEqual(done.startable('U').map((a) => [a.name, a.targets.map((t: Dict) => [t.id, t.vp_value, t.on_track])]), [['Secure Asset', [[mid, 4, true]]]]);
  assert.equal(done.start('U', 'obj_nowhere').valid, false);
  assert.equal(done.start('U', mid).valid, true);
  assert.deepEqual([done.s.units.U.flags.cannot_shoot, done.s.units.U.flags.cannot_charge], [true, true]);
  assert.deepEqual(done.startable('V'), [], 'once per turn');
  assert.equal(done.end(), 4);
  const contested = g();
  contested.start('U');
  contested.add('E', 2, contested.on(NML, 'central', 45)).add('E2', 2, contested.on(NML, 'central', -45));
  assert.equal(contested.end(), 0, 'the opponent controls it');
  const home = new Game('secure_asset', true, 1);
  assert.deepEqual(home.add('U', 1, home.on('player1')).startable('U'), [], 'not the home objective');
});

test('16.01: a unit that moves after starting an action does not complete it, one that piles in does', () => {
  const run = (phase: number): number => {
    const g = new Game('secure_asset', true, 1);
    g.add('U', 1, g.on(NML, 'central')).turnStart().start('U');
    g.s.meta.phase = phase;
    g.move('U', g.on(NML, 'central', 20));
    return g.end();
  };
  assert.equal(run(Phase.SHOOTING), 0);
  assert.equal(run(Phase.FIGHT), 4);
});

test('Sabotage: 3VP per unit that took the action, 2VP more within the opponent\'s territory; each its own objective', () => {
  const g = (fixed = true): Game => { const x = new Game('sabotage', fixed, 1); return x.add('U', 1, x.on('player2')).add('V', 1, x.on('player2', '', 50)).add('W', 1, x.on(NML, 'expansion')).turnStart(); };
  assert.equal(g().end(), 0, 'standing there pays nothing');
  assert.ok(g(false).end() > 0, "Godot's reading");
  const a = g();
  assert.equal(a.start('U').valid, true);
  assert.deepEqual(a.startable('V'), [], 'that objective is taken');
  assert.equal(a.end(), 5);
  const b = g();
  b.start('U');
  b.start('W');
  const w = P.objectiveInEnemyTerritory11e(b.s as never, b.objective(NML, 'expansion').id, 1) ? 5 : 3;
  assert.equal(b.end(), 5 + w);
});

test('Vanguard Operation: 4VP for the action, unless an enemy unit is within that terrain area', () => {
  const area = (g: Game): { x: number; y: number }[] => {
    const a = officialAreas(g.s)!.find((x) => areaInTerritory(g.s, x, 2) && areaObjective(g.s, x) === null)!;
    const c = a.polys[0] as unknown as { x: number; y: number }[];
    const m = { x: c.reduce((n, p) => n + p.x, 0) / c.length, y: c.reduce((n, p) => n + p.y, 0) / c.length };
    return [m, { x: m.x, y: m.y + 50 }];
  };
  const run = (fixed: boolean, act: boolean, watched: boolean): number => {
    const g = new Game('vanguard_operation', fixed, 1);
    const [here, there] = area(g);
    g.add('U', 1, here).turnStart();
    if (act) assert.equal(g.start('U').valid, true);
    if (watched) g.add('E', 2, there);
    return g.end();
  };
  assert.equal(run(true, true, false), 4);
  assert.equal(run(true, true, true), 0);
  assert.equal(run(true, false, false), 0);
  assert.equal(run(false, false, false), 4, "Godot's reading");
});

test("Extract Intelligence: only the action, from round 2, on the opponent's home too but never twice on one objective", () => {
  const g = (round = 2): Game => { const x = new Game('gather_intel', true, round); return x.add('U', 1, x.on('player2')).add('V', 1, x.on(NML, 'expansion')).add('H', 1, x.on('player1')).turnStart(); };
  assert.equal(g().end(), 0);
  assert.deepEqual(g(1).startable('U'), [], 'round 1');
  assert.deepEqual(g().startable('H'), [], 'the home objective');
  assert.deepEqual(P.getPendingCardAction11e(g().ctx as never, g().s as never, 1), {}, 'no question at the end of the turn');
  const a = g();
  a.start('U');
  a.start('V');
  assert.equal(a.end(), 14);
  assert.deepEqual(a.s.mission_manager.primary_state_11e['1'].intel_tokens, [a.objective('player2').id, a.objective(NML, 'expansion').id]);
  a.s.units.U.flags = {};
  a.s.meta.battle_round = 3;
  a.turnStart();
  assert.deepEqual(a.startable('U'), [], 'marked already');
  assert.equal(a.end(), 0);
});

test('Surveil the Foe: the action, the shielding markers, and markers removed by ending a move there', () => {
  const mid = new Game('surveil_the_foe').on(NML, 'central');
  const g = (decoyed = false): Game => {
    const x = new Game('surveil_the_foe', true, 1);
    if (decoyed) x.s.mission_manager.primary_state_11e['2'].decoyed = [x.objective(NML, 'central').id];
    return x.add('U', 1, { x: mid.x + 8 * 40, y: mid.y }).add('E', 2, mid).add('X', 2, { x: mid.x, y: mid.y + 25 * 40 }).turnStart();
  };
  assert.equal(g().end(), 0);
  const a = g();
  assert.deepEqual(a.startable('U')[0].targets.map((t: Dict) => t.id), ['E'], 'X is more than 18" away');
  assert.equal(a.start('U', 'X').valid, false);
  assert.equal(a.start('U', 'E').valid, true);
  assert.equal(a.s.units.U.flags.performing_action, '', 'it completes immediately');
  assert.deepEqual(a.startable('U'), [], 'one action per unit each turn');
  assert.equal(a.end(), 4);
  const shielded = g(true);
  shielded.start('U', 'E');
  assert.equal(shielded.end(), 0, 'E is at an objective with an operation marker');
  const cleaned = g(true);
  cleaned.start('U', 'E');
  cleaned.add('R', 1, FAR);
  cleaned.move('R', { x: mid.x + 60, y: mid.y });
  assert.deepEqual(cleaned.s.mission_manager.primary_state_11e['2'].decoyed, []);
  assert.equal(cleaned.end(), 4, 'the marker is gone by the end of the turn');
  const stood = g(true);
  stood.s.units.U.models[0].position = { x: mid.x + 60, y: mid.y };
  stood.end();
  assert.equal(stood.s.mission_manager.primary_state_11e['2'].decoyed.length, 1, 'no move ended there');
});

test('battle-shocked, advanced and engaged units cannot start the actions (16.01)', () => {
  for (const flags of [{ battle_shocked: true }, { advanced: true }, { fell_back: true }]) {
    const g = new Game('secure_asset', true, 1);
    assert.deepEqual(g.add('U', 1, g.on(NML, 'central'), { flags }).startable('U'), [], JSON.stringify(flags));
  }
  const g = new Game('secure_asset', true, 1);
  assert.deepEqual(g.add('U', 1, g.on(NML, 'central')).add('E', 2, g.on(NML, 'central', 60)).startable('U'), []);
});

test("Forward Position: the opponent's home objective, or every expansion objective", () => {
  const g = new Game('sabotage');
  const view = { state: g.s, d: {}, log() {}, warn() {} } as never;
  const expansions = g.s.board.objectives.filter((o: Dict) => o.designation === 'expansion');
  assert.equal(expansions.length, 2);
  g.add('U', 1, { ...expansions[0].position }).control();
  assert.deepEqual([checkEnemyHomeOrEachExpansion(view, 1), checkEnemyHomeObjective(view, 1)], [false, true], "one of two; Godot's reading takes it");
  g.add('V', 1, { ...expansions[1].position }).control();
  assert.equal(checkEnemyHomeOrEachExpansion(view, 1), true);
  const h = new Game('sabotage');
  h.add('U', 1, h.on('player2')).control();
  assert.equal(checkEnemyHomeOrEachExpansion({ state: h.s, d: {}, log() {}, warn() {} } as never, 1), true);
});
