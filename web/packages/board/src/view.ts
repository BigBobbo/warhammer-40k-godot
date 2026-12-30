// The board as drawable primitives, read from an engine State (canonical px,
// 40 px per inch, int enums — plan §10 decision 4). Pure: no DOM.
//
// Geometry comes from the engine itself, so a base is drawn exactly where the
// rules measure it:
//   * base shape: geometry/bases.ts makeShape (Measurement.create_base_shape):
//     circular (radius from base_mm), oval (a = length / 2 along LOCAL x,
//     b = width / 2), rectangular (length along local x);
//   * orientation: model.rotation in radians, clockwise on screen (y down),
//     applied after the local shape (BaseShape.to_world) — an SVG
//     `rotate(deg)` has the same sense. No calc-token correction here: the
//     calc ↔ engine "+90° when length < width" rule (@w40k/whatif calc-table)
//     applies when calc tokens BECOME engine models, never when drawing them.
//   * terrain polygons: board.terrain_features[].polygon (px);
//   * deployment zones: board.deployment_zones[].poly (inches);
//   * objectives: board.objectives[].position (px), marker radius_mm (a
//     diameter), control range = the mission core's CONTROL_RADIUS_PX
//     (3" + the 40 mm marker's radius) around the centre.

import { makeShape, mmToPx } from '@w40k/engine/geometry';
import { CONTROL_RADIUS_PX } from '@w40k/engine/missions';
import { getObjectiveBadges11e, getTerrainBadges11e, publishedMissions } from '@w40k/engine/missions/primary';
import { modelTypeRingColor, namePlate } from './token-markers.ts';
import type { NamePlate } from './token-markers.ts';
import { UnitStatus } from '@w40k/engine/state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

export { PX_PER_INCH } from './markup.ts';
import { PX_PER_INCH } from './markup.ts';
import { letterLabel, unitColorMap } from './unit-visuals.ts';

/** TokenDrawUtils.draw_status_tick's flag order (TokenDrawUtils.gd:172-183). */
function statusTickOf(f: Dict): UnitView['statusTick'] {
  if (f.has_fought === true) return 'fought';
  if (f.has_charged === true || f.charged_this_turn === true) return 'charged';
  if (typeof f.performed_action === 'string' && f.performed_action !== '') return 'action';
  if (f.has_shot === true) return 'shot';
  if (f.moved === true || f.advanced === true || f.fell_back === true) return 'moved';
  return '';
}

/**
 * The running phase's has_unit_acted_this_phase (T09): MovementPhase.gd:4023 (the active player's, flags.moved),
 * ShootingPhase.gd:6097 (the active player's, flags.has_shot), ChargePhase.gd:491 (units_that_charged /
 * completed_charges / flags.charged_this_turn), FightPhase.gd:3884 (units_that_fought / flags.has_fought); else false.
 */
function actedThisPhase(state: Dict, id: string, u: Dict): boolean {
  const m = isDict(state.meta) ? state.meta : {};
  const f = isDict(u.flags) ? u.flags : {};
  const mine = num(u.owner, 0) === num(m.active_player, 0);
  const ps = isDict(state.phase_state) ? state.phase_state : {};
  const has = (k: string, key: string): boolean => isDict(ps[k]) && Array.isArray(ps[k][key]) && (ps[k][key] as unknown[]).includes(id);
  switch (num(m.phase, -1)) {
    case 7: return mine && f.moved === true;
    case 8: return mine && f.has_shot === true;
    case 9: return has('charge', 'units_that_charged') || has('charge', 'completed_charges') || f.charged_this_turn === true;
    case 10: return has('fight', 'units_that_fought') || f.has_fought === true;
    default: return false;
  }
}

