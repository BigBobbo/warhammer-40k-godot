// One-board S5 (.llm/one-board-plan.md): BoardUI over the calc planner. PlannerSession is a BoardSession whose
// units come from the calc's plannerHooks() (C1, apps/calc boardview.mjs; inches on the 44 x 60 board, origin top
// left) and whose drops go back to it: a whole-unit drag -> moveUnit + endMove, a Shift-drag of models ->
// moveModel + endModelMove per model. Placement is free (`free`: any unit, either side, no move budget); the calc
// enforces what it already does (board edge clamp, bases sliding clear). The table (terrain, zones, objectives) is
// the host's engine state (calcTableToState / calcEngineState); its units are replaced by the planner's.
// Units are named P<n> (a token key such as "A:u3" would read as a composite "unit:model" key on the board).
import type { EngineContext } from '@w40k/engine/engine';
import { UnitStatus } from '@w40k/engine/state';
import type { AvailableActions } from './actions.ts';
import { PX_PER_INCH } from './markup.ts';
import type { BoardSession, DispatchOutcome, HistoryEntry, Verdict } from './session.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, actions), as in view.ts
type Dict = { [key: string]: any };

/** A base footprint in inches: a circle (r), an oval (rx, ry) or a rectangle (hw, hh: half sizes). */
export interface PlannerFootprint {
  r?: number;
  rx?: number;
  ry?: number;
  hw?: number;
  hh?: number;
  shape?: string;
}

export interface PlannerModel {
  /** Offset from the unit's (x, y), inches. */
  dx: number;
  dy: number;
  /** Degrees. */
  rot?: number;
  fp: PlannerFootprint;
  label?: string;
}

export interface PlannerUnit {
  tk: string;
  side: 'A' | 'B';
  x: number;
  y: number;
  rot?: number;
  name?: string;
  models: PlannerModel[];
}

/** The calc planner's hooks (C1's plannerHooks(); window.__calc.board().planner()). Inches. */
export interface PlannerHooks {
  board: { w: number; h: number };
  units(): PlannerUnit[];
  selected?(): string | null;
  tapUnit?(tk: string): void;
  moveUnit(tk: string, x: number, y: number): { x: number; y: number };
  endMove(tk: string): void;
  moveModel(tk: string, i: number, x: number, y: number): { x: number; y: number };
  endModelMove(tk: string): void;
  undo(): boolean;
  redo(): boolean;
  reach?(tk: string): { move: number; advance: number; charge: number };
  trail?(tk: string): unknown;
  /** The host's second pick (the calc's target, sel2): drawn as the chosen unit. */
  target?(): string | null;
  /** While it names a unit, a drag on one of its bases moves that base alone, no Shift (the calc's models mode). */
  modelsOf?(): string | null;
  /**
   * A host tool's gesture (the calc's ruler, base-to-base markers, sight pick, Scout ghost): true = the host took it,
   * and BoardUI does nothing with it (no select, no drag, no pan). A gesture the host takes on 'down' sends it every
   * 'move' and the 'up' too.
   */
  pointer?(ev: PlannerPointerEvent): boolean;
  /**
   * The unit whose grab area is under (x, y) inches when the press is on none of the board's bases (the calc's pads
   * round its bases and the band between them), and its base nearest there; null: none. BoardUI then takes the press
   * as on that base (a select, a drag of the unit).
   */
  grabAt?(x: number, y: number): { tk: string; i: number } | null;
  /**
   * A drag in progress (before the drop moves it with moveUnit / moveModel): base i of the unit at (x, y) inches, or
   * the whole unit (i null) with its position at (x, y). For a host's live readouts (the calc's "3.0\" / 7\"" label);
   * the host must not change the units here.
   */
  dragAt?(tk: string, i: number | null, x: number, y: number): void;
  /** Raw attributes on a unit's g.unit (e.g. 'data-tok="A:u3"'); not data-unit / data-model / class (the board's own). */
  unitAttrs?(tk: string): string;
  /** Raw attributes on model i's g.model. */
  modelAttrs?(tk: string, i: number): string;
}

