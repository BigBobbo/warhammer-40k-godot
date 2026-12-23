// The on-demand AI suggestion (Godot K / "Suggest (K)"): AIPlayer.request_suggestion +
// AIDecisionMaker.suggest_action over @w40k/ai, and the board half of the card,
// AISuggestionBoardOverlay (cyan SUGGESTED rings, red TARGET rings linked to the actor, a dashed
// path + ghost base per planned model destination, the GOAL the move heads for).
//
// Pure preview: the AI decides over its own fresh memory (suggest_action snapshots and restores
// the planning caches; a fresh memory leaves no live cache to disturb) with the preview RNG
// (withSuggestRng: the board-seeded generator), and nothing is dispatched. acceptSuggestion is
// AIPlayer.accept_suggestion / _run_accepted_suggestion: the decision routed for the human seat
// that owes it, then the AI's own movement staging (stageAndConfirm).
//
// Not ported from Godot here (AIDecisionMaker, not in @w40k/ai yet): suggest_pending_window (a
// pending stratagem window's suggestion: reported as unavailable), _suggest_in_progress_move,
// the per-unit focus and the UNIT-ORDER note.
import type { EngineContext } from '@w40k/engine/core';
import { aiDataFrom, configLayers, createAiContext, createAiMemory, decide, enginePorts, loadConfigOverrides, registerAll, withSuggestRng } from '@w40k/ai';
import type { AiContext, AiData } from '@w40k/ai';
import { availableActions } from '@w40k/ai/driver/available';
import type { Dict } from './flows.ts';
import { pendingWindow } from './flows.ts';
import { baseShape, esc } from './svg.ts';
import { baseView } from './view.ts';

export { aiDataFrom };
export type { AiData };

const PHASE_NAMES: { [p: number]: string } = { 1: 'Deployment', 4: 'Scout', 6: 'Command', 7: 'Movement', 8: 'Shooting', 9: 'Charge', 10: 'Fight', 11: 'Scoring' };

export interface SuggestionMeta {
  player: number;
  phaseName: string;
  round: number;
  availableCount: number;
  availableTypes: string[];
  window?: boolean;
  emptyReason?: string;
}

export interface Suggestion {
  /** The AI's decision dict (with its _ai_* reasoning fields), {} when none. */
  decision: Dict;
  meta: SuggestionMeta;
  /** "Suggestion (<phase>): <description>" — the thinking card's title (AIPlayer._log_ai_thinking_block). */
  title: string;
}

function aiContext(ctx: EngineContext, state: Dict, data: AiData): AiContext {
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  registerAll();
  const t = ctx.data as Dict;
  return createAiContext({ mem, data, abilityEffects: t.abilityTables?.ABILITY_EFFECTS, engine: ctx, state: state as never, loadout: t.loadout, ports: { ...enginePorts(ctx, state as never, t.loadout) } } as never);
}

/** AIPlayer._get_fight_phase_selecting_player (driver/gates fightSelectingPlayer without the 12.08 sequencer peek). */
function fightSelector(state: Dict): number {
  const fp = state.phase_state?.fight;
  if (Number(state.meta?.phase) !== 10 || !fp) return -1;
  if (Number(fp.consolidation_step_11e ?? 0) === 1 && Number(fp.consolidating_player_11e ?? 0) > 0) return Number(fp.consolidating_player_11e);
  if (Number(fp.pile_in_step_11e ?? 0) === 1 && Number(fp.piling_in_player_11e ?? 0) > 0) return Number(fp.piling_in_player_11e);
  if (fp.current_selecting_player !== undefined) return Number(fp.current_selecting_player);
  return -1;
}

/** request_suggestion's charge-phase defender windows (Fire Overwatch, Heroic Intervention): their owner. */
function chargeWindowOwner(state: Dict): number {
  const cp = Number(state.meta?.phase) === 9 ? state.phase_state?.charge : null;
  if (!cp) return 0;
  if (cp.awaiting_fire_overwatch === true) return Number(cp.fire_overwatch_player ?? 0);
  if (cp.awaiting_heroic_intervention === true) return Number(cp.heroic_intervention_player ?? 0);
  const hi = cp.heroic_intervention_pending_charge;
  if (String(cp.heroic_intervention_unit_id ?? '') !== '' && hi && typeof hi === 'object' && Object.keys(hi).length > 0) return Number(cp.heroic_intervention_player ?? 0);
  return 0;
}

