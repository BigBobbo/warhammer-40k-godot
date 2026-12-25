// AIPlayer's phase-signal handlers (AIPlayer.gd:1243-1700) — AI4. The engine
// reports each Godot `*_opportunity` signal as a `decision_required` event
// (src/engine/events.ts DecisionKind) whose `data` carries the signal's
// arguments BY THEIR GODOT NAMES (phase sessions: please emit exactly these):
//   reactive_stratagem   {defending_player, available_stratagems, target_unit_ids}
//   fire_overwatch       {defending_player, eligible_units, enemy_unit_id}        (MovementPhase)
//                        {moved_unit_id, defending_player, eligible_units}       (ChargePhase.overwatch_opportunity)
//   rapid_ingress        {defending_player, eligible_units}
//   tank_shock / heroic_intervention / fight_selection: no payload needed (re-evaluation only)
//   counter_offensive    {player, eligible_units}
//   epic_challenge       {unit_id, player}
//   ability_reroll       {unit_id, player, roll_context}
//   command_reroll       {unit_id, player, roll_context}
// The engine may instead put the signal's player only on the event (DecisionRequired.player:
// the defender / the deciding player); the driver passes data with `player` defaulted to it,
// and `defending_player` falls back to that.
// Each handler decides immediately (Godot evaluates inside the signal, on the
// state at that point) and submits through call_deferred (driver.submitReactive).

import { Phase } from '@w40k/engine/state';
import { godotDefect } from '@w40k/engine/engine';
import type { AiContext } from '../context.ts';
import { CURRENT_DM, type DmCall } from './decision-maker.ts';
import { gdFloat, gdInt, get, has, isEmpty, type Dict } from '../gd.ts';
import { takeThinkingSteps } from '../records.ts';
import { aiTakeFreeAdvanceReroll } from '../reactive/evaluators.ts';
import { rapidIngressSelected } from '../move/arrival-placement.ts';

/** The driver surface the handlers use. */
export interface ReactiveDriver {
  readonly c: AiContext;
  /** AIPlayer._dm(player): the seat's decision maker version and its context (src/driver/decision-maker.ts); absent: the current one. */
  dm?(player: number): DmCall;
  isAi(player: number): boolean;
  snapshot(): Dict;
  unitName(unitId: string): string;
  submitReactive(player: number, decision: Dict): void;
  /** AIPlayer._append_action_log({phase: current phase, action_type, description, player}); absent: not logged. */
  logAction?(player: number, actionType: string, description: string): void;
  defer(fn: () => void): void;
  submit(action: Dict): { success: boolean; error?: string; errors?: string[] };
  bumpActions(): void;
  gameOver(): boolean;
  /** The phase's validate of `action` on a copy of the live state `prepare` edits first (no writes). */
  validateOnCopy?(action: Dict, prepare: (s: Dict) => void): { valid: boolean; errors: unknown[] };
}

export type ReactiveHandler = (drv: ReactiveDriver, player: number, data: Dict) => void;

/** ChargeMove11e.WITHIN_TOLERANCE_INCHES */
const WITHIN_TOLERANCE_INCHES = 0.02;

/** AIPlayer._dm(player) with its context; a driver without seat versions: the current decision maker. */
function dmOf(drv: ReactiveDriver, player: number): DmCall {
  return drv.dm?.(player) ?? { dm: CURRENT_DM, c: drv.c };
}

/** _flush_reactive_thinking: the steps go to the game log (here: the print sink). */
function flush(drv: ReactiveDriver, player: number, header: string): void {
  const steps = takeThinkingSteps(drv.c.mem);
  if (steps.length > 0) drv.c.log(`AIPlayer: [P${player}] ${header}: ${steps.join(' | ')}`);
}

