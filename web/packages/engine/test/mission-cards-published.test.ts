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

// ------------------------------------------------------------ the nine cards of the second round

const pst = (g: Game, p = 1): Dict => g.s.mission_manager.primary_state_11e[String(p)];
/** The next turn of player 1 (the next round), nobody having done anything yet. */
function next(g: Game): Game {
  for (const u of Object.values(g.s.units) as Dict[]) u.flags = {};
  g.s.meta.battle_round += 1;
  return g.turnStart();
}
const pending = (g: Game): Dict => P.getPendingCardAction11e(g.ctx as never, g.s as never, 1) as Dict;
const areaMiddle = (g: Game, want: (a: Dict) => boolean): { id: string; x: number; y: number } => {
  const a = officialAreas(g.s)!.find((x) => want(x as Dict))!;
  const c = a.polys[0] as unknown as { x: number; y: number }[];
  return { id: a.id, x: c.reduce((n, p) => n + p.x, 0) / c.length, y: c.reduce((n, p) => n + p.y, 0) / c.length };
};

test('Triangulation: only the action, from round 2, once per turn; the tiers pay every turn', () => {
  const g = (fixed = true, round = 2): Game => { const x = new Game('triangulation', fixed, round); return x.add('U', 1, x.on(NML, 'central')).add('V', 1, x.on(NML, 'expansion')).add('H', 1, x.on('player1')).turnStart(); };
  assert.equal(g().end(), 0, 'controlling an objective is not enough');
  assert.equal(g(false).end(), 3, "Godot's reading");
  assert.deepEqual(g(true, 1).startable('U'), [], 'round 1');
  assert.deepEqual(g().startable('H'), [], 'the home objective');
  const a = g();
  assert.equal(a.start('U').valid, true);
  assert.deepEqual(a.startable('V'), [], 'once per turn');
  assert.equal(a.end(), 3);
  next(a);
  assert.deepEqual(a.startable('U'), [], 'triangulated already');
  a.start('V');
  assert.equal(a.end(), 6);
  assert.equal(next(a).end(), 6, 'they stay triangulated');
  assert.deepEqual(pending(a), {}, 'no question at the end of the turn');
});

test('Smoke and Mirrors: Decoy pays while the objective is decoyed, and four must be decoyed at the end', () => {
  const g = (fixed = true): Game => { const x = new Game('smoke_and_mirrors', fixed, 1); return x.add('U', 1, x.on(NML, 'central')).add('V', 1, x.on('player2')).turnStart(); };
  assert.equal(g().end(), 0);
  assert.ok(g(false).end() > 0, "Godot's reading");
  const a = g();
  a.start('U');
  assert.equal(a.start('V').valid, true, 'unlimited, each its own objective');
  const mid = P.objectiveInEnemyTerritory11e(a.s as never, a.objective(NML, 'central').id, 1) ? 4 : 2;
  assert.equal(a.end(), mid + 4);
  // an enemy standing on it changes nothing: only the opponent's card can take a marker away
  a.add('E', 2, a.on(NML, 'central', 60)).add('E2', 2, a.on(NML, 'central', -60));
  assert.equal(next(a).end(), mid + 4);
  pst(a).decoyed = [a.objective('player2').id];
  assert.equal(next(a).end(), 4, 'a marker taken away takes the status with it');
  const eog = (fixed: boolean, now: number): number => {
    const x = new Game('smoke_and_mirrors', fixed, 5);
    const ids = x.s.board.objectives.map((o: Dict) => o.id).slice(0, 4);
    Object.assign(pst(x), { decoyed: ids.slice(0, now), decoyed_ever: ids });
    P.scorePrimaryEog11e(x.ctx as never, x.s as never, x.tx());
    return x.s.players['1'].primary_vp ?? 0;
  };
  assert.deepEqual([eog(true, 4), eog(true, 3), eog(false, 3)], [10, 0, 10]);
});

