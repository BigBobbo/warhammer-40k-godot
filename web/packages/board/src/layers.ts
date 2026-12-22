// One board, S4 (plan .llm/one-board-plan.md): the Combat Calc's board overlays as layer
// producers over renderBoardSvg (SvgOptions.layers). Draw-only: each takes geometry in inches
// (the calc's coordinates) and returns a BoardLayer whose markup is the calc's own
// (the calc app's boardview.mjs, same elements, attributes and rounding), wrapped in the
// layer group with units 'in'. Where the geometry comes from is the host's business: the calc
// passes its tokens (`__calc.board().units`), the game and the what-if pass engine models
// (layerModels, from a BoardView in board px).
//
//   rangeRingsLayer   boardview.mjs ring loop (`data-ring` groups: move / advance / charge / weapon ranges)
//   detectRingLayer   the `detect` ring (who can see it: dashed, in the enemy's colour)
//   screenLayer       screenSvg: 🛡 8" screen (Deep Strike / Infiltrators keep-out)
//   arriveLayer       arriveSvg: where reserves can arrive (edge band, 8" holes, closed zone)
//   dangerLayer       dangerSvg: where an army can shoot (hatched 1" squares, Advance hatching) and charge next turn
//   trailsLayer       trailsSvg: each unit's move this turn (dotted line + inches / Adv / FB) and its charge
//   startOutlineLayer the selected unit's bases where it started the turn (dashed), with the movement rings
//   heatLayer         heatSvg: danger's 🔥 heat map — per 1" square, how many threats reach it (shoot 1,
//                     an Advance its odds, a charge its odds), tinted to the most threatened square
//   sightLinesLayer   sightLinesSvg: the 👁 Sight tool — from one model, a line to each enemy model it sees
//                     (solid: all of it, dashed: part), a grey ring on each it does not; the model ringed
//   sightShadeLayer   sightShadeSvg: the 👁 Sight tool's shading (where a 32 mm base would be visible to the
//                     picked model): one pixel per square as a PNG through a canvas, else a rect per run
//   photoLayer        the table photo (rectified to the board) under the map; with renderBoardSvg mapOpacity
//                     (MAP_OVER_PHOTO) the map fades over it as in the calc
//   seeLayer          seeSvg: the 👁 ring — where a model on a 32 mm base would be visible to the unit
//   measureLayer      measureSvg: set-up measurements (each terrain area's corner nearest an edge, each objective)
import { esc } from './svg.ts';
import type { BoardLayer, BoardLayerSlot } from './svg.ts';
import type { BoardView, ModelView } from './view.ts';
import { PX_PER_INCH } from './view.ts';

/** A model base in inches: centre and the calc's footprint (`fp`: r circle, rx/ry oval, hw/hh rectangle). */
export interface LayerModel {
  x: number;
  y: number;
  fp: { r?: number; rx?: number; ry?: number; hw?: number; hh?: number };
}

/** The calc's player colours (boardview.mjs C.A / C.B). */
export const CALC_COLORS: { readonly A: string; readonly B: string } = { A: '#2a78d6', B: '#d95926' };
/** The calc's board (inches). */
export const CALC_BOARD = { w: 44, h: 60 } as const;

/** boardview.mjs f2: two decimals, as a JS number prints. */
const f2 = (n: number): number => Math.round(n * 100) / 100;
/** The calc's base reach added to a ring's radius: the base's largest half-extent along x. */
const reach = (m: LayerModel): number => Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0);
const circles = (models: readonly LayerModel[], r: number, extra = ''): string => models.map((m) => `<circle cx="${f2(m.x)}" cy="${f2(m.y)}" r="${f2(r + reach(m))}"${extra}/>`).join('');

function layer(id: string, slot: BoardLayerSlot, svg: string): BoardLayer {
  return { id, slot, units: 'in', svg };
}

/**
 * Range rings of one unit (the union of per-model circles in one uniform tint): `kind` is the
 * calc's ring key (move, advance, charge, a weapon range…), `radius` in inches, `from` where they
 * are measured ('start': the unit's position at the start of the turn, for the movement rings).
 */