const reactiveStratagem: ReactiveHandler = (drv, _p, data) => {
  const dp = gdInt(get(data, 'defending_player', get(data, 'player', 0)));
  if (!drv.isAi(dp)) return;
  const dmc = dmOf(drv, dp);
  let d = dmc.dm.evaluateReactiveStratagem(dmc.c, dp, get(data, 'available_stratagems', []) as Dict[], get(data, 'target_unit_ids', []) as string[], drv.snapshot());
  flush(drv, dp, 'Defensive stratagem window (being shot at)');
  if (isEmpty(d)) d = { type: 'DECLINE_REACTIVE_STRATAGEM', player: dp, _ai_description: 'AI declines reactive stratagems' };
  d.player = dp;
  drv.submitReactive(dp, d);
};

const movementFireOverwatch: ReactiveHandler = (drv, _p, data) => {
  const dp = gdInt(get(data, 'defending_player', get(data, 'player', 0)));
  if (!drv.isAi(dp)) return;
  const dmc = dmOf(drv, dp);
  const d = dmc.dm.evaluateFireOverwatch(dmc.c, dp, get(data, 'eligible_units', []) as Dict[], String(get(data, 'enemy_unit_id', '')), drv.snapshot());
  flush(drv, dp, 'Fire Overwatch window (enemy moved)');
  d.player = dp;
  drv.submitReactive(dp, d);
};

// GODOT DEFECT AI4-RI-PLACE (copied; fix plan .llm/defect-fix-plan.md): a Rapid Ingress placement refused after USE (CP spent, unit stays in reserves).
// Fixed behind the switch: with !godotDefect(ctx, 'AI4-RI-PLACE') the placement is validated on a copy before USE for every seat.
const rapidIngress: ReactiveHandler = (drv, _p, data) => {
  const dp = gdInt(get(data, 'defending_player', get(data, 'player', 0)));
  if (!drv.isAi(dp)) return;
  const dmc = dmOf(drv, dp);
  let d = dmc.dm.evaluateRapidIngress(dmc.c, dp, get(data, 'eligible_units', []) as Dict[], drv.snapshot());
  flush(drv, dp, 'Rapid Ingress window (end of enemy movement)');
  if (isEmpty(d)) d = { type: 'DECLINE_RAPID_INGRESS', player: dp, _ai_description: 'AI declines Rapid Ingress' };
  d.player = dp;
  if (d.type === 'DECLINE_RAPID_INGRESS') {
    drv.submitReactive(dp, d);
    return;
  }
  const placement = (get(d, '_placement_action', {}) ?? {}) as Dict;
  delete d._placement_action;
  // _execute_rapid_ingress_sequence (call_deferred)
  drv.defer(() => {
    if (drv.gameOver()) return;
    // GODOT DEFECT AI3-RI1: Godot stalls a human active player on a refused Rapid Ingress placement (fixed here; .llm/defect-fix-plan.md).
    // Not in Godot (Z4-5, AI3-RI1): once USE_RAPID_INGRESS has selected the unit,
    // DECLINE_RAPID_INGRESS is refused (not awaiting), so a placement the phase then rejects
    // (e.g. the formation breaks coherency: evaluate_rapid_ingress never checks it) leaves the
    // prompt pending (has_pending_end_of_phase_prompt). An AI active player ends its Movement
    // phase anyway (Godot's recorded games do exactly that: the unit stays in reserves, the CP
    // is spent), but a HUMAN active player is held waiting on this AI forever. Only then is the
    // placement first checked against the phase's own validation, as if the unit were selected,
    // and the AI declines when it would be refused. AI-vs-AI play is Godot's, unchanged.
    const activePlayer = gdInt(get(get(drv.snapshot(), 'meta', {}) as Dict, 'active_player', 0));
    // GODOT DEFECT AI3-RI1 (switch): faithful = Godot's sequence for every seat (a refused set-up stalls a human).
    const humanStall = !godotDefect(drv.c.engine, 'AI3-RI1') && activePlayer !== dp && !drv.isAi(activePlayer);
    // GODOT DEFECT AI4-RI-PLACE (switch): fixed = check the placement for every seat before the CP is spent.
    const placeFix = !godotDefect(drv.c.engine, 'AI4-RI-PLACE');
    if ((humanStall || placeFix) && drv.validateOnCopy !== undefined) {
      const unitId = String(get(placement, 'unit_id', ''));
      const v = drv.validateOnCopy({ ...placement, player: dp }, (s) => {
        const ps = (s.phase_state ??= {}) as Dict;
        rapidIngressSelected((ps.movement ??= {}) as Dict, unitId, dp);
      });
      if (!v.valid) {
        const why = v.errors.map(String).join('; ');
        drv.c.log(`AIPlayer: Rapid Ingress placement for ${unitId} would be refused (${why}) — declining ${placeFix ? 'before spending the CP (AI4-RI-PLACE fixed)' : 'instead of stalling'}`);
        drv.bumpActions();
        drv.submit({ type: 'DECLINE_RAPID_INGRESS', player: dp, _ai_description: `AI declines Rapid Ingress (placement invalid: ${why})` });
        return;
      }
    }
    // Step 1: USE_RAPID_INGRESS goes into the action log before it is routed.
    const useDescription = String(get(d, '_ai_description', 'AI uses Rapid Ingress'));
    drv.logAction?.(dp, String(get(d, 'type', '')), useDescription);
    drv.c.log(`AIPlayer: Rapid Ingress Step 1 — Player ${dp} executing: ${useDescription}`);
    drv.bumpActions();
    const r = drv.submit(d);
    if (!r.success) {
      drv.bumpActions();
      drv.submit({ type: 'DECLINE_RAPID_INGRESS', player: dp, _ai_description: `AI declines Rapid Ingress (USE failed: ${String(r.error ?? r.errors ?? 'Unknown error')})` });
      return;
    }
    drv.c.log('AIPlayer: Rapid Ingress Step 1 succeeded — now placing unit');
    // Step 2: PLACE_RAPID_INGRESS_REINFORCEMENT, logged the same way.
    placement.player = dp;
    const placeDescription = String(get(placement, '_ai_description', 'Rapid Ingress placement'));
    drv.logAction?.(dp, String(get(placement, 'type', '')), placeDescription);
    drv.c.log(`AIPlayer: Rapid Ingress Step 2 — Player ${dp} executing: ${placeDescription}`);
    drv.bumpActions();
    const pr = drv.submit(placement);
    if (!pr.success) drv.c.log(`AIPlayer: Rapid Ingress PLACEMENT failed: ${String(pr.error ?? pr.errors ?? '')}`);
  });
};