/** FactionPalettes._match_faction + get_player_border_color (FactionPalettes.gd:139-157, 205-228), 0..1 RGB. */
export function borderColor(state: Dict, player: number): [number, number, number] {
  const name = String((isDict(state.factions) && isDict(state.factions[String(player)]) ? state.factions[String(player)].name : '') ?? '').toLowerCase();
  if (name.includes('custode')) return [0.85, 0.7, 0.2];
  if (name.includes('space marine') || name.includes('astartes')) return [0.15, 0.25, 0.55];
  if (name.includes('ork')) return [0.2, 0.5, 0.15];
  if (name.includes('aeldari') || name.includes('eldar') || name.includes('craftworld')) return [0.85, 0.85, 0.85];
  if (name.includes('tyranid') || name.includes('nid')) return [0.5, 0.15, 0.4];
  if (name.includes('chaos') || name.includes('heretic') || name.includes('daemon')) return [0.55, 0.1, 0.1];
  if (name.includes('necron')) return [0.15, 0.5, 0.15];
  if (name.includes('tau') || name.includes("t'au")) return [0.8, 0.65, 0.4];
  return player === 1 ? [0.83, 0.59, 0.38] : [0.85, 0.8, 0.65];
}

/** The selection ring colour: the border colour .lightened(0.3) (Godot Color.lightened: c + (1 - c) * 0.3). */
export function selectionColor(state: Dict, player: number): string {
  const [r, g, b] = borderColor(state, player).map((c) => Math.round((c + (1 - c) * 0.3) * 255));
  return `rgb(${r},${g},${b})`;
}

export type BaseView =
  | { type: 'circular'; r: number }
  | { type: 'oval'; rx: number; ry: number }
  | { type: 'rectangular'; length: number; width: number };

export interface ModelView {
  unitId: string;
  modelId: string;
  owner: number;
  x: number;
  y: number;
  /** Degrees, clockwise on screen. */
  rotationDeg: number;
  base: BaseView;
  alive: boolean;
  /** current_wounds < wounds */
  wounded: boolean;
  /** the profile's wounds and those left (TokenVisual._draw_wound_pips / _draw_health_bar: model.wounds / current_wounds) */
  wounds: number;
  currentWounds: number;
  /** parity #9: the model-type ring colour of a mixed-profile unit's model ('' = none; TokenVisual._get_model_type_ring_color) */
  typeRing: string;
  /** parity #9: RulesEngine.get_special_weapon_model_ids holds it (ViewOptions.specialWeaponModels) */
  specialWeapon: boolean;
  /** MOVEMENT: drawn at its staged destination (STAGE_MODEL_MOVE, not yet ended with "End This Unit's Move") */
  staged?: boolean;
}

/**
 * MovementController shows a staged model where it was dropped: the unfinished active moves' staged_moves
 * (MovementPhase.active_moves[actor].staged_moves {model_id, model_source_unit_id, dest, rotation}), keyed
 * `${sourceUnitId}:${modelId}`. The engine writes the positions on CONFIRM_UNIT_MOVE.
 */
export function stagedPositions(state: Dict): Map<string, { x: number; y: number; rotation: number | null }> {
  const out = new Map<string, { x: number; y: number; rotation: number | null }>();
  const moves = isDict(state.phase_state) && isDict(state.phase_state.movement) && isDict(state.phase_state.movement.active_moves) ? state.phase_state.movement.active_moves : {};
  for (const [actor, md] of Object.entries(moves as Dict)) {
    if (!isDict(md) || md.completed === true || !Array.isArray(md.staged_moves)) continue;
    for (const sm of md.staged_moves) {
      if (!isDict(sm)) continue;
      const d = pt(sm.dest);
      if (!d) continue;
      out.set(`${String(sm.model_source_unit_id ?? actor)}:${String(sm.model_id ?? '')}`, { x: d.x, y: d.y, rotation: sm.rotation === undefined || sm.rotation === null ? null : num(sm.rotation) });
    }
  }
  return out;
}

