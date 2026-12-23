// Godot test port: tests/test_custodes_codex_movement.gd _section_golden_light
// (:428-510), GOLDEN LIGHT OF THE MOIRAIDES (Dread Host) through the live
// Movement phase on tests/saves/cus11e_c5_active, both seats human:
//   CUS11E_SELECT_INGRESS_UNIT opens unit_selected_to_ingress (Main.gd routes
//   it; the board / ui-kit too), the card on the unit in reserves, USE -2 CP,
//   flag; the placement is not asked again; -1 to hit for attacks that target
//   it; no Fire Overwatch / snap shooting at it (with the Gretchin control);
//   it lasts through the opponent's turn and ends at the owner's next Command
//   phase; and the PLACE_REINFORCEMENT fallback (AI / direct placement): the
//   reinforcement is held behind the window and declining places it.
// The audit .llm/custodes-parity-audit.md lists this section as the flow
// evidence for GOLDEN LIGHT (the goldens cover validate / offers / apply / ai).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, dispatch, startPhase, Tx } from '../src/core/index.ts';
import { onPhaseEnd, onTurnStart } from '../src/stratagems/effects.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { getFireOverwatchEligibleUnits } from '../src/stratagems/core/overwatch.ts';
import { applyHitBits, HIT_MINUS_ONE } from '../src/codex/custodes/stratagems/index.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { loadFactionStratagems } from '../src/stratagems/registry.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type Dict = { [k: string]: any };

const PX = 40.0;
const GOLDEN_SID = 'faction_ac_dread_host_golden_light_of_the_moiraides';

function ctxFor(): EngineContext {
  const ctx = createContext({
    registry: engineRegistry(),
    data: nodeEngineData(),
    codex: registerCodexModules(),
    hooks: missionCoreHooks(),
    seeds: new SeedSource({ testModeSeed: 7 }),
    seats: { isAi: () => false, networked: false },
  });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

/** _load("cus11e_c5_active", 1, "Dread Host"): CP 6 each, P1's detachment Dread Host, SM.load_faction_stratagems_for_player(1). */
function load(ctx: EngineContext): State {
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_c5_active.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = r.state as Dict;
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.factions['1'].detachment = 'Dread Host';
  s.stratagem_manager ??= {};
  s.stratagem_manager.player_faction_stratagems ??= { '1': [], '2': [] };
  s.stratagem_manager.player_faction_stratagems['1'] = loadFactionStratagems(ctx, s as State, 1).map((x) => String(x.id));
  return s as State;
}

/** The Allarus in deep strike reserves, models off the table. */
function toReserves(s: Dict): void {
  const al = s.units.U_ALLARUS_CUSTODIANS_A;
  al.status = UnitStatus.IN_RESERVES;
  al.reserve_type = 'deep_strike';
  for (const m of al.models) m.position = null;
}

const pendingId = (s: State): string => (hasPendingStratagemWindow(s) ? String(getPendingStratagemWindow(s).window_id ?? '') : '');

/** _movement(): enter MOVEMENT, drain movement_phase_start. */
function movement(ctx: EngineContext, s: State): void {
  (s as Dict).meta.phase = Phase.MOVEMENT;
  const r = startPhase(ctx, s);
  assert.ok(r.success !== false, String((r as Dict).error ?? ''));
  for (let g = 0; g < 4 && pendingId(s) === 'movement_phase_start'; g++) {
    const w = getPendingStratagemWindow(s) as Dict;
    assert.ok(dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: 'movement_phase_start' }).success);
  }
}

const offerTargets = (s: State, sid: string): string[] => {
  const w = getPendingStratagemWindow(s) as Dict;
  const o = ((w.offers ?? []) as Dict[]).find((x) => String(x.stratagem_id ?? '') === sid);
  return o ? (o.targets as Dict[]).map((t) => String(t.unit_id ?? '')) : [];
};

const mps = (n: number): Dict[] => Array.from({ length: n }, (_, i) => ({ x: (6.0 + i * 2.0) * PX, y: 57.0 * PX }));