const counterOffensive: ReactiveHandler = (drv, _p, data) => {
  const p = gdInt(get(data, 'player', 0));
  if (!drv.isAi(p)) return;
  const dmc = dmOf(drv, p);
  let eligible = get(data, 'eligible_units', []) as Dict[];
  // GODOT DEFECT AI4-CO-ATTACHED (copied): the offer (StratagemManager.get_counter_offensive_eligible_units ->
  // RulesEngine.is_attached_character, 19.05: only a standing bodyguard keeps a character attached) can list a
  // character whose bodyguard is destroyed, while FightPhase._validate_use_counter_offensive
  // (_fight_is_attached_character: any attached_to) refuses it ("... is an attached character — select its
  // bodyguard"). Godot's AI picks it, the USE is refused and the offer stays open (a web room then waits on it:
  // Y1 g70 seq 371). Fixed behind the switch: the AI only weighs the units whose USE the phase accepts.
  if (!godotDefect(drv.c.engine, 'AI4-CO-ATTACHED') && drv.validateOnCopy !== undefined) {
    const accepted = eligible.filter((e) => drv.validateOnCopy!({ type: 'USE_COUNTER_OFFENSIVE', unit_id: String(get(e, 'unit_id', '')), player: p }, () => {}).valid);
    if (accepted.length !== eligible.length) {
      drv.c.log(`AIPlayer: Counter-Offensive — the phase refuses ${eligible.filter((e) => !accepted.includes(e)).map((e) => String(get(e, 'unit_id', '?'))).join(', ')}; weighing ${accepted.length} unit(s) (AI4-CO-ATTACHED fixed)`);
      eligible = accepted;
    }
  }
  const d = dmc.dm.evaluateCounterOffensive(dmc.c, p, eligible, drv.snapshot());
  flush(drv, p, 'Counteroffensive window (enemy just fought)');
  // GODOT DEFECT AI4-CO-ATTACHED (copied): a refused USE leaves the offer open; fixed: decline it (below).
  if (godotDefect(drv.c.engine, 'AI4-CO-ATTACHED') || String(get(d, 'type', '')) !== 'USE_COUNTER_OFFENSIVE') {
    drv.submitReactive(p, d);
    return;
  }
  // AI4-CO-ATTACHED fixed (Y6's advice): a refused USE must not leave the offer open (Godot's AI then selects a fighter
  // under it, Y6-18): it is answered with DECLINE_COUNTER_OFFENSIVE at once.
  drv.defer(() => {
    if (drv.gameOver()) return;
    drv.logAction?.(p, 'USE_COUNTER_OFFENSIVE', String(get(d, '_ai_description', 'AI uses Counter-Offensive')));
    drv.c.log(`AIPlayer: Reactive stratagem — Player ${p} executing: USE_COUNTER_OFFENSIVE (${String(get(d, '_ai_description', ''))})`);
    drv.bumpActions();
    const r = drv.submit(d);
    if (r.success) return;
    const why = String(r.error ?? r.errors ?? 'refused');
    drv.c.log(`AIPlayer: Counter-Offensive USE refused (${why}) — declining the offer (AI4-CO-ATTACHED fixed)`);
    drv.bumpActions();
    drv.submit({ type: 'DECLINE_COUNTER_OFFENSIVE', player: p, _ai_description: `AI declines Counter-Offensive (USE refused: ${why})` });
  });
};

