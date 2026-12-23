// Perf (not in Godot): a worker-wide verdict memo for _decide_reserves_arrival (phases/reserves.ts).
//
// Godot recomputes the reserves search on every movement decision while PLACE_REINFORCEMENT is
// listed. On a what-if root with units in reserves (SIM's g20: 6 units, 16 calls per play-out,
// 75% of them placing nothing) the play-outs of a worker start from the same root, so most calls
// repeat a call of an earlier play-out exactly: same snapshot, same AI memory (measured: 70% of
// the calls, 0% within one play-out).
//
// Exactness. The search is a deterministic function of what it reads:
//   - the snapshot (it is the live state too: the memo is bypassed when c.gameState.state is
//     another object), the player and the PLACE_REINFORCEMENT actions;
//   - the AI memory: every section, except three that differ between play-outs and that the
//     search never reads: rng (no AI RNG draw on this path; a draw would show in the check mode's
//     memory comparison), persist.prof (counters, only incremented) and driver.currentPhaseActions
//     (read by the drivers only);
//   - constants of the game (engine data, AI_CONSTS) and pure caches.
// The key is the JSON text of all of them (the snapshot and memory are plain JSON data: memory
// through memoryToJSON, Maps kept as ordered pairs). Its outputs are the verdict, the log / debug
// lines, and the memory sections it writes: thinking steps, decision records, paramReads (the
// keyed sections, so their post-call content is determined by the key) and persist.prof
// increments. A hit returns a copy of the verdict, replays the lines in order, writes the recorded
// post-call content of each written section in place (arrays, Maps and objects keep their
// identity) and adds the prof increments in their first-write order. Bypassed (computed as usual)
// when config.rolloutOverrides is not empty (the search consumes them).
//
// W40K_RESERVES_MEMO_CHECK=1 (and by default under node --test): every hit also runs the search for real and throws unless the
// verdict, the lines and the whole memory (memoryToJSON, rng and prof included) equal the replay's.
// W40K_RESERVES_MEMO=0: the memo is off.

import type { AiContext } from '../context.ts';
import type { Dict } from '../gd.ts';
import { memoryFromJSON, memoryToJSON, type AiMemory } from '../memory.ts';
import { decideReservesArrival } from './reserves.ts';

const ENV = (globalThis as { process?: { env?: { [k: string]: string | undefined } } }).process?.env ?? {};
const OFF = ENV.W40K_RESERVES_MEMO === '0';
// On by default under node --test (NODE_TEST_CONTEXT), off with W40K_RESERVES_MEMO_CHECK=0.
const CHECK = ENV.W40K_RESERVES_MEMO_CHECK === '1' || (ENV.NODE_TEST_CONTEXT !== undefined && ENV.W40K_RESERVES_MEMO_CHECK !== '0');

type Line = ['log' | 'debug', string];
type Section = readonly [keyof AiMemory, string];

interface Entry {
  verdict: Dict;
  lines: Line[];
  /** written memory sections (not prof) and their post-call content (structuredClone'd) */
  sections: Array<[Section, unknown]>;
  /** persist.prof increments, in the order the call first wrote each key */
  prof: Array<[string, number]>;
}

const CAP = 512;
const table = new Map<string, Entry>();
let hits = 0;
let misses = 0;
let bypassed = 0;
let checked = 0;

/** Counters (tests, profiling notes). */
export function reservesMemoStats(): { hits: number; misses: number; bypassed: number; checked: number; size: number } {
  return { hits, misses, bypassed, checked, size: table.size };
}

/** Forget every entry (tests). */
export function clearReservesMemo(): void {
  table.clear();
}

/** memoryToJSON without the sections the search does not read (see the header). */
function memoryKey(m: AiMemory): string {
  const j = memoryToJSON(m) as { [k: string]: { [k: string]: unknown } | unknown };
  const persist = { ...(j.persist as Dict) };
  delete persist.prof;
  const driver = { ...(j.driver as Dict) };
  delete driver.currentPhaseActions;
  return JSON.stringify([j.caches, persist, j.config, driver]);
}

/** The memory sections as [top, field] -> their memoryToJSON text (prof and the unread sections left out). */
function sectionTexts(m: AiMemory): Map<string, string> {
  const out = new Map<string, string>();
  const j = memoryToJSON(m) as { [k: string]: { [k: string]: unknown } };
  for (const top of ['caches', 'persist', 'config', 'driver'] as const) {
    for (const f of Object.keys(j[top])) {
      if ((top === 'persist' && f === 'prof') || (top === 'driver' && f === 'currentPhaseActions')) continue;
      out.set(`${top}.${f}`, JSON.stringify(j[top][f]));
    }
  }
  return out;
}

/** Write `value` into holder[field] in place: same array / Map / plain object, new content. */
function assignInPlace(holder: Dict, field: string, value: unknown): void {
  const cur = holder[field];
  if (Array.isArray(cur) && Array.isArray(value)) {
    cur.length = 0;
    for (const v of value) cur.push(v);
  } else if (cur instanceof Map && value instanceof Map) {
    cur.clear();
    for (const [k, v] of value) cur.set(k, v);
  } else if (cur !== null && typeof cur === 'object' && !Array.isArray(cur) && !(cur instanceof Map)
    && value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Map)) {
    for (const k of Object.keys(cur)) delete (cur as Dict)[k];
    Object.assign(cur, value);
  } else {
    holder[field] = value;
  }
}

