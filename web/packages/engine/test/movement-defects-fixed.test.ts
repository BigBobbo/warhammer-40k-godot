// Defect fix plan wave 1 (.llm/defect-fix-plan.md), the Movement phase's copied Godot defects in FIXED mode
// (ctx settings.godotDefects = godotDefectsWithout(id), or a board whose meta.rules_profile plays the id fixed).
// The faithful behaviour stays pinned by the Godot oracles: movement-phase-gut-ports (Y3-3), movement-reroll-pause
// (Y3-4), movement-rapid-ingress-stuck (Y3-5), and the replays / segment survey (Y3-1, no recording hits it).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, dispatch, PhaseRegistry, startPhase, Tx } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { movementAvailableActions, movementPhase } from '../src/phases/movement/index.ts';
import { ml } from '../src/phases/movement/local.ts';
import { isUnitEngagedMp } from '../src/phases/movement/geometry.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);

function makeCtx(fixed: GodotDefectId[] = [], seed = 7): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: seed, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks(), settings: fixed.length ? { godotDefects: godotDefectsWithout(...fixed) } : {} });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function save(name: string): State {
  const r = loadSave(readFileSync(new URL(`${name}.w40ksave`, SAVES)), { codec: nodeGzipCodec });
  assert.ok(r.ok, `load ${name}`);
  return r.state as State;
}

function drain(ctx: EngineContext, st: State): void {
  for (let i = 0; i < 8 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    assert.ok(dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action).success);
  }
}

/** Two units, `gapInches` edge to edge (32 mm bases), the friendly model m0 at (x0, 300). */
function board(gapInches: number, x0 = 300, foeAt: Dict | null = null): State {
  const radiusPx = ((32.0 / 25.4) * 40.0) / 2.0;
  const centerDist = gapInches * 40.0 + 2.0 * radiusPx;
  const m = (id: string, x: number, y: number) => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase: Phase.MOVEMENT },
    units: {
      U_ME: { id: 'U_ME', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Me', keywords: ['INFANTRY'], stats: { move: 6, leadership: 7 } }, models: [m('m0', x0, 300), m('m1', x0 + 40, 300)] },
      U_FOE: { id: 'U_FOE', owner: 2, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [foeAt ?? m('e0', x0 + centerDist, 300)] },
    },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  } as unknown as State;
}

describe('fixed: Y3-1', () => {
  // 03.02: every model on the battlefield has a position — one standing exactly at the board origin is placed.
  test('an enemy model at (0, 0) engages: Godot `if pos:` skips it, fixed it counts', () => {
    const radiusPx = ((32.0 / 25.4) * 40.0) / 2.0;
    const at0 = { id: 'e0', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: 0, y: 0 } };
    const st = board(0, 2.0 * radiusPx + 0.5 * 40.0, at0); // m0 half an inch from the origin model, edge to edge
    (st.units.U_ME.models as Dict[])[0].position.y = 0;
    (st.units.U_ME.models as Dict[])[1].position.y = 0;
    assert.equal(isUnitEngagedMp(st, 'U_ME'), false, 'faithful: the origin model is skipped as unplaced');
    st.meta.rules_profile = { fixed: ['Y3-1'] };
    assert.equal(isUnitEngagedMp(st, 'U_ME'), true, 'fixed: the origin model engages');
    // an absent position is still unplaced in fixed mode
    delete (st.units.U_FOE.models as Dict[])[0].position;
    assert.equal(isUnitEngagedMp(st, 'U_ME'), false, 'fixed: a model with no position is unplaced');
  });
});

