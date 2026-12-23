// Stratagem list (Godot: scripts/StratagemPanel.gd, the S panel): the viewer's
// CP, then every stratagem of StratagemManager.stratagems grouped Core /
// Faction / Detachment, faction rows only for their owner, each with
// can_use_stratagem's verdict ("ELIGIBLE" or the reason) and a Use button.
// The verdict is the engine's (canUseStratagem against the selected unit when
// one is selected and the row needs a target); Use hands back USE_STRATAGEM.

import type { Action } from '@w40k/engine/core';
import { canUseStratagem, getStratagemOwner, isFactionStratagem, previewCpCost, registry } from '@w40k/engine/stratagems';
import { ActionList, actionButton, esc, isDict, mountPanel, unitLabel } from './model.ts';
import type { Dict, Panel, UiEvents, UiModel } from './model.ts';
import { rapidIngressEligible, rapidIngressUse } from './forms.ts';

/** The panel's Use click (ui only): the HUD turns it into Godot's prompt chain or the use (stratagem-panel.ts). */
export const PANEL_USE = '__UI_STRATAGEM_PANEL__';

export interface StratagemRow {
  id: string;
  name: string;
  cost: number;
  canUse: boolean;
  reason: string;
  when: string;
  effect: string;
  /** The unit the verdict was taken against ('' = no target). */
  targetUnitId: string;
  /** What Use sends instead of the generic USE_STRATAGEM (RAPID INGRESS while its decision is open: USE_RAPID_INGRESS). */
  action?: Action;
}

export interface StratagemListView {
  player: number;
  cp: number;
  faction: string;
  targetLabel: string;
  groups: Array<{ name: 'Core' | 'Faction' | 'Detachment'; rows: StratagemRow[] }>;
  eligible: number;
}

const needsTarget = (s: Dict): boolean => isDict(s.target) && String(s.target.type ?? '') === 'unit';

export function stratagemListView(model: UiModel, opts: { player?: number } = {}): StratagemListView {
  const { ctx, state } = model;
  const player = opts.player ?? model.viewer;
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  const gameOver = state.meta?.game_ended === true;
  const groups: StratagemListView['groups'] = [
    { name: 'Core', rows: [] },
    { name: 'Faction', rows: [] },
    { name: 'Detachment', rows: [] },
  ];
  const sel = model.selectedUnitId ?? '';
  const selOk = sel !== '' && Number(state.units?.[sel]?.owner ?? -1) === player;
  let strats: { [id: string]: Dict } = {};
  try {
    strats = registry(ctx, state).stratagems;
  } catch {
    strats = {};
  }
  let eligible = 0;
  for (const id of Object.keys(strats)) {
    const s = strats[id];
    const owner = getStratagemOwner(state, id);
    if (owner !== 0 && owner !== player) continue;
    if (owner === 0 && isFactionStratagem(id)) continue;
    // A row this edition has retired (edition_max < ctx.edition: the 10e core set at 11e, kept in the
    // registry so StratagemManager._resolve_core_id can map old ids) is never usable. Godot's panel
    // still lists it greyed out next to its 11e replacement (StratagemPanel.gd:93-127), which reads as
    // a duplicate; ui-kit leaves it out (deliberate UI difference).
    if (s.edition_max !== undefined && Number(ctx.edition ?? 11) > Number(s.edition_max)) continue;
    const target = needsTarget(s) && selOk ? sel : '';
    let v: { can_use: boolean; reason?: string } = { can_use: false, reason: '' };
    // Game over: nothing is usable any more (Main shows the exclusive GameOverDialog and its handlers go inert; the
    // engine's can_use_stratagem does not look at game_ended, so the pane would still say ELIGIBLE).
    if (gameOver) v = { can_use: false, reason: 'Game is complete' };
    else
      try {
        v = canUseStratagem(ctx, state, player, id, target);
      } catch (e) {
        v = { can_use: false, reason: e instanceof Error ? e.message : String(e) };
      }
    let cost = Number(s.cp_cost ?? s.cost ?? 0);
    try {
      cost = previewCpCost(ctx, state, player, id, target);
    } catch {
      /* the row's base cost */
    }
    const row: StratagemRow = {
      id,
      name: String(s.name ?? id),
      cost,
      canUse: v.can_use === true,
      reason: v.can_use ? 'ELIGIBLE' : String(v.reason ?? 'ineligible'),
      when: String(s.when_text ?? ''),
      effect: String(s.effect_text ?? s.description ?? ''),
      targetUnitId: target,
    };
    // RAPID INGRESS while MovementPhase waits on this player's decision: the card's Use is the decision's answer
    // (Godot's RapidIngressDialog "Arrive"), for the selected reserves unit if it is offered, else the first one.
    // USE_STRATAGEM would send nothing the engine handles and leave the game waiting (Z3's hot-seat repro).
    if (/^rapid_ingress/.test(id)) {
      const ri = rapidIngressEligible(state, player);
      if (ri.length > 0) {
        const uid = ri.includes(sel) ? sel : ri[0];
        row.action = rapidIngressUse(state, uid);
        row.targetUnitId = uid;
        if (row.canUse) row.reason = `ELIGIBLE · ${unitLabel(state, uid)} arrives`;
      }
    }
    if (row.canUse) eligible++;
    const src = String(s.source ?? 'Core').toLowerCase();
    const g = src.includes('detachment') ? groups[2] : isFactionStratagem(id) ? groups[1] : groups[0];
    g.rows.push(row);
  }
  for (const g of groups) g.rows.sort((a, b) => Number(b.canUse) - Number(a.canUse));
  return {
    player,
    cp,
    faction: String(state.factions?.[String(player)]?.name ?? ''),
    targetLabel: selOk ? unitLabel(state, sel) : '',
    groups: groups.filter((g) => g.rows.length > 0),
    eligible,
  };
}