export interface UnitView {
  id: string;
  name: string;
  owner: number;
  keywords: string[];
  /** Centre of the drawn (alive, placed) models. */
  cx: number;
  cy: number;
  battleShocked: boolean;
  /**
   * TokenVisual._draw_selection_ring's colour (TokenVisual.gd:1566-1568): the owner's
   * FactionPalettes.get_player_border_color (FactionPalettes.gd:205-228) lightened 0.3, as rgb().
   */
  selectColor: string;
  /**
   * TokenDrawUtils.draw_status_tick's state (TokenDrawUtils.gd:163-191), first match: fought, charged, action, shot,
   * moved; '' = nothing done this turn
   */
  statusTick: '' | 'fought' | 'charged' | 'action' | 'shot' | 'moved';
  /** flags.has_fought: TokenVisual._draw_fought_overlay (TokenVisual.gd:1402-1415) */
  fought: boolean;
  /** flags.is_engaged without has_fought: the crossed-swords badge's fight_priority (0 first, 1 normal, 2 last); null = none */
  engagedPriority: number | null;
  /** T09 exhaustion: BasePhase.has_unit_acted_this_phase of the running phase (TokenVisual.gd:137-154) */
  exhausted: boolean;
  /** Codex: Adeptus Custodes MARTIAL KA'TAH: flags.cus11e_readied (TokenVisual._draw_katah_readied_indicator) */
  katahReadied: boolean;
  /** parity #9: TokenVisual._draw_unit_name_label (null: no name or no model with wounds left) */
  plate: NamePlate | null;
  /** Row 68: the squad's token colour (GameState.unit_visuals[id].color, auto-assigned from the faction palette), rrggbb */
  color: string;
  /** Row 68: TokenVisual._get_letter_label, the letter under each base but the name plate's (custom label or auto) */
  letter: string;
  models: ModelView[];
}

export interface TerrainView {
  id: string;
  type: string;
  category: string;
  heightCategory: string;
  points: Array<{ x: number; y: number }>;
  /** TerrainManager's position (the piece's centre) and size (its bounding box), px — the scatter props' footprint (#34) */
  position: { x: number; y: number };
  size: { x: number; y: number };
  /** parity #33: the piece's walls (TerrainManager terrain.walls: start / end in px, type solid / window / door) */
  walls: Array<{ a: { x: number; y: number }; b: { x: number; y: number }; type: string }>;
  /** the layout's piece class ('area' | 'feature', terrain piece_class), when the state carries it (renderBoardSvg themes) */
  pieceClass?: string;
}

export interface ZoneView {
  player: number;
  points: Array<{ x: number; y: number }>;
}

export interface ObjectiveView {
  id: string;
  x: number;
  y: number;
  markerR: number;
  controlR: number;
  zone: string;
  /** MissionManager.objective_control_state (0 = nobody), when the state carries it. */
  controller: number;
  /** MissionManager.is_objective_contested: uncontrolled with equal nonzero OC (objective_contested_state) */
  contested: boolean;
  /** GameState.get_faction_name(controller) ('' when nobody controls it) */
  controllerName: string;
  /** the player whose active A Tempting Target card points here (SecondaryMissionManager._mark_tempting_target_visual), 0 = none */
  temptingTarget: number;
  /** the player whose HERE BE LOOT objective this is (board.loot_objective), 0 = none */
  lootObjective: number;
  /** MissionManager.refresh_card_action_visuals_11e's badge lines (TRIANGULATED (P1), …) */
  cardBadges: string[];
  /** the terrain pieces hosting it (objective source_pieces), when the state carries them (renderBoardSvg themes) */
  hosts?: string[];
}