/** Replay an entry onto memory `m` (lines to `c`), returning a copy of the verdict. */
function replay(c: AiContext, m: AiMemory, e: Entry): Dict {
  for (const [kind, line] of e.lines) {
    if (kind === 'log') c.log(line);
    else c.debug(line);
  }
  for (const [[top, field], value] of e.sections) assignInPlace(m[top] as unknown as Dict, field, structuredClone(value));
  const p = m.persist.prof;
  for (const [k, d] of e.prof) p.set(k, (p.get(k) ?? 0) + d);
  return structuredClone(e.verdict);
}

/** A persist.prof stand-in that records the order of the first write of each key (starting with `from`'s entries). */
class RecordingMap extends Map<string, number> {
  readonly order: string[] = [];
  constructor(from: ReadonlyMap<string, number>) {
    super();
    for (const [k, v] of from) super.set(k, v);
  }
  override set(k: string, v: number): this {
    if (!this.order.includes(k)) this.order.push(k);
    return super.set(k, v);
  }
}

/** Run the search, capturing its outputs as an Entry (the effects land on `c` and its memory as usual). */
function runCaptured(c: AiContext, snapshot: Dict, actions: readonly Dict[], player: number): Entry {
  const m = c.mem;
  const lines: Line[] = [];
  const cc: AiContext = {
    ...c,
    log: (l: string) => { lines.push(['log', l]); c.log(l); },
    debug: (l: string) => { lines.push(['debug', l]); c.debug(l); },
  };
  const before = sectionTexts(m);
  const prof0 = m.persist.prof;
  const profBefore = new Map(prof0);
  const rec = new RecordingMap(prof0);
  m.persist.prof = rec;
  let verdict: Dict;
  try {
    verdict = decideReservesArrival(cc, snapshot, actions, player);
  } finally {
    // Back to the original Map (identity kept), the call's writes added in their first-write order.
    for (const k of rec.order) prof0.set(k, rec.get(k)!);
    m.persist.prof = prof0;
  }
  const prof: Array<[string, number]> = rec.order.map((k) => [k, (prof0.get(k) ?? 0) - (profBefore.get(k) ?? 0)]);
  const sections: Array<[Section, unknown]> = [];
  for (const [path, text] of sectionTexts(m)) {
    if (before.get(path) === text) continue;
    const dot = path.indexOf('.');
    const top = path.slice(0, dot) as keyof AiMemory;
    const field = path.slice(dot + 1);
    sections.push([[top, field], structuredClone((m[top] as unknown as Dict)[field])]);
  }
  return { verdict: structuredClone(verdict), lines, sections, prof };
}

/** decideReservesArrival(c, snapshot, actions, player), through the memo. */
export function decideReservesArrivalMemo(c: AiContext, snapshot: Dict, actions: readonly Dict[], player: number): Dict {
  if (OFF || c.gameState.state !== snapshot || c.mem.config.rolloutOverrides.length > 0) {
    bypassed++;
    return decideReservesArrival(c, snapshot, actions, player);
  }
  const key = `${player}\u0000${JSON.stringify(actions)}\u0000${JSON.stringify(snapshot)}\u0000${memoryKey(c.mem)}`;
  const e = table.get(key);
  if (e === undefined) {
    misses++;
    const entry = runCaptured(c, snapshot, actions, player);
    if (table.size >= CAP) table.delete(table.keys().next().value!);
    table.set(key, entry);
    return structuredClone(entry.verdict);
  }
  hits++;
  if (!CHECK) return replay(c, c.mem, e);
  // Check mode: the replay on a copy of the memory, then the real search on the real one.
  if (checked++ === 0) {
    (globalThis as { process?: { on?: (e: string, f: () => void) => void } }).process?.on?.('exit', () => console.error(`W40K_RESERVES_MEMO_CHECK: ${checked} hits recomputed, all equal (${misses} misses, ${bypassed} bypassed)`));
  }
  const copy = memoryFromJSON(memoryToJSON(c.mem));
  const replayLines: Line[] = [];
  const rc: AiContext = { ...c, log: (l: string) => { replayLines.push(['log', l]); }, debug: (l: string) => { replayLines.push(['debug', l]); } };
  const replayed = replay(rc, copy, e);
  const lines: Line[] = [];
  const cc: AiContext = { ...c, log: (l: string) => { lines.push(['log', l]); c.log(l); }, debug: (l: string) => { lines.push(['debug', l]); c.debug(l); } };
  const real = decideReservesArrival(cc, snapshot, actions, player);
  const want = JSON.stringify([real, lines, memoryToJSON(c.mem)]);
  const got = JSON.stringify([replayed, replayLines, memoryToJSON(copy)]);
  if (want !== got) throw new Error(`W40K_RESERVES_MEMO_CHECK: the memoised reserves verdict differs from the search (player ${player})`);
  return real;
}
