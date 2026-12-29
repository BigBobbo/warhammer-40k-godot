// TerrainManager's data half (40k/autoloads/TerrainManager.gd:66-414): the 11e
// layout registry (terrain_layouts/index_11e.json) and load_terrain_layout,
// which turns a layout file into `terrain_features` (Godot px, float32 Vector2)
// and `layout_objectives`. The query half (LoS, cover, ...) is src/geometry/.
//
// Not ported (unreachable with the shipped layouts, all 2,010 pieces are
// explicit polygons with empty `walls`): the legacy rectangle path WITH a
// rotation, and wall conversion WITH a rotation (both use Vector2.rotated, i.e.
// float32 sinf/cosf). They throw instead of guessing. The unrotated rectangle
// and wall paths are ported but have no oracle (no shipped file uses them).
import { godotSortCustom } from '../../compat/sort.ts';
import { GodotVector2, GodotPackedVector2Array } from '../../state/schema.ts';

const f = Math.fround;
/** Measurement.PX_PER_INCH */
export const PX_PER_INCH = 40.0;
/** TerrainManager.DEFAULT_LAYOUT */
export const DEFAULT_LAYOUT = 'take_and_hold_mirror_1';
/** TerrainManager.LEGACY_FALLBACK_LAYOUT */
export const LEGACY_FALLBACK_LAYOUT = 'legacy_fallback_mirror_1';
/** TerrainManager.DEFAULT_WALL_BLOCKS_MOVEMENT */
export const DEFAULT_WALL_BLOCKS_MOVEMENT = (): { [k: string]: boolean } => ({ INFANTRY: false, VEHICLE: true, MONSTER: true });
/**
 * Where the terrain geometry comes from (decision 8, .llm/web-migration-plan.md
 * §10): Godot's 40k/terrain_layouts until Godot moves onto the corrected data.
 * Meant for state `board.layout_source`.
 */
export const LAYOUT_SOURCE = 'godot-terrain_layouts';
/** `board.layout_source` of a game on one of the official boards (official-boards.ts). */
export const OFFICIAL_LAYOUT_SOURCE = 'event-companion-v1.4';

type Obj = { [k: string]: any };

/** index_11e.json and every layout file, as Godot's JSON.parse returns them. */
export interface TerrainLayoutFiles {
  index: Obj | null;
  layouts: { [id: string]: Obj };
}

export interface LayoutMetadata {
  id: string;
  name: unknown;
  description: string;
  recommended_deployments: unknown;
  mission_matchup_id: unknown;
  variant: number;
  piece_count: number;
  source: string;
}

export interface LoadedLayout {
  /** current_layout after the load (the fallback id when it was used) */
  current_layout: string;
  terrain_features: Obj[];
  layout_objectives: unknown[];
  /** The board's own territories (inches), when its file has them (the official boards). */
  territories?: Array<{ player: number; poly: number[][] }>;
  /** Where the geometry came from, when it is not Godot's file. */
  layout_source?: string;
}

/** GDScript int(float): truncation toward zero. */
const gdInt = (v: unknown): number => (typeof v === 'number' ? Math.trunc(v) : typeof v === 'boolean' ? (v ? 1 : 0) : 0);
const get = (o: Obj, k: string, d: unknown): any => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : d);
const str = (v: unknown): string => (typeof v === 'string' ? v : String(v));

function heightName(h: unknown): string {
  return h === 'low' || h === 'medium' || h === 'tall' ? h : 'tall';
}

export class TerrainLayouts {
  readonly files: TerrainLayoutFiles;
  /** _layout_metadata (insertion order = index order) */
  readonly metadata: { [id: string]: LayoutMetadata } = {};
  /** _layout_ids_11e */
  readonly layoutIds11e: string[] = [];
  /** The official boards, by id (not Godot's: official-boards.ts). Offered to new web games by getBoardsForMatchup. */
  readonly official: TerrainLayoutFiles['layouts'];

  /** _preload_layout_metadata / _preload_11e_layout_index */
  constructor(files: TerrainLayoutFiles, official: TerrainLayoutFiles['layouts'] = {}) {
    this.files = files;
    this.official = official;
    for (const b of Object.values(official)) {
      this.metadata[b.id] = {
        id: b.id, name: b.name, description: b.description, recommended_deployments: b.recommended_deployments,
        mission_matchup_id: b.mission_matchup_id, variant: b.variant, piece_count: b.pieces.length, source: b.source,
      };
    }
    if (files.index === null) return;
    for (const entry of get(files.index, 'layouts', []) as Obj[]) {
      const id = str(get(entry, 'id', ''));
      if (id === '') continue;
      this.layoutIds11e.push(id);
      this.metadata[id] = {
        id,
        name: get(entry, 'name', id),
        description: '',
        recommended_deployments: get(entry, 'recommended_deployments', []),
        mission_matchup_id: get(entry, 'mission_matchup_id', ''),
        variant: gdInt(get(entry, 'variant', 0)),
        piece_count: gdInt(get(entry, 'piece_count', 0)),
        source: 'gw-11e',
      };
    }
  }

