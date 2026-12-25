// Parity: checklist 2.7 (movement and fight rules) against Godot.
// Oracle: 40k/tools/parity/export_movement_fight_goldens.gd ->
// test/fixtures/godot-movement-fight-goldens.json.gz, a list of steps:
//   bundle / goto   replay a committed replay bundle diff-only (as
//                   replay-batch.test.ts does: every state is hash-checked
//                   there) to just before / after an action, and query there
//                   — every recorded move, charge, pile-in, consolidation and
//                   fighter selection of the game;
//   state           a generated board (thresholds, base shapes, terrain,
//                   fight order, dice);
//   hooks           Godot's codex answers in that state (recorded; this test
//                   registers recorder implementations, so the call-site
//                   wiring is checked without porting a codex);
//   call            one rules call, its arguments and Godot's exact result
//                   (dice: RulesEngine.RNGService.new(seed) -> GodotRng(seed)).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { gunzipSync } from 'node:zlib';
import { readGolden, plain, compareGolden, GoldenFloat } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';

// O's real EngagementDeps (src/rules/targeting-deps.ts), codex-free visibility.
const godotEngagementDeps = engagementDeps({ memo: createTargetingMemo() });
import { parseGodotJson, restoreComplexTypes } from '../src/state/index.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { GodotRng } from '../src/rng/index.ts';
import { vec } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { availableMoveTypes, getMoveType, ConsolidationMove, PileInMove, chargeTargetsWithin, closestEnemyInches, enemiesWithin, surgeTargetGroupIds } from '../src/rules/movetypes/index.ts';
import type { MoveEnv } from '../src/rules/movetypes/index.ts';
import { IngressMove } from '../src/rules/movetypes/arrival-moves.ts';
import { unitMove, fightPivotCostForModel, fightEffectiveMoveCap, movementDragBudget } from '../src/rules/movement.ts';
import { eligibleToCharge, chargeTargetsWithin12, chargeTargetIneligibilityReason, validateChargePaths, validateBaseToBasePossible } from '../src/rules/charge.ts';
import { isEligibleToFight, fightTargetsInEngagement, eligibleMeleeModelIndices, canUnitPileIn, canUnitConsolidate } from '../src/rules/fight.ts';
import { emptySequencer, reduceSequencer } from '../src/rules/fight-sequencer.ts';
import type { SequencerOp } from '../src/rules/fight-sequencer.ts';
import { checkUnitCoherency, checkAttachedUnitCoherency, groupBattleShocked, enforceCoherency11e } from '../src/rules/coherency.ts';
import { hazardRolls, leadershipRoll, battleshockTestRequired, battleshockOutcome } from '../src/rules/battleshock.ts';
import { currentPositions, solveReactiveMove, validateReactiveMove, surgeTarget, positionDiffs } from '../src/rules/reactive-move.ts';

type Dict = { [key: string]: any };

const G = readGolden('godot-movement-fight-goldens.json.gz') as { [k: string]: Golden };
const STEPS = G.steps as Golden[];

/** Golden -> golden with {_type:"Vector2"} turned into plain {x, y} (TS vectors are plain objects). */
function untag(g: Golden): Golden {
  if (g instanceof GoldenFloat || g === null || typeof g !== 'object') return g;
  if (Array.isArray(g)) return g.map(untag);
  const o = g as { [k: string]: Golden };
  if (o._type === 'Vector2') return { x: o.x, y: o.y };
  const out: { [k: string]: Golden } = {};
  for (const k of Object.keys(o)) out[k] = untag(o[k]);
  return out;
}

/** Inputs: plain JS, Godot typed values restored (Vector2 -> GodotVector2 {x, y}). */
const input = (g: Golden): any => restoreComplexTypes(plain(g));
const asVec = (p: any): V => vec(Number(p.x), Number(p.y));
const asPositions = (d: Dict): { [k: string]: V } => Object.fromEntries(Object.keys(d).map((k) => [k, asVec(d[k])]));

// ─────────────────────────────────────────────── recorder codex ──

