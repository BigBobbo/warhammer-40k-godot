// Board parity #10 (Z2's .llm/board-visual-parity.md rows 106, 75, 21): the AI turn on the board, as SVG.
//   * AI active-unit highlight (T7-52: Main._on_ai_action_taken :970-977, _get_ai_action_highlight_color
//     :2299-2326, _show_ai_unit_highlight :2328-2366, AIUnitHighlight.gd): a pulsing ring round every model of
//     the unit the AI acts with — blue for a move, red for shooting, orange for a charge / fight; radius
//     max(base bounds) / 2 + 6, just under the tokens (z 9 < 10); a glow band, the ring, a faint fill; alpha
//     0.7 + 0.3 sin(3t). Cleared by END_MOVEMENT / END_SHOOTING / END_CHARGE / END_FIGHT and at the end of the
//     AI's turn (_on_ai_turn_ended).
//   * AI targeting line + result float (T7-38: ShootingController._on_ai_shooting_visual :2855-2899 over
//     ShootingLineVisual.gd and DamageFeedbackVisual.play_result_summary :324-363): for every target of an AI
//     shot (ShootingPhase's ai_shooting_visual signal, a phase_signal event in the web engine), a red line between
//     the closest live models that draws in 0.25 s with a muzzle flash, a tracer runs it in 0.35 s ending in an
//     impact flash, the weapon names sit at its middle, it holds 1.5 s and fades in 0.8 s; "N hits, N wounds
//     → N slain" rises 50 px over 2.5 s above the first target and fades over the last 40 %.
//   * token slide (T-049: Main._tween_token_to :15108-15120): a model the state moved without the local player's
//     drag slides from where it was, 0.25 s + 0.0005 s / px (at most 0.6 s), quad ease-in-out.
// Pure: BoardUI feeds the actions / events / positions and draws the result over the board.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, events), as in view.ts
type Dict = { [key: string]: any };

const n = (v: number): string => String(Math.round(v * 100) / 100);
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ------------------------------------------------------------------ AI active-unit highlight (T7-52)

/** AIUnitHighlight COLOR_MOVE / COLOR_SHOOT / COLOR_CHARGE */
export const AI_COLOR_MOVE = 'rgb(51,128,255)'; // Color(0.2, 0.5, 1.0)
export const AI_COLOR_SHOOT = 'rgb(255,38,38)'; // Color(1.0, 0.15, 0.15)
export const AI_COLOR_CHARGE = 'rgb(255,140,26)'; // Color(1.0, 0.55, 0.1)

const MOVE_TYPES = ['STAGE_MODEL_MOVE', 'CONFIRM_UNIT_MOVE', 'REMAIN_STATIONARY', 'BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK', 'SET_SCOUT_MODEL_DEST', 'CONFIRM_SCOUT_MOVE', 'SKIP_SCOUT_MOVE', 'BEGIN_REDEPLOY', 'SET_REDEPLOY_MODEL_POS', 'CONFIRM_REDEPLOY', 'SKIP_REDEPLOY'];
const SHOOT_TYPES = ['SHOOT', 'ASSIGN_WEAPON', 'CONFIRM_TARGETS', 'RESOLVE_SHOOTING', 'COMPLETE_SHOOTING_FOR_UNIT', 'CONTINUE_SEQUENCE', 'APPLY_SAVES', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'USE_GRENADE_STRATAGEM'];
const CHARGE_TYPES = ['CHARGE', 'CHARGE_ROLL', 'APPLY_CHARGE_MOVE', 'COMPLETE_UNIT_CHARGE', 'SKIP_CHARGE', 'DECLARE_CHARGE', 'SELECT_FIGHTER', 'ASSIGN_ATTACKS', 'PILE_IN', 'CONSOLIDATE', 'FIGHT_WITH_UNIT'];
/** The phase-ending actions that clear the rings (and draw none) (:968-977). */
export const AI_CLEAR_TYPES = ['END_MOVEMENT', 'END_SHOOTING', 'END_CHARGE', 'END_FIGHT'];
const NO_HIGHLIGHT_TYPES = [...AI_CLEAR_TYPES, 'END_SCORING'];