export function stratagemListHtml(v: StratagemListView): { html: string; actions: Action[] } {
  const acts = new ActionList();
  const groups = v.groups
    .map(
      (g) => `<section class="uk-strat-group"><h4>${g.name}</h4><ul class="uk-strat-list">${g.rows
        .map((r) => {
          // Use: Main._on_stratagem_panel_use_requested routes the click (stratagem-panel.ts; the HUD runs the route).
          const i = acts.push(r.action ?? { type: PANEL_USE, stratagem_id: r.id, player: v.player });
          return `<li class="uk-strat${r.canUse ? ' uk-eligible' : ''}" data-uk-strat="${esc(r.id)}"><div class="uk-strat-main"><span class="uk-strat-name">${esc(r.name)}</span> <span class="uk-cp">${r.cost} CP</span></div><div class="uk-strat-status${r.canUse ? ' uk-good' : ''}">${esc(r.reason)}</div>${r.when || r.effect ? `<details class="uk-tiny"><summary>Details</summary>${r.when ? `<p><b>When:</b> ${esc(r.when)}</p>` : ''}${r.effect ? `<p><b>Effect:</b> ${esc(r.effect)}</p>` : ''}</details>` : ''}${actionButton(i, 'Use', { cls: 'uk-primary', disabled: !r.canUse || v.cp < r.cost })}</li>`;
        })
        .join('')}</ul></section>`,
    )
    .join('');
  const html = `<h3 class="uk-h">Stratagems <span class="uk-cpbadge" data-uk-cp="${v.cp}">${v.cp} CP</span></h3>
<div class="uk-tiny uk-muted">Player ${v.player}${v.faction ? ` · ${esc(v.faction)}` : ''} · ${v.eligible} eligible now${v.targetLabel ? ` · target: ${esc(v.targetLabel)}` : ''}</div>${groups || '<div class="uk-empty">No stratagems loaded.</div>'}`;
  return { html, actions: acts.list };
}

export function mountStratagems(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { player?: number } = {}): Panel {
  return mountPanel(host, 'uk-stratagems', (m) => stratagemListView(m, opts), stratagemListHtml, model, events);
}