test('GOLDEN LIGHT OF THE MOIRAIDES (test_custodes_codex_movement.gd _section_golden_light, :428-510)', () => {
  const ctx = ctxFor();
  const s = load(ctx);
  const st = s as Dict;
  toReserves(st);
  movement(ctx, s);
  const n = st.units.U_ALLARUS_CUSTODIANS_A.models.length;

  const r = dispatch(ctx, s, { type: 'CUS11E_SELECT_INGRESS_UNIT', unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1 } as Action);
  assert.ok(r.success && pendingId(s) === 'unit_selected_to_ingress', `CUS11E_SELECT_INGRESS_UNIT opens unit_selected_to_ingress (${r.error ?? ''} / ${pendingId(s)})`);
  assert.deepEqual(offerTargets(s, GOLDEN_SID), ['U_ALLARUS_CUSTODIANS_A'], 'offered on the unit in reserves');
  assert.equal(Number(st.units.U_ALLARUS_CUSTODIANS_A.status), UnitStatus.IN_RESERVES, 'placement not started yet');
  assert.equal(dispatch(ctx, s, { type: 'CUS11E_SELECT_INGRESS_UNIT', unit_id: 'U_CUSTODIAN_WARDENS_A', player: 1 } as Action).success, false, 'a unit on the battlefield is refused');

  const cp0 = Number(st.players['1'].cp);
  const use = dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_ingress', stratagem_id: GOLDEN_SID, target_unit_id: 'U_ALLARUS_CUSTODIANS_A', context: {} } as Action);
  assert.ok(use.success && Number(st.players['1'].cp) === cp0 - 2, `USE succeeds, CP -2 (${use.error ?? ''} ${cp0}->${st.players['1'].cp})`);
  assert.equal(st.units.U_ALLARUS_CUSTODIANS_A.flags?.cus11e_golden_light, true, 'flag cus11e_golden_light');
  assert.equal(pendingId(s), '', 'the window closed (the unit is ready to be placed)');

  // The placement itself: the asked unit is not asked again.
  const pl = dispatch(ctx, s, { type: 'PLACE_REINFORCEMENT', unit_id: 'U_ALLARUS_CUSTODIANS_A', model_positions: mps(n), player: 1 } as Action);
  assert.ok(pl.success, `reinforcement placed (${pl.error ?? ''})`);
  assert.notEqual(pendingId(s), 'unit_selected_to_ingress', 'without a second window');
  assert.notEqual(Number(st.units.U_ALLARUS_CUSTODIANS_A.status), UnitStatus.IN_RESERVES, 'on the battlefield');

  // -1 to hit for attacks that target it; no Fire Overwatch at it.
  const env = { ctx, state: s };
  assert.ok((applyHitBits(env, 0, st.units.U_NOBZ_A, st.units.U_ALLARUS_CUSTODIANS_A, false, []) & HIT_MINUS_ONE) !== 0, 'attacks that target it: -1 to hit (ranged)');
  assert.ok((applyHitBits(env, 0, st.units.U_NOBZ_A, st.units.U_ALLARUS_CUSTODIANS_A, true, []) & HIT_MINUS_ONE) !== 0, 'attacks that target it: -1 to hit (melee)');
  assert.deepEqual(getFireOverwatchEligibleUnits(ctx, s, 2, 'U_ALLARUS_CUSTODIANS_A'), [], 'no Fire Overwatch (snap shooting) at it');

  // 11e FIRE OVERWATCH rows: snap targets from snap_shooting_targets_11e — the Gretchin ~6" away, unengaged.
  const grot = st.units.U_GRETCHIN_C;
  const saved = grot.models.map((m: Dict) => m.position);
  grot.models.forEach((m: Dict, gi: number) => (m.position = { x: (2.0 + (gi % 5) * 1.5) * PX, y: (50.0 + Math.floor(gi / 5) * 1.5) * PX }));
  const snapShooters = (): string[] =>
    Object.keys(st.units).filter((uid) => Number(st.units[uid].owner) === 2 && ctx.stratagemRules.snap_shooting_targets_11e!(uid, st).some((t: Dict) => String(t.unit_id) === 'U_ALLARUS_CUSTODIANS_A'));
  assert.deepEqual(snapShooters(), [], '11e FIRE OVERWATCH: no Ork unit may snap-shoot it');
  delete st.units.U_ALLARUS_CUSTODIANS_A.flags.cus11e_golden_light;
  assert.ok(snapShooters().includes('U_GRETCHIN_C'), '(control) without GOLDEN LIGHT the Gretchin could snap-shoot it');
  st.units.U_ALLARUS_CUSTODIANS_A.flags.cus11e_golden_light = true;
  grot.models.forEach((m: Dict, gi: number) => (m.position = saved[gi]));

  // SM.on_phase_end(MOVEMENT); SM.on_turn_start(2): it lasts through the opponent's turn;
  // SM.on_turn_start(1): it ends at the start of the owner's next Command phase (tx applies in place).
  onPhaseEnd(ctx, s, new Tx(s), Phase.MOVEMENT);
  onTurnStart(ctx, s, new Tx(s), 2);
  assert.equal(st.units.U_ALLARUS_CUSTODIANS_A.flags?.cus11e_golden_light, true, "lasts through the opponent's turn");
  onTurnStart(ctx, s, new Tx(s), 1);
  assert.ok(!('cus11e_golden_light' in (st.units.U_ALLARUS_CUSTODIANS_A.flags ?? {})), "ends at the start of the owner's next Command phase");
});