export interface BoardView {
  widthPx: number;
  heightPx: number;
  zones: ZoneView[];
  terrain: TerrainView[];
  objectives: ObjectiveView[];
  units: UnitView[];
  /** Units with no drawable model (reserves, embarked, destroyed, not deployed). */
  /** What the mission cards put on a terrain area (MARKER C, TRAPPED (P1)), at its middle; new games only. */
  areaBadges?: Array<{ id: string; x: number; y: number; text: string }>;
  offBoard: Array<{ id: string; name: string; owner: number; why: string }>;
  /** gameOver: GameState.is_game_complete (meta.game_ended or past the 5th round) */
  meta: { round: number; activePlayer: number; phase: number; gameOver?: boolean };
}

export interface ViewOptions {
  /** Draw destroyed models (greyed) where they died. Default false. */
  includeDead?: boolean;
  /**
   * `unit/model` keys of the models carrying a special weapon (token-markers specialWeaponModels: needs the engine's
   * loadout tables, so the host resolves them; none by default).
   */
  specialWeaponModels?: ReadonlySet<string>;
}

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
/** Vector2 / {x, y} / GodotVector2 -> {x, y} or null. */
function pt(p: unknown): { x: number; y: number } | null {
  if (!isDict(p) && !(p !== null && typeof p === 'object')) return null;
  const o = p as Dict;
  if (o.x === undefined || o.y === undefined) return null;
  return { x: num(o.x), y: num(o.y) };
}
/** A polygon as Godot holds it: [{x, y}], PackedVector2Array-like {data: [...]}, or [[x, y]]. */
function polygon(v: unknown): Array<{ x: number; y: number }> {
  const arr = Array.isArray(v) ? v : isDict(v) && Array.isArray(v.data) ? v.data : [];
  const out: Array<{ x: number; y: number }> = [];
  for (const p of arr) {
    if (Array.isArray(p) && p.length >= 2) out.push({ x: num(p[0]), y: num(p[1]) });
    else {
      const q = pt(p);
      if (q) out.push(q);
    }
  }
  return out;
}

/** A model's base as drawn (engine makeShape). */
export function baseView(model: Dict): BaseView {
  const s = makeShape({
    base_type: model.base_type,
    base_mm: model.base_mm === undefined ? undefined : num(model.base_mm),
    base_dimensions: isDict(model.base_dimensions) ? { length: model.base_dimensions.length === undefined ? undefined : num(model.base_dimensions.length), width: model.base_dimensions.width === undefined ? undefined : num(model.base_dimensions.width) } : undefined,
  } as never);
  if (s.type === 'oval') return { type: 'oval', rx: s.a, ry: s.b };
  if (s.type === 'rectangular') return { type: 'rectangular', length: s.length, width: s.width };
  return { type: 'circular', r: s.radius };
}


