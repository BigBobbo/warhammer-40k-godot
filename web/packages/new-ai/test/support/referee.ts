// An independent referee: it watches every action the game accepted and checks the result against the published
// 11th edition core rules (wahapedia.ru/wh40k11ed). It reads positions and datasheets from the game state, keeps its
// own record of who did what, and uses its own geometry (shapes.ts). It never asks the engine whether something is legal.
import { dist, gap, inside, overlaps, shapeOf, sweeps, toSegment, polygonGap } from './shapes.ts';
import type { P, Shape } from './shapes.ts';
import { ALWAYS, ALWAYS_TACTICAL, DOCTRINES, EARLY, OWN_LEGS, PLAYS, printed, UPGRADES } from './allowances.ts';
import type { Gives } from './allowances.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
type Seat = 1 | 2;

const PX = 40;
const W = 44;
const H = 60;
/** Positions are stored as 32-bit floats and rounded to pixels in places: 0.03" is the allowance for that. */
const E = 0.03;
const ENGAGED = 2;
const DEPLOYED = (u: Dict): boolean => u.status !== 0 && u.status !== 7 && !u.embarked_in;

interface Man { readonly unit: string; readonly id: string; readonly model: Dict; readonly s: Shape }
/** A unit as the rules see it: an Attached unit (19.01) is one unit. */
interface Squad { readonly id: string; readonly parts: Dict[]; readonly owner: Seat; readonly men: Man[]; readonly words: ReadonlySet<string> }

interface Record_ { moved?: string; advanced?: boolean; fellBack?: boolean; arrived?: boolean; out?: string; charged?: boolean; shot?: number; noCharge?: boolean; roll?: number; /** Stratagems used on it this turn. */ plays?: Gives[] }
interface Leg extends P { readonly rot?: number }
interface Going { type: 'normal' | 'advance' | 'fall_back'; from: Map<string, Leg[]>; engaged: boolean; calistus?: boolean; /** 21.03 */ skies?: boolean; }

const at = (p: Dict): P => (Array.isArray(p) ? { x: Number(p[0]) / PX, y: Number(p[1]) / PX } : { x: Number(p.x) / PX, y: Number(p.y) / PX });

/** How many of `gun` each model has, from the list: a lone model all of them, in a squad an equal share of two or more each. */
function copies(u: Dict, gun: string): number {
  const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  let total = 0;
  for (const part of ((u.meta.wargear ?? []) as string[]).flatMap((w) => String(w).split(','))) {
    const m = /^\s*(\d+)x\s+(.+?)\s*$/.exec(part);
    if (m && plain(m[2]!) === plain(gun)) total += Number(m[1]);
  }
  const n = (u.models as Dict[]).length;
  return n <= 1 ? Math.max(1, total) : total >= 2 * n && total % n === 0 ? total / n : 1;
}

export class Referee {
  readonly breaches: string[] = [];
  readonly checked: Record<string, number> = {};
  private units: Dict = {};
  private doctrines: Record<Seat, { key: string; used: Record<string, number> }> = { 1: { key: '', used: {} }, 2: { key: '', used: {} } };
  private turn = '';
  private phase = -1;
  private did = new Map<string, Record_>();
  private going = new Map<string, Going>();
  private hero: Dict = {};
  private rolls = new Map<string, number>();
  private readonly walls: { pts: P[]; low: boolean }[];
  private readonly zones: Record<number, P[]>;

  private readonly detachments: Record<number, string[]>;

  private readonly goals: Record<string, { at: P; areas: P[][] }>;

  constructor(state: Dict) {
    this.walls = ((state.board.terrain_features ?? []) as Dict[])
      .filter((f) => f.piece_class === 'feature' && f.category === 'dense')
      .map((f) => ({ pts: ((f.polygon?.data ?? f.polygon) as Dict[]).map((p) => at(p)), low: Number(f.height_inches) <= 2 }));
    this.zones = Object.fromEntries((state.board.deployment_zones as Dict[]).map((z) => [Number(z.player), (z.poly as Dict[]).map((p) => ({ x: Number(p.x), y: Number(p.y) }))]));
    const area = (id: string): P[][] => ((state.board.terrain_features ?? []) as Dict[]).filter((f) => String(f.id) === id).map((f) => ((f.polygon?.data ?? f.polygon) as Dict[]).map((p) => at(p)));
    this.goals = Object.fromEntries(((state.board.objectives ?? []) as Dict[]).map((o) => [String(o.id), { at: at(o.position), areas: ((o.source_pieces ?? []) as unknown[]).flatMap((id) => area(String(id))) }]));
    this.detachments = Object.fromEntries([1, 2].map((p) => [p, (state.factions?.[p]?.detachments ?? []) as string[]]));
    this.turn = `${state.meta.battle_round}:${state.meta.active_player}`;
    this.phase = state.meta.phase;
    this.remember(state);
  }

  private remember(s: Dict): void {
    this.units = structuredClone(s.units);
    const c = s.phase_state.charge ?? {};
    this.hero = structuredClone(c.heroic_intervention_pending_charge ?? {});
    for (const [id, x] of Object.entries((c.pending_charges ?? {}) as Dict)) if (x.dice_rolls) this.rolls.set(this.rootOf(id), (x.dice_rolls as number[]).reduce((t, d) => t + d, 0));
  }

  /** Call after every action the game accepted. */
  saw(action: Dict, state: Dict): void {
    const now = `${state.meta.battle_round}:${state.meta.active_player}`;
    const was = this.squads(this.units);
    const is = this.squads(state.units);
    this.check(action, state, was, is);
    this.board(action, was, is);
    if (now !== this.turn) {
      this.turn = now;
      this.did.clear();
      this.going.clear();
      this.rolls.clear();
      this.endOfTurn(is, action);
    }
    if (state.meta.phase !== this.phase) { this.phase = state.meta.phase; for (const d of this.did.values()) d.shot = 0; }
    for (const seat of ['1', '2']) if (Number(state.players[seat].cp) < 0) this.breach(action, 'Command points below 0');
    this.remember(state);
  }