/** A board pointer event for PlannerHooks.pointer: board inches, the unit / model under it. */
export interface PlannerPointerEvent {
  phase: 'down' | 'move' | 'up';
  x: number;
  y: number;
  unitTk?: string;
  modelIndex?: number;
  target: Element;
}

const MM_PER_IN = 25.4;
const ok: Verdict = { valid: true, reason: '', failedAt: -1 };
const deg2rad = (d: number): number => (d * Math.PI) / 180;

/** The engine base fields of a planner footprint (oval / rectangle long axis along local x, as the calc draws them). */
export function plannerBase(fp: PlannerFootprint): Dict {
  if (fp.rx !== undefined && fp.ry !== undefined) return { base_type: 'oval', base_mm: Math.round(2 * Math.max(fp.rx, fp.ry) * MM_PER_IN), base_dimensions: { length: 2 * fp.rx * MM_PER_IN, width: 2 * fp.ry * MM_PER_IN } };
  if (fp.hw !== undefined && fp.hh !== undefined) return { base_type: 'rectangular', base_mm: Math.round(2 * Math.max(fp.hw, fp.hh) * MM_PER_IN), base_dimensions: { length: 2 * fp.hw * MM_PER_IN, width: 2 * fp.hh * MM_PER_IN } };
  return { base_type: 'circular', base_mm: 2 * Number(fp.r ?? 0.63) * MM_PER_IN };
}

export class PlannerSession implements BoardSession {
  readonly free = true;
  readonly canUndo = true;
  readonly pending = false;
  readonly seat = 0;
  readonly history: HistoryEntry[] = [];
  lastEvents: Dict[] = [];
  #state: Dict | null = null;
  #ids = new Map<string, string>();
  #tks = new Map<string, string>();
  #hash = 1;

  /**
   * `table`: the engine state of the table (board, terrain, zones, objectives; its units are ignored).
   * `sides`: the player of each calc side (A -> 1, B -> 2 by default).
   */
  constructor(
    readonly hooks: PlannerHooks,
    readonly ctx: EngineContext,
    readonly table: Dict,
    readonly sides: { A: number; B: number } = { A: 1, B: 2 },
  ) {}

  get phase(): number {
    return 7;
  }

  get hash(): number {
    return this.#hash;
  }

