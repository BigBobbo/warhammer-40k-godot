// The Stratagem panel's Use (Godot: the S panel / StratagemPanelButton -> StratagemPanel.stratagem_use_requested
// -> Main._on_stratagem_panel_use_requested, Main.gd:15968-16300). Godot does not send an engine action from the
// panel: Main routes the click through one of its prompts and then calls StratagemManager.use_stratagem directly.
// This module is that routing, as ui-kit DecisionRequests:
//
//   refused     a stratagem window / follow-up is pending (get_pending_stratagem_window_decider > 0): a toast
//   targets     EXPLOSIVES, CRUSHING IMPACT, KRUNCHIN' DESCENT, CALL DAT DAKKA?, CUT' EM DOWN, UNSTOPPABLE MOMENTUM,
//               SQUIG FLINGIN': your unit, then the enemy target (get_stratagem_enemy_targets) -> {enemy_unit_id}
//   choice      FIGHT PROPPA: your unit, then SUSTAINED HITS 1 / LETHAL HITS -> {chosen_ability}
//   push it     BIGGER SHELLS FOR BIGGER GITZ, DAKKA! DAKKA! DAKKA!, KLANKIN' KLAWS: your unit, then push it? -> {push_it}
//   squigs      DELICIOUS EATING SQUIGS: your buggies (each naming the units it heals), then the revive set-up confirm
//   codex       Codex: Custodes / Space Wolves / Space Marines rows with no window: your unit
//   friendly    a unit-targeted friendly faction stratagem: your unit
//   use         anything else: used at once with no target
//
// Each final answer is the use: {type: USE_STRATAGEM, player, stratagem_id, target_unit_id, context}. A host that
// emulates Godot (the scenario harness) runs it as StratagemManager.use_stratagem; the web game dispatches it.
// The steps between are `next` options (stratagemPanelNext): the HUD raises the next prompt, nothing is sent.