  private breach(a: Dict, what: string): void {
    const who = a.actor_unit_id ?? a.unit_id ?? '';
    this.breaches.push(`[round ${this.turn}] ${a.type} ${who}: ${what}`);
  }

  private ok(rule: string, good: boolean, a: Dict, what: () => string): void {
    this.checked[rule] = (this.checked[rule] ?? 0) + 1;
    if (!good) this.breach(a, `${rule} ${what()}`);
  }

  private log(id: string): Record_ {
    let r = this.did.get(id);
    if (!r) this.did.set(id, (r = {}));
    return r;
  }

  private squads(units: Dict): Map<string, Squad> {
    const out = new Map<string, Squad>();
    for (const u of Object.values(units) as Dict[]) {
      const root = u.attached_to ? units[u.attached_to] : u;
      if (!root || !DEPLOYED(root)) continue;
      const men = (u.models as Dict[]).filter((m) => m.alive !== false && m.position && !(m.position.x === 0 && m.position.y === 0)).map((m) => ({ unit: u.id, id: String(m.id), model: m, s: shapeOf(m) }));
      const q = out.get(root.id);
      if (q) { q.parts.push(u); q.men.push(...men); for (const k of u.meta.keywords) (q.words as Set<string>).add(k); }
      else out.set(root.id, { id: root.id, parts: [u], owner: root.owner, men, words: new Set(u.meta.keywords as string[]) });
    }
    for (const [k, q] of out) if (q.men.length === 0) out.delete(k);
    return out;
  }

  private rootOf(id: string): string { return this.units[id]?.attached_to ?? id; }

  private gapTo(a: Squad, b: Squad): number {
    let best = Infinity;
    for (const x of a.men) for (const y of b.men) if (dist(x.s.c, y.s.c) - x.s.r - y.s.r < best) best = Math.min(best, gap(x.s, y.s));
    return best;
  }

  private foes(q: Squad, all: Map<string, Squad>): Squad[] { return [...all.values()].filter((x) => x.owner !== q.owner); }

  /** 03.04; an AIRCRAFT does not hold others in place (23.02). */
  private engagedWith(q: Squad, all: Map<string, Squad>, slack = 0): string[] {
    return this.foes(q, all).filter((f) => this.gapTo(q, f) <= ENGAGED + slack).map((f) => f.id);
  }

  /** 03.03, 03.02: one group, each model within 2" of another and 9" of every other. */
  private coherent(q: Squad, slack = E): boolean {
    if (q.men.length < 2) return true;
    const seen = new Set([0]);
    const todo = [0];
    while (todo.length > 0) {
      const i = todo.pop()!;
      q.men.forEach((m, j) => { if (!seen.has(j) && gap(q.men[i].s, m.s) <= 2 + slack) { seen.add(j); todo.push(j); } });
    }
    return seen.size === q.men.length && q.men.every((a) => q.men.every((b) => gap(a.s, b.s) <= 9 + slack));
  }

  private big(w: { has(k: string): boolean }): boolean { return w.has('MONSTER') || w.has('VEHICLE'); }
  private walker(w: { has(k: string): boolean }): boolean { return ['INFANTRY', 'BEASTS', 'SWARM', 'MOBILE'].some((k) => w.has(k)); }

  /** Whatever happened: no model that changed place may stand on another, off the table or in a wall. */
  private board(a: Dict, was: Map<string, Squad>, is: Map<string, Squad>): void {
    if (/^(BEGIN|STAGE|SET_SCOUT|RESET|UNDO)/.test(a.type)) return; // still on the move
    const old = new Map([...was.values()].flatMap((q) => q.men.map((m) => [`${m.unit}:${m.id}`, m] as const)));
    const everyone = [...is.values()].flatMap((q) => q.men);
    for (const q of is.values()) for (const m of q.men) {
      const o = old.get(`${m.unit}:${m.id}`);
      if (o && dist(o.s.c, m.s.c) < 0.001) continue;
      this.ok('03.01 on the table', m.s.pts.every((p) => p.x >= -E && p.y >= -E && p.x <= W + E && p.y <= H + E), a, () => `${m.unit} ${m.id} is over the edge`);
      const hit = everyone.find((x) => x !== m && overlaps(m.s, x.s, 0.04));
      this.ok('03.01 not on another model', !hit, a, () => `${m.unit} ${m.id} stands on ${hit?.unit} ${hit?.id}`);
      this.ok('13.06 not in a wall', !this.walls.some((w) => sweeps(m.model, m.s.c, m.s.c, Number(m.model.rotation ?? 0), w.pts, 0.04)), a, () => `${m.unit} ${m.id} stands in a wall`);
    }
  }

  /** One model's path: length, enemy models and walls in the way. */
  private path(a: Dict, q: Squad, unit: string, model: Dict, pts: readonly Leg[], end: number, max: number, was: Map<string, Squad>, o: { past?: 'light' | 'all'; /** 21.03: over walls too */ over?: boolean; move: string }): void {
    const key = `${unit} ${model.id}`;
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
    this.ok(`${o.move} distance`, len <= max + E, a, () => `${key} went ${len.toFixed(2)}" of ${max}"`);
    for (let i = 1; i < pts.length; i++) {
      const rot = pts[i].rot ?? end;
      // 03: a move is straight lines and rotations in any order, so a model may turn before the line or after it
      const turns = [...new Set([rot, pts[i - 1].rot ?? rot])];
      const blocked = (poly: readonly P[]): boolean => turns.every((t) => sweeps(model, pts[i - 1], pts[i], t, poly, 0.06));
      for (const f of this.foes(q, was)) {
        if (f.words.has('AIRCRAFT') || o.past === 'all' || (o.past === 'light' && !this.big(f.words))) continue;
        for (const m of f.men) {
          // further from the path than both bases reach: clear without the exact test
          const clear = toSegment(m.s.c, pts[i - 1], pts[i]) >= m.s.r + shapeOf(model, pts[i], rot).r;
          this.ok('03.01 not through enemies', clear || !blocked(m.s.pts), a, () => `${key} went through ${f.id}`);
        }
      }
      if (o.over || this.walker(q.words) || this.gives(q).mobile) continue;
      this.ok('13.06 not through walls', !this.walls.some((w) => !w.low && blocked(w.pts)), a, () => `${key} went through a wall`);
    }
  }

