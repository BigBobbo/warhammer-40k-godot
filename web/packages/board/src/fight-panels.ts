// FightController's right-panel sections the board's Fight panel shows (Z2 gap sweep rows 53 / 55):
//   - the 12.02 Pile In / 12.07 Consolidate step section (FightController.gd:479-730, 2723-2965:
//     _populate_pile_in_step_panel / _populate_consolidation_step_panel, _add_step_unit_row,
//     _configure_step_filter / _apply_step_filter, _show_step_panel_waiting, _set_step_panel_busy);
//   - the Phase Damage tally and per-unit scoreboard (FightController.gd:414-429, 1440-1462, 1549-1563, T-093:
//     _on_attacks_resolved_visual accumulates from FightPhase.attacks_resolved's result.diffs).
// Pure: the board passes the engine's step data (fightStepPanelData) and the dispatch events in.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, step data, events)
type Dict = { [key: string]: any };

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** FightController.gd:134-136 */
export const PILE_IN_STEP_INSTRUCTIONS = 'Pick a unit to make its pile-in move (up to 3", each model closer to its pile-in target). Piling in is optional — units you don\'t pick simply stay put.';
export const CONSOLIDATE_STEP_INSTRUCTIONS = 'All fighting is resolved. Pick a unit to make its consolidation move (up to 3"). Consolidating is optional — units you don\'t pick simply stay put.';
export const STEP_MOVE_IN_PROGRESS_INSTRUCTIONS = "Drag the unit's models on the battlefield, then Confirm Move (or Skip) in the dialog below.";
/** STEP_FILTER_MIN_UNITS: the type-to-filter box from this many eligible units. */
export const STEP_FILTER_MIN_UNITS = 6;

export interface StepUnitRow {
  unitId: string;
  name: string;
  tag: string;
  /** the row's tooltip: "<name> — <tooltip>" */
  title: string;
  actionable: boolean;
}

export interface FightStepView {
  step: 'PILE_IN' | 'CONSOLIDATE';
  player: number;
  title: string;
  rows: StepUnitRow[];
}

/** _populate_pile_in_step_panel / _populate_consolidation_step_panel over the phase's step data (fightStepPanelData). */
export function fightStepView(data: Dict | null): FightStepView | null {
  if (!data || (data.step !== 'PILE_IN' && data.step !== 'CONSOLIDATE')) return null;
  const eligible = (data.eligible_units ?? {}) as Dict;
  const rows: StepUnitRow[] = [];
  if (data.step === 'PILE_IN') {
    for (const uid of Object.keys(eligible)) {
      const info = eligible[uid] ?? {};
      const name = String(info.name ?? uid);
      const engaged = info.engaged === true;
      const tooltip = engaged ? 'Engaged — every engaged enemy is a pile-in target' : 'Charged this turn — pick enemy units within 5" as targets';
      rows.push({ unitId: uid, name, tag: engaged ? 'Engaged' : 'Charged', title: `${name} — ${tooltip}`, actionable: true });
    }
    return { step: 'PILE_IN', player: Number(data.player ?? data.piling_in_player ?? 0), title: `PILE IN STEP — PLAYER ${Number(data.player ?? data.piling_in_player ?? 0)}`, rows };
  }
  // units that CAN move first, "no move possible" last
  const ids = Object.keys(eligible);
  const ordered = [...ids.filter((u) => String(eligible[u]?.mode ?? '') !== ''), ...ids.filter((u) => String(eligible[u]?.mode ?? '') === '')];
  for (const uid of ordered) {
    const info = eligible[uid] ?? {};
    const name = String(info.name ?? uid);
    const mode = String(info.mode ?? '');
    let tag: string;
    let tooltip: string;
    if (mode === 'ongoing') {
      tag = 'Ongoing';
      tooltip = 'Ongoing — engaged: move closer to the enemy';
    } else if (mode === 'engaging') {
      tag = 'Engaging';
      tooltip = 'Engaging — enemy within 3": may move into engagement';
    } else if (mode === 'objective') {
      const label = String(info.objective_label ?? '');
      tag = label !== '' ? `Objective (${label})` : 'Objective';
      tooltip = `Objective within 3": may move onto ${label !== '' ? label : 'it'} (pick another in the dialog)`;
    } else {
      tag = 'No move possible';
      tooltip = 'No move possible from here';
    }
    rows.push({ unitId: uid, name, tag, title: `${name} — ${tooltip}`, actionable: mode !== '' });
  }
  const p = Number(data.player ?? data.consolidating_player ?? 0);
  return { step: 'CONSOLIDATE', player: p, title: `CONSOLIDATE STEP — PLAYER ${p}`, rows };
}