/** The drawable board of `state`. */
export function boardView(state: Dict, opts: ViewOptions = {}): BoardView {
  const board = isDict(state.board) ? state.board : {};
  const size = isDict(board.size) ? board.size : {};
  const widthPx = num(size.width, 44) * PX_PER_INCH;
  const heightPx = num(size.height, 60) * PX_PER_INCH;

  const zones: ZoneView[] = [];
  for (const z of Array.isArray(board.deployment_zones) ? board.deployment_zones : []) {
    if (!isDict(z)) continue;
    zones.push({ player: num(z.player), points: polygon(z.poly ?? z.polygon).map((p) => ({ x: p.x * PX_PER_INCH, y: p.y * PX_PER_INCH })) });
  }

  const terrain: TerrainView[] = [];
  for (const t of Array.isArray(board.terrain_features) ? board.terrain_features : []) {
    if (!isDict(t)) continue;
    const points = polygon(t.polygon);
    if (points.length < 3) continue;
    const pt = (v: unknown): { x: number; y: number } => (Array.isArray(v) ? { x: num(v[0]), y: num(v[1]) } : isDict(v) ? { x: num(v.x), y: num(v.y) } : { x: 0, y: 0 });
    const walls = (Array.isArray(t.walls) ? t.walls : []).filter(isDict).map((w) => ({ a: pt(w.start), b: pt(w.end), type: String(w.type ?? 'solid') }));
    const tv: TerrainView = { id: String(t.id ?? ''), type: String(t.type ?? ''), category: String(t.category ?? ''), heightCategory: String(t.height_category ?? ''), points, walls, position: pt(t.position), size: pt(t.size) };
    if (t.piece_class !== undefined && t.piece_class !== null) tv.pieceClass = String(t.piece_class);
    terrain.push(tv);
  }

  const mm = isDict(state.mission_manager) ? state.mission_manager : {};
  const control = isDict(mm.objective_control_state) ? mm.objective_control_state : {};
  const contested = isDict(mm.objective_contested_state) ? mm.objective_contested_state : {};
  const factionName = (p: number): string => (isDict(state.factions) && isDict(state.factions[String(p)]) ? String(state.factions[String(p)].name ?? `Player ${p}`) : `Player ${p}`);
  // FactionAbilityManager._update_loot_objective_visual: one LOOT label on the board (the last set wins; P2 after P1)
  const loot = isDict(board.loot_objective) ? board.loot_objective : {};
  const lootOf = (id: string): number => (String(loot['2'] ?? '') === id && id !== '' ? 2 : String(loot['1'] ?? '') === id && id !== '' ? 1 : 0);
  // SecondaryMissionManager: an active A Tempting Target card's objective (either player's card re-points the one marker)
  const tempting: { [id: string]: number } = {};
  const ps = isDict(state.secondary_missions) && isDict(state.secondary_missions.player_state) ? state.secondary_missions.player_state : {};
  for (const pk of ['1', '2']) {
    for (const mi of isDict(ps[pk]) && Array.isArray(ps[pk].active) ? ps[pk].active : []) {
      if (!isDict(mi) || mi.id !== 'a_tempting_target') continue;
      const t = isDict(mi.mission_data) ? String(mi.mission_data.tempting_target_id ?? '') : '';
      if (t !== '') tempting[t] = num(pk);
    }
  }
  const objectives: ObjectiveView[] = [];
  for (const o of Array.isArray(board.objectives) ? board.objectives : []) {
    if (!isDict(o)) continue;
    const p = pt(o.position);
    if (!p) continue;
    const id = String(o.id ?? '');
    const controller = num(control[id], 0);
    objectives.push({
      id, x: p.x, y: p.y, markerR: mmToPx(num(o.radius_mm, 40)) / 2, controlR: CONTROL_RADIUS_PX, zone: String(o.zone ?? ''), controller,
      contested: controller === 0 && contested[id] === true,
      controllerName: controller > 0 ? factionName(controller) : '',
      temptingTarget: tempting[id] ?? 0,
      lootObjective: lootOf(id),
      cardBadges: getObjectiveBadges11e(state as never, id),
      ...(Array.isArray(o.source_pieces) ? { hosts: o.source_pieces.map(String) } : {}),
    });
  }

  const areaBadges: NonNullable<BoardView['areaBadges']> = [];
  for (const t of publishedMissions(state) ? terrain : []) {
    const text = getTerrainBadges11e(state as never, t.id).join(' \u00b7 ');
    if (text === '') continue;
    // an objective's own labels are in the middle of its area: the badge goes under them
    const host = objectives.find((o) => o.hosts?.includes(t.id));
    const mid = { x: t.points.reduce((s, p) => s + p.x, 0) / t.points.length, y: t.points.reduce((s, p) => s + p.y, 0) / t.points.length };
    areaBadges.push({ id: t.id, x: host?.x ?? mid.x, y: host !== undefined ? host.y + host.controlR + 60 : mid.y, text });
  }

  const units: UnitView[] = [];
  const unitColors = unitColorMap(state);
  const offBoard: BoardView['offBoard'] = [];
  const all = isDict(state.units) ? state.units : {};
  const staged = stagedPositions(state);
  for (const id of Object.keys(all)) {
    const u = all[id];
    if (!isDict(u)) continue;
    const meta = isDict(u.meta) ? u.meta : {};
    const name = String(meta.display_name ?? meta.name ?? id);
    const owner = num(u.owner);
    const status = num(u.status, UnitStatus.DEPLOYED);
    const embarked = u.embarked_in !== null && u.embarked_in !== undefined && String(u.embarked_in) !== '';
    if (embarked || status === UnitStatus.IN_RESERVES || status === UnitStatus.UNDEPLOYED) {
      // a unit destroyed while in reserves (every model dead, the status still IN_RESERVES, as Godot leaves it)
      const wiped = Array.isArray(u.models) && u.models.length > 0 && u.models.every((m: unknown) => isDict(m) && m.alive === false);
      offBoard.push({ id, name, owner, why: embarked ? `embarked in ${String(u.embarked_in)}` : status === UnitStatus.IN_RESERVES ? (wiped ? 'destroyed in reserves' : 'in reserves') : 'not deployed' });
      continue;
    }
    const models: ModelView[] = [];
    for (const m of Array.isArray(u.models) ? u.models : []) {
      if (!isDict(m)) continue;
      const alive = m.alive !== false;
      if (!alive && !opts.includeDead) continue;
      const st = staged.get(`${id}:${String(m.id ?? '')}`);
      const p = st ?? pt(m.position);
      if (!p) continue;
      models.push({
        unitId: id,
        modelId: String(m.id ?? ''),
        owner,
        x: p.x,
        y: p.y,
        rotationDeg: ((st && st.rotation !== null ? st.rotation : num(m.rotation)) * 180) / Math.PI,
        ...(st ? { staged: true } : {}),
        base: baseView(m),
        alive,
        wounded: alive && num(m.current_wounds, num(m.wounds, 1)) < num(m.wounds, 1),
        wounds: num(m.wounds, 1),
        currentWounds: num(m.current_wounds, num(m.wounds, 1)),
        typeRing: modelTypeRingColor(u, m),
        specialWeapon: opts.specialWeaponModels?.has(`${id}/${String(m.id ?? '')}`) === true,
      });
    }
    const live = models.filter((m) => m.alive);
    if (live.length === 0) {
      offBoard.push({ id, name, owner, why: models.length > 0 || (Array.isArray(u.models) && u.models.some((m: unknown) => isDict(m) && m.alive === false)) ? 'destroyed' : 'no placed model' });
      if (models.length === 0) continue;
    }
    const src = live.length > 0 ? live : models;
    const cx = src.reduce((s, m) => s + m.x, 0) / src.length;
    const cy = src.reduce((s, m) => s + m.y, 0) / src.length;
    const kws = Array.isArray(meta.keywords) ? meta.keywords.map(String) : [];
    units.push({ id, name, owner, keywords: kws, cx, cy, battleShocked: isDict(u.flags) && u.flags.battle_shocked === true, statusTick: statusTickOf(isDict(u.flags) ? u.flags : {}), fought: isDict(u.flags) && u.flags.has_fought === true, engagedPriority: isDict(u.flags) && u.flags.is_engaged === true && u.flags.has_fought !== true ? num(u.flags.fight_priority, 1) : null, exhausted: actedThisPhase(state, id, u), selectColor: selectionColor(state, owner), katahReadied: isDict(u.flags) && u.flags.cus11e_readied === true, plate: namePlate(state, u), color: unitColors[id] ?? '', letter: letterLabel(state, id), models });
  }

  const m = isDict(state.meta) ? state.meta : {};
  return { widthPx, heightPx, zones, terrain, objectives, units, ...(areaBadges.length > 0 ? { areaBadges } : {}), offBoard, meta: { round: num(m.battle_round, 0), activePlayer: num(m.active_player, 0), phase: num(m.phase, -1), gameOver: m.game_ended === true || num(m.battle_round, 0) > 5 } };
}