const epicChallenge: ReactiveHandler = (drv, _p, data) => {
  const p = gdInt(get(data, 'player', 0));
  if (!drv.isAi(p)) return;
  const uid = String(get(data, 'unit_id', ''));
  const name = drv.unitName(uid);
  const dmc = dmOf(drv, p);
  let d = dmc.dm.evaluateEpicChallenge(dmc.c, p, uid, drv.snapshot());
  flush(drv, p, `Epic Challenge window (${name} selected to fight)`);
  if (isEmpty(d)) d = { type: 'DECLINE_EPIC_CHALLENGE', unit_id: uid, player: p, _ai_description: `AI declines Epic Challenge for ${name}` };
  d.player = p;
  drv.submitReactive(p, d);
};

const abilityReroll: ReactiveHandler = (drv, _p, data) => {
  const p = gdInt(get(data, 'player', 0));
  if (!drv.isAi(p)) return;
  const uid = String(get(data, 'unit_id', ''));
  const rc = get(data, 'roll_context', {}) as Dict;
  const total = get(rc, 'total', 0) as number;
  const minD = gdFloat(get(rc, 'min_distance', 99.0));
  const needed = Math.max(0.0, minD - WITHIN_TOLERANCE_INCHES);
  const ability = String(get(rc, 'ability_name', 'ability'));
  const should = total < Math.trunc(Math.ceil(needed));
  drv.submitReactive(p, should
    ? { type: 'USE_ABILITY_REROLL', actor_unit_id: uid, player: p, _ai_description: `AI uses ${ability} reroll on charge` }
    : { type: 'DECLINE_ABILITY_REROLL', actor_unit_id: uid, player: p, _ai_description: `AI declines ${ability} reroll (charge already sufficient)` });
};