  getLayoutMetadata(id: string): LayoutMetadata | Obj {
    return Object.hasOwn(this.metadata, id) ? this.metadata[id] : {};
  }

  getAllLayoutIds(): string[] {
    return [...this.layoutIds11e];
  }

  /**
   * get_layouts_for_matchup (TerrainManager.gd:150): sort_custom on variant,
   * ported with Godot's unstable introsort (compat/sort.ts).
   */
  getLayoutsForMatchup(a: string, b: string): LayoutMetadata[] {
    const ha = a.replaceAll('_', '-');
    const hb = b.replaceAll('_', '-');
    for (const cand of [`${ha}-vs-${hb}`, `${hb}-vs-${ha}`]) {
      const found = this.layoutIds11e
        .map((id) => this.getLayoutMetadata(id) as LayoutMetadata)
        .filter((m) => str(get(m, 'mission_matchup_id', '')) === cand);
      if (found.length) return godotSortCustom(found, (x, y) => gdInt(get(x, 'variant', 0)) < gdInt(get(y, 'variant', 0)));
    }
    return [];
  }

  /** The boards a new game offers for a matchup: the official ones where the build has them, else Godot's layouts. */
  getBoardsForMatchup(a: string, b: string): LayoutMetadata[] {
    const ha = a.replaceAll('_', '-');
    const hb = b.replaceAll('_', '-');
    const found = Object.keys(this.official)
      .map((id) => this.metadata[id])
      .filter((m) => m.mission_matchup_id === `${ha}-vs-${hb}` || m.mission_matchup_id === `${hb}-vs-${ha}`)
      .sort((x, y) => x.variant - y.variant);
    return found.length > 0 ? found : this.getLayoutsForMatchup(a, b);
  }

  getRecommendedDeployments(id: string): unknown {
    return get(this.getLayoutMetadata(id), 'recommended_deployments', []);
  }

  /**
   * load_terrain_layout: the features and objectives TerrainManager holds after
   * loading `name` (falls back to LEGACY_FALLBACK_LAYOUT for an unknown id other
   * than DEFAULT_LAYOUT). The GameState mirror (board.terrain = a deep copy of
   * the features) is the caller's job.
   */
  load(name: string): LoadedLayout {
    const out: LoadedLayout = { current_layout: name, terrain_features: [], layout_objectives: [] };
    if (this.loadFromJson(name, out)) return out;
    if (name !== DEFAULT_LAYOUT) {
      const fb: LoadedLayout = { current_layout: name, terrain_features: [], layout_objectives: [] };
      if (this.loadFromJson(LEGACY_FALLBACK_LAYOUT, fb)) {
        fb.current_layout = LEGACY_FALLBACK_LAYOUT;
        return fb;
      }
      return fb;
    }
    return out;
  }

  /** _load_layout_from_json. Godot keeps features added before a failure; so does this. */
  private loadFromJson(name: string, out: LoadedLayout): boolean {
    const from = Object.hasOwn(this.official, name) ? this.official : this.files.layouts;
    if (!Object.hasOwn(from, name)) return false;
    const data = from[name];
    if (!Object.hasOwn(data, 'pieces')) return false;
    out.layout_objectives = get(data, 'objectives', []);
    if (from === this.official) {
      out.territories = data.territories;
      out.layout_source = OFFICIAL_LAYOUT_SOURCE;
    }
    for (const pd of data.pieces as Obj[]) {
      const pos = get(pd, 'position', [0, 0]);
      const rotationDeg = get(pd, 'rotation', 0.0);
      const pieceId = get(pd, 'id', 'terrain');
      const pieceType = get(pd, 'type', 'ruins');
      const positionPx = new GodotVector2(pos[0] * PX_PER_INCH, pos[1] * PX_PER_INCH);
      const height = heightName(get(pd, 'height', 'tall'));
      const traits = get(pd, 'traits', []);
      if (Object.hasOwn(pd, 'polygon')) {
        addPolygonPiece(pd, positionPx, height, pieceType, traits, out.terrain_features);
      } else {
        const size = get(pd, 'size', [6, 4]);
        const sizePx = new GodotVector2(size[0] * PX_PER_INCH, size[1] * PX_PER_INCH);
        out.terrain_features.push(rectPiece(pieceId, positionPx, sizePx, height, rotationDeg, pieceType, traits));
      }
      const walls = get(pd, 'walls', []) as Obj[];
      if (walls.length > 0) addWalls(pieceId, convertWalls(pieceId, walls, positionPx, rotationDeg), out.terrain_features);
    }
    return true;
  }
}