/** _apply_step_filter's match: the row's name and tag contain the typed text (case-insensitive). */
export function stepRowMatches(row: { name: string; tag: string }, filter: string): boolean {
  const needle = filter.trim().toLowerCase();
  return needle === '' || `${row.name} ${row.tag}`.toLowerCase().includes(needle);
}

/** _refresh_step_list_header: "ELIGIBLE UNITS (n) — CLICK ONE TO PILE IN", "shown of total" while filtered. */
export function stepListHeader(step: 'PILE_IN' | 'CONSOLIDATE', shown: number, total: number): string {
  return `ELIGIBLE UNITS (${shown !== total ? `${shown} of ${total}` : total}) — CLICK ONE TO ${step === 'PILE_IN' ? 'PILE IN' : 'CONSOLIDATE'}`;
}

/** _apply_step_filter's empty hint. */
export function stepFilterEmptyHint(filter: string, total: number): string {
  return `No eligible unit matches "${filter.trim()}" — clear the filter to see all ${total}.`;
}

export interface FightStepHtmlOptions {
  /** _show_step_panel_waiting: another seat's half (networked) — no list, no End button. */
  waiting: boolean;
  /** _set_step_panel_busy: a move of a picked unit is in progress on the battlefield. */
  busy: boolean;
  /** the filter box's text (kept within the same player's half) */
  filter: string;
  /** the "End Pile In (Player N)" / "End Consolidation (Player N)" button's html ('' when the engine does not offer it) */
  endButton: string;
}

/** The step section (data-ui="fight-step-unit" rows, #fight-step-filter, the End button). */
export function fightStepHtml(v: FightStepView, o: FightStepHtmlOptions): string {
  const kind = v.step === 'PILE_IN' ? 'pile-in' : 'consolidate';
  const out: string[] = [`<div id="fight-step" data-step="${v.step}" data-player="${v.player}" data-waiting="${o.waiting}" data-busy="${o.busy}" data-count="${v.rows.length}">`];
  out.push(`<b id="fight-step-title">${esc(v.title)}</b>`);
  if (o.waiting) {
    out.push(`<div class="hint" id="fight-step-instructions">Waiting for Player ${v.player} to finish their ${v.step === 'PILE_IN' ? 'pile-in' : 'consolidation'} moves...</div></div>`);
    return out.join('');
  }
  out.push(`<div class="hint" id="fight-step-instructions">${esc(o.busy ? STEP_MOVE_IN_PROGRESS_INSTRUCTIONS : v.step === 'PILE_IN' ? PILE_IN_STEP_INSTRUCTIONS : CONSOLIDATE_STEP_INSTRUCTIONS)}</div>`);
  const filterOn = v.rows.length >= STEP_FILTER_MIN_UNITS || o.filter.trim() !== '';
  const filter = filterOn ? o.filter : '';
  const shown = v.rows.filter((r) => stepRowMatches(r, filter)).length;
  if (v.rows.length > 0) out.push(`<div id="fight-step-header" class="hint">${esc(o.busy ? 'MOVE IN PROGRESS — FINISH IT ON THE BATTLEFIELD' : stepListHeader(v.step, shown, v.rows.length))}</div>`);
  if (filterOn) out.push(`<input id="fight-step-filter" data-ui="fight-step-filter" type="search" placeholder="Filter units…" value="${esc(filter)}"${o.busy ? ' disabled' : ''}>`);
  out.push('<div id="fight-step-units">');
  for (const r of v.rows) {
    const hidden = !stepRowMatches(r, filter);
    out.push(`<button data-ui="fight-step-unit" data-unit="${esc(r.unitId)}" data-tag="${esc(r.tag)}" data-name="${esc(r.name)}" id="${kind === 'pile-in' ? 'PileIn' : 'Consolidate'}_${esc(r.unitId)}" class="step-unit${r.actionable ? '' : ' inert'}" title="${esc(r.title)}"${hidden ? ' hidden' : ''}${o.busy ? ' disabled' : ''}>${esc(r.name)}  [${esc(r.tag)}]</button>`);
  }
  out.push('</div>');
  out.push(`<div id="fight-step-empty" class="hint"${v.rows.length > 0 && shown === 0 ? '' : ' hidden'}>${v.rows.length > 0 && shown === 0 ? esc(stepFilterEmptyHint(filter, v.rows.length)) : ''}</div>`);
  if (o.endButton) out.push(o.endButton);
  out.push('</div>');
  return out.join('');
}

