// Run one converted scenario through the harness (shared by the converter's
// --run report and test/scenarios-engine.test.ts).

import { ScenarioRun } from './harness.ts';
import type { ScenarioAiFactory } from './harness.ts';
import { UnportedRuleError } from '../../../src/phases/unported.ts';
import type { ConvertedScenario } from './classify.ts';
import { ASSERT_ACTS } from './classify.ts';
import { hasExpectation } from './harness.ts';

export interface RunResult {
  id: string;
  phase: number | null;
  /** blocked = the engine threw UnportedRuleError (another item's rule); `blockedBy` names it. */
  outcome: 'pass' | 'fail' | 'unsupported' | 'blocked' | 'error';
  blockedBy?: string;
  /** Godot step index of the first non-passing step. */
  failedAt?: number;
  failedAct?: string;
  error?: string;
  stepsRun: number;
  /**
   * A script step the classifier kept (e.g. through a ported helper) that reached a Godot member /
   * call with no engine binding at run time, after at least one assertion passed: it ends the
   * converted prefix like a static cut (outcome pass, what came before is what was verified).
   */
  runtimeCut?: { at: number; act: string; why: string };
}

/** Mapped UI steps the harness emulates (Main's phase-end prompts): a branch it does not emulate ends the prefix the same way. */
export const UI_EMULATION_ACTS: ReadonlySet<string> = new Set(['phase_action', 'phase_end_ok', 'confirm_end_fight', 'confirm_end_shooting', 'battle_shock_roll_call', 'click_unit_board', 'controller_read', 'phase_end_text', 'shooting_dock', 'move_panel', 'fight_dock', 'aad_all', 'aad_best', 'aad_back', 'aad_confirm', 'quick_assign', 'fight_dock_button', 'shooting_dock_button', 'key_suggest', 'key_escape', 'suggest_read', 'saves_done', 'select_all_models', 'drag_board_controller', 'fight_dock_fast', 'saves_confirm', 'saves_keep_rolls', 'saves_reroll_die', 'saves_auto_pick', 'decline_counter_offensive', 'pile_in_step_unit', 'consolidation_step_unit', 'pile_in_dialog_confirm', 'pile_in_dialog_auto', 'consolidate_dialog_auto', 'pile_in_dialog_read', 'consolidate_dialog_confirm', 'press_step_end_text', 'decline_epic_challenge', 'call_waaagh', 'reactive_move_panel', 'tempting_target_pick', 'decline_tank_shock', 'decline_dont_offer_again', 'disembark_dialog_cancel', 'scout_main', 'disembark_dialog_ok', 'disembark_dialog_window', 'disembark_dialog_visible', 'charge_panel', 'mission_discard_skip', 'dock_fast_text', 'dock_primary_text', 'confirm_targets_button', 'shooting_dock_fast', 'saves_confirm_removal', 'sweeping_confirm_text', 'confirm_targets_text', 'action_only_button', 'action_choice_pick', 'game_log_tab', 'phase_action_text', 'dice_tray_label', 's_panel_toggle', 's_panel_use', 's_panel_hide', 's_panel_revive_confirm', 's_panel_revive_cancel', 'roll_call_button', 'roll_call_read', 'token_badges', 'event_log_count', 'movement_list_select', 'board_click', 'deploy_ctl', 'unit_card_confirm', 'sw_doctrine_button', 'command_end_button', 'sw_howling_button', 'key_shoot_skip', 'decline_text', 'end_consolidation_if', 'examine_board_toggle', 'ai_takeover', 's_panel_use_direct', 'shoot_all_remaining', 'shoot_all_ok', 'shoot_all_confirm_name', 'auto_shoot_read', 'window_use_rename', 'consolidate_dialog_read', 'consolidate_mode_pick', 'skip_overwatch_toggle', 'roll_off_dialog', 'use_heroic_intervention', 'rapid_ingress_dialog', 'coherency_removal', 'card_action_dialog', 'guard_selection_dialog', 'window_dialog_read', 'token_hidden', 'fight_selection_read', 'reroll_header', 'sw_doctrine_read', 'main_unit_list_read', 'disembark_dialog_script', 'formations_grant', 'scout_read', 'formations_hide', 'datasheet']);

export function runConverted(c: ConvertedScenario, ai: ScenarioAiFactory | null = null): RunResult {
  const base = { id: c.id, phase: c.phase, stepsRun: 0 };
  let run: ScenarioRun;
  try {
    run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, ai);
  } catch (e) {
    if (e instanceof UnportedRuleError) return { ...base, outcome: 'blocked', blockedBy: e.item, error: `set-up: ${e.message}` };
    return { ...base, outcome: 'error', error: `set-up: ${(e as Error).message}` };
  }
  let asserted = 0;
  for (const s of c.steps) {
    let o;
    try {
      o = run.step(s);
    } catch (e) {
      if (e instanceof UnportedRuleError) return { ...base, outcome: 'blocked', blockedBy: e.item, failedAt: Number(s._i), failedAct: s.act, error: e.message };
      // The AI driver's NotPortedError (@w40k/ai): the AI reached a site another item has not ported (matched by name: the engine does not depend on @w40k/ai).
      if ((e as Error).name === 'NotPortedError') return { ...base, outcome: 'blocked', blockedBy: String((e as { site?: string }).site ?? ''), failedAt: Number(s._i), failedAct: s.act, error: (e as Error).message };
      return { ...base, outcome: 'error', failedAt: Number(s._i), failedAct: s.act, error: `${(e as Error).name}: ${(e as Error).message}` };
    }
    if (o.status === 'unsupported' && asserted > 0 && (s.act === 'execute_script' || s.act === 'wait_for_script' || UI_EMULATION_ACTS.has(String(s.act))) && !String(o.error ?? '').startsWith('engine:')) {
      return { ...base, outcome: 'pass', runtimeCut: { at: Number(s._i), act: s.act, why: String(o.error ?? '') } };
    }
    base.stepsRun++;
    if (o.status !== 'pass') return { ...base, outcome: o.status, failedAt: Number(s._i), failedAct: s.act, error: o.error };
    if (ASSERT_ACTS.has(s.act) || ((s.act === 'execute_script' || s.act === 'wait_for_script') && hasExpectation(s))) asserted++;
  }
  return { ...base, outcome: 'pass' };
}