/** Main._get_ai_action_highlight_color: '' = no ring (SKIP_UNIT is red only in the Shooting phase). */
export function aiHighlightColor(actionType: string, phase: number): string {
  if (MOVE_TYPES.includes(actionType)) return AI_COLOR_MOVE;
  if (SHOOT_TYPES.includes(actionType)) return AI_COLOR_SHOOT;
  if (actionType === 'SKIP_UNIT') return phase === 8 ? AI_COLOR_SHOOT : '';
  if (CHARGE_TYPES.includes(actionType)) return AI_COLOR_CHARGE;
  return '';
}

export interface AiHighlight {
  unitId: string;
  color: string;
}

/**
 * Main._on_ai_action_taken's T7-52 step for one AI action: the highlight after it (`prev` kept when the action has
 * no unit or no colour; null when it clears them).
 */
export function aiHighlightAfter(prev: AiHighlight | null, action: Dict, phase: number): AiHighlight | null {
  const type = String(action?.type ?? '');
  if (AI_CLEAR_TYPES.includes(type)) return null;
  const unitId = String(action?.unit_id ?? action?.actor_unit_id ?? '');
  if (unitId === '' || NO_HIGHLIGHT_TYPES.includes(type)) return prev;
  const color = aiHighlightColor(type, phase);
  return color === '' ? prev : { unitId, color };
}

/** Half the larger side of a model's base bounds, board px (circular base_mm, else base_dimensions mm). */
function halfMaxBoundsPx(m: Dict): number {
  const mm = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const type = String(m.base_type ?? 'circular');
  const pxPerMm = 40 / 25.4;
  if (type === 'circular' || !m.base_dimensions) return (mm(m.base_mm, 32) / 2) * pxPerMm;
  return (Math.max(mm(m.base_dimensions.length, 0), mm(m.base_dimensions.width, 0)) / 2) * pxPerMm;
}

/** The pulse: alpha 0.7 + 0.3 sin(3t), sampled over one period (2π / 3 s). */
function pulse(attr: string, scale: number): string {
  const steps = 12;
  const vals: string[] = [];
  for (let i = 0; i <= steps; i++) vals.push(n(scale * (0.7 + 0.3 * Math.sin((2 * Math.PI * i) / steps))));
  return `<animate attributeName="${attr}" values="${vals.join(';')}" dur="${n((2 * Math.PI) / 3)}s" repeatCount="indefinite"/>`;
}

/** AIUnitHighlight._draw for every live, placed model of the unit ('' when there is none). */
export function aiHighlightSvg(state: Dict, h: AiHighlight | null): string {
  if (!h) return '';
  const u = state?.units?.[h.unitId];
  if (!u || u.embarked_in) return '';
  const out: string[] = [];
  for (const m of (u.models ?? []) as Dict[]) {
    if (m.alive === false || !m.position) continue;
    const r = halfMaxBoundsPx(m) + 6;
    out.push(`<g class="ai-highlight-ring" data-model="${esc(String(m.id ?? ''))}" transform="translate(${n(Number(m.position.x))} ${n(Number(m.position.y))})">`
      + `<circle class="glow" r="${n(r + 8)}" fill="none" stroke="${h.color}" stroke-width="16" stroke-opacity="${n(0.25 * 0.7)}">${pulse('stroke-opacity', 0.25)}</circle>`
      + `<circle class="ring" r="${n(r)}" fill="none" stroke="${h.color}" stroke-width="3" stroke-opacity="${n(0.9 * 0.7)}">${pulse('stroke-opacity', 0.9)}</circle>`
      + `<circle class="fill" r="${n(r - 2)}" fill="${h.color}" fill-opacity="${n(0.1 * 0.7)}" stroke="none">${pulse('fill-opacity', 0.1)}</circle></g>`);
  }
  if (out.length === 0) return '';
  return `<g class="ai-highlight" data-unit="${esc(h.unitId)}" data-color="${h.color}" data-count="${out.length}" pointer-events="none">${out.join('')}</g>`;
}

// ------------------------------------------------------------------ AI targeting line (T7-38)

export interface AiShot {
  shooterId: string;
  targetId: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  weapons: string;
  /** the result summary, on the first target only */
  summary: string;
}

