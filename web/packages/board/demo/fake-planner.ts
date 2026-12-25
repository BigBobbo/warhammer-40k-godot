// A stand-in for the calc planner's hooks (C1's plannerHooks(), apps/calc boardview.mjs) over a save's deployed units,
// for the board demo's &planner mode and its e2e: tokens in inches (anchor = the first model, models as offsets),
// moves clamped to the board, an undo / redo list of table snapshots. It records every hook call in `calls`.
import type { PlannerHooks, PlannerUnit } from '../src/planner-session.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state)
type Dict = { [key: string]: any };

export interface FakePlanner extends PlannerHooks {
  calls: string[];
  /** test controls (the calc's sel2, models mode, an armed tool) */
  setTarget(tk: string | null): void;
  setModels(tk: string | null): void;
  setTool(on: boolean): void;
  toolEvents: Array<{ phase: string; x: number; y: number; unitTk?: string; modelIndex?: number }>;
}

export function fakePlanner(state: Dict): FakePlanner {
  const w = Number(state.board?.size?.width ?? 44);
  const h = Number(state.board?.size?.height ?? 60);
  let units: PlannerUnit[] = [];
  for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) {
    const ms = ((u.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position && (u.embarked_in ?? null) === null);
    if (ms.length === 0) continue;
    const x = Number(ms[0].position.x) / 40;
    const y = Number(ms[0].position.y) / 40;
    units.push({
      tk: `${Number(u.owner) === 1 ? 'A' : 'B'}:${id}`,
      side: Number(u.owner) === 1 ? 'A' : 'B',
      x,
      y,
      name: String(u.meta?.name ?? id),
      models: ms.map((m) => {
        const d = m.base_dimensions;
        const fp = m.base_type === 'oval' && d ? { rx: d.length / 25.4 / 2, ry: d.width / 25.4 / 2 } : m.base_type === 'rectangular' && d ? { hw: d.length / 25.4 / 2, hh: d.width / 25.4 / 2 } : { r: Number(m.base_mm ?? 32) / 25.4 / 2 };
        return { dx: Number(m.position.x) / 40 - x, dy: Number(m.position.y) / 40 - y, rot: (Number(m.rotation ?? 0) * 180) / Math.PI, fp, label: String(u.meta?.name ?? id) };
      }),
    });
  }
  const past: string[] = [];
  const future: string[] = [];
  const snap = (): string => JSON.stringify(units);
  const clampX = (v: number): number => Math.max(0, Math.min(w, v));
  const clampY = (v: number): number => Math.max(0, Math.min(h, v));
  let before: string | null = null;
  const calls: string[] = [];
  const unit = (tk: string): PlannerUnit => units.find((u) => u.tk === tk)!;
  let sel: string | null = null;
  let tgt: string | null = null;
  let modelsTk: string | null = null;
  let tool = false;
  const toolEvents: FakePlanner['toolEvents'] = [];
  return {
    calls,
    toolEvents,
    setTarget: (tk) => void (tgt = tk),
    setModels: (tk) => void (modelsTk = tk),
    setTool: (on) => void (tool = on),
    board: { w, h },
    units: () => units,
    selected: () => sel,
    tapUnit: (tk) => {
      calls.push(`tapUnit ${tk}`);
      if (tk) sel = tk;
    },
    target: () => tgt,
    modelsOf: () => modelsTk,
    pointer: (ev) => {
      if (!tool) return false;
      toolEvents.push({ phase: ev.phase, x: ev.x, y: ev.y, unitTk: ev.unitTk, modelIndex: ev.modelIndex });
      return true;
    },
    unitAttrs: (tk) => `data-tok="${tk}"`,
    modelAttrs: (tk, i) => `data-tok-model="${tk}:${i}"`,
    moveUnit(tk, x, y) {
      calls.push(`moveUnit ${tk} ${x.toFixed(2)},${y.toFixed(2)}`);
      before ??= snap();
      const u = unit(tk);
      u.x = clampX(x);
      u.y = clampY(y);
      return { x: u.x, y: u.y };
    },
    endMove(tk) {
      calls.push(`endMove ${tk}`);
      if (before !== null) past.push(before);
      before = null;
      future.length = 0;
    },
    moveModel(tk, i, x, y) {
      calls.push(`moveModel ${tk} ${i} ${x.toFixed(2)},${y.toFixed(2)}`);
      before ??= snap();
      const u = unit(tk);
      u.models[i].dx = clampX(x) - u.x;
      u.models[i].dy = clampY(y) - u.y;
      return { x: u.x + u.models[i].dx, y: u.y + u.models[i].dy };
    },
    endModelMove(tk) {
      calls.push(`endModelMove ${tk}`);
      if (before !== null) past.push(before);
      before = null;
      future.length = 0;
    },
    undo() {
      calls.push('undo');
      const p = past.pop();
      if (p === undefined) return false;
      future.push(snap());
      units = JSON.parse(p);
      return true;
    },
    redo() {
      calls.push('redo');
      const f = future.pop();
      if (f === undefined) return false;
      past.push(snap());
      units = JSON.parse(f);
      return true;
    },
    reach: () => ({ move: 6, advance: 12, charge: 13 }),
  };
}