  private bears(u: Dict, name: RegExp): boolean {
    return ((u.meta.enhancements ?? []) as unknown[]).some((e) => name.test(typeof e === 'string' ? e : String((e as Dict)?.name)));
  }

  private fervent(u: Dict): boolean {
    return ((u.meta.abilities ?? []) as unknown[]).some((x) => /^fervour of the ancients$/i.test(typeof x === 'string' ? x : String((x as Dict)?.name)));
  }

  /** What rules in force all game and the stratagems used on it this turn give the unit. */
  private gives(q: Squad): Required<Gives> {
    const out: Required<Gives> = { mobile: false, rush: false, assault: false, backShoot: false, backCharge: false, close: false, plus: 0, range: 0, advance: 0, charge: 0, six: false, pile: 3, consolidate: 3 };
    const add = (g: Gives): void => {
      for (const k of ['mobile', 'rush', 'assault', 'backShoot', 'backCharge', 'six', 'close'] as const) out[k] ||= g[k] ?? false;
      for (const k of ['plus', 'advance', 'charge', 'range'] as const) out[k] += g[k] ?? 0;
      for (const k of ['pile', 'consolidate'] as const) out[k] = Math.max(out[k], g[k] ?? 0);
    };
    // a unit with a leader has the keywords of both (02.05.01, 19.03)
    for (const g of ALWAYS) if (this.fits(q, g)) add(g);
    for (const g of UPGRADES) if (q.parts.some((u) => this.bears(u, g.name))) add(g);
    for (const g of this.log(q.id).plays ?? []) add(g);
    for (const g of this.sheet(q)) add(g);
    // Blitz Brigade and Brute Bosses, Blitzboss: the TRANSPORT (not a WALKER) the WARBOSS is embarked in has "+2" M."
    if (!q.words.has('WALKER') && (Object.values(this.units) as Dict[]).some((u) => u.embarked_in === q.id && this.bears(u, /^blitzboss$/i))) add({ plus: 2 });
    // Fervour of the Ancients (Venerable Dreadnought): "Friendly Space Wolves units within 6" of this unit: Have +1 to advance rolls. Have +1 to charge rolls."
    if (q.words.has('SPACE WOLVES') && !q.parts.some((u) => this.fervent(u)) && (Object.values(this.units) as Dict[]).some((u) => u.owner === q.owner && DEPLOYED(u) && this.fervent(u))) add({ advance: 1, charge: 1 });
    // Encircling Jaws (Saga of the Great Wolf): with the assault doctrine, not MONSTER/VEHICLE: "+1 to advance rolls and charge rolls"
    if (this.detachments[q.owner].includes('Saga of the Great Wolf') && !this.big(q.words) && this.doctrine(q, 'assault')) add({ advance: 1, charge: 1 });
    // Dakka! Dakka! Dakka! (Shoota Boyz), ORKS INFANTRY: "While this unit is riled up, +3" R."
    if (this.fits(q, { in: 'Shoota Boyz', who: ['INFANTRY'] }) && q.parts.some((u) => u.flags?.waaagh_active || this.bears(u, /^mekwaaagh! mastermind$/i) || /"super runts"/i.test(JSON.stringify(u.meta.abilities ?? [])))) /* Zodgrod Wortsnagga, Super Runts: "This unit is riled up." */ add({ range: 3 });
    // Salvus (Aquilan Shield), readied units: "Your unit's ranged attacks have +6" R."
    if (this.detachments[q.owner].includes('Aquilan Shield') && q.words.has('ADEPTUS CUSTODES') && q.parts.some((u) => u.flags?.cus11e_katah_last === 'salvus')) add({ range: 6 });
    return out;
  }

  /** What the abilities on the datasheets of the unit's models say. */
  private sheet(q: Squad): ReturnType<typeof printed>[] {
    return q.parts.flatMap((u) => ((u.meta.abilities ?? []) as unknown[]).filter((x) => typeof x === 'object' && x !== null).map((x) => printed(String((x as Dict).name), String((x as Dict).description ?? ''))));
  }

  private fits(q: Squad, g: { in: string; who?: readonly string[] }): boolean {
    return this.detachments[q.owner].includes(g.in) && (!g.who || g.who.some((k) => q.words.has(k)));
  }

  /** 03.01.01: "if different models in the moving unit have different M characteristics, the maximum distance for that move will be different for those models". */
  private moveOf(q: Squad, unit: string): number {
    const u = q.parts.find((x) => x.id === unit)!;
    return Number(u.meta.stats.move) + (this.bears(u, OWN_LEGS) ? 2 : 0);
  }

