// The scenario harness's Game Log (Z1): the lines Godot's GameEventLog autoload (40k/autoloads/GameEventLog.gd) holds for
// a run, as far as the engine run can say them, so ScenarioRunner.event_log_count_containing(needle) has something to
// count.
//
// Kept: GameEventLog._on_action_taken (_format_action over the action PhaseManager.phase_action_taken carries: the
// dispatched action with the phase's _log_text and its player), add_player_entry (the engine's game_log events,
// core/game-log.ts, and the Shooting phase's game_log_entry signals), the combat lines the engine emits as
// game_log_entry events (add_combat_* / add_info_entry: the Shooting phase's verbose combat log, the Fight On Death
// and follow-up lines), and AIPlayer's add_ai_entry for its submissions and window uses. Not kept: the phase headers,
// the info lines no engine site emits yet (VP, CP), AI thinking, player notes. So the log here is a SUBSET of
// Godot's: a needle found here is in Godot's log, while a count here can be lower than Godot's. The classifier
// (classify.ts eventLogClauses) therefore binds only "at least N" checks to it.

type Dict = { [k: string]: any };

/** GameEventLog.FILTERED_ACTIONS (:31). */
const FILTERED_ACTIONS: ReadonlySet<string> = new Set([
  'STAGE_MODEL_MOVE', 'UNDO_MODEL_MOVE', 'RESET_UNIT_MOVE', 'SELECT_UNIT', 'DESELECT_UNIT', 'DEBUG_MOVE', 'SELECT_SHOOTER',
  'ASSIGN_TARGET', 'CLEAR_ASSIGNMENT', 'CLEAR_ALL_ASSIGNMENTS', 'COMPLETE_SHOOTING_FOR_UNIT', 'SELECT_FIGHTER',
  'SELECT_MELEE_WEAPON', 'ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS', 'DECLINE_REACTIVE_STRATAGEM', 'SELECT_CHARGE_UNIT',
]);

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** _get_unit_name (:393): meta.display_name, else meta.name, else the unit's name, else the id ("Unknown" for no id). */
function unitName(state: Dict, unitId: string): string {
  if (unitId === '') return 'Unknown';
  const unit = (isDict(state.units) && isDict(state.units[unitId]) ? state.units[unitId] : {}) as Dict;
  const meta = (isDict(unit.meta) ? unit.meta : {}) as Dict;
  const name = str(meta.display_name ?? meta.name ?? unit.name ?? '');
  return name !== '' ? name : unitId;
}

/** _af (:405): the top-level field, else payload's. */
function af(action: Dict, key: string, dflt: unknown = ''): unknown {
  if (Object.prototype.hasOwnProperty.call(action, key)) return action[key];
  const p = action.payload;
  if (isDict(p) && Object.prototype.hasOwnProperty.call(p, key)) return p[key];
  return dflt;
}

/** _model_suffix (:428): " (N model[s])" over the alive models, '' for none. */
function modelSuffix(state: Dict, unitId: string): string {
  if (unitId === '') return '';
  const unit = isDict(state.units) ? state.units[unitId] : undefined;
  const n = (isDict(unit) && Array.isArray(unit.models) ? (unit.models as Dict[]) : []).filter((m) => m?.alive !== false).length;
  return n <= 0 ? '' : ` (${n} ${n === 1 ? 'model' : 'models'})`;
}

/** _get_attached_character_ids (:436): the CHARACTERs currently leading the unit. */
function attachedIds(state: Dict, unitId: string): string[] {
  const unit = isDict(state.units) ? state.units[unitId] : undefined;
  const ad = isDict(unit) && isDict(unit.attachment_data) ? unit.attachment_data : {};
  return (Array.isArray(ad.attached_characters) ? ad.attached_characters : []).map(str);
}

/** _attached_unit_label (:443): 'Custodian Guard + Blade Champion' for an Attached unit, the plain name otherwise. */
function attachedLabel(state: Dict, unitId: string, name: string): string {
  const names = attachedIds(state, unitId).map((c) => unitName(state, c));
  return names.length === 0 ? name : `${name} + ${names.join(', ')}`;
}

/** _attached_model_suffix (:452): ' (N models)' over the whole Attached unit, bodyguard plus leaders. */
function attachedModelSuffix(state: Dict, unitId: string): string {
  const alive = (id: string): number => {
    const u = isDict(state.units) ? state.units[id] : undefined;
    return (isDict(u) && Array.isArray(u.models) ? (u.models as Dict[]) : []).filter((m) => m?.alive !== false).length;
  };
  let n = unitId === '' ? 0 : alive(unitId);
  for (const c of attachedIds(state, unitId)) n += alive(c);
  return n <= 0 ? '' : ` (${n} ${n === 1 ? 'model' : 'models'})`;
}