/** _add_polygon_terrain_piece */
function addPolygonPiece(pd: Obj, positionPx: GodotVector2, height: string, type: unknown, traits: unknown, acc: Obj[]): void {
  const pts = (get(pd, 'polygon', []) as number[][]).map((v) => new GodotVector2(Number(v[0]) * PX_PER_INCH, Number(v[1]) * PX_PER_INCH));
  if (pts.length < 3) return;
  let minX = pts[0].x;
  let minY = pts[0].y;
  let maxX = pts[0].x;
  let maxY = pts[0].y;
  for (const v of pts) {
    minX = Math.min(minX, v.x);
    minY = Math.min(minY, v.y);
    maxX = Math.max(maxX, v.x);
    maxY = Math.max(maxY, v.y);
  }
  const piece: Obj = {
    id: get(pd, 'id', 'terrain'),
    type,
    polygon: new GodotPackedVector2Array(pts),
    height_category: height,
    position: positionPx,
    size: new GodotVector2(f(maxX - minX), f(maxY - minY)),
    rotation: Number(get(pd, 'rotation', 0.0)),
    can_move_through: { INFANTRY: true, VEHICLE: false, MONSTER: false },
    traits,
    piece_class: str(get(pd, 'piece_class', 'feature')),
    floor: gdInt(get(pd, 'floor', 0)),
  };
  if (Object.hasOwn(pd, 'height_inches')) piece.height_inches = Number(pd.height_inches);
  if (Object.hasOwn(pd, 'category')) piece.category = str(pd.category);
  if (Object.hasOwn(pd, 'is_objective')) piece.is_objective = Boolean(pd.is_objective);
  if (Object.hasOwn(pd, 'objective_role')) piece.objective_role = str(pd.objective_role);
  if (Object.hasOwn(pd, 'link_group')) piece.link_group = str(pd.link_group);
  if (Object.hasOwn(pd, 'parent_area_id')) piece.parent_area_id = str(pd.parent_area_id);
  acc.push(piece);
}

/** _add_terrain_piece (rotation 0 only, see the header). */
function rectPiece(id: unknown, position: GodotVector2, size: GodotVector2, height: string, rotationDeg: number, type: unknown, traits: unknown): Obj {
  if (rotationDeg !== 0) throw new Error(`TerrainLayouts: rotated rectangle piece '${String(id)}' is not ported (Vector2.rotated)`);
  const hx = f(size.x * 0.5);
  const hy = f(size.y * 0.5);
  const corners = [
    [-hx, -hy],
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
  ];
  return {
    id,
    type,
    polygon: new GodotPackedVector2Array(corners.map(([x, y]) => new GodotVector2(f(position.x + x), f(position.y + y)))),
    height_category: height,
    position,
    size,
    rotation: rotationDeg,
    can_move_through: { INFANTRY: true, VEHICLE: false, MONSTER: false },
    traits,
  };
}

/** _convert_json_walls (rotation 0 only, see the header). */
function convertWalls(terrainId: unknown, walls: Obj[], positionPx: GodotVector2, rotationDeg: number): Obj[] {
  if (rotationDeg !== 0) throw new Error(`TerrainLayouts: walls of rotated piece '${String(terrainId)}' are not ported (Vector2.rotated)`);
  return walls.map((w) => {
    const s = get(w, 'local_start', [0, 0]);
    const e = get(w, 'local_end', [0, 0]);
    const sp = new GodotVector2(s[0] * PX_PER_INCH, s[1] * PX_PER_INCH);
    const ep = new GodotVector2(e[0] * PX_PER_INCH, e[1] * PX_PER_INCH);
    return {
      id: `${str(terrainId)}_${str(get(w, 'id', 'wall'))}`,
      start: new GodotVector2(f(positionPx.x + sp.x), f(positionPx.y + sp.y)),
      end: new GodotVector2(f(positionPx.x + ep.x), f(positionPx.y + ep.y)),
      type: get(w, 'type', 'solid'),
      blocks_movement: DEFAULT_WALL_BLOCKS_MOVEMENT(),
      blocks_los: get(w, 'blocks_los', true),
    };
  });
}

/** _add_walls_to_terrain: the first feature with that id gets the walls. */
function addWalls(terrainId: unknown, walls: Obj[], features: Obj[]): void {
  const t = features.find((x) => x.id === terrainId);
  if (t) t.walls = walls;
}