/** AIPlayer.request_suggestion: what the AI would do for whoever owes the decision now (no dispatch, no state write). */
export function requestSuggestion(ctx: EngineContext, state: Dict, data: AiData): Suggestion {
  const phase = Number(state.meta?.phase ?? -1);
  let player = Number(state.meta?.active_player ?? 1);
  const sel = fightSelector(state);
  if (sel > 0) player = sel;
  const w = pendingWindow(state);
  const windowOwner = w ? w.player : 0;
  const chargeOwner = windowOwner > 0 ? 0 : chargeWindowOwner(state);
  if (windowOwner > 0) player = windowOwner;
  else if (chargeOwner > 0) player = chargeOwner;
  const meta: SuggestionMeta = { player, phaseName: PHASE_NAMES[phase] ?? 'Unknown', round: Number(state.meta?.battle_round ?? 0), availableCount: 0, availableTypes: [] };
  const none = (reason: string): Suggestion => ({ decision: {}, meta: { ...meta, emptyReason: reason }, title: reason });
  if (windowOwner > 0) {
    meta.window = true;
    meta.availableCount = -1;
    // AIDecisionMaker.suggest_pending_window is not ported to @w40k/ai
    return none('Suggestion unavailable — the AI cannot advise on a stratagem window here yet.');
  }
  let available: Dict[];
  try {
    available = availableActions(ctx, state as never);
  } catch (e) {
    return none(`Suggestion unavailable — ${String((e as Error).message ?? e)}`);
  }
  meta.availableCount = available.length;
  meta.availableTypes = [...new Set(available.map((a) => String(a.type ?? '')))];
  if (available.length === 0) return none('No actions available to suggest right now.');
  const c = aiContext(ctx, state, data);
  let decision: Dict;
  try {
    decision = withSuggestRng(c.mem, phase, player, () => JSON.stringify(state.units ?? {}), () => decide(c, phase, state as never, available, player), () => 0n) as Dict;
  } catch (e) {
    return none(`The AI could not find a recommended action here (${String((e as Error).message ?? e)}).`);
  }
  if (!decision || Object.keys(decision).length === 0) return none('The AI could not find a recommended action here.');
  const description = String(decision._ai_description ?? decision.type ?? 'unknown');
  return { decision, meta, title: `Suggestion (${meta.phaseName}): ${description}` };
}

/** AIPlayer.can_accept_suggestion (the board has no AI seat: any decision a seat owes may be accepted). */
export function canAcceptSuggestion(s: Suggestion, isAi: (p: number) => boolean = () => false): { ok: boolean; reason: string } {
  if (Object.keys(s.decision).length === 0) return { ok: false, reason: 'There is no suggestion to accept.' };
  const p = s.decision._ai_player_override !== undefined ? Number(s.decision._ai_player_override) : s.meta.player;
  if (p <= 0) return { ok: false, reason: 'Nobody owes this decision.' };
  if (isAi(p)) return { ok: false, reason: 'This decision belongs to the AI — it will make it itself.' };
  if (String(s.decision.type ?? '') === '') return { ok: false, reason: 'The suggestion has no action.' };
  return { ok: true, reason: '' };
}

/** What acceptSuggestion dispatches through: the board session's dispatch. */
export type Submit = (action: Dict) => { success: boolean; error?: string; result?: Dict };

/**
 * AIPlayer.accept_suggestion -> _run_accepted_suggestion: route the decision for its player, then
 * (a move) stage + confirm the planned positions model by model as the AI does on its own turn.
 */