export function rangeRingsLayer(o: { kind: string; radius: number; models: readonly LayerModel[]; color: string; from?: 'here' | 'start'; slot?: BoardLayerSlot }): BoardLayer {
  const svg = `<g opacity="0.16" data-ring="${o.kind}" data-r="${o.radius}" data-from="${o.from ?? 'here'}">${circles(o.models, o.radius, ` fill="${o.color}"`)}</g>`;
  return layer(`ring-${o.kind}`, o.slot ?? 'under-units', svg);
}

/** The detection ring: only enemy models inside it can see the unit (dashed, in the enemy's colour). */
export function detectRingLayer(o: { radius: number; models: readonly LayerModel[]; enemyColor: string; slot?: BoardLayerSlot }): BoardLayer {
  const c = o.enemyColor;
  const svg = `<g data-ring="detect" data-r="${o.radius}" fill="${c}" fill-opacity="0.05" stroke="${c}" stroke-width="0.12" stroke-dasharray="0.6 0.4">${circles(o.models, o.radius)}</g>`;
  return layer('ring-detect', o.slot ?? 'under-units', svg);
}

/**
 * 🛡 8" screen: everything within `range` (8") of one army's models, where the other army's Deep
 * Strike (24.09) and Infiltrators (24.20) units cannot be set up. `side`: the calc's 'A' | 'B'.
 */
export function screenLayer(o: { side: string; models: readonly LayerModel[]; color: string; range?: number; slot?: BoardLayerSlot }): BoardLayer {
  const R = o.range ?? 8;
  const circ = circles(o.models, R);
  const svg = `<g id="screen-layer" data-screen="${o.side}" data-r="${R}" data-n="${o.models.length}" pointer-events="none">`
    + `<g opacity="0.14" fill="${o.color}">${circ}</g>`
    + `<g fill="none" stroke="${o.color}" stroke-width="0.1" stroke-dasharray="0.6 0.4" opacity="0.7">${circ}</g></g>`;
  return layer('screen', o.slot ?? 'under-units', svg);
}

/** Where reserves can arrive (the calc's arrivalZones result: 6" edge band, circles blocked within 8" of the enemy). */
export interface ArriveZones {
  band: number;
  round: number;
  zoneClosed: boolean;
  blocked: ReadonlyArray<{ x: number; y: number; r: number }>;
}

/**
 * Reserves arrival: hatched where any reserve can arrive (wholly within the edge band, 20.04), tinted
 * anywhere for a Deep Strike unit (24.09), clear within 8" of the enemy and, before round 3, in the
 * enemy's deployment zone (`zone`, inches).
 */
export function arriveLayer(o: { side: string; color: string; zones: ArriveZones; zone?: ReadonlyArray<readonly [number, number] | readonly number[]> | null; deepStrike: boolean; board?: { w: number; h: number }; slot?: BoardLayerSlot }): BoardLayer {
  const { w, h } = o.board ?? CALC_BOARD;
  const col = o.color, e = o.zones.band;
  const holes = o.zones.blocked.map((c) => `<circle cx="${f2(c.x)}" cy="${f2(c.y)}" r="${f2(c.r)}"/>`).join('');
  const band = `<rect x="0" y="0" width="${w}" height="${e}"/><rect x="0" y="${h - e}" width="${w}" height="${e}"/><rect x="0" y="0" width="${e}" height="${h}"/><rect x="${w - e}" y="0" width="${e}" height="${h}"/>`;
  const closed = o.zones.zoneClosed && o.zone ? `<polygon points="${o.zone.map((q) => q.join(',')).join(' ')}"/>` : '';
  const svg = `<defs><pattern id="arr-hatch" width="1.2" height="1.2" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="0.3" height="1.2" fill="${col}"/></pattern>`
    + `<mask id="arr-any" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><rect x="0" y="0" width="${w}" height="${h}" fill="#fff"/><g fill="#000">${holes}</g></mask>`
    + `<mask id="arr-edge" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><rect x="0" y="0" width="${w}" height="${h}" fill="#000"/><g fill="#fff">${band}</g><g fill="#000">${holes}${closed}</g></mask></defs>`
    + `<g id="arrive-layer" data-for="${o.side}" data-round="${o.zones.round}" data-closed="${o.zones.zoneClosed ? 1 : 0}" data-blocked="${o.zones.blocked.length}" pointer-events="none">`
    + (o.deepStrike ? `<rect data-arr="deep-strike" x="0" y="0" width="${w}" height="${h}" fill="${col}" opacity="0.13" mask="url(#arr-any)"/>` : '')
    + `<rect data-arr="edge" x="0" y="0" width="${w}" height="${h}" fill="url(#arr-hatch)" opacity="0.5" mask="url(#arr-edge)"/></g>`;
  return layer('arrive', o.slot ?? 'under-units', svg);
}