/** What a line needs beyond the state: GameState.unit_has_deep_strike (ReservesData.resolve_reserve_type). */
export interface GodotLogEnv {
  unitHasDeepStrike?: (unitId: string) => boolean;
}

const capitalize = (s: string): string => s.split(' ').map((w) => (w === '' ? w : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');

/**
 * GameEventLog._format_action (:97) for one recorded action over the state it was applied to. '' where Godot adds no
 * line; null where Godot's line needs something the harness does not model (the line is left out: the log stays a
 * subset).
 */
export function formatGodotLogAction(state: Dict, action: Dict, env: GodotLogEnv = {}): string | null {
  const type = str(action.type);
  if (FILTERED_ACTIONS.has(type)) return '';
  const player = Math.trunc(Number(action.player ?? 0));
  const unitId = str(action.unit_id ?? action.actor_unit_id ?? '');
  const name = unitName(state, unitId);
  const prefix = `P${player}: `;
  const ai = str(action._ai_description ?? '');
  const lt = str(action._log_text ?? '');
  const aiOr = (fallback: string | null): string | null => (ai !== '' ? prefix + ai : fallback === null ? null : prefix + fallback);
  const ltAiOr = (fallback: string | null): string | null => (lt !== '' ? prefix + lt : aiOr(fallback));
  const ltOr = (fallback: string | null): string | null => (lt !== '' ? prefix + lt : fallback === null ? null : prefix + fallback);
  switch (type) {
    case 'DEPLOY_UNIT': return aiOr(`Deployed ${name}${modelSuffix(state, unitId)}`);
    case 'CHOOSE_DEPLOYMENT': case 'ROLL_OFF_DEPLOYMENT': {
      if (lt !== '') return prefix + lt;
      if (ai !== '') return prefix + ai;
      const role = str(af(action, 'role', af(action, 'choice', '')));
      return prefix + (role !== '' ? `Chose to deploy as ${capitalize(role.replace(/_/g, ' '))}` : 'Chose deployment order');
    }
    case 'DESIGNATE_WARLORD': return aiOr(`Designated ${name} as Warlord`);
    case 'BEGIN_NORMAL_MOVE': return '';
    case 'CONFIRM_UNIT_MOVE': return aiOr(`${name} moved`);
    case 'REMAIN_STATIONARY': return aiOr(`${name} remained stationary`);
    case 'ADVANCE': return aiOr(`${name} advanced`);
    case 'SHOOT': {
      if (lt !== '' || ai !== '') return ltAiOr(null);
      let target = unitName(state, str(action.target_unit_id ?? action.target_id ?? ''));
      if (target === 'Unknown') {
        const asg = isDict(action.payload) ? action.payload.assignments : undefined;
        if (Array.isArray(asg) && asg.length > 0) target = unitName(state, str((asg[0] as Dict)?.target_unit_id ?? ''));
      }
      return `${prefix}${name} shot at ${target}`;
    }
    case 'FIGHT': case 'ROLL_DICE': return ltAiOr(`${name} fought ${unitName(state, str(action.target_unit_id ?? action.target_id ?? ''))}`);
    case 'CHARGE': return ltAiOr(`${name} charged ${unitName(state, str(action.target_unit_id ?? action.target_id ?? ''))}`);
    case 'PILE_IN': return aiOr(`${name} piled in`);
    case 'CONSOLIDATE': {
      if (ai !== '') return prefix + ai;
      const obj = str(action.chosen_objective ?? '');
      return prefix + (obj !== '' ? `${name} consolidated toward ${obj.replace('obj_', '').toUpperCase().replace(/_/g, ' ')}` : `${name} consolidated`);
    }
    case 'END_DEPLOYMENT': return `${prefix}Ended Deployment Phase`;
    case 'END_MOVEMENT': return `${prefix}Ended Movement Phase`;
    case 'END_SHOOTING': return `${prefix}Ended Shooting Phase`;
    case 'END_CHARGE': return `${prefix}Ended Charge Phase`;
    case 'END_FIGHT': return ltOr('Ended Fight Phase');
    case 'END_TURN': return `${prefix}Ended Turn`;
    case 'SKIP_UNIT': case 'SKIP_CHARGE': return aiOr(`Skipped ${name}`);
    case 'BATTLE_SHOCK_TEST': return ltOr(`${name} took Battle-shock test`);
    case 'SCORE_PRIMARY': case 'SCORE_SECONDARY': return ltOr('Scored points');
    case 'DECLARE_STRATEGIC_RESERVES': return `${prefix}${name} placed in Strategic Reserves`;
    // An unnamed RESOLVE_SHOOTING falls back to the phase's active shooter (_active_shooter_name): not modelled.
    case 'RESOLVE_SHOOTING': return ltAiOr(name === 'Unknown' ? null : `${name} shooting resolved`);
    case 'APPLY_SAVES': return ltOr('Saves resolved');
    case 'APPLY_MELEE_SAVES': return ltOr('Melee saves resolved');
    case 'DECLARE_CHARGE': case 'CHARGE_ROLL': case 'BATCH_FIGHT_ACTIONS': return lt !== '' ? prefix + lt : '';
    case 'USE_HEROIC_INTERVENTION': return lt !== '' ? prefix + lt : ai !== '' ? prefix + ai : '';
    case 'BEGIN_ADVANCE': return ltAiOr(`${name} Advances`);
    case 'BEGIN_SURGE_MOVE': return ltAiOr(`${name} makes a Surge move`);
    case 'FALL_BACK': case 'BEGIN_FALL_BACK': return ltAiOr(`${name} Falls Back`);
    // The embark / reinforcement fallbacks name transports, attached leaders and reserve types: not modelled.
    case 'EMBARK_UNIT': case 'DECLARE_TRANSPORT_EMBARKATION': case 'EMBARK_UNITS_DEPLOYMENT': return aiOr(null);
    case 'CONFIRM_DISEMBARK': return aiOr(`${name} disembarked`);
    case 'DISEMBARK_UNIT': return '';
    case 'PLACE_REINFORCEMENT': case 'SCOUT_RESERVES_DEPLOY': {
      if (ai !== '') return prefix + ai;
      // The rule the placement used: the action's override, else ReservesData.resolve_reserve_type (the unit's
      // reserve_type, else Deep Strike when the unit has it, else Strategic Reserves).
      let placement = str(action.placement_type ?? '');
      if (placement === '') {
        const unit = isDict(state.units) ? state.units[unitId] : undefined;
        const rt = isDict(unit) && typeof unit.reserve_type === 'string' ? unit.reserve_type : '';
        if (rt !== '') placement = rt;
        else if (env.unitHasDeepStrike === undefined) return null; // cannot tell the rule: leave the line out
        else placement = env.unitHasDeepStrike(unitId) ? 'deep_strike' : 'strategic_reserves';
      }
      return `${prefix}${attachedLabel(state, unitId, name)} arrived from Reserves (${placement === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves'})${attachedModelSuffix(state, unitId)}`;
    }
    case 'PLACE_RAPID_INGRESS_REINFORCEMENT': return aiOr(`${attachedLabel(state, unitId, name)} arrived via Rapid Ingress${attachedModelSuffix(state, unitId)}`);
    case 'DECLARE_RESERVES': case 'PLACE_IN_RESERVES': case 'SEND_TO_STRATEGIC_RESERVES': return aiOr(`${name} placed in Strategic Reserves`);
    case 'BEGIN_SCOUT_MOVE': return '';
    case 'CONFIRM_SCOUT_MOVE': return aiOr(`${name} made a Scout move`);
    case 'SKIP_SCOUT_MOVE': case 'SKIP_SCOUT_UNIT': return aiOr(`${name} did not Scout`);
    case 'SELECT_COMBAT_DOCTRINE': {
      if (ai !== '') return prefix + ai;
      const d = str(af(action, 'doctrine_key', '')).replace(/_/g, ' ');
      return prefix + (d !== '' ? `Activated the ${capitalize(d)} doctrine` : 'Selected a Combat Doctrine');
    }
    case 'PERFORM_SECONDARY_ACTION': case 'START_ACTION': case 'PERFORM_RITUAL_ACTION': case 'PERFORM_TERRAFORM_ACTION': {
      if (ai !== '') return prefix + ai;
      const n = str(af(action, 'action_name', af(action, 'mission_name', '')));
      return prefix + (n !== '' ? `${name} performs action: ${n}` : `${name} performs a mission action`);
    }
    case 'SWEEPING_ADVANCE': return aiOr(`${name} used Sweeping Advance`);
    case 'DECLINE_SWEEPING_ADVANCE': return aiOr(`${name} declined Sweeping Advance`);
    default:
      // Any other action: its AI description, else its log text, else no line.
      return ai !== '' ? prefix + ai : lt !== '' ? prefix + lt : '';
  }
}

/** GameState.get_unit_display_name (:285): meta.display_name, else meta.name, else the id. */
function displayName(state: Dict, unitId: string): string {
  const unit = isDict(state.units) ? state.units[unitId] : undefined;
  if (!isDict(unit)) return unitId;
  const meta = (isDict(unit.meta) ? unit.meta : {}) as Dict;
  return str(meta.display_name ?? meta.name ?? unitId) || unitId;
}

/** AIPlayer._execute_decision (:2394): the submitted action types whose AI description AIPlayer logs (add_ai_entry). */
const AI_LOGGED_TYPES: ReadonlySet<string> = new Set(['SHOOT', 'DECLARE_CHARGE', 'ASSIGN_ATTACKS', 'SELECT_FIGHTER', 'USE_REACTIVE_STRATAGEM',
  'USE_FIRE_OVERWATCH', 'USE_COUNTER_OFFENSIVE', 'USE_HEROIC_INTERVENTION', 'USE_TANK_SHOCK', 'USE_GRENADE_STRATAGEM', 'BEGIN_NORMAL_MOVE']);

/** AIPlayer._log_ai_event for an accepted AI submission (GameEventLog.add_ai_entry: "P<n>: <description>"). */
export function godotAiSubmissionLines(result: { success: boolean; action?: unknown }): string[] {
  if (!result.success || !isDict(result.action)) return [];
  const a = result.action;
  if (!AI_LOGGED_TYPES.has(str(a.type))) return [];
  return [`P${Math.trunc(Number(a.player ?? 0))}: ${str(a._ai_description ?? '') || str(a.type)}`];
}

/**
 * AIPlayer.record_window_stratagem_use (:741, from BasePhase's synchronous AI window use): "AI uses <name>[ with
 * <target>][ at <secondary>]" once the use succeeded (the window then closes as used). A ka'tah use is not recorded there.
 */
function windowUseLines(state: Dict, events: readonly unknown[]): string[] {
  const out: string[] = [];
  let pending: Dict | null = null;
  for (const e of events) {
    if (!isDict(e)) continue;
    if (e.type === 'ai_window_decision') {
      const d = (isDict(e.decision) ? e.decision : {}) as Dict;
      pending = d.use === true && !/katah/i.test(str(d.stratagem_id)) ? e : null;
      continue;
    }
    if (e.type === 'stratagem_window_closed' && pending !== null) {
      const d = pending.decision as Dict;
      if (e.used === true && Number(e.player) === Number(pending.player) && str(e.windowId) === str(pending.windowId)) {
        const offer = ((Array.isArray(pending.offers) ? pending.offers : []) as Dict[]).find((o) => isDict(o) && str(o.stratagem_id) === str(d.stratagem_id));
        if (offer !== undefined && str(offer.name) !== '') {
          const target = str(d.target_unit_id ?? '');
          const sec = isDict(d.context) ? str(d.context.secondary_id ?? '') : '';
          out.push(`P${Math.trunc(Number(pending.player))}: AI uses ${str(offer.name)}${target !== '' ? ` with ${displayName(state, target)}` : ''}${sec !== '' ? ` at ${displayName(state, sec)}` : ''}`);
        }
      }
      pending = null;
    }
  }
  return out;
}

/** The Game Log lines of one engine dispatch, in Godot's order: the player entries its run wrote, then the action's line. */
export function godotLogLines(state: Dict, result: { success: boolean; action?: unknown; events?: readonly unknown[]; result?: unknown }, env: GodotLogEnv = {}): string[] {
  if (!result.success) return [];
  const out: string[] = [];
  // (Y4) MovementPhase's FIRE OVERWATCH lines (GameEventLog.add_overwatch_entry: ">>> FIRE OVERWATCH <<<", the snap
  // shot's rolls and "Result: N failed save(s) …", MovementPhase._log_overwatch_results_to_game_log): the engine returns
  // them as the result's fire_overwatch_log_lines (phases/movement/end.ts snapGameLog / logOverwatchResultsToGameLog).
  const pr = isDict(result.result) ? result.result : {};
  if (Array.isArray(pr.fire_overwatch_log_lines)) for (const l of pr.fire_overwatch_log_lines) out.push(str(l));
  for (const e of result.events ?? []) {
    if (!isDict(e)) continue;
    if (e.type === 'game_log') out.push(`P${Math.trunc(Number(e.player ?? 0))}: ${str(e.text)}`);
    // add_combat_header / _detail / _result / add_info_entry: the text as Godot adds it (core/game-log.ts gameLogEntry).
    else if (e.type === 'game_log_entry') out.push(str(e.text));
    // The Shooting phase's own add_player_entry lines (its 'game_log_entry' phase signal: hazard rolls, PRIME TARGET).
    else if (e.type === 'phase_signal' && e.name === 'game_log_entry' && isDict(e.data)) out.push(`P${Math.trunc(Number(e.data.player ?? 0))}: ${str(e.data.text)}`);
  }
  out.push(...windowUseLines(state, result.events ?? []));
  if (isDict(result.action)) {
    const line = formatGodotLogAction(state, result.action, env);
    if (line !== null && line !== '') out.push(line);
  }
  return out;
}