test('Vital Link: only Maintain Control places a marker, and it pays while you control that objective', () => {
  const g = (fixed = true): Game => { const x = new Game('vital_link', fixed, 1); return x.add('U', 1, x.on(NML, 'central')).add('V', 1, x.on(NML, 'expansion')).turnStart(); };
  assert.equal(g().end(), 2);
  assert.equal(g(false).end(), 3, "Godot's reading");
  const a = g();
  assert.deepEqual(a.startable('V'), [], 'a central objective only');
  assert.equal(a.start('U').valid, true);
  assert.equal(a.end(), 3);
  assert.equal(next(a).end(), 3, 'no second marker without the action');
  next(a).start('U');
  assert.equal(a.end(), 4);
});

test('Sensor Sweep: the action, at the end of the turn, removes the marker its player names', () => {
  const g = (card = 'extract_relic', fixed = true): Game => { const x = new Game(card, fixed, 1); return x.add('U', 1, x.on(NML, 'central')).turnStart(); };
  assert.equal(g().s.mission_manager.relic_markers_11e.length, 5);
  assert.equal(g().end(), 0);
  assert.equal(g('extract_relic', false).end(), 4, "Godot's reading");
  const a = g();
  assert.deepEqual(pending(a), {}, 'no sweep, no question');
  a.start('U');
  a.control();
  const q = pending(a);
  assert.deepEqual([q.action_name, q.mode, q.targets.length], ['Sensor Sweep', 'single', 5]);
  // the choice names each marker by the letter the board shows on its terrain area
  for (const x of q.targets) assert.match(x.label, new RegExp(`^${P.getTerrainBadges11e(a.s as never, x.id)[0]!.replace('MARKER', 'Marker')}: .*(territory|No Man's Land)`));
  assert.equal(new Set(q.targets.map((x: Dict) => x.label.split(':')[0])).size, 5);
  const gone = q.targets[4].id;
  assert.equal((P.resolveCardAction11e(a.ctx as never, a.s as never, a.tx(), 1, [gone]) as Dict).success, true);
  assert.equal(a.s.mission_manager.relic_markers_11e.length, 5, 'not before the action completes');
  assert.equal(a.end(), 4);
  assert.ok(!a.s.mission_manager.relic_markers_11e.includes(gone) && a.s.mission_manager.relic_markers_11e.length === 4);
  const b = g();
  b.start('U');
  assert.equal(b.end(), 4, 'a seat that is not asked removes the one it can spare');
  const c = g();
  c.start('U');
  c.add('E', 2, c.on(NML, 'central', 60)).add('E2', 2, c.on(NML, 'central', -60));
  assert.equal(c.end(), 0, 'the opponent controls the objective');
  assert.equal(c.s.mission_manager.relic_markers_11e.length, 5);
  const d = g();
  d.s.mission_manager.relic_markers_11e.splice(1);
  assert.deepEqual(d.startable('U'), [], 'one marker left');
  const e = g('locate_and_deny');
  e.start('U');
  assert.equal(e.end(), 0, 'it pays Extract Relic only');
  assert.equal(e.s.mission_manager.relic_markers_11e.length, 4);
  const f = g();
  const at = areaMiddle(f, (x) => x.id === f.s.mission_manager.relic_markers_11e[0]);
  f.s.mission_manager.relic_markers_11e = f.s.mission_manager.relic_markers_11e.slice(0, 2);
  f.add('W', 1, at).start('U');
  assert.equal(f.end(), 8, 'the marker that is kept is the one its own unit stands with');
  assert.deepEqual(f.s.mission_manager.relic_markers_11e, [at.id]);
});

test('Booby Trap: in the Shooting phase, at once; a kill pays for where the unit started the turn', () => {
  const g = (fixed = true): Game => { const x = new Game('death_trap', fixed, 1); return x.add('U', 1, x.on(NML, 'central')).add('V', 1, x.on(NML, 'central', 50)).add('H', 1, x.on('player1')); };
  assert.equal(g().turnStart().end(), 0);
  assert.equal(g(false).turnStart().end() > 0, true, "Godot's reading");
  const a = g().turnStart();
  assert.deepEqual(a.startable('H'), [], 'the home objective, in the deployment zone');
  assert.equal(a.startable('U')[0].targets.length, 1);
  a.start('U');
  assert.equal(pst(a).trapped.length, 1, 'it completes immediately');
  assert.deepEqual(P.getTerrainBadges11e(a.s as never, pst(a).trapped[0]), ['TRAPPED (P1)']);
  assert.equal(a.s.units.U.flags.performing_action, '');
  assert.deepEqual(a.startable('V'), [], 'that area is trapped');
  assert.equal(a.end(), 5);
  assert.equal(next(a).end(), 0, 'trapped this turn only');
  const kill = (start: 'in' | 'out', dies: 'in' | 'out'): number => {
    const x = g();
    const inside = x.on(NML, 'central', -140); // within the area, not engaged with U
    x.add('E', 2, start === 'in' ? inside : FAR).turnStart();
    x.s.units.E.models[0].position = dies === 'in' ? { ...inside } : { ...FAR };
    x.start('U');
    x.destroy('E', 'V');
    return x.end();
  };
  assert.deepEqual([kill('in', 'out'), kill('out', 'in'), kill('in', 'in')], [8, 5, 8]);
});