/** A square grid over the board (the calc's sight.shotReachCells): cells[i * rows + j] = column i, row j. */
export interface CellGrid {
  cols: number;
  rows: number;
  step: number;
  cells: ArrayLike<number>;
}

/** boardview.mjs cellRects: one rectangle per run of marked squares down a column. */
export function cellRects(v: CellGrid): string {
  const out: string[] = [];
  for (let i = 0; i < v.cols; i++) {
    let j = 0;
    while (j < v.rows) {
      if (!v.cells[i * v.rows + j]) { j++; continue; }
      let k = j;
      while (k < v.rows && v.cells[i * v.rows + k]) k++;
      out.push(`<rect x="${i * v.step}" y="${j * v.step}" width="${v.step}" height="${(k - j) * v.step}"/>`);
      j = k;
    }
  }
  return out.join('');
}
const countCells = (v: CellGrid): number => { let n = 0; for (let k = 0; k < v.cells.length; k++) if (v.cells[k]) n++; return n; };

/**
 * Danger next turn from one army: `shoot` — the squares it can shoot after a normal move (hatched),
 * `shootAdvance` — the squares only its Assault weapons reach after an Advance (sparser, the other
 * way); `charges` — per unit (in board order), its models and charge reach (move + the 2D6 total
 * made with p >= 0.8 'likely' / 0.4 'possible', the calc's sight.chargeReach; null: no melee).
 */
export function dangerLayer(o: {
  side: string;
  color: string;
  shoot?: CellGrid | null;
  shootAdvance?: CellGrid | null;
  charges?: ReadonlyArray<{ models: readonly LayerModel[]; likely: number | null; possible: number | null }>;
  board?: { w: number; h: number };
  slot?: BoardLayerSlot;
}): BoardLayer {
  const { w, h } = o.board ?? CALC_BOARD;
  const col = o.color;
  const likely: string[] = [], possible: string[] = [];
  for (const u of o.charges ?? []) {
    for (const m of u.models) {
      const r = reach(m);
      const cx = f2(m.x), cy = f2(m.y);
      if (u.possible !== null) possible.push(`<circle cx="${cx}" cy="${cy}" r="${f2(u.possible + r)}"/>`);
      if (u.likely !== null) likely.push(`<circle cx="${cx}" cy="${cy}" r="${f2(u.likely + r)}"/>`);
    }
  }
  const shoot = o.shoot ?? null, adv = o.shootAdvance ?? null;
  const advN = adv ? countCells(adv) : 0;
  const svg = `<defs><filter id="dz-blur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="0.5"/></filter>`
    + `<clipPath id="dz-board"><rect x="0" y="0" width="${w}" height="${h}"/></clipPath>`
    + `<pattern id="dz-hatch" width="1.4" height="1.4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="0.3" height="1.4" fill="${col}"/></pattern>`
    + `<pattern id="dz-hatch-adv" width="2" height="2" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="0.3" height="2" fill="${col}"/></pattern></defs>`
    + `<g id="danger-layer" data-from="${o.side}" pointer-events="none" clip-path="url(#dz-board)">`
    + (shoot ? `<g data-dz="shoot" data-cells="${countCells(shoot)}" data-total="${shoot.cells.length}" fill="url(#dz-hatch)" opacity="0.55">${cellRects(shoot)}</g>` : '')
    + (adv && advN ? `<g data-dz="shoot-advance" data-cells="${advN}" fill="url(#dz-hatch-adv)" opacity="0.45">${cellRects(adv)}</g>` : '')
    + `<g filter="url(#dz-blur)">`
    + (possible.length ? `<g data-dz="charge-possible" fill="#c0392b" opacity="0.12">${possible.join('')}</g>` : '')
    + (likely.length ? `<g data-dz="charge-likely" fill="#c0392b" opacity="0.2">${likely.join('')}</g>` : '')
    + '</g></g>';
  return layer('danger', o.slot ?? 'under-units', svg);
}