  /** The board unit id of a planner token key (P1, P2 ... in the planner's order), '' when unknown. */
  unitIdOf(tk: string): string {
    if (!this.#state) void this.state;
    return this.#ids.get(tk) ?? '';
  }

  /** The planner token key of a board unit id. */
  tokenOf(unitId: string): string {
    if (!this.#state) void this.state;
    return this.#tks.get(unitId) ?? '';
  }

  /** Rebuild from the planner (the calc changed its table: the host then calls BoardUI.render()). */
  refresh(): void {
    this.#state = null;
    this.#hash++;
  }

  get state(): Dict {
    if (this.#state) return this.#state;
    const units: Dict = {};
    const sel = this.hooks.selected?.() ?? null;
    let active = 1;
    this.hooks.units().forEach((u, n) => {
      const id = this.#ids.get(u.tk) ?? `P${n + 1}`;
      this.#ids.set(u.tk, id);
      this.#tks.set(id, u.tk);
      const owner = u.side === 'A' ? this.sides.A : this.sides.B;
      if (sel === u.tk) active = owner;
      const reach = this.hooks.reach?.(u.tk);
      units[id] = {
        id,
        owner,
        status: UnitStatus.DEPLOYED,
        meta: { name: u.name ?? u.models[0]?.label ?? u.tk, keywords: [], stats: { move: reach?.move ?? 6 } },
        flags: {},
        attachment_data: { attached_characters: [] },
        models: u.models.map((m, i) => ({
          id: `m${i + 1}`,
          alive: true,
          wounds: 1,
          current_wounds: 1,
          ...plannerBase(m.fp),
          position: { x: (u.x + m.dx) * PX_PER_INCH, y: (u.y + m.dy) * PX_PER_INCH },
          rotation: deg2rad(m.rot ?? u.rot ?? 0),
        })),
      };
    });
    const t = this.table;
    this.#state = {
      ...t,
      meta: { ...(t.meta ?? {}), phase: this.phase, active_player: active },
      board: { ...(t.board ?? {}), size: { width: this.hooks.board.w, height: this.hooks.board.h } },
      units,
      phase_state: {},
    };
    return this.#state;
  }

  availableActions(): AvailableActions {
    return { phase: this.phase, phaseName: 'MOVEMENT', available: true, via: 'none', actions: [] };
  }

  validate(): Verdict {
    return ok;
  }

  trial(): Verdict {
    return ok;
  }

  dispatch(action: Dict): DispatchOutcome {
    const v = this.dispatchAll([action]);
    return { success: v.valid, error: v.valid ? undefined : v.reason };
  }

  /**
   * A drop's actions (flows.unitMoveActions: BEGIN_NORMAL_MOVE, STAGE_MODEL_MOVE per model, CONFIRM_UNIT_MOVE): the
   * staged destinations go to the planner, as one unit move when every model moved by the same offset, else per model.
   */
  dispatchAll(actions: Dict[]): Verdict {
    const st = this.state;
    const staged = new Map<string, Map<number, { x: number; y: number }>>();
    for (const a of actions) {
      if (a.type !== 'STAGE_MODEL_MOVE') continue;
      const uid = String(a.payload?.model_source_unit_id ?? a.actor_unit_id ?? '');
      const unit = st.units?.[uid];
      if (!unit) continue;
      const i = ((unit.models ?? []) as Dict[]).findIndex((m) => String(m.id) === String(a.payload?.model_id));
      const dest = a.payload?.dest;
      if (i < 0 || !Array.isArray(dest)) continue;
      if (!staged.has(uid)) staged.set(uid, new Map());
      staged.get(uid)!.set(i, { x: Number(dest[0]), y: Number(dest[1]) });
    }
    if (staged.size === 0) return { valid: false, reason: 'nothing to move', failedAt: -1 };
    const planner = new Map(this.hooks.units().map((u) => [u.tk, u]));
    for (const [uid, moves] of staged) {
      const tk = this.#tks.get(uid) ?? '';
      const pu = planner.get(tk);
      if (!pu) continue;
      const models = st.units[uid].models as Dict[];
      const deltas = [...moves].map(([i, p]) => ({ dx: p.x - Number(models[i].position.x), dy: p.y - Number(models[i].position.y) }));
      const same = moves.size === models.length && deltas.every((d) => Math.abs(d.dx - deltas[0].dx) < 0.01 && Math.abs(d.dy - deltas[0].dy) < 0.01);
      if (same) {
        this.hooks.moveUnit(tk, pu.x + deltas[0].dx / PX_PER_INCH, pu.y + deltas[0].dy / PX_PER_INCH);
        this.hooks.endMove(tk);
      } else {
        for (const [i, p] of moves) this.hooks.moveModel(tk, i, p.x / PX_PER_INCH, p.y / PX_PER_INCH);
        this.hooks.endModelMove(tk);
      }
      this.history.push({ action: { type: same ? 'PLANNER_MOVE_UNIT' : 'PLANNER_MOVE_MODELS', unit: tk }, recorded: {}, hash: this.#hash + 1 });
    }
    this.refresh();
    return ok;
  }

  undo(n = 1): void {
    for (let i = 0; i < n; i++) if (this.hooks.undo()) this.history.pop();
    this.refresh();
  }

  /** The planner's redo (BoardUI has no redo of its own). */
  redo(): boolean {
    const r = this.hooks.redo();
    this.refresh();
    return r;
  }
}