// ── Phase Damage tally (T-093) ─────────────────────────────────────────────

interface UnitStats {
  wounds_dealt: number;
  kills_inflicted: number;
  owner: number;
}

/**
 * FightController's _phase_wounds_p1 / _p2 and _phase_unit_stats: one per Fight phase (the controller is rebuilt per
 * phase). observe() takes the dispatches' events as they land; each melee attacks_resolved is read as
 * _on_attacks_resolved_visual reads it: the result's "set" diffs of the target unit's models
 * (units.<id>.models.<i>.current_wounds / .alive), damage max(1, old - new) with the old wounds of the state before
 * the dispatch, credited to the attacker's owner.
 *
 * GODOT DEFECT Y6-14: the signal fires once per confirmed attack with the same result, so a target hit by two
 * weapons of one activation has its wounds counted twice (each emission filters the same diffs by target).
 * The old wounds are the board's last observed state (Godot: GameState before the diffs apply): the same unless
 * several dispatches land between two observations.
 */
export class PhaseDamageTally {
  p1 = 0;
  p2 = 0;
  /** _update_phase_wounds_label has run (the label's first text is upper case: "PHASE DAMAGE — P1: 0 | P2: 0") */
  updated = false;
  readonly units = new Map<string, UnitStats>();
  #key = '';
  #events: unknown = null;
  #seen = 0;
  /** "<unit>.<index>" -> current wounds of the last observed state */
  #wounds = new Map<string, number>();

  /** The Fight phase this tally belongs to (battle round + active player), '' outside FIGHT. */
  static phaseKey(state: Dict): string {
    return Number(state.meta?.phase) === 10 ? `${Number(state.meta?.battle_round ?? 0)}:${Number(state.meta?.active_player ?? 0)}` : '';
  }

  reset(): void {
    this.p1 = 0;
    this.p2 = 0;
    this.updated = false;
    this.units.clear();
  }

  observe(state: Dict, events: readonly Dict[] | undefined): void {
    const key = PhaseDamageTally.phaseKey(state);
    if (key !== this.#key) {
      // a new FightController: nothing carried over, the events that brought the phase in are not this phase's attacks
      this.#key = key;
      this.reset();
      this.#markSeen(events);
      this.#snapshot(state);
      return;
    }
    const list = events ?? [];
    const start = list === this.#events ? this.#seen : 0;
    for (let i = start; i < list.length; i++) {
      const e = list[i];
      if (e?.type === 'attacks_resolved' && e.melee === true) this.#resolved(state, String(e.unitId ?? ''), String(e.targetId ?? ''), (e.result?.diffs ?? []) as Dict[]);
    }
    this.#markSeen(events);
    this.#snapshot(state);
  }

  #markSeen(events: readonly Dict[] | undefined): void {
    this.#events = events ?? null;
    this.#seen = events?.length ?? 0;
  }

  #snapshot(state: Dict): void {
    this.#wounds.clear();
    for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
      const models = (u?.models ?? []) as Dict[];
      models.forEach((m, i) => this.#wounds.set(`${uid}.${i}`, Number(m?.current_wounds ?? m?.wounds ?? 1)));
    }
  }

  #resolved(state: Dict, attackerId: string, targetId: string, diffs: readonly Dict[]): void {
    const wounds = new Map<string, number>();
    const kills = new Set<string>();
    for (const d of diffs) {
      if (d?.op !== 'set') continue;
      const parts = String(d.path ?? '').split('.');
      if (parts.length < 5 || parts[0] !== 'units' || parts[2] !== 'models') continue;
      if (parts[1] !== targetId) continue;
      const k = `${parts[1]}.${Number.parseInt(parts[3], 10)}`;
      if (parts[4] === 'alive' && d.value === false) kills.add(k);
      else if (parts[4] === 'current_wounds') wounds.set(k, Number(d.value ?? 0));
    }
    const owner = Number(state.units?.[attackerId]?.owner ?? 0);
    for (const [k, now] of wounds) {
      const old = this.#wounds.get(k);
      if (old === undefined) continue; // unit / model not on the board before (Godot: unit.is_empty() / index out of range)
      const dealt = Math.max(1, old - now);
      if (owner === 1) this.p1 += dealt;
      else if (owner === 2) this.p2 += dealt;
      let s = this.units.get(attackerId);
      if (!s) {
        s = { wounds_dealt: 0, kills_inflicted: 0, owner };
        this.units.set(attackerId, s);
      }
      s.wounds_dealt += dealt;
      if (kills.has(k)) s.kills_inflicted += 1;
      this.updated = true;
    }
  }

  /** The tally label and the scoreboard (#phase-damage / #phase-scoreboard). */
  html(state: Dict): string {
    const label = this.updated ? `Phase Damage — P1: ${this.p1} | P2: ${this.p2}` : 'PHASE DAMAGE — P1: 0 | P2: 0';
    const rows = [...this.units].map(([uid, s]) => {
      const name = String(state.units?.[uid]?.meta?.name ?? uid);
      return `<div class="score-row" data-unit="${esc(uid)}" data-owner="${s.owner}" data-wounds="${s.wounds_dealt}" data-kills="${s.kills_inflicted}" style="color:${s.owner === 1 ? '#5070ff' : '#ff6060'}">${esc(name)}: ${s.wounds_dealt}W, ${s.kills_inflicted}K</div>`;
    });
    return `<div id="phase-damage" data-p1="${this.p1}" data-p2="${this.p2}"><b id="phase-damage-label">${esc(label)}</b><div id="phase-scoreboard" data-count="${this.units.size}">${rows.length ? rows.join('') : '<i>No fighters yet</i>'}</div></div>`;
  }
}