test('Consecrate: each unit that destroyed a unit, in any turn, one objective within range; control is not asked for', () => {
  const g = (fixed = true): Game => {
    const x = new Game('consecrate', fixed, 2);
    return x.add('U', 1, x.on(NML, 'central')).add('V', 1, x.on(NML, 'expansion')).add('E', 2, FAR).add('F', 2, FAR).add('Z', 2, x.on(NML, 'central', 60), { meta: { name: 'Z', keywords: ['INFANTRY'], stats: { objective_control: 9, move: 6, toughness: 4, save: 3, wounds: 1 }, weapons: [] } }).turnStart();
  };
  assert.equal(g().end(), 0, 'nothing destroyed');
  const a = g();
  a.destroy('E', 'U');
  assert.deepEqual(pst(a).consecration_units, ['U']);
  a.control();
  assert.deepEqual(pending(a).targets.map((t: Dict) => t.id), [a.objective(NML, 'central').id], 'where U stands, though the opponent controls it');
  assert.equal(P.cardActionProblem(a.s as never, 1, [a.objective(NML, 'expansion').id]) === '', false, 'V destroyed nothing');
  assert.equal(a.end(), 3);
  assert.deepEqual(pst(a).consecration_units, [], 'it is no longer a consecration unit');
  const b = g();
  b.destroy('E', 'U');
  b.destroy('F', 'V');
  b.control();
  const q = pending(b);
  assert.deepEqual([q.mode, q.max_picks, q.default_selected.length], ['multi', 2, 2]);
  assert.equal((P.resolveCardAction11e(b.ctx as never, b.s as never, b.tx(), 1, [b.objective(NML, 'expansion').id]) as Dict).success, true);
  assert.deepEqual(pst(b).consecrated, [b.objective(NML, 'expansion').id]);
  assert.deepEqual(pst(b).consecration_units, ['U'], 'the other may do it in a later turn');
  assert.equal(b.end(), 3);
  assert.equal(next(b).end(), 3, 'it does, without another kill');
  assert.equal(pst(b).consecrated.length, 2);
  const c = g();
  c.s.meta.active_player = 2;
  c.destroy('E', 'U');
  assert.deepEqual(pst(c).consecration_units, ['U'], "in the opponent's turn too");
});

test('Delaying Action: an expansion objective, not any of No Man\'s Land; no home objective counts', () => {
  const eot = (fixed: boolean, where: [string, string][]): number => { const g = new Game('delaying_action', fixed).turnStart(); where.forEach(([z, d], i) => g.add(`U${i}`, 1, g.on(z, d))); return g.end(); };
  assert.equal(eot(true, [[NML, 'central'], [NML, 'expansion']]), 3);
  assert.equal(eot(true, [[NML, 'expansion']]), 0);
  const other = new Game('delaying_action').s.board.objectives.find((o: Dict) => o.zone === NML && !['central', 'expansion'].includes(o.designation));
  if (other !== undefined) assert.deepEqual([eot(true, [[NML, 'central'], [NML, other.designation]]), eot(false, [[NML, 'central'], [NML, other.designation]])], [0, 3]);
  const command = (fixed: boolean, zone: string): number => { const g = new Game('delaying_action', fixed); g.add('U', 1, g.on(zone)); return g.command(); };
  assert.deepEqual([command(true, 'player2'), command(false, 'player2'), command(true, NML)], [0, 4, 4]);
});