  private check(a: Dict, state: Dict, was: Map<string, Squad>, is: Map<string, Squad>): void {
    const id = this.rootOf(String(a.actor_unit_id ?? a.unit_id ?? ''));
    const before = was.get(id);
    const after = is.get(id);
    const p = (a.payload ?? {}) as Dict;
    const round = Number(state.meta.battle_round);
    const settle = (rule: string, q: Squad | undefined): void => { if (q) this.ok('03.03 coherency', this.coherent(q), a, () => `${rule}: not in coherency`); };
    const aloof = (rule: string, q: Squad | undefined, d: number): void => {
      if (!q) return;
      for (const f of this.foes(q, is)) this.ok(rule, this.gapTo(q, f) > d - E, a, () => `${this.gapTo(q, f).toFixed(2)}" from ${f.id}`);
    };
    switch (a.type) {
      case 'DEPLOY_UNIT':
        if (after) this.ok('deploy in own zone', this.infiltrates(after, is) || after.men.every((m) => m.s.pts.every((x) => this.inZone(x, after.owner))), a, () => 'outside the zone');
        settle('deploy', after);
        aloof('03.02 set up unengaged', after, ENGAGED);
        break;
      case 'CONFIRM_SCOUT_MOVE':
        if (!before || !after) break;
        for (const m of after.men) {
          // by its own name, by a line on the datasheet ("This unit has Scouts 6"."), or given to a unit by Caanok Var (Cerebrex Logic Engine)
          const given = after.words.has('INFANTRY') && (Object.values(this.units) as Dict[]).some((u) => u.owner === after.owner && ((u.meta.abilities ?? []) as Dict[]).some((k) => /^cerebrex logic engine$/i.test(String(k?.name)))) ? 6 : 0;
          // enhancements that say "This unit has Scouts X": for the whole unit
          const gift = after.parts.some((u) => this.bears(u, /^(minefield detail|spearpoint war leader|zealous vanguard|prescient flash)$/i)) ? 6 : after.parts.some((u) => this.bears(u, /^relentless advance$/i)) ? 5 : 0;
          const x = Math.max(given, gift, Math.min(...after.parts.map((u) => Math.max(0, ...((u.meta.abilities ?? []) as Dict[]).map((k) => Number(/Scouts (\d+)/.exec(String(k?.name))?.[1] ?? /has Scouts (\d+)/.exec(String(k?.description))?.[1] ?? 0))))));
          const from = this.going.get(id)?.from.get(`${m.unit}:${m.id}`)?.[0];
          if (from) this.ok('24.32 scout distance', dist(from, m.s.c) <= x + E, a, () => `${m.id} went ${dist(from, m.s.c).toFixed(2)}"`);
        }
        settle('scout', after);
        aloof('24.32 scout ends 8" away', after, 8);
        this.going.delete(id);
        break;
      case 'BEGIN_SCOUT_MOVE':
        if (before) this.going.set(id, { type: 'normal', engaged: false, from: new Map(before.men.map((m) => [`${m.unit}:${m.id}`, [m.s.c]])) });
        break;
      case 'BEGIN_NORMAL_MOVE':
      case 'BEGIN_ADVANCE':
      case 'BEGIN_FALL_BACK': {
        if (!before) break;
        const type = a.type === 'BEGIN_ADVANCE' ? 'advance' : a.type === 'BEGIN_FALL_BACK' ? 'fall_back' : 'normal';
        const held = this.engagedWith(before, was, -E).filter((f) => !was.get(f)!.words.has('AIRCRAFT'));
        const r = this.log(id);
        if (type === 'fall_back') this.ok('09.07 falls back when engaged', this.engagedWith(before, was, E).length > 0, a, () => 'was not engaged');
        else this.ok('09.05/09.06 moves when unengaged', held.length === 0, a, () => `engaged with ${held.join(', ')}`);
        this.ok('09.02 one move', !r.moved || r.moved === type, a, () => `already made a ${r.moved} move`);
        this.ok('20.04 no move after arriving', !r.arrived, a, () => 'arrived this turn');
        this.ok('23.02 AIRCRAFT only arrive', !before.words.has('AIRCRAFT'), a, () => 'AIRCRAFT moved');
        r.moved = type;
        if (type === 'advance') r.advanced = true;
        if (type === 'fall_back') r.fellBack = true;
        this.going.set(id, { type, engaged: held.length > 0, skies: Boolean(p.take_to_skies), from: new Map(before.men.map((m) => [`${m.unit}:${m.id}`, [{ ...m.s.c, rot: Number(m.model.rotation ?? 0) }]])) });
        break;
      }
      case 'SELECT_COMBAT_DOCTRINE': {
        const seat = Number(a.player ?? this.turn.split(':')[1]) as Seat;
        const d = this.doctrines[seat];
        const key = String(a.doctrine_key);
        d.used[key] = (d.used[key] ?? 0) + 1;
        d.key = key;
        const more = DOCTRINES.filter((x) => this.detachments[seat].includes(x.in) && (!x.key || x.key === key)).length;
        this.ok('Combat Doctrines: each once per battle', d.used[key] <= 1 + more, a, () => `${key} for the ${d.used[key]}. time`);
        break;
      }
      case 'SKIP_COMBAT_DOCTRINE': this.doctrines[Number(a.player ?? this.turn.split(':')[1]) as Seat].key = ''; break;
      case 'USE_WINDOW_STRATAGEM': {
        // Martial Ka'tah (Adeptus Custodes army rule), CALISTUS: "Your Movement phase, when a friendly readied unit is selected
        // to move": that move goes through all types of model. A unit without the ability cannot use it
        const to = this.rootOf(String(a.target_unit_id ?? ''));
        const [g, u] = [this.going.get(to), was.get(to)];
        for (const g of PLAYS) if (g.id.test(String(a.stratagem_id)) && u && this.fits(u, g)) (this.log(to).plays ??= []).push(g);
        if (!/katah_calistus$/.test(String(a.stratagem_id)) || !u) break;
        const able = u.words.has('ADEPTUS CUSTODES') && u.parts.every((x) => ((x.meta.abilities ?? []) as Dict[]).some((y) => y.name === "Martial Ka'tah"));
        this.ok("Martial Ka'tah: CALISTUS", able && g !== undefined && !g.calistus && this.phase === 7 && u.owner === Number(state.meta.active_player), a, () => `${to}: not a unit that can use it now`);
        if (g) g.calistus = true;
        break;
      }
      case 'STAGE_MODEL_MOVE': {
        const g = this.going.get(id);
        const k = `${p.model_source_unit_id ?? id}:${p.model_id}`;
        if (g?.from.has(k)) g.from.get(k)!.push({ ...at(p.dest), rot: Number(p.rotation ?? 0) });
        break;
      }
      case 'RESET_UNIT_MOVE': {
        const g = this.going.get(id);
        if (g) for (const [k, v] of g.from) g.from.set(k, [v[0]]);
        break;
      }
      // a fall back that is called off before any model has moved: the unit stays where it is and has not fallen back
      case 'REMAIN_STATIONARY': {
        const g = this.going.get(id);
        const r = this.log(id);
        if (g?.type === 'fall_back' && r.moved === 'fall_back' && after && after.men.every((m) => { const v = g.from.get(`${m.unit}:${m.id}`); return v?.length === 1 && Math.hypot(v[0].x - m.s.c.x, v[0].y - m.s.c.y) < 0.01; })) {
          this.going.delete(id);
          r.moved = undefined;
          r.fellBack = false;
        }
        break;
      }
      case 'CONFIRM_UNIT_MOVE': {
        const g = this.going.get(id);
        if (!g || !before || !after) break;
        const active = (state.phase_state.movement?.active_moves ?? {})[id] ?? {};
        const d6 = Number(active.advance_roll ?? 0);
        const skies = Boolean(active.took_to_skies ?? g.skies); // the game forgets the move once it is done, unless a stratagem follows
        // 24.17 HOVER: "Each time this unit takes to the skies (21.03), do not subtract 2" from the maximum distance."
        const hovers = after.parts.every((u) => /"hover"/i.test(JSON.stringify([u.meta.abilities ?? [], u.meta.keywords ?? []])));
        const plus = this.gives(after);
        // the game keeps the roll with what is added to it
        if (g.type === 'advance') this.ok('09.06 one D6', d6 >= 1 && d6 <= 6 + plus.advance, a, () => `rolled ${d6}`);
        // Solar Watch, Talon Sortie: "Favoured ka'tah: Calistus. Additional Effect: Your unit has +2" M."
        const swift = g.calistus && this.detachments[after.owner].includes('Solar Watch') ? 2 : 0;
        const more = plus.plus + swift + (g.type === 'advance' ? (plus.six ? 6 + plus.advance : d6) : 0) - (skies && !hovers ? 2 : 0);
        for (const m of after.men) {
          const pts = g.from.get(`${m.unit}:${m.id}`);
          if (pts && pts.length > 1) this.path(a, after, m.unit, m.model, pts, Number(m.model.rotation ?? 0), this.moveOf(after, m.unit) + more, was, { move: `09 ${g.type}`, over: skies, past: skies || g.calistus || this.sheet(after).some((x) => x.through) || (g.type === 'fall_back' && active.fall_back_mode === 'desperate_escape') ? 'all' : this.big(after.words) && g.type !== 'fall_back' ? 'light' : undefined });
        }
        settle(g.type, after);
        aloof('09 ends unengaged', after, ENGAGED);
        this.going.delete(id);
        break;
      }
      case 'PLACE_REINFORCEMENT':
      case 'PLACE_RAPID_INGRESS_REINFORCEMENT': {
        if (!after) break;
        const deep = a.placement_type === 'deep_strike';
        const has = (re: RegExp): boolean => after.parts.every((u) => re.test(JSON.stringify([u.meta.abilities ?? [], u.meta.enhancements ?? []])));
        this.ok('20.03 from the second round', round >= 2 || after.parts.some((u) => this.bears(u, EARLY)) || this.sheet(after).some((g) => g.early)
          // High King of Fenris (Logan Grimnar): one Space Wolves unit's ingress move a turn "treat the current battle round number as being one higher"
          || (after.words.has('SPACE WOLVES') && (Object.values(state.units) as Dict[]).some((u) => u.owner === after.owner && ((u.meta.abilities ?? []) as Dict[]).some((x) => /^high king of fenris$/i.test(String(x?.name))))), a, () => `arrived in round ${round}`);
        if (deep) this.ok('24.09 every model has Deep Strike', has(/Deep Strike/) || (!after.words.has('VEHICLE') && after.parts.some((u) => this.bears(u, /^tellyporta boss$/i))) /* Bully Boyz: "This unit (excluding VEHICLE units) has Deep Strike." */, a, () => 'no Deep Strike');
        else {
          this.ok('20.04 within 6" of an edge', this.byEdge(after), a, () => 'not by one edge');
          if (round < 3) this.ok('20.04 not in the enemy zone before round 3', after.men.every((m) => !m.s.pts.some((x) => this.inZone(x, after.owner === 1 ? 2 : 1, -E))), a, () => 'in the enemy zone');
        }
        aloof('20.04 more than 8" from enemies', after, 8);
        settle('arrival', after);
        const r = this.log(id);
        r.arrived = true;
        break;
      }
      case 'CONFIRM_DISEMBARK': {
        if (!after) break;
        const ship = String(this.units[id]?.embarked_in ?? '');
        const from = was.get(ship);
        if (!from) break;
        const t = this.log(ship);
        // 18.06, 18.07: out of a transport that has moved (assault: may still charge) or advanced (shock: may not)
        const says = from.parts.flatMap((u) => ((u.meta.abilities ?? []) as Dict[]).map((x) => String(x?.description ?? ''))).join(' ');
        const brawlers = this.fits(from, { in: 'Blitz Brigade', who: ['WAGON'] });
        const assault = t.moved === 'normal' && (brawlers || /assault disembark move/i.test(says));
        const shock = t.advanced === true && /shock disembark move/i.test(says);
        const mode = assault ? 'assault' : t.moved || t.arrived ? 'rapid' : 'tactical';
        this.ok('18.04 not after an advance or fall back', (!t.advanced || shock) && !t.fellBack, a, () => `${ship} ${t.moved}`);
        const combat = after.parts.some((u) => u.flags?.battle_shocked) && mode === 'tactical';
        const reach = combat ? 6 : 3;
        for (const m of after.men) {
          const far = Math.max(...m.s.pts.map((x) => gap({ c: x, r: 0, round: false, pts: [x, x] }, from.men[0].s)));
          this.ok('18.04 wholly within reach of the transport', far <= reach + E, a, () => `${m.id} reaches ${far.toFixed(2)}" of ${reach}"`);
        }
        settle('disembark', after);
        if (!combat) aloof('03.02 set up unengaged', after, ENGAGED);
        const r = this.log(id);
        r.out = combat ? 'combat' : mode;
        if (r.out !== 'tactical' && r.out !== 'assault') r.noCharge = true;
        break;
      }
      case 'SHOOT': this.shoot(a, id, was, before); break;
      case 'DECLARE_CHARGE': {
        if (!before) break;
        const r = this.log(id);
        this.ok('11.02 not engaged', this.engagedWith(before, was, -E).length === 0, a, () => 'is engaged');
        this.ok('11.02 within 12" of an enemy', this.foes(before, was).some((f) => this.gapTo(before, f) <= 12 + E), a, () => 'no enemy within 12"');
        const may = this.gives(before);
        const rush = may.rush || before.parts.some((u) => u.flags?.effect_advance_and_charge || u.flags?.cus11e_sally_forth); // Sally Forth (Solar Watch): the unit chosen at the start of the Charge phase
        this.ok('11.02 no charge after advancing', !r.advanced || rush || this.doctrine(before, 'assault'), a, () => 'advanced');
        this.ok('11.02 no charge after falling back', !r.fellBack || may.backCharge || this.doctrine(before, 'tactical'), a, () => 'fell back');
        this.ok('18.04 no charge after a rapid or combat disembark', !r.noCharge, a, () => `disembarked (${r.out})`);
        this.ok('23.04 AIRCRAFT do not charge', !before.words.has('AIRCRAFT'), a, () => 'AIRCRAFT');
        this.ok('11.02 one charge a phase', !r.charged, a, () => 'already charged');
        r.charged = true;
        break;
      }
      case 'APPLY_CHARGE_MOVE':
      case 'APPLY_HEROIC_INTERVENTION_MOVE': this.charge(a, id, was, is, this.hero); break;
      case 'PILE_IN':
      case 'CONSOLIDATE': this.shuffle(a, id, was, is); break;
      default: break;
    }
  }

