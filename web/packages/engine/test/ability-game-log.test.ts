// The passive-ability Game Log lines: Godot's UnitAbilityManager.on_phase_start logs every
// leader / always-on / aura ability it applies through GameEventLog.add_ability_entry
// ("P<n>: X ability 'Y' active (desc)", entry type 'ability', GameLogPanel's 'Abilities'
// filter). The engine emits them as game_log events with entry_type 'ability' in the run
// that enters the phase. The per-op text and order are checked against Godot in
// ability-goldens.test.ts (the exporter records the lines); here: they reach a real
// pipeline run (startPhase into Shooting), and the aura form, which no Godot table row
// reaches today (every implemented aura row has no effects), is the direct port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { startPhase } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { onPhaseStart } from '../src/abilities/index.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const URL_G = new URL('./fixtures/godot-ability-goldens.json.gz', import.meta.url);
const G = existsSync(URL_G) ? readFixture(URL_G) : null;
const SHOOTING = 8;

const abilityLines = (events: readonly unknown[]): string[] =>
  (events as Obj[]).filter((e) => e.type === 'game_log' && e.entry_type === 'ability').map((e) => `P${e.player}: ${e.text}`);

test('entering the Shooting phase (startPhase): the ability entries are game_log events of that run, as Godot logs them', { skip: G === null }, () => {
  const state: Obj = {
    meta: { phase: SHOOTING, active_player: 1, battle_round: 2, turn_number: 2, first_turn_player: 1 },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    board: { objectives: [] },
    units: structuredClone(G!.rows.units),
    phase_log: [],
    history: [],
  };
  const ctx = createEngineContext(nodeEngineData(), { initialState: state as never, rng: { testModeSeed: 42, counter: 0 } });
  const r = startPhase(ctx, state as never);
  assert.equal(r.success, true);
  const godot = (G!.rows.steps as Obj[])[0].log as string[]; // Godot: on_phase_start(SHOOTING) from an empty manager
  assert.ok(godot.length >= 10, `Godot logs the rows' abilities (${godot.length})`);
  assert.deepEqual(abilityLines(r.events), godot);
  assert.ok((r.events as Obj[]).filter((e) => e.type === 'game_log').every((e) => e.entry_type === 'ability'), 'nothing else logged');
});

test('the aura form: "Aura \'Y\' from S active on T (desc)", for the target\'s owner, once per unit reached', () => {
  const base = makeCtx();
  const t = base.data.abilityTables!;
  const fnp = t.ABILITY_EFFECTS['Mad Dok'] as Obj;
  const aura = { ...fnp, condition: 'aura', target: 'unit', aura_range: 6, aura_target: 'friendly', description: 'Test aura desc' };
  const ctx = makeCtx({ data: { ...base.data, abilityTables: { ...t, ABILITY_EFFECTS: { ...t.ABILITY_EFFECTS, 'Test Aura': aura } } } });
  const model = (x: number, y: number): Obj => ({ id: 'm1', alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } });
  const unit = (id: string, owner: number, name: string, x: number, abilities: unknown[]): Obj => ({
    id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, embarked_in: null,
    meta: { name, keywords: ['INFANTRY'], stats: { wounds: 2 }, abilities, enhancements: [] }, models: [model(x, 200)],
  });
  const state: Obj = {
    meta: { phase: SHOOTING, active_player: 1, battle_round: 2 }, players: { '1': { cp: 0 }, '2': { cp: 0 } }, factions: {}, board: { objectives: [] },
    units: {
      S: unit('S', 2, 'Source Boyz', 200, [{ name: 'Test Aura', type: 'Datasheet' }]),
      T: unit('T', 2, 'Near Boyz', 260, []), // ~1.6" away: in range
      F: unit('F', 2, 'Far Boyz', 2000, []), // out of range
      E: unit('E', 1, 'Enemy', 230, []), // friendly-only aura
    },
    unit_ability_manager: { active_ability_effects: [], applied_this_phase: {}, once_per_battle_used: {}, once_per_round_used: {}, active_aura_effects: {}, scatter_used_this_turn: {} },
  };
  const tx = new Tx(state as never);
  withGameLogSink(tx, () => onPhaseStart(ctx, state as never, tx, SHOOTING));
  assert.deepEqual(abilityLines(tx.events), [
    "P2: Aura 'Test Aura' from Source Boyz active on Source Boyz (Test aura desc)",
    "P2: Aura 'Test Aura' from Source Boyz active on Near Boyz (Test aura desc)",
  ]);
});

test('outside a pipeline run only the logger line is written (the GameEventLog DebugLogger line)', () => {
  const lines: string[] = [];
  const ctx = makeCtx({ logger: { debug: () => {}, info: (m) => void lines.push(typeof m === 'function' ? m() : m), warn: () => {}, error: () => {} } });
  const units = structuredClone(G === null ? {} : G.rows.units);
  const state: Obj = { meta: { phase: SHOOTING, active_player: 1, battle_round: 2 }, players: { '1': { cp: 0 }, '2': { cp: 0 } }, factions: {}, board: { objectives: [] }, units };
  const tx = new Tx(state as never);
  onPhaseStart(ctx, state as never, tx, SHOOTING);
  assert.equal(tx.events.filter((e) => e.type === 'game_log').length, 0);
  if (G !== null) assert.deepEqual(lines.filter((l) => l.startsWith('GameEventLog: ')).map((l) => l.slice('GameEventLog: '.length)), (G.rows.steps as Obj[])[0].log);
});
