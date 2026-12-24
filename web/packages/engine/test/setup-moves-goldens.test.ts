// Orks / Adeptus Custodes pre-game SCOUT moves and RAPID INGRESS against Godot (session AI2):
// golden fixtures/godot-setup-moves-goldens.json.gz from 40k/tools/parity/export_setup_moves_goldens.gd
// (see its header). Same pairings / builder-pool armies / anchors as the setup-placement golden.
//   scout: every Scouts unit deployed on its zone slot, ScoutPhase entered (pending lists compared),
//          then per recorded step BEGIN_SCOUT_MOVE (result), SET_SCOUT_MODEL_DEST verdicts (Scout
//          distance -0.5" / +0.5", next to the enemy, off board), SKIP_SCOUT_MOVE (result) and the
//          phase members after. The Scout distance includes the codex grants (pre-game codex moves).
//   rapid: per defender reserve unit, from the same state: END_MOVEMENT (the Rapid Ingress offer:
//          awaiting, eligible units), the USE_RAPID_INGRESS verdict, and when valid its result, the
//          CP after and the PLACE_RAPID_INGRESS_REINFORCEMENT verdicts at three probes.
// Start-of-phase stratagem windows are declined before validating (Godot's validate_action does
// not wait on them; the engine's validate is execute_action's gate). Exact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '../src/core/diff.ts';
import { dispatch, startPhase } from '../src/core/index.ts';
import type { EngineContext, State } from '../src/core/index.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { applyArmyToGameState } from '../src/data/army/apply.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { setupQueries as Q } from '../src/phases/setup/index.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-setup-moves-goldens.json.gz', import.meta.url))))) as Dict;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));
const PLAYER: Dict = { 'adeptus-custodes': 1, orks: 2 };
const ANCHORS: Dict = { 1: 'U_CUSTODIAN_GUARD_SODALITY_A', 2: 'U_BOYZ_A' };
const ARRIVE = ['mid', 'near_enemy', 'edge'];

function armyText(fid: string, pick: Dict): string {
  const army = cloneValue(golden.pool[fid]) as Dict;
  army.faction.detachment = pick.detachment;
  delete army.faction.detachments;
  for (const e of pick.enhanced as Dict[]) {
    const c = cloneValue(golden.pool[fid].units[e.from]) as Dict;
    c.id = e.unit_id;
    c.meta.enhancements = [e.enhancement];
    army.units[e.unit_id] = c;
  }
  return canon(army); // Godot's JSON.stringify sorts keys
}

/** The exporter's anchored state: both armies applied, the stratagem manager block Godot loaded, the anchors deployed. */
function anchored(pr: Dict, eq: (w: string, a: unknown, b: unknown) => void): Dict {
  const s = cloneValue(golden.base) as Dict;
  for (const fid of ['adeptus-custodes', 'orks']) {
    const r = loadArmyListDetailed(armyText(fid, pr.pick[fid]), PLAYER[fid], { tables }, '_setup_probe');
    eq(`${fid} load`, r.error, '');
    applyArmyToGameState(s as never, r.army, PLAYER[fid]);
  }
  s.stratagem_manager = cloneValue(pr.stratagem_manager);
  for (const p of [1, 2]) {
    const pos = golden.positions[`${ANCHORS[p]}|anchor`];
    s.units[ANCHORS[p]].status = 2;
    s.units[ANCHORS[p]].models.forEach((m: Dict, k: number) => { m.position = { x: pos[k].x, y: pos[k].y }; });
  }
  return s;
}

const ctxOf = (s: Dict): EngineContext => engineContextFor({ initialState: s } as never, { seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) });
const res = (r: Dict): Dict => ({ success: r.success === true, errors: r.success === true ? [] : r.errors ?? [], error: r.success === true ? '' : String(r.error ?? '') });
const verdict = (v: Dict): Dict => ({ valid: v.valid === true, errors: v.errors ?? [] });
function declineWindows(ctx: EngineContext, s: Dict, fails: string[], w: string): void {
  for (let g = 0; g < 8 && hasPendingStratagemWindow(s as State); g++) {
    const pend = getPendingStratagemWindow(s as State);
    const r = dispatch(ctx, s as State, { type: 'DECLINE_WINDOW_STRATAGEM', player: pend.player, window_id: pend.window_id }) as Dict;
    if (r.success !== true) { fails.push(`${w} decline window: ${String(r.error ?? '')}`); break; }
  }
}