/** ShootingController._get_closest_model_positions: the closest pair of live models (null when either has none). */
export function closestModelPositions(state: Dict, shooterId: string, targetId: string): { from: { x: number; y: number }; to: { x: number; y: number } } | null {
  const live = (id: string): Dict[] => ((state?.units?.[id]?.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position);
  let best: { from: { x: number; y: number }; to: { x: number; y: number } } | null = null;
  let min = Infinity;
  for (const a of live(shooterId)) {
    for (const b of live(targetId)) {
      const d = Math.hypot(Number(a.position.x) - Number(b.position.x), Number(a.position.y) - Number(b.position.y));
      if (d < min) {
        min = d;
        best = { from: { x: Number(a.position.x), y: Number(a.position.y) }, to: { x: Number(b.position.x), y: Number(b.position.y) } };
      }
    }
  }
  return best;
}

/**
 * The lines one dispatch's events ask for: ShootingPhase's ai_shooting_visual (both payload shapes: _finalize_ai_shoot's
 * {shooter_id, target_data, hits, …} and the forced shot's {unit_id, targets, summary}). Positions come from the state
 * after the shot (Godot draws when the signal fires, before the casualties are removed; a target wiped out is skipped).
 */
export function aiShotsFrom(state: Dict, events: readonly Dict[] | undefined): AiShot[] {
  const out: AiShot[] = [];
  for (const e of events ?? []) {
    if (!e || e.type !== 'phase_signal' || e.name !== 'ai_shooting_visual') continue;
    const d = (e.data ?? {}) as Dict;
    const shooterId = String(d.shooter_id ?? d.unit_id ?? '');
    const targets = (Array.isArray(d.target_data) ? d.target_data : Array.isArray(d.targets) ? d.targets : []) as Dict[];
    const res = (d.summary && typeof d.summary === 'object' ? d.summary : d) as Dict;
    let summary = `${Number(res.hits ?? 0)} hits, ${Number(res.wounds ?? 0)} wounds`;
    if (Number(res.casualties ?? 0) > 0) summary += ` → ${Number(res.casualties)} slain`;
    targets.forEach((t, i) => {
      const targetId = String(t.target_unit_id ?? '');
      const pos = closestModelPositions(state, shooterId, targetId);
      if (!pos) return;
      out.push({ shooterId, targetId, ...pos, weapons: ((t.weapon_names ?? []) as unknown[]).map(String).join(', '), summary: i === 0 ? summary : '' });
    });
  }
  return out;
}

/** ShootingLineVisual timings (:9-13) with T7-38's 1.5 s hold. */
export const SHOT_LINE_DRAW_S = 0.25;
export const SHOT_TRACER_S = 0.35;
export const SHOT_MUZZLE_S = 0.15;
export const SHOT_HOLD_S = 1.5;
export const SHOT_FADE_S = 0.8;
export const SHOT_SUMMARY_S = 2.5;
/** when the whole effect is over (the summary float is the longest) */
export const AI_SHOT_TOTAL_MS = Math.round(Math.max(SHOT_LINE_DRAW_S + SHOT_TRACER_S + SHOT_HOLD_S + SHOT_FADE_S, SHOT_SUMMARY_S) * 1000);
const SHOT_RED = 'rgb(255,38,26)'; // custom_line_color Color(1.0, 0.15, 0.1, 0.85)

/** The lines, tracers, flashes, weapon labels and the result float, as one SMIL run starting at `beginS`. */
export function aiShotsSvg(shots: readonly AiShot[], beginS = 0): string {
  if (shots.length === 0) return '';
  const b = (dt: number): string => `begin="${n(beginS + dt)}s"`;
  const fadeAt = SHOT_LINE_DRAW_S + SHOT_TRACER_S + SHOT_HOLD_S;
  const out = [`<g class="ai-shots" data-count="${shots.length}" pointer-events="none">`];
  for (const s of shots) {
    const len = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y);
    const fade = `<animate attributeName="opacity" from="1" to="0" ${b(fadeAt)} dur="${n(SHOT_FADE_S)}s" fill="freeze"/>`;
    out.push(`<g class="ai-shot" data-shooter="${esc(s.shooterId)}" data-target="${esc(s.targetId)}" data-weapons="${esc(s.weapons)}">${fade}`);
    // the line extends from the shooter (glow 3 + 4 px at 0.3, core 3 px)
    const grow = `stroke-dasharray="${n(len)} ${n(len)}" stroke-dashoffset="${n(len)}"><animate attributeName="stroke-dashoffset" from="${n(len)}" to="0" ${b(0)} dur="${n(SHOT_LINE_DRAW_S)}s" fill="freeze"/>`;
    out.push(`<line class="glow" x1="${n(s.from.x)}" y1="${n(s.from.y)}" x2="${n(s.to.x)}" y2="${n(s.to.y)}" stroke="${SHOT_RED}" stroke-opacity="${n(0.85 * 0.3)}" stroke-width="7" ${grow}</line>`);
    out.push(`<line class="core" x1="${n(s.from.x)}" y1="${n(s.from.y)}" x2="${n(s.to.x)}" y2="${n(s.to.y)}" stroke="${SHOT_RED}" stroke-opacity="0.85" stroke-width="3" ${grow}</line>`);
    // muzzle flash: peaks at the start, gone after 0.15 s
    out.push(`<g class="muzzle" transform="translate(${n(s.from.x)} ${n(s.from.y)})" opacity="0"><animate attributeName="opacity" values="1;0" ${b(0)} dur="${n(SHOT_MUZZLE_S)}s"/><circle r="${n(18 * 1.5)}" fill="rgb(255,217,77)" fill-opacity="${n(0.9 * 0.4)}"/><circle r="${n(18 * 0.4)}" fill="rgb(255,255,230)" fill-opacity="0.8"/></g>`);
    // tracer: a 40 px bright pulse running the line, then the impact flash
    if (len > 0) {
      const tx = ((s.to.x - s.from.x) / len) * 20;
      const ty = ((s.to.y - s.from.y) / len) * 20;
      out.push(`<g class="tracer" opacity="0"><set attributeName="opacity" to="1" ${b(SHOT_LINE_DRAW_S)} dur="${n(SHOT_TRACER_S)}s"/><animateTransform attributeName="transform" type="translate" from="0 0" to="${n(s.to.x - s.from.x)} ${n(s.to.y - s.from.y)}" ${b(SHOT_LINE_DRAW_S)} dur="${n(SHOT_TRACER_S)}s" fill="freeze"/>`
        + `<line x1="${n(s.from.x - tx)}" y1="${n(s.from.y - ty)}" x2="${n(s.from.x + tx)}" y2="${n(s.from.y + ty)}" stroke="rgb(255,179,51)" stroke-opacity="0.4" stroke-width="11"/><line x1="${n(s.from.x - tx)}" y1="${n(s.from.y - ty)}" x2="${n(s.from.x + tx)}" y2="${n(s.from.y + ty)}" stroke="rgb(255,230,77)" stroke-width="5"/></g>`);
      out.push(`<g class="impact" transform="translate(${n(s.to.x)} ${n(s.to.y)})" opacity="0"><animate attributeName="opacity" values="0;1;0" ${b(SHOT_LINE_DRAW_S + SHOT_TRACER_S * 0.9)} dur="${n(SHOT_TRACER_S * 0.2)}s"/><circle r="${n(12 * 1.3)}" fill="rgb(255,102,26)" fill-opacity="0.48"/><circle r="${n(12 * 0.3)}" fill="rgb(255,204,77)" fill-opacity="0.72"/></g>`);
    }
    // the weapon names at the middle once the line is drawn (12 px on a 0.6 black box)
    if (s.weapons !== '') {
      const mx = (s.from.x + s.to.x) / 2;
      const my = (s.from.y + s.to.y) / 2;
      const w = s.weapons.length * 6;
      out.push(`<g class="weapon-label" opacity="0"><set attributeName="opacity" to="1" ${b(SHOT_LINE_DRAW_S)}/><rect x="${n(mx - w / 2 - 3)}" y="${n(my - 12 - 5)}" width="${n(w + 6)}" height="16" fill="#000" fill-opacity="0.6"/><text x="${n(mx)}" y="${n(my - 5)}" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="600" fill="${SHOT_RED}">${esc(s.weapons)}</text></g>`);
    }
    out.push('</g>');
    // the result float over the first target: rises 50 px in 2.5 s (quad ease-out), fades over the last 40 %
    if (s.summary !== '') {
      const w = s.summary.length * 7 + 8;
      const y = s.to.y - 14 * 2.5;
      out.push(`<g class="ai-shot-summary" data-target="${esc(s.targetId)}" data-text="${esc(s.summary)}"><animateTransform attributeName="transform" type="translate" from="0 0" to="0 -50" ${b(0)} dur="${n(SHOT_SUMMARY_S)}s" calcMode="spline" keyTimes="0;1" keySplines="0.5 1 0.89 1" fill="freeze"/><animate attributeName="opacity" values="1;1;0" keyTimes="0;0.6;1" ${b(0)} dur="${n(SHOT_SUMMARY_S)}s" fill="freeze"/>`
        + `<rect x="${n(s.to.x - w / 2)}" y="${n(y)}" width="${n(w)}" height="20" fill="#000" fill-opacity="0.75"/><text x="${n(s.to.x)}" y="${n(y + 15)}" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="600" fill="rgb(242,242,242)">${esc(s.summary)}</text></g>`);
    }
  }
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ token slide (T-049)

export const SLIDE_MIN_S = 0.25;
export const SLIDE_MAX_S = 0.6;

export interface TokenSlide {
  unitId: string;
  modelId: string;
  dx: number;
  dy: number;
  durS: number;
}

/** Every live model's position (`unit/model` -> px). */
export function modelPositions(state: Dict): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  for (const [uid, u] of Object.entries((state?.units ?? {}) as { [id: string]: Dict })) {
    for (const m of (u?.models ?? []) as Dict[]) if (m.alive !== false && m.position) out.set(`${uid}/${String(m.id ?? '')}`, { x: Number(m.position.x), y: Number(m.position.y) });
  }
  return out;
}

