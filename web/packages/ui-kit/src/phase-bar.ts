// Phase bar + army strip (Godot: the top HUD bar and the unit list / army
// panel). The phase bar shows the battle round, the turn's phase sequence with
// the current one marked, whose turn it is, both players' CP and VP, and the
// phase's ending action when the phase handler offers it (its own
// availableActions, ChargePhase/MovementPhase/FightPhase.get_available_actions):
// the bar never decides when a phase may end. The army strip lists each
// player's units (on the board, in reserves, embarked, destroyed) with wounds
// and the flags the phases set.

import type { Action, EngineContext } from '@w40k/engine/core';
import { Phase, phaseName, UNIT_STATUS_NAMES } from '@w40k/engine/state';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { scoringAvailableActions } from '@w40k/engine/phases/scoring';
import { commandAvailableActions } from '@w40k/engine/phases/command';
import { deploymentAvailableActions, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { phaseActionLabel } from './endphase.ts';
import { ActionList, actionButton, esc, gameOverWinner, isDict, isGameOver, mountPanel, unitLabel } from './model.ts';
import type { Dict, Panel, State, UiEvents, UiModel } from './model.ts';
import { reservesBadgeHtml, reservesBadgeView } from './reserves.ts';
import type { ReservesBadgeView } from './reserves.ts';

const TURN_PHASES: ReadonlyArray<[number, string]> = [
  [Phase.COMMAND, 'Command'],
  [Phase.MOVEMENT, 'Movement'],
  [Phase.SHOOTING, 'Shooting'],
  [Phase.CHARGE, 'Charge'],
  [Phase.FIGHT, 'Fight'],
];

const titleCase = (s: string): string => s.toLowerCase().replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * The engine's own offers for the current phase (Godot PhaseManager.get_available_actions
 * -> <Phase>.get_available_actions): the exported per-phase functions, looked up by phase.
 * A host can pass its own (model.available, e.g. a sim driver's table); else the
 * phase handler's availableActions. [] for phases with no ported offers yet.
 */
export const PHASE_AVAILABLE_ACTIONS: { readonly [phase: number]: (ctx: EngineContext, state: State) => Dict[] } = {
  [Phase.FORMATIONS]: formationsAvailableActions,
  [Phase.DEPLOYMENT]: (_c, s) => deploymentAvailableActions(s),
  [Phase.ROLL_OFF]: (_c, s) => rollOffAvailableActions(s),
  [Phase.FIRST_TURN_ROLLOFF]: (_c, s) => firstTurnAvailableActions(s),
  [Phase.COMMAND]: commandAvailableActions,
  [Phase.CHARGE]: chargeAvailableActions,
  [Phase.SCORING]: scoringAvailableActions,
};

export function phaseActions(ctx: EngineContext, state: State, available?: (ctx: EngineContext, state: State) => Dict[]): Dict[] {
  // Then the handler's own availableActions (the convention the AI driver duck-types, e.g. ShootingPhase).
  const own = (ctx.registry?.get(Number(state.meta?.phase)) as { availableActions?: (c: EngineContext, s: State) => Dict[] } | undefined)?.availableActions;
  const fn = available ?? PHASE_AVAILABLE_ACTIONS[Number(state.meta?.phase)] ?? (typeof own === 'function' ? own : undefined);
  if (fn === undefined) return [];
  try {
    return fn(ctx, state);
  } catch {
    return [];
  }
}

export interface PhaseBarView {
  /** ReservesBadge (Main._setup_reserves_ui: in the top bar): both players' units in Reserves. */
  reserves: ReservesBadgeView;
  round: number;
  maxRounds: number;
  phase: number;
  phaseLabel: string;
  inTurn: boolean;
  activePlayer: number;
  viewer: number;
  yourTurn: boolean;
  steps: Array<{ phase: number; label: string; state: 'done' | 'current' | 'next' }>;
  players: Array<{ player: number; cp: number; vp: number; faction: string }>;
  /** The phase-ending action the handler offers (END_CHARGE, END_MOVEMENT, ...), if any. */
  endAction: Action | null;
  endLabel: string;
  /**
   * The End button is this seat's to press: its turn (hot-seat / local), or — networked — the END_* belongs to the
   * viewer (FightController.gd:2741-2746 / :2893: the pile-in / consolidation half's End is on the piling player's
   * client only, whosever turn it is; the other client waits).
   */
  endMine: boolean;
  /** The game is over (model.ts isGameOver): the End button stays, disabled (Main: "Game is complete, cannot advance phase"); the strip says so. */
  gameOver: boolean;
  /** With gameOver: the winner (0 = draw / unknown). */
  winner: number;
}

export function phaseBarView(model: UiModel): PhaseBarView {
  const s = model.state;
  const phase = Number(s.meta?.phase ?? -1);
  const active = Number(s.meta?.active_player ?? 0);
  const idx = TURN_PHASES.findIndex(([p]) => p === phase);
  const end = phaseActions(model.ctx, s, model.available).find((a) => /^END_/.test(String(a.type ?? '')) && (a.actor_unit_id === undefined || a.actor_unit_id === '')) ?? null;
  return {
    round: Number(s.meta?.battle_round ?? 0),
    maxRounds: Number(s.meta?.max_battle_rounds ?? 5),
    phase,
    phaseLabel: titleCase(phaseName(phase) ?? String(phase)),
    inTurn: idx >= 0,
    activePlayer: active,
    viewer: model.viewer,
    yourTurn: active === model.viewer,
    steps: TURN_PHASES.map(([p, label], i) => ({ phase: p, label, state: idx < 0 ? 'next' : i < idx ? 'done' : i === idx ? 'current' : 'next' })),
    players: [1, 2].map((p) => ({ player: p, cp: Number(s.players?.[String(p)]?.cp ?? 0), vp: Number(s.players?.[String(p)]?.vp ?? 0), faction: String(s.factions?.[String(p)]?.name ?? '') })),
    endAction: end === null ? null : ({ ...end, player: Number(end.player ?? active) } as Action),
    // Main._get_phase_action_label: "End Shooting Phase", "End Turn", "Finish Pile Ins", "Pass (Unable to Fight)".
    endLabel: end === null ? '' : phaseActionLabel(s, end as Action),
    endMine: end === null ? false : model.ctx?.seats?.networked === true ? Number(end.player ?? active) === model.viewer : active === model.viewer,
    gameOver: isGameOver(model),
    winner: isGameOver(model) ? gameOverWinner(model) : 0,
    // ReservesData.viewing_player: the local seat in a networked game, else the active player
    reserves: reservesBadgeView(model.ctx, s, model.ctx?.seats?.networked === true ? model.viewer : active),
  };
}

export function phaseBarHtml(v: PhaseBarView): { html: string; actions: Action[] } {
  const acts = new ActionList();
  const steps = v.inTurn
    ? `<ol class="uk-steps">${v.steps.map((st) => `<li class="uk-step uk-${st.state}"${st.state === 'current' ? ' aria-current="step"' : ''}>${esc(st.label)}</li>`).join('')}</ol>`
    : `<div class="uk-step uk-current">${esc(v.phaseLabel)}</div>`;
  const players = v.players
    .map((p) => `<div class="uk-score uk-p${p.player}${p.player === v.activePlayer ? ' uk-active' : ''}" data-uk-player="${p.player}" title="${esc(p.faction)}"><span class="uk-score-p">P${p.player}${p.player === v.viewer ? '·you' : ''}</span><button type="button" class="uk-vp" data-uk-vpt-open title="VP Timeline (V)">${p.vp} VP</button><span class="uk-cp">${p.cp} CP</span></div>`)
    .join('');
  const end = v.endAction !== null && v.endMine ? actionButton(acts.push(v.endAction), v.endLabel || 'End phase', { cls: 'uk-primary uk-end', disabled: v.gameOver, title: v.gameOver ? 'Game is complete' : undefined }) : '';
  const html = `<div class="uk-bar-round">Round <b>${v.round}</b>/${v.maxRounds}</div>${steps}<div class="uk-bar-turn${v.gameOver ? ' uk-over' : v.yourTurn ? ' uk-yours' : ''}">${v.gameOver ? `Game over — ${v.winner > 0 ? `Player ${v.winner} wins` : 'draw'}` : v.yourTurn ? 'Your turn' : `Player ${v.activePlayer}'s turn`}</div><div class="uk-scores">${players}</div>${reservesBadgeHtml(v.reserves)}${end}`;
  return { html, actions: acts.list };
}

export function mountPhaseBar(host: HTMLElement, model: UiModel, events: UiEvents = {}): Panel {
  return mountPanel(host, 'uk-phase-bar', phaseBarView, phaseBarHtml, model, events);
}

// ── army strip ───────────────────────────────────────────────────────────

export interface StripUnit {
  id: string;
  name: string;
  where: 'board' | 'reserves' | 'embarked' | 'undeployed' | 'destroyed';
  alive: number;
  models: number;
  wounds: number;
  maxWounds: number;
  flags: string[];
  selected: boolean;
  character: boolean;
  /** ArmyPanel's swatch: the squad's colour (GameState.get_unit_color, rrggbb; '' = none stored yet) */
  color: string;
  /** ArmyPanel's label field: the custom label (GameState.get_unit_label; '' = the automatic letter, "auto") */
  label: string;
}

export interface ArmyStripView {
  players: Array<{ player: number; mine: boolean; faction: string; units: StripUnit[] }>;
}

const STRIP_FLAGS: ReadonlyArray<[string, string]> = [
  ['battle_shocked', 'BS'],
  ['in_engagement', 'Eng'],
  ['advanced', 'Adv'],
  ['fell_back', 'FB'],
  ['has_shot', 'Shot'],
  ['charged_this_turn', 'Chg'],
  ['has_fought', 'Fgt'],
];

function whereOf(u: Dict, alive: number): StripUnit['where'] {
  if (alive === 0) return 'destroyed';
  if (u.embarked_in) return 'embarked';
  const st = UNIT_STATUS_NAMES[Number(u.status ?? 0)] ?? '';
  if (st === 'IN_RESERVES') return 'reserves';
  if (st === 'UNDEPLOYED' || st === 'DEPLOYING') return 'undeployed';
  return 'board';
}

/** state.unit_visuals[unit].color / .label (GameState.unit_visuals, @w40k/board unit-visuals.ts), '' when unset */
function visualOf(s: Dict, id: string, key: 'color' | 'label'): string {
  const v = isDict(s.unit_visuals) && isDict(s.unit_visuals[id]) ? s.unit_visuals[id][key] : '';
  return typeof v === 'string' ? v : '';
}

export function armyStripView(model: UiModel): ArmyStripView {
  const s = model.state;
  const units: Dict = isDict(s.units) ? s.units : {};
  const players = [1, 2].map((p) => {
    const list: StripUnit[] = [];
    for (const id of Object.keys(units)) {
      const u = units[id];
      if (Number(u.owner ?? 0) !== p) continue;
      const ms = ((u.models ?? []) as Dict[]).filter(isDict);
      const alive = ms.filter((m) => m.alive !== false);
      const flags = isDict(u.flags) ? u.flags : {};
      list.push({
        id,
        name: unitLabel(s, id),
        where: whereOf(u, alive.length),
        alive: alive.length,
        models: ms.length,
        wounds: alive.reduce((n, m) => n + Number(m.current_wounds ?? m.wounds ?? 1), 0),
        maxWounds: ms.reduce((n, m) => n + Number(m.wounds ?? 1), 0),
        flags: STRIP_FLAGS.filter(([f]) => flags[f] === true).map(([, l]) => l),
        selected: id === model.selectedUnitId,
        character: ((u.meta?.keywords ?? []) as unknown[]).some((k) => String(k).toUpperCase() === 'CHARACTER'),
        color: visualOf(s, id, 'color').replace(/^#/, '').toLowerCase(),
        label: visualOf(s, id, 'label'),
      });
    }
    const order = { board: 0, reserves: 1, embarked: 2, undeployed: 3, destroyed: 4 };
    list.sort((a, b) => order[a.where] - order[b.where]);
    return { player: p, mine: p === model.viewer, faction: String(s.factions?.[String(p)]?.name ?? ''), units: list };
  });
  players.sort((a, b) => Number(b.mine) - Number(a.mine));
  return { players };
}

/**
 * ArmyPanel._build_unit_row's swatch ("Click to change color": UnitColorPickerPopup) and label field (placeholder
 * "auto", max 6): buttons the host opens its colour picker / Custom Label dialog from (UiEvents.onUnitVisuals).
 */
function stripVisualsHtml(u: StripUnit, kind: 'color' | 'label'): string {
  if (kind === 'color') return `<button type="button" class="uk-strip-swatch${u.color ? '' : ' uk-none'}" data-uk-unit-visual="color" data-uk-unit-id="${esc(u.id)}"${u.color ? ` data-color="${esc(u.color)}" style="background:#${esc(u.color)}"` : ''} title="Click to change color" aria-label="Change ${esc(u.name)}'s colour"></button>`;
  return `<button type="button" class="uk-strip-label${u.label ? '' : ' uk-auto'}" data-uk-unit-visual="label" data-uk-unit-id="${esc(u.id)}" title="Custom label (empty = automatic)" aria-label="Edit ${esc(u.name)}'s label">${esc(u.label || 'auto')}</button>`;
}

export function armyStripHtml(v: ArmyStripView): string {
  return v.players
    .map(
      (p) => `<div class="uk-army uk-p${p.player}${p.mine ? ' uk-mine' : ''}" data-uk-player="${p.player}"><div class="uk-army-head">P${p.player}${p.mine ? ' (you)' : ''} <span class="uk-muted uk-tiny">${esc(p.faction)}</span></div><ul class="uk-strip">${p.units
        .map(
          (u) => `<li class="uk-strip-unit uk-${u.where}${u.selected ? ' uk-selected' : ''}${u.character ? ' uk-character' : ''}" data-uk-unit="${esc(u.id)}" title="${esc(u.name)}: ${u.alive}/${u.models} models, ${u.wounds}/${u.maxWounds} W${u.where !== 'board' ? ` (${u.where})` : ''}">${stripVisualsHtml(u, 'color')}<span class="uk-strip-name">${esc(u.name)}</span>${stripVisualsHtml(u, 'label')}<span class="uk-strip-bar"><span style="width:${u.maxWounds > 0 ? Math.round((100 * u.wounds) / u.maxWounds) : 0}%"></span></span>${u.flags.length ? `<span class="uk-strip-flags">${u.flags.map(esc).join(' ')}</span>` : ''}</li>`,
        )
        .join('')}</ul></div>`,
    )
    .join('');
}

export function mountArmyStrip(host: HTMLElement, model: UiModel, events: UiEvents = {}): Panel {
  return mountPanel(host, 'uk-army-strip', armyStripView, (v) => ({ html: armyStripHtml(v), actions: [] }), model, events);
}