const RECORDED: [string, string, unknown][] = [
  ['move_bonus_inches', 'sum', 0],
  ['move_modifier', 'sum', 0],
  ['ignores_move_penalties', 'any', false],
  ['blocks_charge', 'any', false],
  ['advance_allows_charge', 'any', false],
  ['fall_back_allows_charge', 'any', false],
  ['has_fights_first', 'any', false],
  ['group_fights_first', 'any', false],
];
const RECORDED_BY_ID: [string, unknown][] = [
  ['any_consolidation_mode', false],
  ['consolidation_objective_override', false],
  ['where_dya_fink_forces_desperate_escape', false],
  ['forces_desperate_escape', false],
  ['corner_the_quarry_source', ''],
  ['savage_frenzy_source', ''],
  ['corner_the_quarry_hazard_modifier', 0],
  ['savage_frenzy_hazard_modifier', 0],
  ['desperate_escape_hazard_modifier', 0],
  ['where_dya_fink_extra_hazard', { count: 0, modifier: 0 }],
];

function recorderCodex(table: Map<string, unknown>, used: Map<string, number>): CodexHooks {
  const look = (key: string, dflt: unknown): any => {
    if (!table.has(key)) return dflt;
    const name = key.split('|')[0];
    used.set(name, (used.get(name) ?? 0) + 1);
    return table.get(key);
  };
  const codex = new CodexHooks();
  for (const [name, , dflt] of RECORDED) codex.register(name as never, ((_e: unknown, u: Dict) => look(`${name}|${u?.id}`, dflt)) as never, 'recorded');
  for (const [name, dflt] of RECORDED_BY_ID) codex.register(name as never, ((_e: unknown, uid: string) => look(`${name}|${uid}`, dflt)) as never, 'recorded');
  codex.register('fight_move_cap', ((_e: unknown, uid: string, base: number) => look(`fight_move_cap|${uid}`, base)) as never, 'recorded');
  return codex;
}

// ─────────────────────────────────────────────── bundle replay ──

class BundleCursor {
  state: Dict;
  ops: (() => void)[] = [];
  /** ops index of "before action i" */
  before: number[] = [];
  p = 0;
  constructor(file: string) {
    // g02/g06 are manifest-only in fixtures/replay/ and kept in fixtures/replay-extra/ for this oracle.
    const url = file.startsWith('replay/') ? oracleBundleUrl(file) ?? new URL(`./fixtures/${file}`, import.meta.url) : new URL(`./fixtures/${file}`, import.meta.url);
    const B = parseGodotJson(gunzipSync(readFileSync(url)).toString('utf8')) as Dict;
    this.state = structuredClone(B.initial_snapshot);
    const events = new Map<number, Dict[]>();
    for (const ev of B.phase_events as Dict[]) {
      if (!events.has(ev.after_action_index)) events.set(ev.after_action_index, []);
      events.get(ev.after_action_index)!.push(ev);
    }
    const ev = (k: number) => () => {
      for (const e of events.get(k) ?? []) applyStateChanges(this.state, e.state_diffs);
    };
    this.ops.push(ev(-1));
    (B.actions as Dict[]).forEach((e, i) => {
      this.before[i] = this.ops.length;
      this.ops.push(() => {
        applyStateChanges(this.state, e.action._replay_diffs ?? []);
        applyStateChanges(this.state, e.unrecorded_diffs ?? []);
      });
      this.ops.push(ev(i));
    });
  }
  goto(index: number, when: string): void {
    const target = this.before[index] + (when === 'after' ? 1 : 0);
    assert.ok(target >= this.p, `bundle cursor moves backwards (${this.p} -> ${target})`);
    while (this.p < target) this.ops[this.p++]();
  }
}

// ─────────────────────────────────────────────── the dispatcher ──

type Fn = (env: MoveEnv, board: Dict, a: any[]) => unknown;
const unit = (board: Dict, id: string): Dict => board.units[id];
const rng = (seed: number): GodotRng | null => (seed >= 0 ? new GodotRng(seed) : null);