test('Orks / Custodes Scout moves and Rapid Ingress match Godot', () => {
  const fails: string[] = [];
  let checks = 0;
  const eq = (what: string, mine: unknown, godot: unknown): void => {
    checks++;
    if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 300)} vs godot ${canon(godot).slice(0, 300)}`);
  };
  let rapidCycles = 0;
  for (const pr of golden.pairings as Dict[]) {
    const w = `[${pr.pick['adeptus-custodes'].detachment} / ${pr.pick.orks.detachment}]`;
    const base = anchored(pr, (a, b, c) => eq(`${w} ${a}`, b, c));
    // --- Scout ---
    {
      const s = cloneValue(base) as Dict;
      const place = (uid: string, key: string): void => {
        const pos = golden.positions[`${uid}|${key}`];
        s.units[uid].status = 2;
        s.units[uid].models.forEach((m: Dict, k: number) => { m.position = { x: pos[k].x, y: pos[k].y }; });
      };
      for (const uid of pr.scout.placed as string[]) place(uid, 'scout_slot');
      for (const uid of Object.values(pr.scout.screens ?? {}) as string[]) place(uid, 'screen');
      s.meta.phase = Phase.SCOUT;
      s.meta.active_player = 1;
      const ctx = ctxOf(s);
      const view = (st: Dict = s): Dict => {
        const l = st.phase_state?.scout ?? {};
        return { active: Math.trunc(Number(st.meta.active_player)), pending: { '1': l.scout_units_pending?.['1'] ?? [], '2': l.scout_units_pending?.['2'] ?? [] }, completed: l.scout_units_completed ?? [], current: Math.trunc(Number(l.current_scout_player ?? 0)) };
      };
      // Godot's exporter drives a lone ScoutPhase (no transition): a step that completes the phase is
      // compared on the view taken as SCOUT completes (CoreHooks.onPhaseCompleted, before the advance)
      let atCompletion: Dict[] = [];
      const inner = ctx.hooks.onPhaseCompleted;
      (ctx as Dict).hooks = { ...ctx.hooks, onPhaseCompleted: (hc: EngineContext, hs: State, phase: number, tx: never) => {
        if (phase === Phase.SCOUT) atCompletion.push(view(hs as Dict));
        return inner?.(hc, hs, phase, tx);
      } };
      const seen = (): Dict => (atCompletion.length > 0 ? { ...atCompletion[0], phase_completed: atCompletion.length } : { ...view(), phase_completed: 0 });
      startPhase(ctx, s as State);
      declineWindows(ctx, s, fails, w);
      eq(`${w} scout entered`, seen(), pr.scout.entered);
      const handler = ctx.registry.get(Phase.SCOUT)!;
      for (const st of pr.scout.steps as Dict[]) {
        const sw = `${w} scout ${st.unit_id}`;
        eq(`${sw} distance`, Q.scoutDistance(ctx, s as State, st.unit_id), st.scout_distance);
        eq(`${sw} begin`, res(dispatch(ctx, s as State, { type: 'BEGIN_SCOUT_MOVE', unit_id: st.unit_id, player: st.player }) as Dict), st.begin);
        const m0 = s.units[st.unit_id].models[0];
        for (const k of Object.keys(st.dests)) {
          eq(`${sw} dest ${k}`, verdict(handler.validate(ctx, s as State, { type: 'SET_SCOUT_MODEL_DEST', unit_id: st.unit_id, model_id: String(m0.id ?? 'm1'), destination: st.dests[k], player: st.player })), st.verdicts[k]);
        }
        atCompletion = [];
        eq(`${sw} skip`, res(dispatch(ctx, s as State, { type: 'SKIP_SCOUT_MOVE', unit_id: st.unit_id, player: st.player }) as Dict), st.skip);
        if (st.after.phase_completed > 0) {
          // The step that completes SCOUT: TurnManager._on_phase_completed (SCOUT -> the first-turn
          // player is active) runs before the capture point here, while the exporter's lone phase is
          // not wired to TurnManager. `active` is compared against that rule instead.
          const { active: _a, ...mine } = seen();
          const { active: _g, ...theirs } = st.after;
          eq(`${sw} after (completed)`, mine, theirs);
          eq(`${sw} first-turn player active`, Math.trunc(Number(s.meta.active_player)), Math.trunc(Number(s.meta.first_turn_player ?? 1)) === 2 ? 2 : 1);
        } else eq(`${sw} after`, seen(), st.after);
      }
    }
    // --- Rapid Ingress ---
    for (const c of (pr.rapid ?? []) as Dict[]) {
      rapidCycles++;
      const cw = `${w} rapid P${c.defender} ${c.unit_id}`;
      const s = cloneValue(base) as Dict;
      const ctx0 = ctxOf(s);
      for (const uid of Object.keys(s.units)) {
        if (Number(s.units[uid].status ?? 0) === 0) {
          s.units[uid].status = 7;
          s.units[uid].reserve_type = Q.unitHasDeepStrike(ctx0, s as State, uid) ? 'deep_strike' : 'strategic_reserves';
        }
      }
      s.meta.phase = Phase.MOVEMENT;
      s.meta.battle_round = 2;
      s.meta.active_player = c.active;
      s.players[String(c.defender)].cp = 3;
      const ctx = ctxOf(s);
      startPhase(ctx, s as State);
      declineWindows(ctx, s, fails, cw);
      s.meta.active_player = c.active;
      const er = dispatch(ctx, s as State, { type: 'END_MOVEMENT', player: c.active }) as Dict;
      eq(`${cw} end`, { success: er.success === true, awaiting: er.result?.awaiting_rapid_ingress === true, eligible: er.result?.rapid_ingress_eligible_units ?? [], errors: er.success === true ? [] : er.errors ?? [] }, c.end);
      const mv = ctx.registry.get(Phase.MOVEMENT)!;
      const use = verdict(mv.validate(ctx, s as State, { type: 'USE_RAPID_INGRESS', unit_id: c.unit_id, player: c.defender }));
      eq(`${cw} use`, use, c.use);
      if (c.use.valid !== true || use.valid !== true) continue;
      eq(`${cw} use exec`, res(dispatch(ctx, s as State, { type: 'USE_RAPID_INGRESS', unit_id: c.unit_id, player: c.defender }) as Dict), c.use_exec);
      eq(`${cw} cp after`, Math.trunc(Number(s.players[String(c.defender)].cp ?? 0)), c.cp_after);
      for (const probe of ARRIVE) {
        const mp = golden.positions[`${c.unit_id}|a_${probe}`];
        eq(`${cw} place @${probe}`, verdict(mv.validate(ctx, s as State, { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', unit_id: c.unit_id, model_positions: mp, model_rotations: mp.map(() => 0), player: c.defender })), c.place[probe]);
      }
    }
  }
  assert.ok(rapidCycles > 500, `scope: ${rapidCycles} rapid cycles`);
  assert.deepEqual(fails, [], `${fails.length} mismatches of ${checks}:\n${fails.slice(0, 40).join('\n')}`);
});