/** A base footprint as the calc draws it (boardview.mjs shapeSvg): round r, oval rx/ry, else a rectangle hw/hh. */
export interface CalcFootprint {
  shape?: string;
  r?: number;
  rx?: number;
  ry?: number;
  hw?: number;
  hh?: number;
  approx?: boolean;
}

/** boardview.mjs shapeSvg: one base at (x, y), rotated `rot` degrees (a round base never). */
export function shapeSvg(fp: CalcFootprint, x: number, y: number, fill: string, stroke: string, sw: number, rot = 0): string {
  if (rot && fp.shape !== 'round') return `<g transform="rotate(${f2(rot)} ${f2(x)} ${f2(y)})">${shapeSvg(fp, x, y, fill, stroke, sw)}</g>`;
  if (fp.shape === 'round') return `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(fp.r ?? 0)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  if (fp.shape === 'oval') return `<ellipse cx="${f2(x)}" cy="${f2(y)}" rx="${f2(fp.rx ?? 0)}" ry="${f2(fp.ry ?? 0)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  const hw = fp.hw ?? 0, hh = fp.hh ?? 0;
  return `<rect x="${f2(x - hw)}" y="${f2(y - hh)}" width="${f2(hw * 2)}" height="${f2(hh * 2)}" rx="0.3" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" ${fp.approx ? 'stroke-dasharray="0.4 0.25"' : ''}/>`;
}

/**
 * Where the selected unit started the turn (the movement rings' origin), once it has moved away: its
 * bases dashed, in its colour. `at`: the start position; `models`: offsets from it (dx, dy, fp, rot).
 */
export function startOutlineLayer(o: { unit: string; at: { x: number; y: number }; models: ReadonlyArray<{ dx: number; dy: number; fp: CalcFootprint; rot?: number }>; color: string; slot?: BoardLayerSlot }): BoardLayer {
  const body = o.models.map((m) => shapeSvg(m.fp, m.dx, m.dy, 'none', o.color, 0.14, m.rot ?? 0)).join('').replaceAll('stroke-width="0.14"', 'stroke-width="0.14" stroke-dasharray="0.45 0.3"');
  return layer('start-outline', o.slot ?? 'under-units', `<g data-start="${o.unit}" transform="translate(${f2(o.at.x)},${f2(o.at.y)})" opacity="0.8" pointer-events="none">${body}</g>`);
}

/** One unit's move this turn (the calc's unitTrails record). */
export interface TrailRecord {
  tk: string;
  side: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  dist: number;
  move: number;
  how: 'adv' | 'fb' | null;
  limit: number;
  over: boolean;
  advBy: number | null;
  charge: { from: { x: number; y: number }; to: { x: number; y: number }; dist: number; need: number; over: boolean } | null;
}
/** The calc's move kinds (boardview.mjs HOW) and charge colours / maximum (engine.mjs CHARGE_MAX). */
const HOW = { adv: { short: 'Adv', col: '#d35400' }, fb: { short: 'FB', col: '#7d3c98' } } as const;
const CHARGE_COL = '#a93226';
const CHARGE_MAX = 12;

/**
 * Move trails: per unit a dotted line from where it started the turn, labelled with the inches moved
 * (Adv / FB in their own colour; red past its Move / Move + Advance), and a charge leg with the roll it
 * needs. `fontK`: the label scale (the calc's zoom: 1 at the full board). `colors`: side -> colour.
 */