  /** Combat Doctrines (Space Marines army rule): "At the start of your Command phase, you can select one"; each once per battle. */
  private doctrine(q: Squad, which: 'assault' | 'devastator' | 'tactical'): boolean {
    const texts = (u: Dict): string[] => ((u.meta.abilities ?? []) as Dict[]).filter((x) => x && typeof x === 'object' && !/^combat doctrines$/i.test(String(x.name))).map((x) => String(x.description ?? ''));
    if (!q.parts.some((u) => ((u.meta.abilities ?? []) as unknown[]).some((x) => /combat doctrines/i.test(typeof x === 'string' ? x : String((x as Dict)?.name))))) return false;
    if (this.doctrines[q.owner].key === which || (which === 'tactical' && q.parts.some((u) => this.bears(u, ALWAYS_TACTICAL)))) return true;
    // Strategic Acumen (Captains): "select one combat doctrine to be active for this unit"; Codex Adept and the like: all of them
    if (q.parts.some((u) => texts(u).some((t) => /doctrines?\b[^.]*\b(?:active|for this unit)/i.test(t)))) return true;
    // Master Tactician, Author of the Codex, Damocles-class Uplink: another unit gives this one a doctrine
    return (Object.values(this.units) as Dict[]).some((u) => u.owner === q.owner && DEPLOYED(u) && (this.bears(u, /^damocles-class uplink$/i) || texts(u).some((t) => /friendly[^•]*doctrine/i.test(t))));
  }