test('GOLDEN LIGHT: direct PLACE_REINFORCEMENT is held behind the window; declining places it (_section_golden_light :499-509)', () => {
  const ctx = ctxFor();
  const s = load(ctx);
  const st = s as Dict;
  toReserves(st);
  movement(ctx, s);
  const n = st.units.U_ALLARUS_CUSTODIANS_A.models.length;
  const held = dispatch(ctx, s, { type: 'PLACE_REINFORCEMENT', unit_id: 'U_ALLARUS_CUSTODIANS_A', model_positions: mps(n), player: 1 } as Action);
  assert.ok(held.success && pendingId(s) === 'unit_selected_to_ingress' && Number(st.units.U_ALLARUS_CUSTODIANS_A.status) === UnitStatus.IN_RESERVES, `direct PLACE_REINFORCEMENT holds behind the window (human) (${held.error ?? ''} / ${pendingId(s)})`);
  const dec = dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_ingress' } as Action);
  assert.ok(dec.success && Number(st.units.U_ALLARUS_CUSTODIANS_A.status) !== UnitStatus.IN_RESERVES, `declining places the held reinforcement (${dec.error ?? ''})`);
});

test('fixture tests/saves/cus11e_golden_light_pretrigger (Godot-built by tests/helpers/gen_cus11e_golden_light_fixture.gd): entered at MOVEMENT like the board demo (?save=…&phase=7), placing the Allarus is held behind unit_selected_to_ingress; USE GOLDEN LIGHT (-2 CP) and the held placement is made', () => {
  const ctx = ctxFor();
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_golden_light_pretrigger.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = r.state as State;
  const st = s as Dict;
  assert.equal(st.factions['1'].detachment, 'Dread Host');
  assert.ok((st.stratagem_manager?.player_faction_stratagems?.['1'] ?? []).includes(GOLDEN_SID), 'the save carries P1 Dread Host stratagem ids');
  assert.equal(Number(st.units.U_ALLARUS_CUSTODIANS_A.status), UnitStatus.IN_RESERVES);
  assert.equal(Number(st.meta.battle_round), 2);
  movement(ctx, s);
  const n = st.units.U_ALLARUS_CUSTODIANS_A.models.length;
  const held = dispatch(ctx, s, { type: 'PLACE_REINFORCEMENT', unit_id: 'U_ALLARUS_CUSTODIANS_A', model_positions: mps(n), player: 1 } as Action);
  assert.ok(held.success, held.error);
  assert.equal(pendingId(s), 'unit_selected_to_ingress');
  const offer = ((getPendingStratagemWindow(s) as Dict).offers as Dict[]).find((o) => o.stratagem_id === GOLDEN_SID);
  assert.deepEqual(((offer?.targets ?? []) as Dict[]).map((t) => t.unit_id), ['U_ALLARUS_CUSTODIANS_A'], 'GOLDEN LIGHT on the Allarus (Godot generator: the same)');
  assert.equal(st.units.U_ALLARUS_CUSTODIANS_A.models[0].position, null, 'not placed before the window is answered');
  const cp0 = Number(st.players['1'].cp);
  const use = dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_ingress', stratagem_id: GOLDEN_SID, target_unit_id: 'U_ALLARUS_CUSTODIANS_A', context: {} } as Action);
  assert.ok(use.success, use.error);
  assert.equal(Number(st.players['1'].cp), cp0 - 2, 'CP -2 (Godot generator: 6 -> 4)');
  assert.equal(st.units.U_ALLARUS_CUSTODIANS_A.flags.cus11e_golden_light, true);
  assert.notEqual(Number(st.units.U_ALLARUS_CUSTODIANS_A.status), UnitStatus.IN_RESERVES, 'the held placement was made');
  assert.notEqual(st.units.U_ALLARUS_CUSTODIANS_A.models[0].position, null);
});