export function trailsLayer(o: { trails: readonly TrailRecord[]; fontK?: number; colors?: { [side: string]: string }; slot?: BoardLayerSlot }): BoardLayer {
  const k = o.fontK ?? 1;
  const colors: { [side: string]: string } = o.colors ?? CALC_COLORS;
  if (!o.trails.length) return layer('trails', o.slot ?? 'over-units', '');
  const out = ['<g id="board-trails" pointer-events="none" font-family="system-ui,sans-serif" font-weight="700">'];
  for (const r of o.trails) {
    if (r.charge) {
      const c = r.charge, cc = c.over ? '#e74c3c' : CHARGE_COL;
      const txt = `⚔ ${c.dist.toFixed(1)}"${c.over ? ` > ${CHARGE_MAX}"` : ` ${c.need}+`}`;
      const mx = c.from.x + (c.to.x - c.from.x) * 0.35, my = c.from.y + (c.to.y - c.from.y) * 0.35;
      const fs = 0.85 * k, w = 0.55 * fs * txt.length + 0.9 * k, h = 1.3 * fs;
      out.push(`<g data-charge-trail="${r.tk}" data-dist="${c.dist.toFixed(2)}" data-need="${c.need}" data-over="${c.over ? 1 : 0}">`
        + `<line x1="${f2(c.from.x)}" y1="${f2(c.from.y)}" x2="${f2(c.to.x)}" y2="${f2(c.to.y)}" stroke="${cc}" stroke-width="${f2(0.2 * k)}" stroke-dasharray="${f2(0.9 * k)} ${f2(0.25 * k)}" stroke-linecap="round"/>`
        + `<rect class="lbl" x="${f2(mx - w / 2)}" y="${f2(my - h / 2)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(0.3 * k)}" fill="#ffffff" fill-opacity="0.92" stroke="${cc}" stroke-width="0.08"/>`
        + `<text x="${f2(mx)}" y="${f2(my)}" font-size="${f2(fs)}" text-anchor="middle" dominant-baseline="central" fill="${cc}">${txt}</text></g>`);
      if (r.dist < 0.05) continue;
    }
    const col = r.over ? '#c0392b' : r.how ? HOW[r.how].col : (colors[r.side] ?? '#888');
    const txt = r.how === 'adv' && (r.advBy ?? 0) > 0 ? `Adv ${r.move}"+${r.advBy}"${r.over ? ` > ${r.limit}"` : ''}`
      : `${r.how ? `${HOW[r.how].short} ` : ''}${r.dist.toFixed(1)}"${r.over ? ` > ${r.limit}"` : ''}`;
    const mx = (r.from.x + r.to.x) / 2, my = (r.from.y + r.to.y) / 2;
    const fs = 0.85 * k, w = 0.55 * fs * txt.length + 0.6 * k, h = 1.3 * fs;
    out.push(`<g data-trail="${r.tk}" data-dist="${r.dist.toFixed(2)}" data-over="${r.over ? 1 : 0}" data-how="${r.how ?? ''}">`
      + `<circle cx="${f2(r.from.x)}" cy="${f2(r.from.y)}" r="${f2(0.35 * k)}" fill="#ffffff" stroke="${col}" stroke-width="0.12"/>`
      + `<line x1="${f2(r.from.x)}" y1="${f2(r.from.y)}" x2="${f2(r.to.x)}" y2="${f2(r.to.y)}" stroke="${col}" stroke-width="${f2(0.16 * k)}" stroke-dasharray="${r.how === 'adv' ? `${f2(0.6 * k)} ${f2(0.3 * k)}` : `${f2(0.15 * k)} ${f2(0.35 * k)}`}" stroke-linecap="round"/>`
      + `<rect class="lbl" x="${f2(mx - w / 2)}" y="${f2(my - h / 2)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(0.3 * k)}" fill="#ffffff" fill-opacity="0.92" stroke="${col}" stroke-width="0.08"/>`
      + `<text x="${f2(mx)}" y="${f2(my)}" font-size="${f2(fs)}" text-anchor="middle" dominant-baseline="central" fill="${col}">${txt}</text></g>`);
  }
  out.push('</g>');
  return layer('trails', o.slot ?? 'over-units', out.join(''));
}

/**
 * 🔥 Heat map of the threats from army `side`: `cells` the scored 1" squares (x, y = the square's
 * corner, s = its threat score), `max` the highest score; `at`: the square the player tapped (ringed).
 */