const FNS: { [fn: string]: Fn } = {
  available_for: (env, b, [uid]) => availableMoveTypes(env, uid, b),
  eligible: (env, b, [id, uid]) => getMoveType(id)!.eligible(env, uid, b),
  select_mode: (env, b, [id, uid, ctx]) => getMoveType(id)!.selectMode(env, uid, b, ctx),
  before_moving: (env, b, [id, uid, ctx, seed]) => getMoveType(id)!.beforeMoving(env, uid, b, rng(seed), ctx),
  after_moving_conditions: (env, b, [id, uid, ctx]) => getMoveType(id)!.afterMovingConditions(env, uid, b, ctx),
  after_moving_effects: (env, _b, [id, uid, ctx]) => getMoveType(id)!.afterMovingEffects(env, uid, ctx),
  max_distance: (env, b, [id, uid, ctx]) => getMoveType(id)!.maxDistanceInches(env, unit(b, uid), ctx),
  unit_move: (env, b, [uid]) => unitMove(env, unit(b, uid)),
  check_unit_coherency: (_e, b, [uid]) => checkUnitCoherency(unit(b, uid)),
  attached_coherency: (_e, b, [uid]) => checkAttachedUnitCoherency(uid, b.units),
  group_battle_shocked: (_e, b, [uid]) => groupBattleShocked(uid, b.units),
  enforce_coherency: (_e, b) => enforceCoherency11e(b.units),
  unit_sweep: (_e, b) => {
    const out: Dict = {};
    for (const id of Object.keys(b.units)) {
      out[id] = [isEligibleToFight(id, b), checkAttachedUnitCoherency(id, b.units).offenders.map((o) => `${o.unit_id}/${o.model_id}`), groupBattleShocked(id, b.units)];
    }
    return out;
  },
  eligible_to_charge: (env, b, [uid]) => eligibleToCharge(env, uid, b),
  charge_targets_within_12: (_e, b, [uid]) => chargeTargetsWithin12(uid, b),
  closest_enemy_inches: (_e, b, [uid]) => closestEnemyInches(uid, b),
  charge_targets_within: (_e, b, [uid, c]) => chargeTargetsWithin(uid, b, c),
  charge_target_ineligibility_reason: (_e, b, [uid, tid]) => chargeTargetIneligibilityReason(uid, tid, b),
  validate_charge_paths: (env, b, [uid, targets, roll, paths]) => validateChargePaths(env, uid, targets, roll, paths, b),
  validate_base_to_base: (env, b, [uid, paths, targets, roll]) => validateBaseToBasePossible(env, uid, paths, targets, b, roll),
  is_eligible_to_fight: (_e, b, [uid]) => isEligibleToFight(uid, b),
  fight_targets: (_e, b, [uid]) => fightTargetsInEngagement(uid, b),
  melee_indices: (_e, b, [uid]) => eligibleMeleeModelIndices(unit(b, uid), b),
  can_unit_pile_in: (_e, b, [uid]) => canUnitPileIn(uid, b),
  can_unit_consolidate: (_e, b, [uid]) => canUnitConsolidate(uid, b),
  pile_in_targets: (_e, b, [uid, r]) => enemiesWithin(uid, b, r),
  model_move_allowed: (env, b, [id, uid, idx, np, ctx]) => (getMoveType(id) as PileInMove).modelMoveAllowed(env, uid, unit(b, uid).models[idx], np, b, ctx),
  objective_candidates_scored: (env, b, [uid]) => (getMoveType('consolidation') as ConsolidationMove).objectiveCandidatesScored(env, uid, b),
  fight_pivot_cost: (_e, b, [uid, idx]) => fightPivotCostForModel(unit(b, uid), unit(b, uid).models[idx] ?? {}),
  fight_effective_cap: (env, b, [uid, idx, rots, key, base]) => fightEffectiveMoveCap(env, unit(b, uid), unit(b, uid).models[idx], rots, key, base),
  drag_budget: (_e, _b, [md]) => movementDragBudget(md),
  surge_target_group: (_e, b, [tid]) => surgeTargetGroupIds(tid, b),
  ingress_validate: (env, b, [uid, positions, ctx]) => {
    const c: Dict = { ...ctx };
    if (c.opponent_zone) c.opponent_zone = (c.opponent_zone.data ?? c.opponent_zone).map(asVec);
    return (getMoveType('ingress') as IngressMove).validateSetup(env, uid, b, (positions as Dict[]).map(asVec), c);
  },
  hazard_rolls: (_e, b, [uid, count, seed, mod]) => hazardRolls(unit(b, uid), count, new GodotRng(seed), mod),
  leadership_roll: (_e, b, [uid, ld, seed]) => {
    const lu = structuredClone(unit(b, uid));
    if (ld === null) delete lu.meta.stats.leadership;
    else lu.meta.stats.leadership = ld;
    return leadershipRoll(lu, new GodotRng(seed));
  },
  battleshock_test_required: (_e, _b, [a, b, c]) => battleshockTestRequired(a, b, c),
  battleshock_outcome: (_e, _b, [ok]) => battleshockOutcome(ok),
  sequencer: (env, b, [ops]) => {
    let s = emptySequencer();
    const results: unknown[] = [];
    const states: unknown[] = [];
    for (const op of ops as SequencerOp[]) {
      const r = reduceSequencer(env, s, b, op);
      s = r.state;
      results.push(r.result === undefined ? null : r.result);
      states.push(structuredClone(s));
    }
    return { results, states };
  },
  reactive_current_positions: (_e, b, [uid]) => currentPositions(uid, b),
  reactive_surge_target: (_e, b, [uid]) => surgeTarget(uid, b),
  reactive_solve: (env, b, [kind, uid, origin, mx, opts]) => solveReactiveMove(env, kind, uid, asPositions(origin), mx, opts, b),
  reactive_validate: (env, b, [kind, uid, origin, proposed, mx, opts]) => {
    const o: Dict = { ...opts };
    if (o.reference) o.reference = asPositions(o.reference);
    return validateReactiveMove(env, kind, uid, asPositions(origin), asPositions(proposed), mx, o, b);
  },
  reactive_position_diffs: (_e, _b, [sol]) => positionDiffs(asPositions(sol)),
};