  private inZone(p: P, seat: Seat, slack = E): boolean {
    const z = this.zones[seat];
    const near = Math.min(...z.map((q, i) => toSegment(p, q, z[(i + 1) % z.length])));
    return inside(p, z) ? slack >= 0 || near > -slack : slack > 0 && near <= slack;
  }

  /** 24.20: "if every model in a unit has this ability, it can be set up anywhere on the battlefield that is more than 8" horizontally from your opponent's deployment zone and all enemy units." */
  private infiltrates(q: Squad, is: Map<string, Squad>): boolean {
    const theirs = this.zones[q.owner === 1 ? 2 : 1];
    return q.parts.every((u) => /infiltrators/i.test(JSON.stringify([u.meta.abilities ?? [], u.meta.enhancements ?? []])) || this.bears(u, /^blackwing shroud$/i))
      && q.men.every((m) => polygonGap(m.s.pts, theirs) > 8 - E) && this.foes(q, is).every((f) => this.gapTo(q, f) > 8 - E);
  }

  private byEdge(q: Squad): boolean {
    // 03.02.02: a base too big to fit wholly within 6" of an edge has to touch it
    return q.men.every((m) => {
      const within = (f: (p: P) => number): boolean => Math.max(...m.s.pts.map(f)) <= 6 + E;
      const touch = (f: (p: P) => number): boolean => 2 * m.s.r > 6 && Math.min(...m.s.pts.map(f)) <= 0.05;
      return [(p: P) => p.x, (p: P) => W - p.x, (p: P) => p.y, (p: P) => H - p.y].some((f) => within(f) || touch(f)) || m.s.pts.every((p) => Math.min(p.x, W - p.x, p.y, H - p.y) <= 6 + E);
    });
  }

