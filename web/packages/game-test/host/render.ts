// game-test host view (minimal, test-only): the state as SVG (terrain,
// deployment zones, objectives, model bases) and a HUD (phase bar, CP,
// selected unit, offered actions, last result), so screenshots show what the
// scenario did. No interaction beyond select + click an offer.

import type { Dict } from '../src/api.ts';

const PX_PER_IN = 40;
const MM_TO_PX = PX_PER_IN / 25.4;
const PHASES = ['FORMATIONS', 'DEPLOYMENT', 'REDEPLOYMENT', 'ROLL_OFF', 'SCOUT', 'SCOUT_MOVES', 'COMMAND', 'MOVEMENT', 'SHOOTING', 'CHARGE', 'FIGHT', 'SCORING', 'MORALE', 'FIRST_TURN_ROLLOFF'];
const OWNER_FILL: { [p: string]: string } = { '1': '#2f6fd6', '2': '#d64a2f' };
const TERRAIN_FILL: { [t: string]: string } = { ruins: '#7a7468', woods: '#3f6b3a', forest: '#3f6b3a', crater: '#6b5a3a', obstacle: '#8a7a5a', barricade: '#8a7a5a' };

const esc = (s: unknown): string => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const pts = (poly: Dict[], scale = 1): string => poly.map((p) => `${(Number(p.x) * scale).toFixed(1)},${(Number(p.y) * scale).toFixed(1)}`).join(' ');

export function phaseName(state: Dict): string {
  const p = Number(state.meta?.phase ?? -1);
  return PHASES[p] ?? String(p);
}

function modelShape(m: Dict, unitId: string, owner: number, selected: boolean, shocked: boolean): string {
  const pos = m.position;
  if (!pos || m.alive === false) return '';
  const x = Number(pos.x);
  const y = Number(pos.y);
  const fill = OWNER_FILL[String(owner)] ?? '#888';
  const stroke = selected ? '#ffd400' : shocked ? '#b000ff' : '#111';
  const sw = selected ? 6 : 2;
  const common = `class="model" data-unit="${esc(unitId)}" data-model="${esc(m.id)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"`;
  const bd = m.base_dimensions;
  if (m.base_type === 'rectangular' && bd) {
    const w = Number(bd.length) * MM_TO_PX;
    const h = Number(bd.width) * MM_TO_PX;
    const deg = (Number(m.rotation ?? 0) * 180) / Math.PI;
    return `<rect ${common} x="${(x - w / 2).toFixed(1)}" y="${(y - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" transform="rotate(${deg.toFixed(2)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`;
  }
  if (m.base_type === 'oval' && bd) {
    const rx = (Number(bd.length) * MM_TO_PX) / 2;
    const ry = (Number(bd.width) * MM_TO_PX) / 2;
    const deg = (Number(m.rotation ?? 0) * 180) / Math.PI;
    return `<ellipse ${common} cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" transform="rotate(${deg.toFixed(2)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`;
  }
  const r = (Number(m.base_mm ?? 32) * MM_TO_PX) / 2;
  return `<circle ${common} cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}"/>`;
}

