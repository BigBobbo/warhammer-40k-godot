// A random army list that a player could field: built with the Army Builder's own store, so units, sizes, wargear, enhancements,
// detachments and points follow the same rules as a list built by hand, and checked by the builder before it is used.
import * as builder from '@w40k/builder-core/store';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the builder is plain JavaScript
const B = builder as unknown as Dict;

/** The armies the web game plays with their own rules. A Space Marines army is of one chapter; Space Wolves are an army of their own here. */
export const FACTIONS = {
  custodes: ['adeptus-custodes'], orks: ['orks'], wolves: ['space-wolves'],
  marines: ['ultramarines', 'imperial-fists', 'salamanders', 'raven-guard', 'white-scars', 'iron-hands'],
} as const;
export type Faction = keyof typeof FACTIONS;

export interface RosterOptions {
  readonly points?: number;
  /** Datasheet names to leave out. */
  readonly without?: (name: string) => boolean;
  /** Datasheet names of which it takes at least one, when it can. */
  readonly need?: readonly string[];
}
export interface Roster { readonly name: string; readonly text: string; readonly faction: Faction; readonly points: number; readonly units: readonly string[]; readonly disposition: string }

/** The same numbers for the same seed (mulberry32). */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every datasheet the faction can take. */
export function datasheets(faction: Faction): string[] {
  return quietly(() => [...new Set(FACTIONS[faction].flatMap((f) => { start(f, 2000); return sheets().map((u) => String(u.name)); }))]);
}

/** Units of the two default lists: always seen in practice. */
const DEFAULTS = ['Allarus Custodians', 'Aquilon Terminators with Solarite Power Gauntlets', 'Contemptor-Galatus Dreadnought', 'Prosecutor Squad', 'Telemon Heavy Dreadnought', 'Trajann Valoris', 'Witchseeker Squad',
  'Ghazghkull Thraka', 'Gretchin', 'Gunwagon', 'Meganobz', 'Rukkatrukk Squigbuggies', 'Stormboyz', 'Wazbom Blastajet'];
/** About one unit in eight never plays in practice games, so that the exam can ask how the model does with units it has never seen. */
export function isExamUnit(name: string): boolean {
  if (DEFAULTS.includes(name)) return false;
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h % 8 === 3;
}

/** The builder tells its console what it does; here it would drown the output. */
function quietly<T>(f: () => T): T {
  const { log, info } = console;
  console.log = console.info = () => {};
  try { return f(); } finally { console.log = log; console.info = info; }
}

function start(faction: string, points: number): void {
  B.resetRoster();
  B.setFaction(faction);
  B.setPointsLimit(points);
}
const sheets = (): Dict[] => (B.unitBrowserGroups() as unknown as Dict[]).filter((g) => !String(g.key ?? g.role ?? '').startsWith('allied')).flatMap((g) => g.units as Dict[]);

export const randomRoster = (faction: Faction, seed: number, o: RosterOptions = {}): Roster => quietly(() => make(faction, seed, o));

