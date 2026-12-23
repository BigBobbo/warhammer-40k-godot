// The on-demand AI suggestion (Godot K / "Suggest (K)") on the board: AI4's port of
// AIPlayer.request_suggestion / accept_suggestion (@w40k/ai/suggest: suggest_action with the planning
// caches saved and restored, suggest_pending_window, _suggest_in_progress_move, the UNIT-ORDER note,
// the rule-based record), run over an AiDriver whose dispatch is the board session's, and the board
// half of the card, AISuggestionBoardOverlay (cyan SUGGESTED rings, red TARGET rings linked to the
// actor, a dashed path + ghost base per planned model destination, the GOAL the move heads for).
// Pure preview: the suggestion dispatches nothing; Accept carries it out through the AI's own
// execution path (route the action, stage + confirm the plan; a paused Advance stages once the move
// begins, on the driver's unit_move_begun listener: observeHumanAction).
import type { EngineContext } from '@w40k/engine/core';
import { aiDataFrom, aiRng, configLayers, createAiMemory, loadConfigOverrides } from '@w40k/ai';
import type { AiData } from '@w40k/ai';
import { AiDriver } from '@w40k/ai/driver/loop';
import { acceptDriverFor, acceptSuggestion as aiAccept, canAcceptSuggestion as aiCanAccept, requestDriverSuggestion } from '@w40k/ai/suggest';
import type { Dict } from './flows.ts';
import { baseShape, esc } from './svg.ts';
import { baseView } from './view.ts';

export { aiDataFrom };
export type { AiData };

export interface Suggestion {
  /** The AI's decision dict (with its _ai_* reasoning fields), {} when none. */
  decision: Dict;
  /** AIPlayer.last_suggestion_meta: player, phase_name, round, available_count, available_types, focus_unit_id, window?, empty_reason? */
  meta: Dict;
  /** "Suggestion (<phase>): <description>" — the thinking card's title (AIPlayer._log_ai_thinking_block), or the empty reason. */
  title: string;
}

/** What the suggestion driver dispatches through: the board session's dispatch. */
export type SessionDispatch = (action: Dict) => Dict;

/**
 * The AI driver a board session's suggestions run on: the session's engine context and live state (both
 * read, never written by a suggestion), a fresh AI memory with the config layers, nobody an AI seat (the
 * board's seats are human; Accept refuses an AI seat's decision), the in-action decider left alone.
 */
export function suggestionDriver(ctx: EngineContext, state: Dict, data: AiData, dispatch: SessionDispatch): AiDriver {
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  // the live AI generator as Godot's randomize() leaves it (unseeded): a preview then seeds from the board (withSuggestRng)
  aiRng(mem, () => BigInt(Date.now()));
  const t = ctx.data as Dict;
  return new AiDriver({ engine: ctx, state: state as never, mem, data, abilityEffects: t.abilityTables?.ABILITY_EFFECTS, loadout: t.loadout, isAi: () => false, installDecider: false, dispatch: (a) => dispatch(a as Dict) as never });
}

/** AIPlayer.request_suggestion(focus_unit_id) over the driver. */
export function requestSuggestion(drv: AiDriver, focus = ''): Suggestion {
  let r: { decision: Dict; meta: Dict };
  try {
    r = requestDriverSuggestion(drv, focus) as { decision: Dict; meta: Dict };
  } catch (e) {
    const reason = `Suggestion unavailable — ${String((e as Error).message ?? e)}`;
    return { decision: {}, meta: { empty_reason: reason }, title: reason };
  }
  const empty = !r.decision || Object.keys(r.decision).length === 0;
  const title = empty ? String(r.meta.empty_reason ?? 'No suggestion') : `Suggestion (${String(r.meta.phase_name ?? '')}): ${String(r.decision._ai_description ?? r.decision.type ?? 'unknown')}`;
  return { decision: empty ? {} : r.decision, meta: r.meta ?? {}, title };
}

/** AIPlayer.can_accept_suggestion. */
export function canAcceptSuggestion(drv: AiDriver, s: Suggestion, networked = false): { ok: boolean; reason: string } {
  const g = aiCanAccept(acceptDriverFor(drv, { isAi: () => false, networked }), s.decision, s.meta);
  return { ok: g.ok, reason: g.reason };
}

/** AIPlayer.accept_suggestion: {success, error?, deferred?, description}. */
export function acceptSuggestion(drv: AiDriver, s: Suggestion, networked = false): { success: boolean; error?: string; deferred?: boolean; description: string } {
  const r = aiAccept(acceptDriverFor(drv, { isAi: () => false, networked }), s.decision, s.meta) as Dict;
  return { success: r.success === true, error: r.error === undefined ? undefined : String(r.error), deferred: r.deferred === true, description: String(r.description ?? s.decision._ai_description ?? s.decision.type ?? '') };
}

/** A paused accepted Advance (AIPlayer._pending_advance_moves) waits for its move to begin. */
export function hasDeferredMove(drv: AiDriver): boolean {
  return drv.mem.driver.pendingAdvanceMoves.size > 0;
}