  private shoot(a: Dict, id: string, was: Map<string, Squad>, q: Squad | undefined): void {
    if (!q) return;
    const r = this.log(id);
    this.ok('10.02 one shooting a phase', !r.shot, a, () => 'already shot');
    const may = this.gives(q);
    r.shot = 1;
    this.ok('09.07 no shooting after falling back', !r.fellBack || may.backShoot || this.doctrine(q, 'tactical'), a, () => 'fell back');
    // measuring slack: what forbids counts only when surely engaged, what allows also when engaged by a hair
    const held = this.engagedWith(q, was, -E);
    const reached = this.engagedWith(q, was, E);
    // how many guns of each name each model has aimed (04.01: a model with several of one gun aims each)
    const used = new Map<string, number>();
    const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
    for (const x of (a.payload?.assignments ?? []) as Dict[]) {
      const t = was.get(this.rootOf(String(x.target_unit_id)));
      if (!t) { this.breach(a, `10.02 target ${x.target_unit_id} is not on the table`); continue; }
      this.ok('10.02 shoots an enemy', t.owner !== q.owner, a, () => t.id);
      // "<character>~<id>": an attached character's own weapon of a name the unit has as well (LEADER-WEAPON)
      const [whose, wid] = String(x.weapon_id).includes('~') ? String(x.weapon_id).split('~') as [string, string] : ['', String(x.weapon_id)];
      const isIt = (w: Dict): boolean => /ranged/i.test(w.type) && slug(`${w.name}ranged`) === slug(wid);
      const armed = q.parts.filter((u) => (whose === '' || u.id === whose) && ((u.meta.weapons ?? []) as Dict[]).some(isIt));
      const gun = ((armed[0]?.meta.weapons ?? []) as Dict[]).find(isIt);
      if (!gun) { this.breach(a, `no such ranged weapon: ${x.weapon_id}`); continue; }
      const rules = `${gun.special_rules ?? ''} ${JSON.stringify(gun.abilities ?? [])}`.toLowerCase();
      const reach = Number(gun.range) + may.range;
      // a bare model id is one of the unit itself; its leader's models are written unit:model
      const bare = armed.some((u) => u.id === id) ? id : armed[0]?.id;
      const shooters = q.men.filter((m) => armed.some((u) => u.id === m.unit) && ((m.unit === bare && (x.model_ids as string[]).includes(m.id)) || (x.model_ids as string[]).includes(`${m.unit}:${m.id}`)));
      this.ok('04 the shooters are alive and there', shooters.length > 0, a, () => `${x.weapon_id}: ${x.model_ids}`);
      for (const m of shooters) {
        const d = Math.min(...t.men.map((f) => gap(m.s, f.s)));
        this.ok('04.02 in range', d <= reach + E, a, () => `${x.weapon_id} ${m.id} at ${d.toFixed(1)}" of ${reach}"`);
        const name = String(gun.name).split(' – ')[0]!;
        const k = `${m.unit}:${m.id}:${name}`;
        // `counted`: the ids name one gun each; otherwise a model named once stands for all it has of it
        const named = x.counted ? (x.model_ids as string[]).filter((i) => i === `${m.unit}:${m.id}` || (m.unit === bare && i === m.id)).length : 1;
        used.set(k, (used.get(k) ?? 0) + named);
        this.ok('04.01 a weapon shoots once, with one of its profiles', used.get(k)! <= copies(q.parts.find((u) => u.id === m.unit)!, name), a, () => `${k} ${x.weapon_id}`);
      }
      const freed = q.parts.some((u) => u.flags?.effect_advance_and_shoot || u.flags?.waaagh_assault_granted) || may.assault || (r.advanced && this.fits(q, { in: 'Kult of Speed', who: ['SPEED FREEKS'] })) || this.doctrine(q, 'devastator');
      if (r.advanced) this.ok('10.05 only [ASSAULT] after advancing', /assault/.test(rules) || freed, a, () => String(x.weapon_id));
      if (held.length > 0 && !this.big(q.words)) this.ok('10.06 close-quarters only', (/close|pistol/.test(rules) || (may.close && !/blast/.test(rules))) && reached.includes(t.id), a, () => String(x.weapon_id));
      const busy = this.foes(t, was).some((f) => f.owner === q.owner && this.gapTo(f, t) <= ENGAGED - E);
      if (/blast/.test(rules)) this.ok('24.04 no [BLAST] into a melee', !busy, a, () => `${x.weapon_id} into ${t.id}`);
      if (busy && !reached.includes(t.id)) this.ok('17.03 only MONSTER / VEHICLE units can be shot while engaged', this.big(t.words), a, () => t.id);
    }
  }

  /** "Friendly BEAST SNAGGA units within 6" of this unit have +1 to charge rolls" (Thundering Stampede): once, however many are near. */
  private cheered(q: Squad, was: Map<string, Squad>): number {
    let most = 0;
    for (const f of was.values()) for (const u of f.owner === q.owner ? f.parts : []) for (const x of (u.meta.abilities ?? []) as Dict[]) {
      const m = /friendly ([\w ]+?) units within (\d+)" of this unit have \+(\d+) to charge rolls/i.exec(String(x.description ?? ''));
      if (m && q.words.has(m[1]!.toUpperCase()) && (f.id === q.id || this.gapTo(q, f) <= Number(m[2]) + E)) most = Math.max(most, Number(m[3]));
    }
    return most;
  }

  private charge(a: Dict, id: string, was: Map<string, Squad>, is: Map<string, Squad>, before: Dict): void {
    const q = was.get(id);
    const now = is.get(id);
    const paths = (a.payload?.per_model_paths ?? {}) as Dict;
    if (!q || !now || Object.keys(paths).length === 0) return;
    // 15.11 Heroic Intervention is a charge in the enemy's turn; "Into the Fray" caps the roll at 6, as does Selfless Service (Emissaries Imperatus: "if the result is greater than 6 (after modifiers), change it to 6")
    const hero = a.type === 'APPLY_HEROIC_INTERVENTION_MOVE' ? before : null;
    const roll = hero ? Number(hero.distance) : this.rolls.has(id) ? this.rolls.get(id)! + this.gives(q).charge + this.cheered(q, was) : undefined;
    if (hero) {
      const sum = (hero.dice_rolls as number[]).reduce((x, y) => x + y, 0);
      this.ok('15.11 the roll', roll === (/into_the_fray|selfless_service/.test(String(hero.mode)) ? Math.min(6, sum) : sum), a, () => `${roll} from ${hero.dice_rolls}`);
    }
    this.ok('11.02 charge roll is 2D6', roll !== undefined && roll >= 2, a, () => `roll ${roll}`);
    const targets = [...new Set(((a.payload.target_unit_ids ?? hero?.targets ?? []) as string[]).map((t) => this.rootOf(t)))];
    for (const t of targets) {
      const f = was.get(t);
      if (f) this.ok('11.04 target within 12" and the roll', this.gapTo(q, f) <= Math.min(12, roll ?? 0) + E, a, () => `${t} at ${this.gapTo(q, f).toFixed(2)}"`);
    }
    for (const [k, path] of Object.entries(paths)) {
      const [u, m] = k.includes(':') ? k.split(':') : [id, k];
      const man = now.men.find((x) => x.unit === u && x.id === m);
      if (!man) continue;
      const pts = (path as unknown[]).map((p) => at(p as Dict));
      this.path(a, q, u, man.model, pts, Number(man.model.rotation ?? 0), roll ?? 0, was, { move: '11.04 charge' });
      const old = q.men.find((x) => x.unit === u && x.id === m)!;
      this.ok('11.04 ends closer to a target', targets.some((t) => was.get(t)?.men.some((f) => gap(man.s, f.s) < gap(old.s, f.s) + 0.001)), a, () => k);
    }
    const held = this.engagedWith(now, is, E);
    for (const t of targets) this.ok('11.04 engaged with every target', held.includes(t) || !is.has(t), a, () => t);
    for (const f of this.engagedWith(now, is, -E)) this.ok('11.04 engaged with no other enemy', targets.includes(f), a, () => f);
    this.ok('03.03 coherency', this.coherent(now), a, () => 'charge: not in coherency');
  }