/**
 * Main._tween_token_to for each model the state moved by 1 px or more since `prev` (none on the first render),
 * except the units in `skip` (the local player's own drag: the token is already where it was dropped).
 */
export function tokenSlides(prev: ReadonlyMap<string, { x: number; y: number }> | null, cur: ReadonlyMap<string, { x: number; y: number }>, skip: ReadonlySet<string> = new Set()): TokenSlide[] {
  if (!prev) return [];
  const out: TokenSlide[] = [];
  for (const [k, p] of cur) {
    const o = prev.get(k);
    if (!o) continue;
    const d = Math.hypot(p.x - o.x, p.y - o.y);
    if (d < 1) continue;
    const [unitId, modelId] = [k.slice(0, k.lastIndexOf('/')), k.slice(k.lastIndexOf('/') + 1)];
    if (skip.has(unitId)) continue;
    out.push({ unitId, modelId, dx: o.x - p.x, dy: o.y - p.y, durS: Math.min(SLIDE_MAX_S, Math.max(SLIDE_MIN_S, SLIDE_MIN_S + d * 0.0005)) });
  }
  return out;
}

/**
 * The SMIL a wrapper round a moved model carries: from its old place back to (0, 0), quad ease-in-out, starting at
 * `beginS` on the SVG's timeline (a re-render mid-slide carries on where it was).
 */