export function acceptSuggestion(state: () => Dict, s: Suggestion, submit: Submit): { success: boolean; error?: string; description: string } {
  const gate = canAcceptSuggestion(s);
  const description = String(s.decision._ai_description ?? s.decision.type ?? '');
  if (!gate.ok) return { success: false, error: gate.reason, description };
  const action: Dict = structuredClone(s.decision);
  action.player = s.decision._ai_player_override !== undefined ? Number(s.decision._ai_player_override) : s.meta.player;
  action._ai_accept_suggestion = true;
  delete action._ai_thinking_steps;
  delete action._ai_decision_records;
  delete action._ai_thinking_context;
  const r = submit(action);
  if (!r.success) return { success: false, error: r.error ?? 'refused', description };
  const t = String(action.type ?? '');
  const dests = action._ai_model_destinations;
  if (['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(t) && dests && typeof dests === 'object') {
    // a paused begin (Command Re-roll / an opponent's window): Godot stages once the move exists; here the player moves by hand
    if (r.result?.awaiting_reroll || r.result?.stratagem_window_opened !== undefined) return { success: true, description };
    const out = stageAndConfirm(Number(action.player), String(action.actor_unit_id ?? ''), dests, action._ai_model_waypoints ?? {}, submit);
    if (out !== 'success') return { success: false, error: `The AI's planned positions could not be placed — move ${String(state().units?.[String(action.actor_unit_id)]?.meta?.name ?? action.actor_unit_id)} by hand.`, description };
  }
  return { success: true, description };
}

/**
 * AIPlayer._try_stage_and_confirm (driver/movement tryStageAndConfirm): each planned model staged (its TWO-LEG
 * waypoint first), then CONFIRM_UNIT_MOVE; nothing staged or a refused confirm resets the move. The AI's
 * re-plan for a rolled Advance cap (_execute_ai_movement's scaling) is not applied: a model beyond the
 * cap fails its stage and the rest confirm.
 */
function stageAndConfirm(player: number, unitId: string, dests: Dict, waypoints: Dict, submit: Submit): string {
  let staged = 0;
  for (const mid of Object.keys(dests)) {
    if (waypoints && Object.prototype.hasOwnProperty.call(waypoints, mid)) submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest: waypoints[mid], rotation: 0.0 } });
    if (submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest: dests[mid], rotation: 0.0 } }).success) staged += 1;
  }
  if (staged === 0) {
    submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
    return 'staging_failed';
  }
  if (submit({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId, player }).success) return 'success';
  submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
  return 'confirm_failed';
}

// ------------------------------------------------------------------ board overlay

const ACTOR_KEYS = ['actor_unit_id', 'unit_id', 'shooter_id', 'charger_id', 'attacker_id'];
const TARGET_KEYS = ['target_unit_id', 'target_id', 'defender_id'];
const TARGET_LIST_KEYS = ['target_unit_ids', 'target_ids'];
const ACTOR = 'rgba(153,230,255,0.95)';
const TARGET = 'rgba(255,89,77,0.95)';

interface Pt {
  x: number;
  y: number;
}

export interface OverlaySummary {
  actors: string[];
  targets: string[];
  moves: number;
  goal: string;
}

function toPt(v: unknown): Pt | null {
  if (Array.isArray(v) && v.length >= 2) return { x: Number(v[0]), y: Number(v[1]) };
  if (v && typeof v === 'object' && 'x' in v && 'y' in v) return { x: Number((v as Dict).x), y: Number((v as Dict).y) };
  return null;
}

function collectIds(state: Dict, d: Dict, keys: string[], listKeys: string[]): string[] {
  const out: string[] = [];
  const units = state.units ?? {};
  const sources: Dict[] = [d];
  if (d.payload && typeof d.payload === 'object') {
    sources.push(d.payload);
    if (Array.isArray(d.payload.assignments)) sources.push(...d.payload.assignments.filter((x: unknown) => x && typeof x === 'object'));
  }
  if (Array.isArray(d.assignments)) sources.push(...d.assignments.filter((x: unknown) => x && typeof x === 'object'));
  for (const s of sources) {
    for (const k of keys) {
      const v = String(s[k] ?? '');
      if (v !== '' && !out.includes(v) && units[v]) out.push(v);
    }
    for (const k of listKeys) if (Array.isArray(s[k])) for (const x of s[k]) { const v = String(x); if (v !== '' && !out.includes(v) && units[v]) out.push(v); }
  }
  return out;
}