const commandReroll: ReactiveHandler = (drv, eventPlayer, data) => {
  // Two engine shapes: COMMAND (Y2) emits {unit_id, player, roll_context}; MOVEMENT (Y3,
  // advance.ts) emits the roll context flat ({unit_id, roll_type, total, ...}) with the
  // player on the event. Both carry Godot's command_reroll_opportunity(unit_id, player, roll_context).
  const p = gdInt(get(data, 'player', eventPlayer));
  if (!drv.isAi(p)) return;
  const uid = String(get(data, 'unit_id', ''));
  const rc = (has(data, 'roll_context') ? get(data, 'roll_context', {}) : data) as Dict;
  const freeName = String(get(rc, 'free_ability_name', ''));
  if (freeName !== '') {
    const take = aiTakeFreeAdvanceReroll(gdInt(get(rc, 'total', 0)));
    drv.submitReactive(p, { type: take ? 'USE_COMMAND_REROLL' : 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, player: p,
      _ai_description: `AI ${take ? 'takes' : 'declines'} the free ${freeName} advance re-roll (rolled ${gdInt(get(rc, 'total', 0))})` });
    return;
  }
  const snapshot = drv.snapshot();
  const dmc = dmOf(drv, p);
  let should = false;
  const rt = String(get(rc, 'roll_type', ''));
  switch (rt) {
    case 'charge_roll': {
      const total = get(rc, 'total', 0) as number;
      const needed = Math.max(0.0, gdFloat(get(rc, 'min_distance', 99.0)) - WITHIN_TOLERANCE_INCHES);
      should = dmc.dm.evaluateCommandRerollCharge(dmc.c, p, total, Math.trunc(Math.ceil(needed)), snapshot);
      break;
    }
    case 'advance_roll':
      should = dmc.dm.evaluateCommandRerollAdvance(dmc.c, p, get(rc, 'total', 0) as number, snapshot);
      break;
    case 'battle_shock_test':
      should = dmc.dm.evaluateCommandRerollBattleshock(dmc.c, p, get(rc, 'total', 0) as number, get(rc, 'leadership', 6) as number, snapshot);
      break;
    default:
      drv.c.log(`AIPlayer: Unknown reroll type '${rt}' — declining`);
  }
  flush(drv, p, `Command Re-roll window (${rt})`);
  drv.submitReactive(p, should
    ? { type: 'USE_COMMAND_REROLL', actor_unit_id: uid, player: p, _ai_description: `AI uses Command Re-roll on ${rt}` }
    : { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, player: p, _ai_description: `AI declines Command Re-roll on ${rt}` });
};

/**
 * MovementPhase.scatter_opportunity (Grot Tanks' Scatter!, OA-42) for an AI seat: Godot's AIPlayer has no handler —
 * MovementController._on_scatter_opportunity skips the dialog for an AI player and sends DECLINE_SCATTER
 * (MovementController.gd:5982-5986), so the AI never scatters.
 */
const scatter: ReactiveHandler = (drv, p) => {
  if (!drv.isAi(p)) return;
  drv.submitReactive(p, { type: 'DECLINE_SCATTER', actor_unit_id: '', player: p, _ai_description: 'AI declines Scatter! (MovementController skips the dialog for an AI player)' });
};

/** Re-evaluation-only signals: the synchronous loop evaluates next anyway. */
const noop: ReactiveHandler = () => {};

/** The handler for one `decision_required` kind in `phase`, or null (not an AI signal). */
export function reactiveHandlerFor(kind: string, phase: number): ReactiveHandler | null {
  switch (kind) {
    case 'reactive_stratagem': return reactiveStratagem;
    case 'fire_overwatch': return phase === Phase.MOVEMENT ? movementFireOverwatch : noop;
    case 'rapid_ingress': return rapidIngress;
    case 'scatter': return scatter;
    case 'counter_offensive': return counterOffensive;
    case 'epic_challenge': return epicChallenge;
    case 'ability_reroll': return abilityReroll;
    case 'command_reroll': return commandReroll;
    case 'tank_shock':
    case 'heroic_intervention':
    case 'fight_selection':
      return noop;
    default:
      return null;
  }
}