  private shuffle(a: Dict, id: string, was: Map<string, Squad>, is: Map<string, Squad>): void {
    const q = was.get(id);
    const now = is.get(id);
    if (!q || !now || Object.keys(a.movements ?? {}).length === 0) return;
    const name = a.type === 'PILE_IN' ? '12.03 pile-in' : '12.08 consolidation';
    const foes = this.foes(q, was).filter((f) => !f.words.has('AIRCRAFT') || q.words.has('FLY'));
    const start = this.engagedWith(q, was, -E);
    const may = this.gives(q);
    const max = a.type === 'PILE_IN' ? may.pile : may.consolidate;
    let moved = 0;
    const goal = String(a.chosen_mode ?? '').toUpperCase() === 'OBJECTIVE' ? this.goals[String(a.chosen_objective)] : undefined;
    const off = (x: Shape): number => Math.min(...goal!.areas.map((g) => polygonGap(x.pts, g)));
    if (goal) {
      this.ok('12.08 objective consolidation only with no enemy within 3"', start.length === 0 && this.foes(q, was).every((f) => this.gapTo(q, f) > 3 - E), a, () => id);
      this.ok('12.08 objective within 3"', q.men.some((m) => off(m.s) <= 3 + E), a, () => String(a.chosen_objective));
      this.ok('12.08 ends unengaged', this.engagedWith(now, is, -E).length === 0, a, () => id);
      this.ok('12.08 ends within range of the objective', now.men.some((m) => off(m.s) <= E), a, () => String(a.chosen_objective));
    }
    const stepped: { old: Shape; now: Shape; id: string }[] = [];
    for (const m of now.men) {
      const old = q.men.find((x) => x.unit === m.unit && x.id === m.id)!;
      const far = dist(old.s.c, m.s.c);
      if (far < 0.01) continue;
      moved++;
      this.ok(`${name} distance`, far <= max + E, a, () => `${m.id} went ${far.toFixed(2)}"`);
      const near = foes.flatMap((f) => f.men).reduce((b, f) => Math.min(b, gap(old.s, f.s)), Infinity);
      this.ok(`${name}: base contact stays`, near > 0.005, a, () => `${m.unit} ${m.id} was in base contact`);
      if (goal) this.ok('12.08 ends within range of the objective or closer to it', off(m.s) <= E || off(m.s) < off(old.s) || dist(m.s.c, goal.at) < dist(old.s.c, goal.at), a, () => m.id);
      else stepped.push({ old: old.s, now: m.s, id: m.id });
      for (const f of start) {
        const e = was.get(f)!;
        if (e.men.some((x) => gap(old.s, x.s) <= ENGAGED - E)) this.ok(`${name}: stays engaged`, is.get(f)?.men.some((x) => gap(m.s, x.s) <= ENGAGED + E) ?? true, a, () => `${m.id} left ${f}`);
      }
    }
    if (stepped.length > 0) this.closer(a, name, q, now, was, is, foes, start, stepped);
    if (moved === 0) return;
    if (a.type === 'PILE_IN') this.ok('12.03 ends engaged', this.engagedWith(now, is, E).length > 0, a, () => 'not engaged');
    // 12.08 Engaging: "Your unit must be engaged with all of the selected enemy units", and it selects one or more
    else if (!goal && start.length === 0) this.ok('12.08 engaging consolidation ends engaged', this.engagedWith(now, is, E).length > 0, a, () => 'not engaged');
    this.ok('03.03 coherency', this.coherent(now), a, () => `${name}: not in coherency`);
  }

  /**
   * 12.03 / 12.08 WHILE MOVING: closer to the closest pile-in target / selected enemy unit. Engaged, the targets are the
   * units engaged with; else the player picks "one or more" within 5" (pile-in) or 3" (consolidation, and then ends engaged
   * with all picked): the move stands if one such pick fits every model.
   */
  private closer(a: Dict, name: string, q: Squad, now: Squad, was: Map<string, Squad>, is: Map<string, Squad>, foes: Squad[], start: string[], stepped: readonly { old: Shape; now: Shape; id: string }[]): void {
    const pile = a.type === 'PILE_IN';
    const held = this.engagedWith(now, is, E);
    const near = foes.filter((f) => (start.length > 0 ? start.includes(f.id) : this.gapTo(q, f) <= (pile ? 5 : 3) + E && (pile || held.includes(f.id))));
    const picks = start.length > 0 || near.length > 8 ? [near] : Array.from({ length: 2 ** near.length - 1 }, (_, i) => near.filter((_f, k) => ((i + 1) >> k) & 1));
    const gapOf = (s: Shape, f: Squad): number => Math.min(...(was.get(f.id) ?? f).men.map((x) => gap(s, x.s)));
    const fits = (pick: Squad[], m: (typeof stepped)[number]): boolean => {
      const least = Math.min(...pick.map((f) => gapOf(m.old, f)));
      // two enemies as close as each other: either will do
      return pick.some((f) => gapOf(m.old, f) <= least + 0.005 && gapOf(m.now, f) < gapOf(m.old, f) + 0.001);
    };
    let best: Squad[] = [];
    let score = -1;
    for (const pick of picks) {
      const n = stepped.filter((m) => fits(pick, m)).length;
      if (n > score) [best, score] = [pick, n];
    }
    // none to pick from: 'ends engaged' says what is wrong
    if (best.length > 0) for (const m of stepped) this.ok(`${name}: ends closer to the closest enemy`, fits(best, m), a, () => m.id);
  }

  /** Here the game measures, not the AI: it gives every distance 0.05" of slack (rules/coherency.ts TOL_IN), and only asks for models beyond that. */
  private endOfTurn(is: Map<string, Squad>, a: Dict): void {
    for (const q of is.values()) this.ok('03.03 coherent at the end of the turn', this.coherent(q, 0.05), a, () => q.id);
  }
}