/** The board as an SVG element string (viewBox in Godot px, 40 px per inch). */
export function renderBoard(state: Dict, selected: string | null): string {
  const board = state.board ?? {};
  const w = Number(board.size?.width ?? 44) * PX_PER_IN;
  const h = Number(board.size?.height ?? 60) * PX_PER_IN;
  const out: string[] = [];
  out.push(`<svg id="board" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" data-phase="${esc(phaseName(state))}">`);
  out.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="#c9c2a8"/>`);
  for (const dz of (board.deployment_zones ?? []) as Dict[]) {
    out.push(`<polygon class="dz" data-player="${esc(dz.player)}" points="${pts(dz.poly ?? [], PX_PER_IN)}" fill="${OWNER_FILL[String(dz.player)] ?? '#888'}" fill-opacity="0.12" stroke="${OWNER_FILL[String(dz.player)] ?? '#888'}" stroke-opacity="0.5" stroke-dasharray="12 8" stroke-width="3"/>`);
  }
  for (const t of (board.terrain_features ?? []) as Dict[]) {
    if (!Array.isArray(t.polygon) || t.polygon.length === 0) continue;
    out.push(`<polygon class="terrain" data-id="${esc(t.id)}" points="${pts(t.polygon)}" fill="${TERRAIN_FILL[String(t.type)] ?? '#777'}" fill-opacity="0.55" stroke="#333" stroke-width="2"/>`);
    for (const wall of (t.walls ?? []) as Dict[]) {
      if (!wall.start || !wall.end) continue;
      out.push(`<line class="wall" x1="${wall.start.x}" y1="${wall.start.y}" x2="${wall.end.x}" y2="${wall.end.y}" stroke="#222" stroke-width="6"/>`);
    }
  }
  for (const o of (board.objectives ?? []) as Dict[]) {
    const p = o.position;
    if (!p) continue;
    const r = Number(o.radius_mm ?? 40) * MM_TO_PX / 2 + 3 * PX_PER_IN;
    const ctl = Number(state.mission_manager?.objective_control_state?.[o.id] ?? 0);
    out.push(`<circle class="objective" data-id="${esc(o.id)}" cx="${p.x}" cy="${p.y}" r="${r.toFixed(1)}" fill="none" stroke="${ctl ? OWNER_FILL[String(ctl)] : '#444'}" stroke-width="5" stroke-dasharray="6 6"/>`);
    out.push(`<circle cx="${p.x}" cy="${p.y}" r="${(Number(o.radius_mm ?? 40) * MM_TO_PX / 2).toFixed(1)}" fill="#f2d16b" stroke="#444" stroke-width="2"/>`);
  }
  for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) {
    const shocked = Boolean(u.flags?.battle_shocked);
    for (const m of (u.models ?? []) as Dict[]) out.push(modelShape(m, id, Number(u.owner), id === selected, shocked));
  }
  for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) {
    const first = ((u.models ?? []) as Dict[]).find((m) => m.alive !== false && m.position);
    if (!first) continue;
    out.push(`<text class="unit-label" data-unit="${esc(id)}" x="${Number(first.position.x).toFixed(1)}" y="${(Number(first.position.y) - 34).toFixed(1)}" font-size="26" text-anchor="middle" fill="#111" stroke="#fff" stroke-width="5" paint-order="stroke">${esc(u.meta?.name ?? id)}</text>`);
  }
  out.push('</svg>');
  return out.join('');
}

export function renderHud(state: Dict, selected: string | null, offers: Dict[], last: Dict | null, errorCount: number): string {
  const m = state.meta ?? {};
  const cp = (p: string): string => esc(state.players?.[p]?.cp ?? 0);
  const vp = (p: string): string => esc(state.players?.[p]?.vp ?? 0);
  const out: string[] = [];
  out.push(`<div id="phase-bar" data-phase="${esc(phaseName(state))}" data-active="${esc(m.active_player)}">`);
  out.push(`<span class="phase">${esc(phaseName(state))}</span> <span class="round">Round ${esc(m.battle_round ?? 1)}</span> <span class="active">Player ${esc(m.active_player)}</span>`);
  out.push(`<span class="cp">P1 ${cp('1')} CP · ${vp('1')} VP &nbsp; P2 ${cp('2')} CP · ${vp('2')} VP</span>`);
  if (errorCount > 0) out.push(`<span id="error-badge" class="err">${errorCount} error(s)</span>`);
  out.push('</div>');
  const u = selected ? state.units?.[selected] : null;
  out.push(`<section id="unit-card" data-unit="${esc(selected ?? '')}">`);
  if (u) {
    const models = (u.models ?? []) as Dict[];
    const alive = models.filter((x) => x.alive !== false).length;
    const flags = Object.entries(u.flags ?? {}).filter(([, v]) => v === true).map(([k]) => k);
    out.push(`<h3>${esc(u.meta?.name ?? selected)}</h3><div>Player ${esc(u.owner)} · ${alive}/${models.length} models · status ${esc(u.status)}</div>`);
    if (flags.length) out.push(`<div class="flags">${flags.map((f) => `<span class="flag">${esc(f)}</span>`).join(' ')}</div>`);
  } else {
    out.push('<div class="muted">Tap a unit to select it</div>');
  }
  out.push('</section>');
  out.push('<section id="actions"><h3>Actions</h3><ol>');
  offers.forEach((a, i) => out.push(`<li><button class="offer" data-index="${i}" data-type="${esc(a.type)}">${esc(a.description ?? a.type)}</button></li>`));
  if (offers.length === 0) out.push('<li class="muted">No offered actions</li>');
  out.push('</ol></section>');
  out.push(`<section id="last-result" data-success="${last ? String(last.success) : ''}">`);
  if (last) out.push(last.success ? `<div class="ok">✔ action applied (${esc(last.changes)} changes)</div>` : `<div class="bad">✘ ${esc(last.error ?? last.failure ?? 'refused')}</div>`);
  out.push('</section>');
  return out.join('');
}