function make(faction: Faction, seed: number, o: RosterOptions): Roster {
  const random = dice(seed * 7919 + Object.keys(FACTIONS).indexOf(faction) * 104729);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
  const limit = o.points ?? 2000;
  for (let attempt = 0; attempt < 100; attempt++) {
    const id = pick(FACTIONS[faction]);
    start(id, limit);
    const roster = (): Dict => B.state.roster as Dict;
    B.setDetachment(pick(B.detachmentList(id) as Dict[]).id);
    while (random() < 0.6) {
      const more = (B.addableDetachments() as Dict[]).filter((d) => d.fits);
      if (more.length === 0) break;
      B.addDetachment(pick(more).id);
    }
    const all = sheets().filter((u) => !o.without?.(String(u.name)));
    if (all.length === 0) throw new Error('no units to choose from');
    const count = (name: string): number => (roster().units as Dict[]).filter((u) => u.ref.raw_name === name).length;
    const most = (u: Dict): number => (u.role === 'epic-hero' ? 1 : u.role === 'battleline' || u.role === 'dedicated-transport' ? 6 : 3);
    const flies = (u: Dict): boolean => ((u.keywords ?? []) as string[]).some((k) => k.toUpperCase() === 'AIRCRAFT');
    // 20.01, 23.01: AIRCRAFT start in reserve, and no more than half of the points may
    const air = (): number => (roster().units as Dict[]).filter((x) => all.some((y) => y.id === x.ref.id && flies(y))).reduce((n, x) => n + Number(x.points), 0);
    const add = (u: Dict): boolean => {
      if (count(u.name) >= most(u) || (flies(u) && air() > limit * 0.15)) return false;
      const n = roster().units.length as number;
      B.addUnit(u.id, u.faction_id);
      if ((roster().units.length as number) === n) return false;
      const sizes = B.sizeChoices(u) as number[];
      if (sizes.length > 1 && random() < 0.6) B.setModelCount(n, pick(sizes));
      if (random() < 0.6) arm(n, random);
      if (B.totalPoints() > limit) { B.setModelCount(n, sizes[0]); B.resetLoadout(n); }
      if (B.totalPoints() > limit || (B.loadoutViolations(roster().units[n]) as unknown[]).length > 0) { B.removeUnit(n); return false; }
      if (flies(u) && air() > limit * 0.45) { B.removeUnit(n); return false; }
      return true;
    };
    const leaders = all.filter((u) => u.role === 'character' || u.role === 'epic-hero');
    const troops = all.filter((u) => !leaders.includes(u));
    // one of them may never find a unit to join (Apothecary Biologis, a Support character): after 40 lists that were not legal, each is left out in turn
    for (const n of (o.need ?? []).filter((_, i, l) => attempt < 40 || i !== attempt % l.length)) { const u = all.find((x) => x.name === n); if (u) add(u); }
    add(pick(leaders));
    for (let i = 0; i < 160 && B.totalPoints() < limit - 40; i++) {
      // a player's list is mostly fighting units, with a few leaders and often two or three of the same kind
      const again = roster().units.length > 1 && random() < 0.3 ? all.find((u) => u.name === pick(roster().units as Dict[]).ref.raw_name) : undefined;
      const lead = (roster().units as Dict[]).filter((u) => leaders.some((l) => l.id === u.ref.id)).length < 1 + limit / 500 && random() < 0.25;
      add(again ?? pick(lead ? leaders : troops));
    }
    // enhancements: up to three, on units that may bear them
    for (let k = 0; k < 3; k++) {
      if (random() < 0.4) continue;
      const i = Math.floor(random() * roster().units.length);
      if (roster().units[i].enhancement) continue;
      const choices = (B.enhancementChoices(i) as Dict[]).filter((c) => c.eligible && c.takenBy === null && B.totalPoints() + c.cost <= limit);
      if (choices.length > 0) B.setEnhancement(i, pick(choices).id);
    }
    const chiefs = (roster().units as Dict[]).map((u, i) => ({ u, i })).filter(({ u }) => leaders.some((l) => l.id === u.ref.id));
    if (chiefs.length === 0) continue;
    B.setWarlord(pick(chiefs).i);
    const dispositions = B.allowedDispositionIds() as string[];
    if (dispositions.length > 0) B.setForceDisposition(pick(dispositions));
    const said = B.legality() as { units: { violations: unknown[] }[]; army: { severity: string }[] };
    if (said.units.some((u) => u.violations.length > 0) || said.army.some((x) => x.severity === 'error')) continue;
    const made = B.toGameJson() as { army: Dict | null };
    if (!made.army) continue;
    // some CHARACTERS "cannot be your WARLORD": Anathema Psykana (Custodes), Murderfang (Space Wolves). A list needs one who can
    const barred = (u: Dict): boolean => /ANATHEMA PSYKANA/i.test(String(u.meta.keywords)) || /cannot be your warlord|untamed destruction/i.test(JSON.stringify(u.meta.abilities ?? []));
    const heads = (Object.values(made.army.units) as Dict[]).filter((u) => (u.meta.keywords as string[]).includes('CHARACTER'));
    const free = heads.filter((u) => !barred(u));
    if (free.length === 0) continue;
    if (heads.some((u) => u.meta.is_warlord && barred(u))) { for (const u of heads) u.meta.is_warlord = false; pick(free).meta.is_warlord = true; }
    return {
      name: `${faction}-${seed}`, text: JSON.stringify(made.army), faction, points: B.totalPoints() as number,
      units: (roster().units as Dict[]).map((u) => `${String(u.ref.raw_name)}${u.model_count > 1 ? ` x${String(u.model_count)}` : ''}`),
      disposition: String(roster().force_disposition ?? 'take-and-hold').replaceAll('-', '_'),
    };
  }
  throw new Error(`no legal ${faction} list for seed ${seed}`);
}

/** Some of the wargear swaps its datasheet offers. */
function arm(i: number, random: () => number): void {
  const ru = (B.state.roster as Dict).units[i] as Dict;
  for (const row of B.loadoutRows(ru) as Dict[]) {
    const from = Number(row.min ?? 0);
    const to = Number(row.max ?? 0);
    if (to <= from || random() < 0.5) continue;
    B.setWeaponCount(i, row.id, from + Math.floor(random() * (to - from + 1)));
  }
  if ((B.loadoutViolations((B.state.roster as Dict).units[i]) as unknown[]).length > 0) B.resetLoadout(i);
}