/**
 * The player's own action (e.g. the Command Re-roll answer) heard by the driver: its unit_move_begun
 * listener stages the deferred plan (AIPlayer._on_unit_move_begun), run now (call_deferred).
 */
export function observeHumanAction(drv: AiDriver, result: Dict): void {
  drv.observe(result as never);
  drv.drainDeferred();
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

function ordinal(n: number): string {
  let suf = 'th';
  if (n % 100 < 11 || n % 100 > 13) suf = ({ 1: 'st', 2: 'nd', 3: 'rd' } as { [k: number]: string })[n % 10] ?? 'th';
  return `${n}${suf}`;
}

/** AISuggestionBreakdownPanel._render_move_order: which unit acts, why it goes first, and the queue (links to each unit's plan). */
function unitOrderHtml(mo: Dict): string {
  const order = (Array.isArray(mo?.order) ? mo.order : []) as Dict[];
  if (order.length === 0) return '';
  const acting = String(mo.acting_unit_id ?? '');
  const first = order[0];
  const more = order.length - 1;
  const out = ['<div id="ai-unit-order">'];
  if (acting === String(first.unit_id ?? '')) {
    let t = `${String(mo.first_label ?? 'Moving first')}: ${String(first.name ?? '')} — ${String(mo.first_reason ?? '')}.`;
    if (more > 0) t += ` ${more} more queued — click a unit below (or ◀ / ▶) to see its plan.`;
    out.push(`<div class="warn">${esc(t)}</div>`);
  } else {
    let pos = 0;
    let name = acting;
    order.forEach((e, i) => {
      if (String(e.unit_id ?? '') === acting) {
        pos = i + 1;
        name = String(e.name ?? acting);
      }
    });
    const t = `Showing ${name} — ${ordinal(pos)} in the order. Not what the AI does next: it would ${String(mo.verb ?? 'move')} ${String(first.name ?? '')} first (${String(mo.first_reason ?? '')}). This is what ${name} does once its turn comes.`;
    out.push(`<div class="warn">${esc(t)} <button data-ui="ai-unit" data-unit="${esc(String(first.unit_id ?? ''))}" class="link">Back to the AI's next move</button></div>`);
  }
  out.push('<ol>');
  for (const e of order) {
    let what = String(e.action ?? 'move');
    if (String(e.target ?? '') !== '') what += ` ${String(e.target)}`;
    let tag = String(e.tag ?? '');
    if (e.tag !== undefined) {
      /* the entry's own tag */
    } else if (e.engaged === true) tag = 'engaged';
    else if (Number(e.tier ?? 1) === 0) tag = 'just disembarked';
    else if (Number(e.tier ?? 1) === 2) tag = 'transport — moves last';
    else if (Number(e.behind_front_in ?? -1) > 0.05) tag = `${Number(e.behind_front_in).toFixed(1)}" behind the front`;
    else if (Number(e.behind_front_in ?? -1) >= 0) tag = 'front';
    const uid = String(e.unit_id ?? '');
    const nm = String(e.name ?? '');
    const isActing = uid === acting;
    const tail = ` — ${what}${tag !== '' ? ` · ${tag}` : ''}`;
    out.push(`<li data-unit="${esc(uid)}"${isActing ? ' class="acting"' : ''}>${isActing ? '▶ <b>' + esc(nm) + '</b>' : `<button data-ui="ai-unit" data-unit="${esc(uid)}" class="link">${esc(nm)}</button>`}<span class="dim">${esc(tail)}</span></li>`);
  }
  out.push('</ol></div>');
  return out.join('');
}

/**
 * The card (the breakdown panel's main sections): the header with ◀ / ▶ unit cycling, "The AI would …",
 * the UNIT-ORDER note, per decision the pick and its options, the AI's notes, Accept.
 */
export function suggestionCardHtml(s: Suggestion, accept: { ok: boolean; reason: string }, status: string, cycle: readonly string[] = []): string {
  const m = s.meta;
  const out = [`<div id="ai-suggestion" data-type="${esc(String(s.decision.type ?? ''))}" data-player="${Number(m.player ?? 0)}" data-actor="${esc(String(s.decision.actor_unit_id ?? s.decision.unit_id ?? ''))}">`];
  const nav = cycle.length >= 2 ? ` <button data-ui="ai-cycle" data-step="-1" id="ai-prev" title="Previous unit">◀</button><button data-ui="ai-cycle" data-step="1" id="ai-next" title="Next unit">▶</button>` : '';
  out.push(`<b>AI Suggestion</b> <small>P${Number(m.player ?? 0)} · ${esc(String(m.phase_name ?? ''))} · Round ${esc(String(m.round ?? ''))}</small>${nav} <button data-ui="ai-close" id="ai-close" title="Close (Esc)">✕</button>`);
  if (Object.keys(s.decision).length === 0) {
    out.push(`<div class="hint" id="ai-empty">${esc(String(m.empty_reason ?? s.title))}</div></div>`);
    return out.join('');
  }
  out.push(`<div id="ai-would"><b>The AI would:</b> ${esc(String(s.decision._ai_description ?? s.decision.type ?? ''))}</div>`);
  if (s.decision._ai_unit_order) out.push(unitOrderHtml(s.decision._ai_unit_order));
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