// ── FightPhaseStateBanner (T5-V10, Z2 sweep row 51) ────────────────────────

/** FightPhaseStateBanner.SUBPHASE_COLORS / SUBPHASE_DISPLAY (bg, accent, text, icon). */
export const SUBPHASE_STYLE: { [k: string]: { bg: string; accent: string; text: string; icon: string; display: string } } = {
  FIGHTS_FIRST: { bg: 'rgba(89,31,20,0.95)', accent: 'rgb(242,89,51)', text: 'rgb(242,230,204)', icon: '\u2694', display: 'FIGHTS FIRST' },
  REMAINING_COMBATS: { bg: 'rgba(26,38,77,0.95)', accent: 'rgb(102,153,230)', text: 'rgb(230,235,250)', icon: '\u2620', display: 'REMAINING COMBATS' },
  FIGHTS_LAST: { bg: 'rgba(51,31,71,0.95)', accent: 'rgb(166,102,217)', text: 'rgb(235,224,242)', icon: '\u231B', display: 'FIGHTS LAST' },
  COMPLETE: { bg: 'rgba(26,46,26,0.95)', accent: 'rgb(102,191,102)', text: 'rgb(224,242,224)', icon: '\u2714', display: 'COMPLETE' },
};

export interface FightBannerView {
  subphase: string;
  /** "⚔  FIGHTS FIRST" */
  subphaseText: string;
  /** "Player N Selects" */
  playerText: string;
  player: number;
  /** "N units remaining" */
  unitsText: string;
  remaining: number;
}

/**
 * FightPhaseStateBanner.update_state over the phase's fight_selection data (FightController._on_fight_selection_required
 * calls it; FightPhase keeps the data as _pending_fight_selection_data). The banner appears with the first selection of
 * the phase and keeps its last state (FightController never hides it nor calls show_complete): null before that.
 */
export function fightBannerView(state: Dict): FightBannerView | null {
  if (Number(state.meta?.phase) !== 10) return null;
  const data = (state.phase_state?.fight?._pending_fight_selection_data ?? {}) as Dict;
  if (Object.keys(data).length === 0) return null;
  const subphase = String(data.current_subphase ?? 'FIGHTS_FIRST');
  const player = Number(data.selecting_player ?? 1);
  const fought = new Set(((data.units_that_fought ?? []) as unknown[]).map(String));
  const key = subphase === 'FIGHTS_FIRST' ? 'fights_first_units' : subphase === 'REMAINING_COMBATS' ? 'remaining_units' : subphase === 'FIGHTS_LAST' ? 'fights_last_units' : '';
  let remaining = 0;
  if (key !== '') for (const ids of Object.values((data[key] ?? {}) as Dict)) for (const id of (ids ?? []) as unknown[]) if (!fought.has(String(id))) remaining += 1;
  const st = SUBPHASE_STYLE[subphase] ?? SUBPHASE_STYLE.FIGHTS_FIRST;
  return { subphase, subphaseText: `${st.icon}  ${SUBPHASE_STYLE[subphase]?.display ?? subphase}`, playerText: `Player ${player} Selects`, player, unitsText: `${remaining} unit${remaining === 1 ? '' : 's'} remaining`, remaining };
}