export function heatLayer(o: { side: string; cells: ReadonlyArray<{ x: number; y: number; s: number }>; max: number; at?: { x: number; y: number } | null; slot?: BoardLayerSlot }): BoardLayer {
  if (!o.cells.length) return layer('heat', o.slot ?? 'under-units', '');
  const svg = `<g id="heat-layer" data-from="${o.side}" data-max="${o.max.toFixed(2)}" pointer-events="none" fill="#c0392b">${o.cells.map((c) => `<rect x="${c.x}" y="${c.y}" width="1" height="1" fill-opacity="${(0.05 + (0.6 * c.s) / o.max).toFixed(3)}"/>`).join('')}</g>`
    + (o.at ? `<circle id="heat-at" cx="${f2(o.at.x)}" cy="${f2(o.at.y)}" r="0.6" fill="none" stroke="#111" stroke-width="0.2" pointer-events="none"/>` : '');
  return layer('heat', o.slot ?? 'under-units', svg);
}

/** One enemy model for the 👁 Sight tool: where it is, its base, and what sight.modelSees found. */
export interface SightTarget {
  x: number;
  y: number;
  fp: { r?: number; rx?: number; hw?: number };
  sees: { any: boolean; full?: boolean; line?: ReadonlyArray<readonly [number, number] | readonly number[]> | null };
}

/**
 * The 👁 Sight tool's lines (over the bases): from the picked model (`from`, its unit `tk` and model
 * index `i`), to every enemy model in board order — along the clear line found, solid when it sees all
 * of it, dashed when part — or a grey dashed ring when it sees none of it; then the picked model ringed.
 */
export function sightLinesLayer(o: { tk: string; i: number; from: { x: number; y: number; fp: { r?: number; rx?: number; hw?: number } }; targets: readonly SightTarget[]; color: string; slot?: BoardLayerSlot }): BoardLayer {
  const col = o.color, fr = o.from.fp;
  const r = Math.max(fr.r ?? 0, fr.rx ?? 0, fr.hw ?? 0, 0.5);
  const seen = o.targets.filter((t) => t.sees.any).length;
  const out = [`<g id="sight-layer" data-tk="${o.tk}" data-i="${o.i}" data-seen="${seen}" data-total="${o.targets.length}" pointer-events="none">`];
  for (const t of o.targets) {
    const s = t.sees, rr = Math.max(t.fp.r ?? 0, t.fp.rx ?? 0, t.fp.hw ?? 0, 0.5) + 0.25;
    const [a, e] = (s.line ?? [[o.from.x, o.from.y], [t.x, t.y]]) as ReadonlyArray<readonly number[]>;
    if (s.any) out.push(`<line data-sight="${s.full ? 'full' : 'part'}" x1="${f2(a[0])}" y1="${f2(a[1])}" x2="${f2(e[0])}" y2="${f2(e[1])}" stroke="${col}" stroke-width="0.1" stroke-opacity="0.75"${s.full ? '' : ' stroke-dasharray="0.4 0.3"'}/>`);
    else out.push(`<circle data-sight="none" cx="${f2(t.x)}" cy="${f2(t.y)}" r="${f2(rr)}" fill="none" stroke="#6b6b6b" stroke-width="0.12" stroke-dasharray="0.3 0.25"/>`);
  }
  out.push(`<circle cx="${f2(o.from.x)}" cy="${f2(o.from.y)}" r="${f2(r + 0.45)}" fill="none" stroke="${col}" stroke-width="0.22"/>`);
  out.push(`<circle cx="${f2(o.from.x)}" cy="${f2(o.from.y)}" r="${f2(r + 0.85)}" fill="none" stroke="#fff" stroke-width="0.12"/>`);
  out.push('</g>');
  return layer('sight-lines', o.slot ?? 'over-units', out.join(''));
}

/** What sightShadeLayer needs of a canvas (an HTMLCanvasElement; none in Node). */
export interface ShadeCanvas {
  width: number;
  height: number;
  getContext(kind: '2d'): { createImageData(w: number, h: number): { data: Uint8ClampedArray }; putImageData(img: unknown, x: number, y: number): void } | null;
  toDataURL(type: string): string;
}