import type { Action, EngineContext } from '@w40k/engine/core';
import { deliciousSquigsPreview, deliciousSquigsTargets } from '@w40k/engine/codex';
import { getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { canUseStratagem, getStratagem, isFactionStratagem, resolveCoreId, stratagemEnemyTargets, windowUnitDisplayName } from '@w40k/engine/stratagems';
import type { Dict, State } from './model.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';

/** The action type a step option carries: the HUD raises `next()` instead of sending it. */
export const PANEL_NEXT = '__UI_STRATAGEM_NEXT__';

/** The answer of the panel's routing for one Use click. */
export type StratagemPanelRoute =
  | { kind: 'refused'; text: string }
  /** Nothing to pick (no eligible friendly unit / enemy target): Main only print()s it, no toast. */
  | { kind: 'none'; text: string }
  | { kind: 'prompt'; request: DecisionRequest }
  | { kind: 'use'; action: Action };

const TARGET_NAMES = ["KRUNCHIN' DESCENT", 'CALL DAT DAKKA?', 'CRUSHING IMPACT', "CUT' EM DOWN", 'UNSTOPPABLE MOMENTUM', "SQUIG FLINGIN'"];
const PUSH_IT_NAMES = ['BIGGER SHELLS FOR BIGGER GITZ', 'DAKKA! DAKKA! DAKKA!', "KLANKIN' KLAWS"];
/** CustodesCodex11e / SWCodex11e / SMCodex11e .handles(strat): the row's effects_json marker. */
const CODEX_MARKERS = ['custom:custodes11e', 'custom:sw11e', 'custom:sm11e'];

const CANCEL: Action = { type: '__UI_CANCEL__' };

/** The use Godot makes (StratagemManager.use_stratagem(player, id, target, context)), as an action. */
export function panelUseAction(player: number, stratagemId: string, targetUnitId = '', context: Dict = {}): Action {
  return { type: 'USE_STRATAGEM', player, stratagem_id: stratagemId, target_unit_id: targetUnitId, ...(Object.keys(context).length > 0 ? { context } : {}) };
}

/** A step option: choosing it raises `next` (the following prompt) rather than sending anything. */
function step(id: string, label: string, next: () => StratagemPanelRoute): PromptOption {
  return { id, label, tone: 'primary', action: { type: PANEL_NEXT, next } as unknown as Action };
}

/** The route a step option leads to (the HUD: the next prompt, or the use to send), or null for an ordinary option. */
export function stratagemPanelNext(a: Action): StratagemPanelRoute | null {
  if (a.type !== PANEL_NEXT) return null;
  const next = (a as unknown as { next?: () => StratagemPanelRoute }).next;
  return typeof next === 'function' ? next() : null;
}

/**
 * Main._add_picker_prompt: "<NAME> — <instruction>" (or ":") -> the window title (the name, else "Choose") and the
 * prompt line (the instruction, first letter capitalised).
 */
function pickerText(prompt: string): { title: string; body: string } {
  let cut = -1;
  let len = 0;
  for (const sep of [':', ' — ']) {
    const at = prompt.indexOf(sep);
    if (at > 0 && (cut < 0 || at < cut)) {
      cut = at;
      len = sep.length;
    }
  }
  const title = cut > 0 ? prompt.slice(0, cut).trim() : '';
  let body = cut > 0 ? prompt.slice(cut + len).trim() : prompt;
  if (body !== '') body = body.slice(0, 1).toUpperCase() + body.slice(1);
  return { title: title !== '' ? title : 'Choose', body: body !== '' ? body : prompt };
}

/** A choice prompt from a step-option list. */
function prompt(dialog: string, key: string, player: number, text: string, options: PromptOption[]): StratagemPanelRoute {
  const t = pickerText(text);
  return { kind: 'prompt', request: { key, dialog, variant: 'choose', player, title: t.title, body: t.body, options, decline: { id: 'cancel', label: 'Cancel', tone: 'decline', action: CANCEL } } };
}

/** Main._show_stratagem_pick_dialog: one Pick_<uid> button per unit ("<display name>[ — <detail>]"). */
function pickUnits(state: State, key: string, player: number, text: string, unitIds: readonly string[], then: (uid: string) => StratagemPanelRoute, details: { [uid: string]: string } = {}): StratagemPanelRoute {
  const options = unitIds.map((uid) => ({ ...step(`pick:${uid}`, `${windowUnitDisplayName(state, uid)}${details[uid] !== undefined ? ` — ${details[uid]}` : ''}`, () => then(uid)), highlight: [uid] }));
  return prompt('StratagemTargetDialog', key, player, text, options);
}

/** Main._show_stratagem_choice_dialog: one Choice_<value> button per [label, value]. */
function pickChoice(key: string, player: number, text: string, choices: ReadonlyArray<readonly [string, string]>, then: (value: string) => StratagemPanelRoute): StratagemPanelRoute {
  return prompt('StratagemChoiceDialog', key, player, text, choices.map(([label, value]) => step(`choice:${value}`, label, () => then(value))));
}

/** Main._eligible_friendly_stratagem_targets: the player's units can_use_stratagem accepts as the target. */
export function eligibleFriendlyTargets(ctx: EngineContext, state: State, sid: string, player: number): string[] {
  return Object.keys((state.units ?? {}) as Dict).filter((uid) => {
    if (Number(state.units[uid]?.owner ?? 0) !== player) return false;
    try {
      return canUseStratagem(ctx, state, player, sid, uid).can_use === true;
    } catch {
      return false;
    }
  });
}

/** Main._show_revive_setup_confirm: the revived models' auto-placed spots, Confirm uses the stratagem, Cancel spends nothing. */
function reviveConfirm(state: State, player: number, preview: Dict[], use: Action): StratagemPanelRoute {
  const lines = preview.map((e) => {
    const parts: string[] = [];
    if (Number(e.healed ?? 0) > 0) parts.push(`${Number(e.healed)} wound(s) healed`);
    if (Number(e.revived ?? 0) > 0) parts.push(`${Number(e.revived)} model(s) revived`);
    if (Number(e.no_room ?? 0) > 0) parts.push(`${Number(e.no_room)} revive(s) lost — no legal set-up spot`);
    return `${windowUnitDisplayName(state, String(e.unit_id ?? ''))}: ${parts.length > 0 ? parts.join(', ') : 'no change'}`;
  });
  const units = preview.map((e) => String(e.unit_id ?? ''));
  return {
    kind: 'prompt',
    request: {
      key: 'stratagem-panel:revive',
      dialog: 'ReviveSetupDialog',
      variant: 'confirm',
      player,
      title: 'DELICIOUS EATING SQUIGS — set up revived models',
      body: ['Revived models are set up in coherency with their unit (marked on the board):', ...lines].join('\n'),
      options: [{ ...step('confirm', 'Confirm — use DELICIOUS EATING SQUIGS', () => ({ kind: 'use', action: use })), highlight: units }],
      decline: { id: 'cancel', label: 'Cancel', tone: 'decline', action: CANCEL },
    },
  };
}

/** The revive set-up spots (Main's ReviveSetupPreview rings) for a DELICIOUS EATING SQUIGS use on `buggiesId`. */
export function reviveSetupSpots(ctx: EngineContext, state: State, buggiesId: string, player: number): Array<{ unit_id: string; model_id: string; position: { x: number; y: number } }> {
  const out: Array<{ unit_id: string; model_id: string; position: { x: number; y: number } }> = [];
  for (const e of deliciousSquigsPreview({ ctx, state: cloneish(state) }, buggiesId, player) as Dict[]) {
    for (const p of (e.placements ?? []) as Dict[]) out.push({ unit_id: String(p.unit_id ?? ''), model_id: String(p.model_id ?? ''), position: p.position as { x: number; y: number } });
  }
  return out;
}

// The preview simulates heals on its own copy, as Godot's does; a JSON copy keeps a caller's state untouched.
const cloneish = (s: State): State => JSON.parse(JSON.stringify(s)) as State;

/** PhaseManager.get_current_phase_instance().get_pending_stratagem_window_decider(): the phase's hook, else the base. */
function phaseWindowDecider(ctx: EngineContext, state: State): number {
  const h = ctx.registry.get(Number(state.meta?.phase)) as { pendingStratagemWindowDecider?: (c: EngineContext, s: State) => number } | undefined;
  return typeof h?.pendingStratagemWindowDecider === 'function' ? h.pendingStratagemWindowDecider(ctx, state as never) : getPendingStratagemWindowDecider(state);
}

/**
 * Main._on_stratagem_panel_use_requested for `player` (Main._stratagem_panel_player: the active player, or the human
 * seat while the AI takes its turn) clicking Use on `stratagemId`.
 */
export function stratagemPanelRoute(ctx: EngineContext, state: State, player: number, stratagemId: string): StratagemPanelRoute {
  // A stratagem window / its follow-up owns the phase: the panel must not slip a use past the window's gate.
  // Main asks the PHASE's get_pending_stratagem_window_decider (Main.gd:15978): the Movement / Shooting overrides
  // also name the owner of a GRAB IT / GOADED / SCARPER! move or a READIED BRAWLERS disembark in progress (F14).
  // Here: the phase handler's duck-typed pendingStratagemWindowDecider hook (as the room / AI read it), else the
  // base decider (Z5: ork11e_grab_it_last_shooter step 44).
  const decider = phaseWindowDecider(ctx, state);
  if (decider > 0) {
    // Main logs which ("a stratagem window" / "a stratagem follow-up move"); the toast names the decider.
    const what = hasPendingStratagemWindow(state) ? 'a stratagem window' : 'a stratagem follow-up move';
    console.info(`[ui-kit] S panel use of ${stratagemId} refused — ${what} is pending for Player ${decider}`);
    return { kind: 'refused', text: `Finish the open stratagem decision first (Player ${decider})` };
  }
  const sid = resolveCoreId(ctx, state, stratagemId);
  const strat = getStratagem(ctx, state, sid) as Dict;
  const display = String(strat.name ?? sid);
  const NAME = display.replace(/’/g, "'").toUpperCase();
  const key = `stratagem-panel:${sid}`;
  const friendly = (): string[] => eligibleFriendlyTargets(ctx, state, sid, player);
  const noFriendly: StratagemPanelRoute = { kind: 'none', text: `${display} — no eligible friendly unit` };

  // Audit #11: attacker-driven stratagems pick your unit, then the enemy target.
  if (sid === 'explosives' || sid === 'crushing_impact' || TARGET_NAMES.includes(NAME)) {
    const f = friendly();
    if (f.length === 0) return noFriendly;
    return pickUnits(state, key, player, `${display.toUpperCase()} — select your unit`, f, (fid) => {
      const enemies = stratagemEnemyTargets(ctx, state, sid, fid);
      if (enemies.length === 0) return { kind: 'none', text: `${display} — no eligible enemy target for ${windowUnitDisplayName(state, fid)}` };
      return pickUnits(state, `${key}:enemy`, player, `${display.toUpperCase()} — select the enemy target`, enemies, (eid) => ({ kind: 'use', action: panelUseAction(player, sid, fid, { enemy_unit_id: eid }) }));
    });
  }
  // FIGHT PROPPA (Taktikal Brigade): your unit, then the melee ability.
  if (NAME === 'FIGHT PROPPA') {
    const f = friendly();
    if (f.length === 0) return { kind: 'none', text: 'FIGHT PROPPA — no eligible friendly unit' };
    return pickUnits(state, key, player, 'FIGHT PROPPA — select your unit', f, (fid) =>
      pickChoice(`${key}:choice`, player, 'FIGHT PROPPA — choose the melee ability', [['SUSTAINED HITS 1', 'sustained'], ['LETHAL HITS', 'lethal']], (choice) => ({ kind: 'use', action: panelUseAction(player, sid, fid, { chosen_ability: choice }) })),
    );
  }
  // Dread Mob push-it stratagems: your unit, then push it or not.
  if (PUSH_IT_NAMES.includes(NAME)) {
    const f = friendly();
    if (f.length === 0) return noFriendly;
    return pickUnits(state, key, player, `${display.toUpperCase()} — select your unit`, f, (fid) =>
      pickChoice(`${key}:choice`, player, `${display.toUpperCase()} — push it?`, [['Push it! (bigger effect, HAZARDOUS)', 'push'], ["Don't push it", 'safe']], (choice) => ({ kind: 'use', action: panelUseAction(player, sid, fid, { push_it: choice === 'push' }) })),
    );
  }
  // DELICIOUS EATING SQUIGS (Kult of Speed): the buggies (each naming what it heals), then the revive set-up.
  if (String(strat.csv_id ?? '') === 'delicious-eating-squigs-kult-of-speed') {
    const f = friendly();
    if (f.length === 0) return { kind: 'none', text: 'DELICIOUS EATING SQUIGS — no eligible friendly unit' };
    const details: { [uid: string]: string } = {};
    for (const id of f) {
      const names = deliciousSquigsTargets(state, id, player).map((h) => windowUnitDisplayName(state, String(h)));
      details[id] = `heals ${names.length > 0 ? names.join(', ') : 'no unit'}`;
    }
    return pickUnits(state, key, player, 'DELICIOUS EATING SQUIGS — select your unit: every ORKS INFANTRY unit within 3" of it heals 3 wounds', f, (fid) => {
      const use = panelUseAction(player, sid, fid);
      const preview = deliciousSquigsPreview({ ctx, state: cloneish(state) }, fid, player) as Dict[];
      const revived = preview.reduce((n, e) => n + Number(e.revived ?? 0), 0);
      const lost = preview.reduce((n, e) => n + Number(e.no_room ?? 0), 0);
      if (revived === 0 && lost === 0) return { kind: 'use', action: use };
      return reviveConfirm(state, player, preview, use);
    }, details);
  }
  // Codex: Custodes / Space Wolves / Space Marines panel stratagems (no window): your unit, then use.
  const effects = Array.isArray(strat.effects) ? (strat.effects as unknown[]) : [];
  const marker = effects.length > 0 && effects[0] !== null && typeof effects[0] === 'object' ? String((effects[0] as Dict).type ?? '') : '';
  const windows = ((strat.timing ?? {}) as Dict).windows;
  const noWindow = !Array.isArray(windows) || windows.length === 0;
  const unitTargeted = isFactionStratagem(sid) && String(((strat.target ?? {}) as Dict).type ?? '') === 'unit' && String(((strat.target ?? {}) as Dict).owner ?? '') === 'friendly';
  if ((CODEX_MARKERS.includes(marker) && noWindow) || unitTargeted) {
    const f = friendly();
    if (f.length === 0) return noFriendly;
    return pickUnits(state, key, player, `${display.toUpperCase()} — select your unit`, f, (fid) => ({ kind: 'use', action: panelUseAction(player, sid, fid) }));
  }
  // Everything else: StratagemManager.use_stratagem(player, id) at once (the panel's id, as Godot passes it).
  return { kind: 'use', action: panelUseAction(player, stratagemId) };
}
