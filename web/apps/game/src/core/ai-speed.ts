// The AI's action speed (AIPlayer T7-36): Godot's four presets, the same for a vs-AI game and an AI-vs-AI watch
// game (one control set in the top bar, Main._setup_ai_speed_dropdown), and the hotkeys (Main._input T7-36:
// ai_speed_decrease ',' = preset - 1, ai_speed_increase '.' = preset + 1, ai_speed_cycle '/' = the next preset,
// ai_step_continue Space = continue while step-by-step waits). Pure: no DOM.

/** AIPlayer.AISpeedPreset: FAST, NORMAL, SLOW, STEP_BY_STEP (the dropdown's item indices are these values). */
export type AiSpeedPreset = 0 | 1 | 2 | 3;
export const STEP_BY_STEP: AiSpeedPreset = 3;
/** AIPlayer.AI_SPEED_NAMES. */
export const AI_SPEED_NAMES: readonly string[] = ['Fast', 'Normal', 'Slow', 'Step-by-step'];
/** AIPlayer.AI_SPEED_DELAYS (s): 0.05 / 0.2 / 0.5; step-by-step waits for Continue instead (0.0). */
export const AI_SPEED_DELAYS: readonly number[] = [0.05, 0.2, 0.5, 0.0];
/** AIPlayer.MIN_ACTION_DELAY (s). */
export const MIN_ACTION_DELAY = 0.05;
/** The game_config.ai_speed default (MainMenu: Normal). */
export const DEFAULT_AI_SPEED: AiSpeedPreset = 1;

/** _get_effective_action_delay (non-spectator), ms: max(AI_SPEED_DELAYS[preset], MIN_ACTION_DELAY). */
export function aiSpeedDelayMs(preset: number): number {
  return Math.round(Math.max(AI_SPEED_DELAYS[clampPreset(preset)] ?? 0.2, MIN_ACTION_DELAY) * 1000);
}

export function clampPreset(p: number): AiSpeedPreset {
  const n = Math.trunc(Number.isFinite(p) ? p : DEFAULT_AI_SPEED);
  return Math.min(STEP_BY_STEP, Math.max(0, n)) as AiSpeedPreset;
}

/** The top bar's item text ("AI:" not "AI Speed:" — the bar is width-starved). */
export function aiSpeedLabel(preset: number): string {
  return `AI: ${AI_SPEED_NAMES[clampPreset(preset)]}`;
}

/** The dropdown's tooltip (with the hotkeys). */
export const AI_SPEED_TOOLTIP = 'How fast the AI takes its actions. Step-by-step pauses before every AI action until you press Continue (Space). Hotkeys: , / . adjust, / cycles.';

/**
 * Main._input T7-36 for one of the AI speed actions: the next preset, or null when the key does nothing
 * (decrease at Fast, increase at Step-by-step: Godot leaves the preset as it is).
 */
export function nextAiSpeed(preset: number, action: string): AiSpeedPreset | null {
  const p = clampPreset(preset);
  if (action === 'ai_speed_decrease') return p > 0 ? ((p - 1) as AiSpeedPreset) : null;
  if (action === 'ai_speed_increase') return p < STEP_BY_STEP ? ((p + 1) as AiSpeedPreset) : null;
  if (action === 'ai_speed_cycle') return ((p + 1) % (STEP_BY_STEP + 1)) as AiSpeedPreset; // cycle_ai_speed
  return null;
}
