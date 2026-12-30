// Guides for moving: places that are often worth a look, worked out from the danger map. They only add places to the
// list. They never score one, and never take another place off the list (.llm/new-ai-phase-models.md, addition 3).
import { SAFE, dangerMap, gridOf } from '../facts/danger.ts';
import { dist, moveBase, PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import { bodyGap, brawl, covered, engaged, gunsAt, small, volley } from '../facts/threat.ts';
import { centre, isAircraft, isBig, onTable } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import type { MoveSpot } from '../placement/index.ts';
import { mine } from './shared.ts';
import type { Look } from './types.ts';

export interface Guide extends MoveSpot { readonly guide: string }

/** Share of the unit the enemy's guns are expected to take next turn if it keeps quiet there, for each cell of the board. */
export function riskMap(look: Look, b: Body, foes: readonly Body[]): Float32Array {
  const { table } = look.world;
  const grid = gridOf(table);
  const out = new Float32Array(grid.w * grid.h);
  const hides = !b.revealed && small(b);
  const m = b.models[0];
  const dark = new Int8Array(out.length).fill(-1);
  const inDark = (c: number): boolean => { if (dark[c] < 0) dark[c] = table.inTerrain(moveBase(m.base, grid.middle(c)), !hides) ? 1 : 0; return dark[c] === 1; };
  const friends = mine(look).filter((x) => x.id !== b.id);
  for (const f of foes) {
    // 10.06: a unit that is fighting one of our others shoots nobody else, unless it is a MONSTER or VEHICLE
    if (f.stats.ranged.length === 0 || (!isBig(f) && friends.some((x) => engaged(f, x)))) continue;
    const map = dangerMap(f, table);
    const by: number[] = [];
    for (let c = 0; c < out.length; c++) {
      const q = map[c];
      if (q === SAFE || (q > 16 && hides && inDark(c))) continue; // 13.09: not seen from more than 15"
      out[c] += by[q] ??= Math.min(1, volley(f, b, Math.max(0, q - 1), false).mean / Math.max(1, b.wounds));
    }
  }
  return out;
}

/** `grid`: the places on the list already (for a single model on foot: the only ones it has a way to). */
export function guides(look: Look, b: Body, cap: number, grid: readonly MoveSpot[], foes: readonly Body[]): Guide[] {
  if (foes.length === 0 || isAircraft(b)) return [];
  const { table } = look.world;
  const cells = gridOf(table);
  const risk = riskMap(look, b, foes);
  const at = centre(b);
  const lead = b.models[0].base;
  // finer than the list: every inch
  const spots: MoveSpot[] = grid.some((s) => s.route) ? [...grid] : [];
  if (spots.length === 0) for (let i = -Math.ceil(cap); i <= cap; i++) for (let j = -Math.ceil(cap); j <= cap; j++) {
    const p = { x: at.x + i * PX, y: at.y + j * PX };
    if (Math.hypot(i, j) <= cap && p.x > lead.r && p.y > lead.r && p.x < table.width - lead.r && p.y < table.height - lead.r) spots.push({ at: p });
  }
  if (spots.length === 0) return [];
  const e = lead.r * 0.7;
  const riskAt = (p: Pt): number => Math.max(risk[cells.cell(p.x, p.y)], risk[cells.cell(p.x - e, p.y - e)], risk[cells.cell(p.x + e, p.y - e)], risk[cells.cell(p.x - e, p.y + e)], risk[cells.cell(p.x + e, p.y + e)]);
  const all = spots.map((s) => ({ s, r: riskAt(s.at), foe: Math.min(...foes.map((f) => dist(centre(f), s.at))) / PX }));
  const out: Guide[] = [];
  /** The place with the lowest price; `null`: does not qualify. */
  const pick = (guide: string, price: (x: (typeof all)[number]) => number | null, more: Partial<MoveSpot> = {}): void => {
    let top: (typeof all)[number] | null = null;
    let low = Infinity;
    for (const x of all) { const v = price(x); if (v !== null && v < low) { low = v; top = x; } }
    if (top) out.push({ ...top.s, ...(top.s.route ? {} : more), guide });
  };
  const SAFELY = 0.03;
  const safe = (p: Pt): boolean => riskAt(p) <= SAFELY;
  // as far forward as it can be and still out of sight after the enemy has moved
  pick('safe, closest to the enemy', (x) => (x.r <= SAFELY ? x.foe : null), { only: safe });
  const goals = table.objectives.filter((o) => o.home !== b.owner);
  pick('safe, closest to an objective', (x) => (x.r <= SAFELY && goals.length > 0 ? Math.min(...goals.map((o) => dist(o.at, x.s.at))) : null), { only: safe });
  // out of sight of the one enemy that hurts most
  let worst: Body | null = null;
  let most = 0;
  for (const f of foes) if (f.stats.ranged.length > 0) { const v = volley(f, b, 12, false).mean; if (v > most) { most = v; worst = f; } }
  if (worst) { const map = dangerMap(worst, table); pick(`out of reach of the worst enemy`, (x) => (map[cells.cell(x.s.at.x, x.s.at.y)] === SAFE ? x.foe : null), { only: (p) => map[cells.cell(p.x, p.y)] === SAFE }); }
  // on an objective, where it is shot at least
  for (const o of table.objectives) if (dist(o.at, at) < (cap + 6) * PX) pick('on an objective, in the least danger', (x) => (table.toObjective(moveBase(lead, x.s.at), o) <= 0 ? x.r * 100 + x.foe * -0.01 : null));
  // shooting: the targets it can do most to, by the share of the target it is expected to destroy times the target's points
  const range = Math.max(0, ...b.stats.ranged.map((x) => x.weapon.range));
  if (range > 0) {
    const friends = mine(look).filter((x) => x.id !== b.id);
    const sights = foes.map((f) => {
      const c = centre(f);
      const dark = covered(f, table);
      const hides = dark && !f.revealed && small(f);
      // 04.02, 17.03: a target one of our others is fighting is out of bounds this turn, a MONSTER or VEHICLE is harder to hit
      const guns = gunsAt(b, f, friends.some((x) => engaged(x, f)) ? 'held' : 'free');
      const row = cells.row(cells.cell(c.x, c.y));
      const edges = f.models[0].base.r + lead.r;
      const by: number[] = [];
      /** What a volley from this far (inches, base to base) is worth: half range counts, cover too, and 13.09 for a hidden target. */
      const value = (inches: number): number => { const q = Math.max(0, Math.round(inches * 2)); return inches > range || (hides && inches > 15) ? 0 : (by[q] ??= Math.min(1, volley(b, f, q / 2, dark, guns ?? 'all').mean / Math.max(1, f.wounds)) * f.stats.points); };
      const from = (p: Pt): number => (guns !== null && row[cells.cell(p.x, p.y)] === 1 ? value((dist(c, p) - edges) / PX) : 0);
      return { c, value, from, edges, top: Math.max(...all.map((x) => from(x.s.at))) };
    });
    for (const t of [...sights].sort((x, y) => y.top - x.top).slice(0, 3)) if (t.top > 0) {
      pick('shoots for the most damage', (x) => { const v = t.from(x.s.at); return v > 0 ? -v + x.r : null; });
      pick('shoots from the least danger', (x) => { const v = t.from(x.s.at); return v > 0 ? x.r * 100 - v * 0.01 : null; });
    }
    // out of sight now, and one move away from a clear shot at a target that matters (where it stands now)
    const next = sights.map((t) => ({ ...t, best: t.value(0) })).sort((x, y) => y.best - x.best).slice(0, 3);
    const quiet = all.filter((x) => x.r <= SAFELY);
    for (const t of next) if (t.best > 0 && quiet.length > 0) {
      const seen = cells.seenFrom([cells.cell(t.c.x, t.c.y)], Math.ceil(range + t.edges / PX));
      pick('hidden now, clear shot next turn', (x) => {
        if (x.r > SAFELY) return null;
        let q = SAFE;
        for (const c of cells.reachFrom(cells.cell(x.s.at.x, x.s.at.y), b)) if (seen[c] < q) q = seen[c];
        const v = q === SAFE ? 0 : t.value(Math.max(0, q - t.edges / PX));
        return v > 0 ? -v + dist(t.c, x.s.at) / PX * 0.01 : null;
      }, { only: safe });
    }
  }
  // ready to charge next turn, waiting where it is shot at least
  if (b.stats.melee.length > 0) {
    const prey = foes.filter((f) => !isAircraft(f)).map((f) => ({ f, v: (Math.min(1, brawl(b, f).mean / Math.max(1, f.wounds)) * f.stats.points) })).sort((x, y) => y.v - x.v).slice(0, 2);
    for (const { f, v } of prey) if (v > 0) { const c = centre(f); pick('waits to charge next turn', (x) => { const d = dist(c, x.s.at) / PX - f.models[0].base.r / PX; return d <= b.stats.move + 8 && d > 3 ? x.r * 100 + d * 0.05 : null; }, { only: (p) => riskAt(p) <= Math.max(SAFELY, 0.3) }); }
  }
  // between the friend that is worth most and the enemy that wants to charge it
  const threat = foes.filter((f) => !isAircraft(f) && f.stats.melee.length > 0);
  let ward: { p: Pt; v: number } | null = null;
  for (const m of mine(look)) if (onTable(m) && m.id !== b.id && m.stats.points > b.stats.points) for (const f of threat) {
    const g = bodyGap(m, f) / PX;
    if (g > f.stats.move + 9 || g < 4) continue;
    const v = m.stats.points * Math.min(1, brawl(f, m).mean / Math.max(1, m.wounds));
    if (ward && ward.v >= v) continue;
    const [p, q] = [centre(m), centre(f)];
    const k = Math.min(0.5, (m.models[0].base.r + 3 * PX) / Math.max(1, dist(p, q)));
    ward = { v, p: { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k } };
  }
  if (ward) { const { p } = ward; pick('in the way of a charge', (x) => { const d = dist(p, x.s.at) / PX; return d < 4 ? d : null; }, { loose: true }); }
  // spread out over an objective
  if (b.models.length > 2) pick('spread out on an objective', (x) => { const d = Math.min(...goals.map((o) => dist(o.at, x.s.at))) / PX; return d < 5 ? d + x.r * 5 : null; }, { loose: true });
  return out;
}
