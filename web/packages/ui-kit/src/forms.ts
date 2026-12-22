// The non-reactive Godot dialogs (40k/scripts/*Dialog.gd; DialogConstants.gd
// and DialogUtils.gd are helpers) and the fight-step prompts, as
// DecisionRequests for mountPrompt. Every option is a candidate the ENGINE
// accepts: candidates come from the state, and each one is kept only when the
// current phase handler's validate() accepts the action it would send (no
// rule copied here). Submits build the engine action Godot's controller sends.
//
//   CharacterAttachDialog    -> characterAttachRequest   (ATTACH_CHARACTER_DEPLOYMENT / COMPOSITE_DEPLOY attach_data)
//   TransportEmbarkDialog    -> transportEmbarkRequest   (EMBARK_UNITS_DEPLOYMENT / COMPOSITE_DEPLOY embark_data)
//   DeploymentTransportDialog   unused in Godot (no script loads it) — not ported
//   DisembarkDialog          -> disembarkRequest         (DISEMBARK_UNIT; the board places the models: CONFIRM_DISEMBARK)
//   FiringDeckDialog         -> firingDeckRequest        (FIRING_DECK_SELECT, ShootingPhase firing-deck setup)
//   WeaponOrderDialog        -> weaponOrderRequest       (RESOLVE_WEAPON_SEQUENCE after CONFIRM_TARGETS' weapon_order_required)
//   NextWeaponDialog         -> requestFromResult(sequential_pause) in prompt.ts
//   FormationsDeclarationDialog -> formationsRequest     (the FORMATIONS phase's own offers)
//   GameOverDialog           -> gameOverRequest          (state only; the host returns to its menu)
//   SaveLoadDialog           -> mountSaveLoad            (host storage; no engine action)
// Fight step (Godot FightController + AttackAssignment / PileIn / Consolidate dialogs):
//   attackAssignmentRequest, pileInRequest, consolidateRequest.

import type { Action, EngineContext } from '@w40k/engine/core';
import { generateWeaponId } from '@w40k/engine/data';
import { firingDeck, shootingFor } from '@w40k/engine/phases/shooting';
import { consolidationContext } from '@w40k/engine/phases/fight';
import { canUnitConsolidate, canUnitPileIn, fightTargetsInEngagement } from '@w40k/engine/rules/fight';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { getUnitMeleeWeapons } from '@w40k/engine/weapons';
import { cloneValue } from '@w40k/engine/core';
import { phaseActions } from './phase-bar.ts';
import { codexFormationOptions } from './codex/index.ts';
import { gameOverView } from './game-over.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';
import { esc, isDict, mountPanel, unitLabel } from './model.ts';
import type { Dict, Panel, State, UiEvents, UiModel } from './model.ts';

/** The current phase handler accepts `a` (its validate; false when the phase has no handler or the action type). */
export function engineAccepts(ctx: EngineContext, state: State, a: Action): boolean {
  const h = ctx.registry?.get(Number(state.meta?.phase));
  if (h === undefined || !h.actionTypes.has(String(a.type))) return false;
  try {
    return h.validate(ctx, state, a).valid === true;
  } catch {
    return false;
  }
}

/** The current phase handler's validate of `a`, with its errors (Godot's messages). */
export function engineValidate(ctx: EngineContext, state: State, a: Action): { valid: boolean; errors: string[] } {
  const h = ctx.registry?.get(Number(state.meta?.phase));
  if (h === undefined || !h.actionTypes.has(String(a.type))) return { valid: false, errors: [`${String(a.type)} is not available in this phase`] };
  try {
    const v = h.validate(ctx, state, a) as { valid: boolean; errors?: unknown[]; error?: unknown };
    return { valid: v.valid === true, errors: (v.errors ?? (v.error ? [v.error] : [])).map(String) };
  } catch (e) {
    return { valid: false, errors: [String(e)] };
  }
}

/** A model placement the board drafts: model index -> {x, y} in px (PILE_IN / CONSOLIDATE `movements`). */
export type BoardDraft = { [modelIndex: string]: { x: number; y: number } };

/**
 * The board-move contract (agreed with @w40k/board): a 'board' prompt option
 * carries one. The board drags the unit's models and hands each draft to
 * hud.setDraft(draft); ui-kit runs validate(draft) — the engine handler's own
 * validate of the full action — shows the errors and sends action(draft) on
 * Confirm. The board may call validate itself to colour models.
 */