describe('fixed: Y3-3', () => {
  // 09.07 Fall Back: "your unit must be unengaged" at the end of the move (txt:1434-1435); 03.01: else that unit
  // cannot make that move — so its CONFIRM is not offered while it would be refused (RESET still is).
  test('a Fall Back that still ends in engagement range: CONFIRM_UNIT_MOVE not offered (faithful: offered and refused)', () => {
    for (const fixed of [false, true]) {
      const ctx = makeCtx(fixed ? ['Y3-3'] : []);
      const st = board(0.5);
      startPhase(ctx, st);
      assert.ok(dispatch(ctx, st, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_ME', player: 1, payload: { fall_back_mode: 'ordered_retreat' } } as Action).success);
      // the destination is where it stands (still engaged): Godot's SET_MODEL_DEST records it (process only)
      const tx = new Tx(st);
      const r = movementPhase.process(ctx, st, { type: 'SET_MODEL_DEST', actor_unit_id: 'U_ME', payload: { model_id: 'm0', dest: [300, 300] } } as Action, tx);
      assert.ok(r.success);
      assert.equal(movementPhase.validate(ctx, st, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_ME', player: 1 } as Action).valid, false, 'the confirm is refused');
      const offered = movementAvailableActions(ctx, st).filter((a) => a.actor_unit_id === 'U_ME').map((a) => a.type);
      assert.equal(offered.includes('CONFIRM_UNIT_MOVE'), !fixed, `${fixed ? 'fixed' : 'faithful'}: CONFIRM_UNIT_MOVE ${fixed ? 'not ' : ''}offered`);
      assert.ok(offered.includes('RESET_UNIT_MOVE'), 'RESET stays the way out');
    }
  });
});

describe('fixed: Y3-4', () => {
  // 15.02 COMMAND RE-ROLL "just after you make ... an Advance roll ... you re-roll that roll" (txt:2651-2670): the
  // pending decision is the player's one choice on that roll — no other move begins and the phase does not end first.
  test('during the Advance Command Re-roll pause: BEGIN_* / REMAIN_STATIONARY / END_MOVEMENT refused and not offered; the decision still answers', () => {
    const st = save('cus11e_c5_active');
    st.stratagem_manager = { ...((st.stratagem_manager ?? {}) as Dict), usage_history: { '1': [], '2': [] }, active_effects: [] } as never;
    (st.players as Dict)['1'].cp = 6;
    st.meta.phase = Phase.MOVEMENT;
    const ctx = makeCtx(['Y3-4'], 1);
    startPhase(ctx, st);
    drain(ctx, st);
    assert.ok(dispatch(ctx, st, { type: 'BEGIN_ADVANCE', actor_unit_id: 'U_CUSTODIAN_WARDENS_A', player: 1 } as Action).success);
    drain(ctx, st);
    assert.equal(ml(st)._awaiting_reroll_decision, true, 'the Advance roll waits for the re-roll decision');
    for (const a of [
      { type: 'BEGIN_ADVANCE', actor_unit_id: 'U_CUSTODIAN_WARDENS_A' },
      { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_CUSTODIAN_WARDENS_A' },
      { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_TELEMON_A' },
      { type: 'REMAIN_STATIONARY', actor_unit_id: 'U_TELEMON_A' },
      { type: 'END_MOVEMENT' },
    ]) {
      const v = movementPhase.validate(ctx, st, { ...a, player: 1 } as Action);
      assert.equal(v.valid, false, `${a.type} ${String((a as Dict).actor_unit_id ?? '')} refused`);
    }
    const again = dispatch(ctx, st, { type: 'BEGIN_ADVANCE', actor_unit_id: 'U_CUSTODIAN_WARDENS_A', player: 1 } as Action);
    assert.equal(again.success, false, 'no free second Advance roll');
    const offered = movementAvailableActions(ctx, st).map((a) => String(a.type));
    assert.ok(!offered.some((t) => t.startsWith('BEGIN_') || t === 'REMAIN_STATIONARY' || t === 'END_MOVEMENT'), `not offered: ${offered.join(', ')}`);
    assert.equal(movementPhase.validate(ctx, st, { type: 'DECLINE_COMMAND_REROLL', player: 1 } as Action).valid, true);
    assert.ok(dispatch(ctx, st, { type: 'DECLINE_COMMAND_REROLL', player: 1 } as Action).success);
    assert.equal(ml(st)._awaiting_reroll_decision, false);
    assert.equal(movementPhase.validate(ctx, st, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_TELEMON_A', player: 1 } as Action).valid, true, 'after the decision the other unit may move');
  });
});

describe('fixed: Y3-5', () => {
  // 15.07 RAPID INGRESS: the unit makes an ingress move (20.04, txt:3255-3270); one that cannot be set up never
  // arrives — the player backs out (DECLINE), the unit stays in reserves and the stratagem is given back (15.01 CP
  // are paid to use a stratagem, txt:2506). Then the phase ends as after any decline.
  test('after USE and a refused set-up, DECLINE backs out: CP refunded, usage cleared, unit still in reserves, phase over', () => {
    const unit = 'U_CALADIUS_GRAV-TANK_E';
    const st = save('ri_pretrigger');
    st.meta.phase = Phase.MOVEMENT;
    const ctx = makeCtx(['Y3-5']);
    startPhase(ctx, st);
    drain(ctx, st);
    assert.ok(dispatch(ctx, st, { type: 'END_MOVEMENT', player: 2 } as Action).success);
    const cp0 = Number((st.players as Dict)['1'].cp);
    assert.ok(dispatch(ctx, st, { type: 'USE_RAPID_INGRESS', unit_id: unit, player: 1 } as Action).success);
    assert.ok(Number((st.players as Dict)['1'].cp) < cp0, 'the use paid its CP');
    const n = (st.units[unit].models as Dict[]).length;
    const off = Array.from({ length: n }, (_, i) => ({ x: -500.0 - 60.0 * i, y: -500.0 }));
    assert.equal(dispatch(ctx, st, { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', unit_id: unit, model_positions: off, player: 1 } as Action).success, false, 'off-board set-up refused');
    assert.equal(movementPhase.validate(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 1 } as Action).valid, true, 'fixed: DECLINE accepted after USE');
    const d = dispatch(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 1 } as Action);
    assert.ok(d.success, d.error);
    assert.equal(Number((st.players as Dict)['1'].cp), cp0, 'the CP is refunded');
    const hist = (((st.stratagem_manager ?? {}) as Dict).usage_history?.['1'] ?? []) as Dict[];
    assert.ok(!hist.some((h) => String(h.stratagem_id).startsWith('rapid_ingress')), 'the use is not recorded');
    assert.equal(Number(st.units[unit].status), UnitStatus.IN_RESERVES, 'the unit stays in reserves');
    assert.equal(ml(st)._rapid_ingress_unit_id, '', 'the selection is cleared');
    // the decline ends the phase as Godot's: the end-of-Movement windows (FIRE OVERWATCH 15.08) open, then the phase completes
    const w = getPendingStratagemWindow(st) as Dict | null;
    assert.ok(st.meta.phase !== Phase.MOVEMENT || String(w?.window_id ?? '') === 'movement_phase_end', `the phase end ran (${st.meta.phase}, ${String(w?.window_id ?? 'no window')})`);
    drain(ctx, st);
    assert.notEqual(st.meta.phase, Phase.MOVEMENT, 'the phase ended');
  });
  test('faithful (default): DECLINE stays refused after USE (Godot; pinned by movement-rapid-ingress-stuck)', () => {
    const st = save('ri_pretrigger');
    st.meta.phase = Phase.MOVEMENT;
    const ctx = makeCtx();
    startPhase(ctx, st);
    drain(ctx, st);
    assert.ok(dispatch(ctx, st, { type: 'END_MOVEMENT', player: 2 } as Action).success);
    assert.ok(dispatch(ctx, st, { type: 'USE_RAPID_INGRESS', unit_id: 'U_CALADIUS_GRAV-TANK_E', player: 1 } as Action).success);
    assert.equal(movementPhase.validate(ctx, st, { type: 'DECLINE_RAPID_INGRESS', player: 1 } as Action).valid, false);
  });
});

describe('fixed: AI4-AIRCRAFT-MOVE', () => {
  // 23.02 (Godot B7, MovementPhase._validate_begin_normal_move / _validate_begin_advance): an AIRCRAFT unit can only
  // make ingress moves — so the phase does not offer it a Normal move or an Advance it would refuse.
  test('the Wazbom Blastajet (AIRCRAFT) is offered only REMAIN_STATIONARY (faithful: Normal / Advance offered and refused)', () => {
    for (const fixed of [false, true]) {
      const st = save('asym_orks_vs_custodes_postdeploy');
      st.meta.phase = Phase.MOVEMENT;
      st.meta.active_player = 2;
      const ctx = makeCtx(fixed ? ['AI4-AIRCRAFT-MOVE'] : []);
      const offered = movementAvailableActions(ctx, st).filter((a) => a.actor_unit_id === 'U_WAZBOM_BLASTAJET').map((a) => String(a.type)).sort();
      if (fixed) assert.deepEqual(offered, ['REMAIN_STATIONARY'], 'fixed: only Remain Stationary');
      else assert.deepEqual(offered, ['BEGIN_ADVANCE', 'BEGIN_NORMAL_MOVE', 'REMAIN_STATIONARY'], 'faithful: Godot offers all three');
      for (const t of ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE']) assert.equal(movementPhase.validate(ctx, st, { type: t, actor_unit_id: 'U_WAZBOM_BLASTAJET', player: 2 } as Action).valid, false, `${t} refused either way`);
    }
  });
});