/** FightPhaseStateBanner.show_subphase_transition's label: "PILE IN COMPLETE → FIGHT" (Godot: "PILE_IN"; display names where it has them). */
export function subphaseTransitionText(from: string, to: string): string {
  return `${SUBPHASE_STYLE[from]?.display ?? from.replace(/_/g, ' ')} COMPLETE \u2192 ${SUBPHASE_STYLE[to]?.display ?? to.replace(/_/g, ' ')}`;
}

/** TRANSITION_OVERLAY_DURATION (s) */
export const TRANSITION_OVERLAY_MS = 1800;

/**
 * The banner (#fight-banner) and, for TRANSITION_OVERLAY_MS after a subphase_transition, its overlay
 * (#fight-banner-transition, the remaining time as a CSS animation so a re-render continues it).
 */
export function fightBannerHtml(v: FightBannerView, transition: { text: string; to: string; elapsedMs: number } | null): string {
  const st = SUBPHASE_STYLE[v.subphase] ?? SUBPHASE_STYLE.FIGHTS_FIRST;
  const pc = v.player === 1 ? 'rgb(128,166,255)' : 'rgb(255,128,115)';
  const out = [`<div id="fight-banner" data-subphase="${esc(v.subphase)}" data-player="${v.player}" data-remaining="${v.remaining}" style="position:relative;background:${st.bg};border-top:2px solid #c9a227;border-bottom:2px solid #c9a227;padding:6px 8px;display:flex;gap:12px;align-items:center;justify-content:space-between">`];
  out.push(`<b id="fight-banner-subphase" style="color:${st.text}">${esc(v.subphaseText)}</b><span id="fight-banner-player" style="color:${pc}">${esc(v.playerText)}</span><span id="fight-banner-units" style="color:${st.text}">${esc(v.unitsText)}</span>`);
  if (transition && transition.elapsedMs < TRANSITION_OVERLAY_MS) {
    const to = SUBPHASE_STYLE[transition.to] ?? SUBPHASE_STYLE.REMAINING_COMBATS;
    out.push(`<div id="fight-banner-transition" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:${to.bg};color:#c9a227;font-weight:bold;animation:fb-fade ${TRANSITION_OVERLAY_MS}ms linear -${Math.round(transition.elapsedMs)}ms forwards">${esc(transition.text)}</div>`);
    out.push('<style>@keyframes fb-fade{0%{opacity:0}11%{opacity:1}89%{opacity:1}100%{opacity:0}}</style>');
  }
  out.push('</div>');
  return out.join('');
}

// ── FIGHT SEQUENCE / FIGHT STATUS (Z2 sweep row 54) ────────────────────────

export interface FightSequenceRow {
  unitId: string;
  /** display_name (else name) + " [FOUGHT]" / " [ACTIVE]" / " [CAN PICK]" */
  text: string;
  tag: '' | 'FOUGHT' | 'ACTIVE' | 'CAN PICK';
}

/** FightController._refresh_fighter_list over fightSequenceListData (the engine's get_current_fight_state + peek_selection). */
export function fightSequenceRows(state: Dict, data: { sequence: string[]; active: string; fought: string[]; candidates: string[] }): FightSequenceRow[] {
  return data.sequence.map((uid) => {
    const meta = state.units?.[uid]?.meta ?? {};
    const name = String(meta.display_name ?? meta.name ?? uid);
    const tag: FightSequenceRow['tag'] = data.fought.includes(uid) ? 'FOUGHT' : uid === data.active ? 'ACTIVE' : data.candidates.includes(uid) ? 'CAN PICK' : '';
    return { unitId: uid, text: tag ? `${name} [${tag}]` : name, tag };
  });
}

/**
 * The FIGHT SEQUENCE list (a row's click sends SELECT_FIGHTER: _on_unit_selected; `select` holds the board's button for
 * the rows this seat can pick now, '' for the others) and the FIGHT STATUS section.
 * GODOT DEFECT Y6-15: FIGHT STATUS's "SequenceLabel" is created with "No active fights" and never updated
 * (FightController.gd:446-458): it reads "No active fights" all phase.
 */
export function fightSequenceHtml(rows: FightSequenceRow[], select: (unitId: string) => string): string {
  const out = [`<div id="fight-sequence" data-count="${rows.length}"><b>FIGHT SEQUENCE</b><div id="fight-sequence-rows">`];
  for (const r of rows) {
    const b = select(r.unitId);
    out.push(b || `<div class="seq-row" data-unit="${esc(r.unitId)}" data-tag="${esc(r.tag)}">${esc(r.text)}</div>`);
  }
  out.push('</div></div>');
  out.push('<div id="fight-status"><b>FIGHT STATUS</b><div id="fight-status-text">No active fights</div></div>');
  return out.join('');
}