test('"Destroyed this turn" is this turn\'s, and an Attached unit is destroyed once, with its last model (19.02)', () => {
  const g = new Game('delaying_action', true, 1);
  g.add('E', 2, FAR).add('F', 2, FAR).add('B', 2, FAR, { attachment_data: { attached_characters: ['C'] } }).add('C', 2, FAR, { attached_to: 'B' }).add('U', 1, at(30, 30));
  // the opponent's turn of the same round: E dies in it
  g.s.meta.active_player = 2;
  P.onTurnStart11e(g.ctx as never, g.s as never, g.tx(), 2);
  g.destroy('E', 'U');
  g.s.mission_manager.kills_per_round = { 1: { 1: 1, 2: 0 } };
  g.s.meta.active_player = 1;
  g.turnStart();
  assert.equal(P.killsThisTurn(g.s as never, 1), 0);
  g.destroy('B', 'U');
  assert.equal(P.killsThisTurn(g.s as never, 1), 0, 'its leader lives on');
  g.destroy('C', 'U');
  assert.equal(P.killsThisTurn(g.s as never, 1), 1);
  g.destroy('F', 'U');
  assert.equal(g.end(), 4);
  const lost = (n: number): number => {
    const x = new Game('meatgrinder', true, 2).add('U', 1, at(30, 30)).add('E', 2, FAR);
    for (let i = 0; i < 2; i++) x.add(`L${i}`, 1, FAR);
    x.s.meta.active_player = 2;
    P.onTurnStart11e(x.ctx as never, x.s as never, x.tx(), 2);
    for (let i = 0; i < n; i++) x.destroy(`L${i}`, 'E');
    x.s.meta.active_player = 1;
    x.s.meta.battle_round = 3;
    x.turnStart();
    x.destroy('E', 'U');
    return x.end();
  };
  assert.deepEqual([lost(0), lost(1)], [8, 3], 'more than friendly units were destroyed in the previous turn');
});

test('Punishment: on objectives or destroyed one of yours last turn; else any one unit; at least one', () => {
  const g = (): Game => {
    const x = new Game('punishment', true, 2).add('L', 1, FAR).add('S', 2, FAR).add('Q', 2, at(1, 5));
    x.s.meta.active_player = 2;
    P.onTurnStart11e(x.ctx as never, x.s as never, x.tx(), 2);
    return x;
  };
  const ask = (x: Game): Dict => { x.s.meta.active_player = 1; x.s.meta.battle_round = 3; x.turnStart(); return P.getPendingCondemnChoice11e(null, x.s as never, 1) as Dict; };
  const a = g();
  a.destroy('L', 'S');
  let q = ask(a);
  assert.deepEqual([q.eligible.map((e: Dict) => e.id), q.max_picks, q.min_picks], [['S'], 3, 1]);
  assert.equal((P.resolveCondemnChoice11e(a.ctx as never, a.s as never, a.tx(), 1, []) as Dict).success, false);
  const b = g();
  q = ask(b);
  assert.deepEqual([q.eligible.map((e: Dict) => e.id), q.max_picks], [['S', 'Q'], 1], 'nobody qualifies: any one unit');
  assert.equal((P.resolveCondemnChoice11e(b.ctx as never, b.s as never, b.tx(), 1, ['S', 'Q']) as Dict).success, false);
  assert.equal(pst(b).condemned.length, 1);
  assert.equal((P.resolveCondemnChoice11e(b.ctx as never, b.s as never, b.tx(), 1, ['Q']) as Dict).success, true);
  b.destroy('Q', 'L');
  assert.equal(b.end(), 5);
  // an Attached unit leaves with its last model
  const c = new Game('punishment', true, 2);
  c.add('L', 1, FAR).add('B', 2, c.on(NML, 'central'), { attachment_data: { attached_characters: ['C'] } }).add('C', 2, c.on(NML, 'central', 50), { attached_to: 'B' }).turnStart();
  assert.deepEqual(pst(c).condemned, ['B']);
  c.destroy('B', 'L');
  assert.equal(structuredClone(c.s).units.C.models[0].alive, true);
  assert.equal(c.end(), 0);
  c.turnStart();
  c.destroy('C', 'L');
  assert.equal(c.end(), 5);
});