/** boardview.mjs shadeBody: the squares seen as ONE picture (pixelated PNG) with a canvas, else a rect per run down each column. */
export function shadeBody(c: CellGrid, hex: string, canvas?: () => ShadeCanvas | null): string {
  const W = c.cols * c.step, H = c.rows * c.step;
  const cv = canvas?.() ?? null;
  const x2 = cv?.getContext?.('2d') ?? null;
  if (!cv || !x2) {
    const out: string[] = [];
    for (let i = 0; i < c.cols; i++) for (let j = 0; j < c.rows;) {
      if (!c.cells[i * c.rows + j]) { j++; continue; }
      let k = j;
      while (k < c.rows && c.cells[i * c.rows + k]) k++;
      out.push(`<rect x="${f2(i * c.step)}" y="${f2(j * c.step)}" width="${c.step}" height="${f2((k - j) * c.step)}" fill="${hex}" fill-opacity="0.22"/>`);
      j = k;
    }
    return out.join('');
  }
  cv.width = c.cols;
  cv.height = c.rows;
  const img = x2.createImageData(c.cols, c.rows), d = img.data;
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), bl = parseInt(hex.slice(5, 7), 16), al = Math.round(0.24 * 255);
  for (let i = 0; i < c.cols; i++) for (let j = 0; j < c.rows; j++) if (c.cells[i * c.rows + j]) {
    const o = (j * c.cols + i) * 4;
    d[o] = r; d[o + 1] = g; d[o + 2] = bl; d[o + 3] = al;
  }
  x2.putImageData(img, 0, 0);
  return `<image data-sight-img="${c.cols}x${c.rows}" href="${cv.toDataURL('image/png')}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none" style="image-rendering:pixelated"/>`;
}

/**
 * The 👁 Sight tool's shading (under the bases): where a model on a 32 mm base would be visible to the
 * picked model — the calc's sight.visibleCells (1") or, once worked out, visibleCellsFine (`fine`,
 * 1/8" at the edges). `canvas`: makes the PNG picture (a browser's document.createElement('canvas')).
 */
export function sightShadeLayer(o: { cells: CellGrid; color: string; fine: boolean; canvas?: () => ShadeCanvas | null; slot?: BoardLayerSlot }): BoardLayer {
  return layer('sight-shade', o.slot ?? 'under-units', `<g id="sight-shade" data-seen="${countCells(o.cells)}" data-fine="${o.fine ? 1 : 0}" data-step="${o.cells.step}" pointer-events="none">${shadeBody(o.cells, o.color, o.canvas)}</g>`);
}

/** The calc's map opacity over the table photo, per photo mode (boardview.mjs MAP_OVER_PHOTO). */
export const MAP_OVER_PHOTO: { readonly photo: number; readonly both: number; readonly map: number } = { photo: 0, both: 0.45, map: 1 };

/**
 * The table photo, rectified to the board (the calc's photo.url: a data / blob URL of the warped image),
 * drawn over the whole battlefield under the map ('under-map'); pair it with renderBoardSvg's
 * `mapOpacity: MAP_OVER_PHOTO[mode]`. Mode 'map' draws no photo.
 */
export function photoLayer(o: { url: string; mode?: 'photo' | 'both' | 'map'; board?: { w: number; h: number }; slot?: BoardLayerSlot }): BoardLayer {
  const { w, h } = o.board ?? CALC_BOARD;
  if ((o.mode ?? 'both') === 'map') return layer('photo', o.slot ?? 'under-map', '');
  return layer('photo', o.slot ?? 'under-map', `<image id="board-photo" href="${esc(o.url)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none"/>`);
}

/** 👁 What the selected unit can see (the calc's sight.visibleCells grid), shaded in its colour. */
export function seeLayer(o: { cells: CellGrid; color: string; slot?: BoardLayerSlot }): BoardLayer {
  return layer('see', o.slot ?? 'under-units', `<g id="see-layer" data-seen="${countCells(o.cells)}" fill="${o.color}" fill-opacity="0.22" pointer-events="none">${cellRects(o.cells)}</g>`);
}

/** boardview.mjs fmtIn: inches to the nearest quarter, with ¼ ½ ¾. */
export const fmtIn = (v: number): string => `${Math.round(v * 4) / 4}"`.replace('.25"', '¼"').replace('.5"', '½"').replace('.75"', '¾"');

/** A terrain piece as the calc's layouts give it (terrain-11e LAYOUTS[].pieces). */
export interface LayoutPiece {
  id: string;
  poly?: ReadonlyArray<readonly [number, number] | readonly number[]>;
  parent?: unknown;
  cls?: string;
}