/** AISuggestionBoardOverlay.show_suggestion's data (actors, targets, moves, goal). */
export function overlayModel(state: Dict, d: Dict): { actors: string[]; targets: string[]; moves: Array<{ from: Pt | null; to: Pt; model: Dict }>; goal: { point: Pt; label: string } | null } {
  if (!d || Object.keys(d).length === 0) return { actors: [], targets: [], moves: [], goal: null };
  const actors = collectIds(state, d, ACTOR_KEYS, []);
  const targets = collectIds(state, d, TARGET_KEYS, TARGET_LIST_KEYS);
  const records = Array.isArray(d._ai_decision_records) ? (d._ai_decision_records as Dict[]) : [];
  for (const rec of records) {
    const rid = String(rec.unit_id ?? '');
    if (rid !== '' && !actors.includes(rid) && actors.length === 0 && state.units?.[rid]) actors.push(rid);
    const cands = Array.isArray(rec.candidates) ? rec.candidates : [];
    const ci = Number(rec.chosen_index ?? -1);
    const tid = ci >= 0 && ci < cands.length ? String(cands[ci]?.target_unit_id ?? '') : '';
    if (tid !== '' && !targets.includes(tid) && state.units?.[tid]) targets.push(tid);
  }
  const alive = (uid: string): boolean => ((state.units?.[uid]?.models ?? []) as Dict[]).some((m) => m.alive !== false && toPt(m.position));
  const A = actors.filter(alive);
  const T = targets.filter((t) => !A.includes(t) && alive(t));
  const moves: Array<{ from: Pt | null; to: Pt; model: Dict }> = [];
  const uid = String(d.actor_unit_id ?? d.unit_id ?? '');
  const models = (state.units?.[uid]?.models ?? []) as Dict[];
  const dests = d._ai_model_destinations ?? d._ai_scout_destinations;
  if (dests && typeof dests === 'object' && !Array.isArray(dests)) {
    for (const m of models) {
      const to = toPt(dests[String(m.id ?? '')]);
      if (m.alive === false || !to) continue;
      moves.push({ from: toPt(m.position), to, model: m });
    }
  } else if (Array.isArray(d.model_positions)) {
    for (let i = 0; i < Math.min(d.model_positions.length, models.length); i++) {
      const to = toPt(d.model_positions[i]);
      if (to) moves.push({ from: toPt(models[i].position), to, model: models[i] });
    }
  }
  let goal: { point: Pt; label: string } | null = null;
  if (moves.length > 0) {
    for (const rec of records) {
      const cands = Array.isArray(rec.candidates) ? rec.candidates : [];
      const ci = Number(rec.chosen_index ?? -1);
      const p = ci >= 0 && ci < cands.length ? toPt(cands[ci]?.pos) : null;
      if (p) {
        goal = { point: p, label: String(cands[ci]?.description ?? '') };
        break;
      }
    }
  }
  return { actors: A, targets: T, moves, goal };
}

export function overlaySummary(state: Dict, d: Dict): OverlaySummary {
  const m = overlayModel(state, d);
  return { actors: m.actors, targets: m.targets, moves: m.moves.length, goal: m.goal?.label ?? '' };
}

/** AISuggestionBoardOverlay._draw: the suggestion on the board (board px). */
export function suggestionOverlaySvg(state: Dict, d: Dict): string {
  const m = overlayModel(state, d);
  if (m.actors.length + m.targets.length + m.moves.length === 0) return '';
  const out = [`<g class="ai-suggestion-overlay" data-actors="${esc(m.actors.join(','))}" data-targets="${esc(m.targets.join(','))}" data-moves="${m.moves.length}" data-goal="${esc(m.goal?.label ?? '')}" pointer-events="none">`];
  const centroid = (uid: string): Pt => {
    const ps = ((state.units?.[uid]?.models ?? []) as Dict[]).filter((x) => x.alive !== false).map((x) => toPt(x.position)).filter((x): x is Pt => x !== null);
    return { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length };
  };
  const rings = (uid: string, colour: string, tag: string): void => {
    let top = Infinity;
    for (const md of (state.units?.[uid]?.models ?? []) as Dict[]) {
      const p = toPt(md.position);
      if (md.alive === false || !p) continue;
      const b = baseView(md);
      top = Math.min(top, p.y - (b.type === 'circular' ? b.r : 40));
      out.push(`<g transform="translate(${p.x} ${p.y}) rotate(${(Number(md.rotation ?? 0) * 180) / Math.PI})">${baseShape(b, `fill="none" stroke="${colour}" stroke-width="6" transform="scale(1.18)"`)}</g>`);
    }
    const c = centroid(uid);
    out.push(`<text class="tag" x="${c.x}" y="${top - 22}" fill="${colour}" font-size="26" font-weight="700" font-family="sans-serif" text-anchor="middle" paint-order="stroke" stroke="rgba(0,0,0,0.85)" stroke-width="7">${tag}</text>`);
  };
  for (const mv of m.moves) {
    const b = baseView(mv.model);
    out.push(`<g class="ghost-dest" transform="translate(${mv.to.x} ${mv.to.y}) rotate(${(Number(mv.model.rotation ?? 0) * 180) / Math.PI})">${baseShape(b, `fill="${ACTOR}" fill-opacity="0.4" stroke="${ACTOR}" stroke-width="3"`)}</g>`);
    if (mv.from) {
      out.push(`<line class="path" x1="${mv.from.x}" y1="${mv.from.y}" x2="${mv.to.x}" y2="${mv.to.y}" stroke="${ACTOR}" stroke-width="5" stroke-dasharray="20 14"/>`);
      const len = Math.hypot(mv.to.x - mv.from.x, mv.to.y - mv.from.y) || 1;
      const dx = (mv.to.x - mv.from.x) / len;
      const dy = (mv.to.y - mv.from.y) / len;
      for (const ang of [0.45, -0.45]) {
        const rx = dx * Math.cos(ang) - dy * Math.sin(ang);
        const ry = dx * Math.sin(ang) + dy * Math.cos(ang);
        out.push(`<line x1="${mv.to.x}" y1="${mv.to.y}" x2="${mv.to.x - rx * 24}" y2="${mv.to.y - ry * 24}" stroke="${ACTOR}" stroke-width="5"/>`);
      }
    }
  }
  for (const a of m.actors) rings(a, ACTOR, 'SUGGESTED');
  for (const t of m.targets) {
    rings(t, TARGET, 'TARGET');
    if (m.actors.length > 0) {
      const a = centroid(m.actors[0]);
      const b = centroid(t);
      out.push(`<line class="link" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${TARGET}" stroke-width="5" stroke-dasharray="20 14"/>`);
    }
  }
  if (m.goal) {
    const g = m.goal.point;
    out.push(`<g class="goal"><circle cx="${g.x}" cy="${g.y}" r="34" fill="none" stroke="${ACTOR}" stroke-width="6"/><line x1="${g.x - 20}" y1="${g.y}" x2="${g.x + 20}" y2="${g.y}" stroke="${ACTOR}" stroke-width="4"/><line x1="${g.x}" y1="${g.y - 20}" x2="${g.x}" y2="${g.y + 20}" stroke="${ACTOR}" stroke-width="4"/><text x="${g.x}" y="${g.y - 46}" fill="${ACTOR}" font-size="26" font-weight="700" font-family="sans-serif" text-anchor="middle" paint-order="stroke" stroke="rgba(0,0,0,0.85)" stroke-width="7">GOAL</text></g>`);
  }
  out.push('</g>');
  return out.join('');
}