// ─────────────────────────────────────────────────────── the run ──

test('movement/fight goldens: header', () => {
  const h = plain(G.header) as Dict;
  assert.equal(h.format, 'w40k-movement-fight-goldens');
  assert.equal(h.edition, 11);
  assert.ok(STEPS.length > 1000, `only ${STEPS.length} steps`);
});

test('movement/fight goldens: every call matches Godot', () => {
  const table = new Map<string, unknown>();
  const used = new Map<string, number>();
  const counts = new Map<string, number>();
  const failures: string[] = [];
  let cursor: BundleCursor | null = null;
  let board: Dict = {};
  let where = '';
  const env = (): MoveEnv => ({ ctx: createContext({ registry: new PhaseRegistry(), codex: recorderCodex(table, used) }), state: board, eng: godotEngagementDeps });
  let e = env();
  for (const raw of STEPS) {
    const step = raw as { [k: string]: Golden };
    const op = step.op as string;
    if (op === 'bundle') {
      cursor = new BundleCursor(step.file as string);
      board = cursor.state;
      table.clear();
      e = env();
      where = step.file as string;
    } else if (op === 'goto') {
      cursor!.goto(step.index as number, step.when as string);
      where = `${cursor === null ? '' : where.split('@')[0]}@${step.when}:${step.index}`;
    } else if (op === 'state') {
      cursor = null;
      board = input(step.state);
      table.clear();
      e = env();
      where = 'generated';
    } else if (op === 'hooks') {
      for (const [k, v] of Object.entries(plain(step.set) as Dict)) table.set(k, v);
      for (const k of plain(step.unset) as string[]) table.delete(k);
    } else if (op === 'call') {
      const fn = step.fn as string;
      const impl = FNS[fn];
      if (!impl) {
        failures.push(`${where} ${fn}: no TS dispatcher`);
        continue;
      }
      counts.set(fn, (counts.get(fn) ?? 0) + 1);
      let actual: unknown;
      try {
        actual = impl(e, board, input(step.args) as any[]);
      } catch (err) {
        failures.push(`${where} ${fn}(${JSON.stringify(plain(step.args)).slice(0, 200)}): threw ${(err as Error).stack?.split('\n').slice(0, 3).join(' | ')}`);
        continue;
      }
      const rep = compareGolden(actual, untag(step.out), { maxDiffs: 4 });
      if (rep.diffs.length) failures.push(`${where} ${fn}(${JSON.stringify(plain(step.args)).slice(0, 200)}): ${rep.diffs.join('; ')}`);
    }
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  console.log(`# movement/fight goldens: ${total} calls ${JSON.stringify(Object.fromEntries(counts))}; non-neutral codex answers used: ${JSON.stringify(Object.fromEntries(used))}`);
  if (failures.length) {
    const byFn = new Map<string, number>();
    for (const f of failures) {
      const k = f.split(' ')[1]?.split('(')[0] ?? '?';
      byFn.set(k, (byFn.get(k) ?? 0) + 1);
    }
    assert.fail(`${failures.length} of ${total} calls differ ${JSON.stringify(Object.fromEntries(byFn))}\n${failures.filter((x) => !x.includes("leadership_roll")).slice(0, 25).join('\n')}`);
  }
});