/**
 * Table set-up measurements: for each terrain area the corner nearest a board edge (↔ from the
 * nearer side edge, ↕ from the nearer end; labels kept 2.2" apart), and every objective. `fontK`:
 * the label scale (the calc's zoom: 1 at the full board).
 */
export function measureLayer(o: { pieces: readonly LayoutPiece[]; objectives: ReadonlyArray<{ id: string; x: number; y: number }>; fontK?: number; board?: { w: number; h: number }; slot?: BoardLayerSlot }): BoardLayer {
  const k = o.fontK ?? 1;
  const { w: BW, h: BH } = o.board ?? CALC_BOARD;
  const edge = (x: number, y: number) => ({ dx: Math.min(x, BW - x), dy: Math.min(y, BH - y) });
  const out = ['<g id="board-measure" pointer-events="none" font-family="system-ui,sans-serif" font-weight="700">'];
  const label = (x: number, y: number, txt: string, col: string): string => {
    const w = (txt.length * 0.52 + 0.6) * k, h = 1.25 * k, ox = x < BW / 2 ? 0.4 * k : -w - 0.4 * k, oy = y < BH / 2 ? 0.4 * k : -h - 0.4 * k;
    return `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(0.28 * k)}" fill="${col}"/><rect class="lbl" x="${f2(x + ox)}" y="${f2(y + oy)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(0.25 * k)}" fill="#ffffff" fill-opacity="0.92" stroke="${col}" stroke-width="${f2(0.08 * k)}"/>`
      + `<text x="${f2(x + ox + w / 2)}" y="${f2(y + oy + h * 0.72)}" font-size="${f2(0.85 * k)}" text-anchor="middle" fill="#222">${txt}</text>`;
  };
  const placedAt: Array<{ x: number; y: number }> = [];
  const free = (x: number, y: number): boolean => !placedAt.some((q) => Math.hypot(q.x - x, q.y - y) < 2.2);
  for (const p of o.pieces) {
    if (!p.poly?.length || p.parent || (p.cls && p.cls !== 'area')) continue;
    const v = p.poly.map(([x, y]) => ({ x: Number(x), y: Number(y), m: edge(Number(x), Number(y)) })).sort((a, b) => (a.m.dx + a.m.dy) - (b.m.dx + b.m.dy)).find((c) => free(c.x, c.y));
    if (!v) continue;
    placedAt.push(v);
    out.push(`<g data-measure="${esc(String(p.id))}">${label(v.x, v.y, `↔${fmtIn(v.m.dx)} ↕${fmtIn(v.m.dy)}`, '#1f5fa8')}</g>`);
  }
  for (const ob of o.objectives) {
    const m = edge(ob.x, ob.y);
    out.push(`<g data-measure-obj="${esc(String(ob.id))}">${label(ob.x, ob.y, `↔${fmtIn(m.dx)} ↕${fmtIn(m.dy)}`, '#a36a00')}</g>`);
  }
  out.push('</g>');
  return layer('measure', o.slot ?? 'over-labels', out.join(''));
}

/**
 * Engine models (a BoardView, board px) as layer models in inches, for the game and the what-if:
 * the alive models of `unitId`, or of every unit `owner` has when `unitId` is a player number.
 * The footprint's x half-extent is the larger semi-axis (an oval or rectangle at any rotation
 * reaches at most that far), so a ring never falls short of a base.
 */
export function layerModels(view: BoardView, which: string | number): LayerModel[] {
  const ms: ModelView[] = typeof which === 'number' ? view.units.filter((u) => u.owner === which).flatMap((u) => u.models) : (view.units.find((u) => u.id === which)?.models ?? []);
  return ms.filter((m) => m.alive).map((m) => {
    const b = m.base;
    const fp = b.type === 'circular' ? { r: b.r / PX_PER_INCH } : b.type === 'oval' ? { rx: Math.max(b.rx, b.ry) / PX_PER_INCH, ry: Math.min(b.rx, b.ry) / PX_PER_INCH } : { hw: Math.hypot(b.length, b.width) / 2 / PX_PER_INCH };
    return { x: m.x / PX_PER_INCH, y: m.y / PX_PER_INCH, fp };
  });
}