/** The card's text (the breakdown panel's main sections: "The AI would …", per decision the pick and its options, the AI's notes). */
export function suggestionCardHtml(s: Suggestion, accept: { ok: boolean; reason: string }, status: string): string {
  const out = [`<div id="ai-suggestion" data-type="${esc(String(s.decision.type ?? ''))}" data-player="${s.meta.player}">`];
  out.push(`<b>AI Suggestion</b> <small>P${s.meta.player} · ${esc(s.meta.phaseName)} · Round ${s.meta.round}</small> <button data-ui="ai-close" id="ai-close" title="Close (Esc)">✕</button>`);
  if (Object.keys(s.decision).length === 0) {
    out.push(`<div class="hint" id="ai-empty">${esc(s.meta.emptyReason ?? s.title)}</div></div>`);
    return out.join('');
  }
  out.push(`<div id="ai-would"><b>The AI would:</b> ${esc(String(s.decision._ai_description ?? s.decision.type ?? ''))}</div>`);
  const records = Array.isArray(s.decision._ai_decision_records) ? (s.decision._ai_decision_records as Dict[]) : [];
  for (const [ri, rec] of records.entries()) {
    const cands = Array.isArray(rec.candidates) ? (rec.candidates as Dict[]) : [];
    const ci = Number(rec.chosen_index ?? -1);
    const best = Math.max(...cands.map((c) => Number(c.score ?? 0)), 0);
    out.push(`<div class="ai-record" data-record="${ri}"><b>${esc(String(rec.decision_type ?? 'decision'))}</b>${rec.unit_name ? ` — ${esc(String(rec.unit_name))}` : ''}<ol>`);
    for (const [i, c] of cands.slice(0, 8).entries()) {
      const sc = Number(c.score ?? 0);
      const below = best > 0 && i !== ci ? ` · ${Math.round((1 - sc / best) * 100)}% below the pick` : '';
      out.push(`<li${i === ci ? ' class="chosen"' : ''}>${i === ci ? '✔ ' : ''}${esc(String(c.description ?? c.target_unit_id ?? `option ${i + 1}`))} <small>(score ${sc.toFixed(1)}${below})</small></li>`);
    }
    out.push('</ol></div>');
  }
  const steps = Array.isArray(s.decision._ai_thinking_steps) ? (s.decision._ai_thinking_steps as unknown[]) : [];
  if (steps.length) out.push(`<details id="ai-notes" open><summary>AI's notes</summary><ul>${steps.map((x) => `<li>${esc(String(x))}</li>`).join('')}</ul></details>`);
  out.push(`<div id="ai-accept-row"><button data-ui="ai-accept" id="ai-accept"${accept.ok ? '' : ` disabled title="${esc(accept.reason)}"`}>✔ Accept</button> <span id="ai-accept-status">${esc(status)}</span></div>`);
  out.push('</div>');
  return out.join('');
}