/**
 * How long (ms) the slide begun at `startedAt` still runs at `now` (0: done). While it runs the token's wrapper takes no
 * pointer events (slideWrapperPointerEvents): the token is drawn between its old and new places, so a press there is
 * not on it (Godot's pile-in pick, FightController _model_id_at_pos, and the token clicks use the state positions; the
 * tween is only drawn). g70 fixed #514: Blade Champion C's token, sliding after its Heroic Intervention, passed over
 * Battlewagon Alpha and took the press meant for it (the enemy unit was selected).
 */
export function slideRemainingMs(s: TokenSlide, startedAt: number, now: number): number {
  return Math.max(0, s.durS * 1000 - (now - startedAt));
}

/** The pointer-events of a token-slide wrapper: 'none' while its slide runs, null (inherited) once it is over. */
export function slideWrapperPointerEvents(s: TokenSlide, startedAt: number, now: number): 'none' | null {
  return slideRemainingMs(s, startedAt, now) > 0 ? 'none' : null;
}

export function slideAnimation(s: TokenSlide, beginS = 0): string {
  return `<animateTransform attributeName="transform" type="translate" from="${n(s.dx)} ${n(s.dy)}" to="0 0" begin="${n(beginS)}s" dur="${n(s.durS)}s" calcMode="spline" keyTimes="0;1" keySplines="0.45 0 0.55 1" fill="freeze"/>`;
}