export interface BoardMove {
  kind: 'pile_in' | 'consolidate' | 'disembark';
  unitId: string;
  player: number;
  maxInches: number;
  /** The engine's constraints in words (12.08 mode / objective, disembark range). */
  notes: string[];
  objective?: string;
  validate(draft: BoardDraft): { valid: boolean; errors: string[] };
  action(draft: BoardDraft): Action;
}

const units = (state: State): Dict[] => Object.values((state.units ?? {}) as Dict) as Dict[];
const kw = (u: Dict): string[] => ((u.meta?.keywords ?? []) as unknown[]).map(String);

// ── deployment ───────────────────────────────────────────────────────────

/**
 * CharacterAttachDialog (DeploymentController._show_character_attach_dialog):
 * the player's undeployed CHARACTERs the engine lets join `bodyguardId`
 * (CharacterAttachmentManager.get_attachable_characters -> the deployment
 * handler's ATTACH_CHARACTER_DEPLOYMENT validation). Pick any number.
 */
export function characterAttachRequest(ctx: EngineContext, state: State, bodyguardId: string): DecisionRequest | null {
  const bg = state.units?.[bodyguardId] as Dict | undefined;
  if (!isDict(bg)) return null;
  const player = Number(bg.owner ?? 0);
  const mk = (ids: readonly string[]): Action => ({ type: 'ATTACH_CHARACTER_DEPLOYMENT', player, bodyguard_id: bodyguardId, character_ids: [...ids] });
  const options: PromptOption[] = units(state)
    .filter((u) => Number(u.owner) === player && kw(u).includes('CHARACTER') && u.id !== bodyguardId && (u.attached_to ?? null) === null)
    .filter((u) => engineAccepts(ctx, state, mk([String(u.id)])))
    .map((u) => ({ id: String(u.id), label: unitLabel(state, String(u.id)), action: mk([String(u.id)]), highlight: [String(u.id)] }));
  if (options.length === 0) return null;
  return {
    key: `attach:${bodyguardId}`,
    dialog: 'CharacterAttachDialog',
    variant: 'multi',
    player,
    title: `Attach characters — ${unitLabel(state, bodyguardId)}`,
    body: 'Characters that join this unit deploy with it.',
    options,
    pick: { min: 1, max: options.length, submit: (ids) => mk(ids) },
    decline: { id: 'none', label: 'No characters', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

/**
 * TransportEmbarkDialog (DeploymentController._show_transport_embark_dialog):
 * the player's undeployed units the engine lets start embarked in
 * `transportId` (EMBARK_UNITS_DEPLOYMENT validation: keywords, capacity). The
 * combined pick is validated again on submit (capacity is shared).
 */
export function transportEmbarkRequest(ctx: EngineContext, state: State, transportId: string): DecisionRequest | null {
  const t = state.units?.[transportId] as Dict | undefined;
  if (!isDict(t) || !isDict(t.transport_data)) return null;
  const player = Number(t.owner ?? 0);
  const mk = (ids: readonly string[]): Action => ({ type: 'EMBARK_UNITS_DEPLOYMENT', player, transport_id: transportId, unit_ids: [...ids] });
  const options: PromptOption[] = units(state)
    .filter((u) => Number(u.owner) === player && u.id !== transportId && Number(u.status) === UnitStatus.UNDEPLOYED)
    .filter((u) => engineAccepts(ctx, state, mk([String(u.id)])))
    .map((u) => ({ id: String(u.id), label: unitLabel(state, String(u.id)), detail: `${((u.models ?? []) as unknown[]).length} models`, action: mk([String(u.id)]) }));
  if (options.length === 0) return null;
  return {
    key: `embark:${transportId}`,
    dialog: 'TransportEmbarkDialog',
    variant: 'multi',
    player,
    title: `Embark — ${unitLabel(state, transportId)}`,
    body: `Capacity ${Number(t.transport_data.capacity ?? 0)}. Units picked start the battle embarked.`,
    options,
    pick: { min: 1, max: options.length, submit: (ids) => mk(ids), valid: (ids) => engineAccepts(ctx, state, mk(ids)) },
    decline: { id: 'none', label: 'Deploy empty', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

// ── movement ─────────────────────────────────────────────────────────────

/** DisembarkDialog (MovementController): disembark `unitId` (DISEMBARK_UNIT); the board then places it (CONFIRM_DISEMBARK). */
export function disembarkRequest(ctx: EngineContext, state: State, unitId: string): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  if (!isDict(u) || (u.embarked_in ?? null) === null) return null;
  const player = Number(u.owner ?? 0);
  const a: Action = { type: 'DISEMBARK_UNIT', player, actor_unit_id: unitId };
  if (!engineAccepts(ctx, state, a)) return null;
  return {
    key: `disembark:${unitId}`,
    dialog: 'DisembarkDialog',
    variant: 'confirm',
    player,
    title: `Disembark — ${unitLabel(state, unitId)}`,
    body: `Set the unit up wholly within 3" of ${unitLabel(state, String(u.embarked_in))}.`,
    options: [{ id: 'disembark', label: 'Disembark', tone: 'primary', action: a, highlight: [unitId] }],
    decline: { id: 'cancel', label: 'Stay embarked', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

/**
 * DisembarkDialog's second half (MovementController placement after
 * DISEMBARK_UNIT): the board sets the unit up; CONFIRM_DISEMBARK with the
 * positions, validated by the engine's MovementPhase (wholly within 3" of the
 * transport, not in engagement range...).
 */
export function disembarkPlacementRequest(ctx: EngineContext, state: State, unitId: string): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  if (!isDict(u) || (u.embarked_in ?? null) === null) return null;
  const player = Number(u.owner ?? 0);
  const base: Action = { type: 'CONFIRM_DISEMBARK', player, actor_unit_id: unitId, payload: { positions: [] } };
  const board = boardMove(ctx, state, 'disembark', unitId, player, base, [`Set up wholly within 3" of ${unitLabel(state, String(u.embarked_in))}`, 'Not within Engagement Range of enemy models']);
  return {
    key: `disembark-place:${unitId}`,
    dialog: 'DisembarkDialog',
    variant: 'board',
    player,
    title: `Place ${unitLabel(state, unitId)}`,
    options: [{ id: 'confirm', label: `Disembark: ${unitLabel(state, unitId)}`, tone: 'primary', highlight: [unitId], action: base, board }],
  };
}

// ── shooting ─────────────────────────────────────────────────────────────

/** FiringDeckDialog: the engine's firing-deck setup for the active shooter `transportId` (one weapon per model, up to the capacity). */
export function firingDeckRequest(ctx: EngineContext, state: State, transportId: string): DecisionRequest | null {
  let setup: { firing_deck_capacity: number; available_weapons: Dict[] };
  try {
    setup = firingDeck.firingDeckDialogSetup(shootingFor(ctx, cloneValue(state) as never, null), transportId) as never;
  } catch {
    return null;
  }
  if (!setup || setup.firing_deck_capacity <= 0 || setup.available_weapons.length === 0) return null;
  const player = Number(state.units?.[transportId]?.owner ?? 0);
  const row = (w: Dict): Dict => ({ unit_id: w.unit_id, model_id: w.model_id, weapon_id: w.weapon_id });
  const mk = (rows: Dict[]): Action => ({ type: 'FIRING_DECK_SELECT', player, actor_unit_id: transportId, payload: { selected_weapons: rows } });
  const options = setup.available_weapons.map((w) => ({ id: `${w.unit_id}|${w.model_id}|${w.weapon_id}`, label: `${unitLabel(state, String(w.unit_id))} ${String(w.model_id)} — ${String(w.weapon_name ?? w.weapon_id)}`, action: mk([row(w)]) }));
  const byId = new Map(setup.available_weapons.map((w) => [`${w.unit_id}|${w.model_id}|${w.weapon_id}`, w]));
  return {
    key: `firing-deck:${transportId}`,
    dialog: 'FiringDeckDialog',
    variant: 'multi',
    player,
    title: `Firing Deck — ${unitLabel(state, transportId)}`,
    body: `Up to ${setup.firing_deck_capacity} embarked models shoot, one weapon each.`,
    options,
    pick: { min: 1, max: setup.firing_deck_capacity, submit: (ids) => mk(ids.map((id) => row(byId.get(id)!))), valid: (ids) => engineAccepts(ctx, state, mk(ids.map((id) => row(byId.get(id)!)))) },
  };
}

/**
 * WeaponOrderDialog: CONFIRM_TARGETS answered weapon_order_required with the
 * confirmed assignments. One row per weapon type in Godot's order; "Fast roll"
 * resolves them all at once (RESOLVE_WEAPON_SEQUENCE payload.fast_roll).
 */
export function weaponOrderRequest(state: State, action: Action, result: Dict | undefined): DecisionRequest | null {
  if (!isDict(result) || result.weapon_order_required !== true) return null;
  const assignments = (result.confirmed_assignments ?? []) as Dict[];
  const player = Number(action.player ?? state.meta?.active_player ?? 0);
  const shooter = String(action.actor_unit_id ?? '');
  const order: Dict[] = [];
  for (const a of assignments) if (!order.some((o) => o.weapon_id === a.weapon_id)) order.push({ weapon_id: a.weapon_id, target_unit_id: a.target_unit_id });
  const mk = (fast: boolean): Action => ({ type: 'RESOLVE_WEAPON_SEQUENCE', player, actor_unit_id: shooter, payload: { weapon_order: assignments.map((a) => ({ ...a })), fast_roll: fast } });
  return {
    key: `weapon-order:${shooter}`,
    dialog: 'WeaponOrderDialog',
    variant: 'choose',
    player,
    title: `Weapon order — ${unitLabel(state, shooter)}`,
    body: order.map((o, i) => `${i + 1}. ${String(o.weapon_id)} → ${unitLabel(state, String(o.target_unit_id))}`).join('  ·  '),
    options: [
      { id: 'step', label: 'Resolve weapon by weapon', tone: 'primary', action: mk(false) },
      { id: 'fast', label: 'Fast roll (all at once)', tone: 'primary', action: mk(true) },
    ],
    decline: { id: 'cancel', label: 'Change targets', tone: 'decline', action: { type: 'CANCEL_WEAPON_ORDER', player, actor_unit_id: shooter } },
  };
}

// ── formations / game over ───────────────────────────────────────────────

/** FormationsDeclarationDialog: the FORMATIONS phase's own offers for `player`, one group per action type. */
export function formationsRequest(ctx: EngineContext, state: State, player: number): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.FORMATIONS) return null;
  const offers = phaseActions(ctx, state).filter((a) => Number(a.player ?? player) === player);
  if (offers.length === 0) return null;
  const end = offers.find((a) => String(a.type).startsWith('END_'));
  const options: PromptOption[] = codexFormationOptions(
    state,
    offers
      .filter((a) => a !== end)
      .map((a, i) => ({ id: `f${i}`, label: String(a.description ?? a.type), group: String(a.type).replace(/_/g, ' ').toLowerCase(), action: a as Action, tone: 'primary' as const })),
  );
  return {
    key: `formations:${player}`,
    dialog: 'FormationsDeclarationDialog',
    variant: 'choose',
    player,
    title: `Formations — Player ${player}`,
    body: 'Leader attachments, embarked transports and reserves before deployment.',
    options,
    decline: end ? { id: 'confirm', label: 'Confirm formations', tone: 'primary', action: end as Action } : undefined,
  };
}

/**
 * GameOverDialog: Godot's texts (GameOverDialog.gd via game-over.ts gameOverView): the banner (VICTORY! / DEFEAT for
 * the viewer's seat, DRAW), the reason line, both final-score lines and the battle-round line, from the state
 * (meta.game_ended / winner / game_over_reason); the host's onAction gets {type:'__UI_RETURN_TO_MENU__'}.
 */
export function gameOverRequest(state: State, viewer: number): DecisionRequest | null {
  const m = (state.meta ?? {}) as Dict;
  // GameManager sets meta.game_ended (and meta.winner: 0 = draw) when the battle ends.
  if (m.game_ended !== true) return null;
  const v = gameOverView(state, { localPlayer: viewer, reason: String(m.game_over_reason ?? m.end_reason ?? '') });
  return {
    key: 'game-over',
    dialog: 'GameOverDialog',
    variant: 'confirm',
    player: viewer,
    title: v.banner,
    body: [v.reason, ...v.finalScore, v.rounds].join(' · '),
    options: [{ id: 'menu', label: 'Return to Menu', tone: 'primary', action: { type: '__UI_RETURN_TO_MENU__' } }],
  };
}

// ── fight step ───────────────────────────────────────────────────────────

/**
 * AttackAssignmentDialog: the fighter's melee weapons (get_unit_melee_weapons)
 * against the enemy units in engagement range (fight targets). Submit sends one
 * ASSIGN_ATTACKS per weapon then CONFIRM_AND_RESOLVE_ATTACKS, as Godot's
 * FightController does.
 */
export function attackAssignmentRequest(ctx: EngineContext, state: State, unitId: string): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  const loadout = (ctx.data as Dict | undefined)?.loadout;
  if (!isDict(u) || loadout === undefined) return null;
  const player = Number(u.owner ?? 0);
  const targets = Object.entries(fightTargetsInEngagement(unitId, state)).map(([id]) => ({ id, label: unitLabel(state, id) }));
  if (targets.length === 0) return null;
  const board = { ...state, units: { ...state.units, [unitId]: cloneValue(u) } };
  const names = new Set<string>();
  for (const list of Object.values(getUnitMeleeWeapons(unitId, board, loadout as never))) for (const n of list) names.add(String(n));
  const rows = [...names].map((n) => ({ id: generateWeaponId(n, 'Melee'), label: n }));
  if (rows.length === 0) return null;
  return {
    key: `attacks:${unitId}`,
    dialog: 'AttackAssignmentDialog',
    variant: 'assign',
    player,
    title: `Fight — ${unitLabel(state, unitId)}`,
    options: [],
    assign: {
      rows,
      targets,
      submit: (map) => [
        ...rows.map((r) => ({ type: 'ASSIGN_ATTACKS', player, unit_id: unitId, weapon_id: r.id, target_id: map[r.id] ?? targets[0].id })),
        { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player },
      ],
    },
    decline: { id: 'skip', label: 'Skip', tone: 'decline', action: { type: 'SKIP_UNIT', player, unit_id: unitId } },
  };
}

function moveStep(kind: 'PILE_IN' | 'CONSOLIDATE', state: State, unitId: string, allowed: boolean, ctx?: EngineContext): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  if (!isDict(u) || !allowed) return null;
  const player = Number(u.owner ?? 0);
  const word = kind === 'PILE_IN' ? 'Pile in' : 'Consolidate';
  const action: Action = { type: kind, player, unit_id: unitId, actor_unit_id: unitId, movements: {} };
  return {
    key: `${kind}:${unitId}`,
    dialog: kind === 'PILE_IN' ? 'PileInDialog' : 'ConsolidateDialog',
    variant: 'board',
    player,
    title: `${word} — ${unitLabel(state, unitId)}`,
    body: `Move models up to 3" towards the closest enemy on the board, then confirm.`,
    options: [{ id: 'confirm', label: `${word}: ${unitLabel(state, unitId)}`, tone: 'primary', highlight: [unitId], action, board: ctx ? boardMove(ctx, state, kind === 'PILE_IN' ? 'pile_in' : 'consolidate', unitId, player, action, ['Up to 3" each; end closer to the closest enemy model']) : undefined }],
    decline: { id: 'skip', label: 'Skip', tone: 'decline', action: { type: `SKIP_${kind}`, player, unit_id: unitId } },
  };
}

/** A BoardMove whose drafts become `movements` (pile-in / consolidate) or `payload.positions` (disembark) of `base`. */
function boardMove(ctx: EngineContext, state: State, kind: BoardMove['kind'], unitId: string, player: number, base: Action, notes: string[], objective?: string): BoardMove {
  const action = (draft: BoardDraft): Action => {
    if (kind === 'disembark') {
      const models = (state.units?.[unitId]?.models ?? []) as unknown[];
      const positions = models.map((_m, i) => draft[String(i)] ?? null).filter((p) => p !== null);
      return { ...base, payload: { ...((base.payload as Dict | undefined) ?? {}), positions } };
    }
    return { ...base, movements: { ...draft } };
  };
  return { kind, unitId, player, maxInches: 3, notes, objective, action, validate: (draft) => engineValidate(ctx, state, action(draft)) };
}

/** PileInDialog (FightController): the unit may pile in (rules/fight canUnitPileIn). */
export const pileInRequest = (state: State, unitId: string, ctx?: EngineContext): DecisionRequest | null => moveStep('PILE_IN', state, unitId, canUnitPileIn(unitId, state), ctx);
/**
 * ConsolidateDialog (FightController): the unit may consolidate (rules/fight
 * canUnitConsolidate). With `ctx`, the 12.08 mode from the engine
 * (consolidationContext): an Objective Consolidation offers one option per
 * objective it may end on (chosen_objective, as the dialog's Confirm sends).
 */
export function consolidateRequest(state: State, unitId: string, ctx?: EngineContext): DecisionRequest | null {
  const req = moveStep('CONSOLIDATE', state, unitId, canUnitConsolidate(unitId, state), ctx);
  if (req === null || ctx === undefined) return req;
  let c: Dict;
  try {
    c = consolidationContext(ctx, state, unitId);
  } catch {
    return req;
  }
  if (String(c.mode ?? '') !== 'objective') return { ...req, body: `${req.body} Mode: ${String(c.mode || 'engagement')}.`, options: req.options.map((o) => (o.board ? { ...o, board: { ...o.board, notes: [...o.board.notes, `12.08 mode: ${String(c.mode || 'engagement')}`] } } : o)) };
  const base = req.options[0];
  const opts = ((c.objective_options ?? []) as Dict[]).map((o) => {
    const action = { ...base.action, chosen_objective: String(o.id) };
    return { ...base, id: `obj:${String(o.id)}`, label: `Consolidate: ${unitLabel(state, unitId)} onto ${String(o.label ?? o.id)} (${Number(o.distance_inches ?? 0).toFixed(1)}")`, action, board: boardMove(ctx, state, 'consolidate', unitId, req.player, action, [`Objective Consolidation (12.08): end within range of ${String(o.label ?? o.id)}`], String(o.id)) };
  });
  return opts.length === 0 ? req : { ...req, body: 'Objective Consolidation: end within range of the chosen objective (12.08).', options: opts };
}

// ── save / load (host storage) ───────────────────────────────────────────

export interface SaveSlot {
  id: string;
  name: string;
  /** ISO time or display text. */
  when?: string;
  detail?: string;
}

export interface SaveLoadOptions {
  slots: readonly SaveSlot[];
  onSave?(name: string): void;
  onLoad?(id: string): void;
  onDelete?(id: string): void;
}

/** SaveLoadDialog: the host's save slots (the engine's state codec is the host's business); no engine action. */
export function mountSaveLoad(host: HTMLElement, model: UiModel, opts: SaveLoadOptions, events: UiEvents = {}): Panel {
  let slots = opts.slots;
  const p = mountPanel(
    host,
    'uk-saveload',
    () => slots,
    (s) => ({
      html: `<h3 class="uk-h">Save / Load</h3><form class="uk-save-form" data-uk-save><input class="uk-sel" name="name" placeholder="Save name" value="Round ${esc(model.state.meta?.battle_round ?? '')}"> <button type="submit" class="uk-btn uk-primary">Save</button></form>${
        s.length === 0
          ? '<div class="uk-empty">No saves yet</div>'
          : `<ul class="uk-strat-list">${s.map((x) => `<li class="uk-strat" data-uk-slot="${esc(x.id)}"><div class="uk-strat-main"><span class="uk-strat-name">${esc(x.name)}</span> <span class="uk-muted uk-tiny">${esc(x.when ?? '')}</span></div><div class="uk-strat-status">${esc(x.detail ?? '')}</div><button type="button" class="uk-btn uk-primary" data-uk-load="${esc(x.id)}">Load</button> <button type="button" class="uk-btn uk-ghost" data-uk-delete="${esc(x.id)}">Delete</button></li>`).join('')}</ul>`
      }`,
      actions: [],
    }),
    model,
    events,
  );
  p.el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    const load = t?.closest?.('[data-uk-load]');
    const del = t?.closest?.('[data-uk-delete]');
    if (load) opts.onLoad?.(load.getAttribute('data-uk-load') ?? '');
    if (del) opts.onDelete?.(del.getAttribute('data-uk-delete') ?? '');
  });
  p.el.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = p.el.querySelector('input[name="name"]') as HTMLInputElement | null;
    const name = (input?.value ?? '').trim();
    if (name) opts.onSave?.(name);
  });
  return {
    el: p.el,
    update(m) {
      model = m;
      p.update(m);
    },
    destroy: p.destroy,
    setSlots(next: readonly SaveSlot[]) {
      slots = next;
      p.update(model);
    },
  } as Panel & { setSlots(next: readonly SaveSlot[]): void };
}
