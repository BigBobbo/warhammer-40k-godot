// Not in Godot (perf, exact): the "no legal placement" verdict of _decide_reserves_arrival,
// remembered within one AI memory's life (one play-out / game).
//
// In SIM's mid-game what-if (g20 R2 P1 Movement) 144 of 192 reserves decisions are empty ({} :
// no reserve unit has a legal spot), 73% of the reserves time, and 92 of them repeat an earlier
// empty decision on the same state: the driver re-decides after a refused action (a model staged
// past the board edge, the Godot-faithful refused PLACE_REINFORCEMENT / Rapid Ingress), as
// AIPlayer does. An identical repeat gets the same answer and has the same side effects, so they
// are replayed instead of recomputed.
//
// Key (certified by AI3, the reserves owner, on 8f9653ea2 / f8edc4704): the deciding player, the
// reinforcement actions and the full snapshot (JSON; plus the live state when the AI reads a
// copy), and, by identity, the per-round awareness objects the objective evaluation reads
// (caches.primaryAwarenessP1/P2, secondaryAwarenessP1/P2: rebuilt once per round, replaced,
// never mutated). Config params are constant per memory. Bypassed while any
// config.rolloutOverrides entry is unused (takeRolloutOverride writes it). No AI RNG on the path.
//
// Side effects (captured on the computing call, replayed on a hit, in order per sink): c.log and
// c.debug lines (only through a non-silent sink; a silent one formats nothing either way),
// caches.thinkingSteps / decisionRecords appended, caches.paramReads
// entries set, persist.lastVpStakesLine. In check mode the computing call also diffs the whole AI
// memory (memoryToJSON) before / after, and a verdict that wrote anything else is not stored.
//
// W40K_RESERVES_MEMO_CHECK=1: every would-be hit also runs the real decision and asserts that the
// result, the log / debug lines and the AI memory after it equal the replay's (ReservesMemoMismatch).

import { memoryToJSON, SILENT_AI_LOG, type AiMemory } from '../memory.ts';
import type { AiContext } from '../context.ts';
import type { Dict } from '../gd.ts';

type Sink = 'log' | 'debug';
interface Entry {
  aw: readonly unknown[];
  logCaptured: boolean;
  debugCaptured: boolean;
  lines: Array<[Sink, string]>;
  steps: string[];
  decisionRecords: unknown[];
  paramReads: Array<[string, number]>;
  vpLine: string;
}

const MAX_ENTRIES = 64;
const memos = new WeakMap<AiMemory, Map<string, Entry>>();
const CHECK = typeof process !== 'undefined' && process.env?.W40K_RESERVES_MEMO_CHECK === '1';

/** Memory paths a stored verdict may have changed (top two levels of memoryToJSON). */
const ALLOWED = new Set(['caches.thinkingSteps', 'caches.decisionRecords', 'caches.paramReads', 'persist.lastVpStakesLine', 'persist.prof']);

export class ReservesMemoMismatch extends Error {
  constructor(detail: string) {
    super(`reserves verdict memo: replay differs from the real decision (${detail})`);
    this.name = 'ReservesMemoMismatch';
  }
}

const awareness = (m: AiMemory): unknown[] => [m.caches.primaryAwarenessP1, m.caches.primaryAwarenessP2, m.caches.secondaryAwarenessP1, m.caches.secondaryAwarenessP2];

function changedPaths(a: Dict, b: Dict): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k];
    const y = b[k];
    if (x !== null && y !== null && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
      for (const k2 of new Set([...Object.keys(x as Dict), ...Object.keys(y as Dict)])) {
        if (JSON.stringify((x as Dict)[k2]) !== JSON.stringify((y as Dict)[k2])) out.push(`${k}.${k2}`);
      }
    } else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(k);
  }
  return out;
}

const memJson = (m: AiMemory): Dict => JSON.parse(JSON.stringify(memoryToJSON(m))) as Dict;

/** Run `compute` (the real decision) with its side effects captured. */
function capture(c: AiContext, compute: (cc: AiContext) => Dict, diff: boolean): { result: Dict; entry: Entry; before: Dict | null; after: Dict | null } {
  const m = c.mem;
  const before = diff ? memJson(m) : null;
  const lines: Array<[Sink, string]> = [];
  const logCaptured = c.log !== SILENT_AI_LOG;
  const debugCaptured = c.debug !== SILENT_AI_LOG;
  const cc: AiContext = {
    ...c,
    log: logCaptured ? (l: string) => { lines.push(['log', l]); c.log(l); } : c.log,
    debug: debugCaptured ? (l: string) => { lines.push(['debug', l]); c.debug(l); } : c.debug,
  };
  const s0 = m.caches.thinkingSteps.length;
  const d0 = m.caches.decisionRecords.length;
  const p0 = new Map(m.caches.paramReads);
  const aw = awareness(m);
  const result = compute(cc);
  const paramReads: Array<[string, number]> = [];
  for (const [k, v] of m.caches.paramReads) if (!p0.has(k) || p0.get(k) !== v) paramReads.push([k, v]);
  const entry: Entry = {
    aw, logCaptured, debugCaptured, lines,
    steps: m.caches.thinkingSteps.slice(s0),
    decisionRecords: structuredClone(m.caches.decisionRecords.slice(d0)),
    paramReads,
    vpLine: m.persist.lastVpStakesLine,
  };
  return { result, entry, before, after: diff ? memJson(m) : null };
}

/** Replay a stored verdict's side effects. */
function replay(c: AiContext, e: Entry): void {
  const m = c.mem;
  for (const [sink, line] of e.lines) (sink === 'log' ? c.log : c.debug)(line);
  for (const s of e.steps) m.caches.thinkingSteps.push(s);
  for (const r of e.decisionRecords) m.caches.decisionRecords.push(structuredClone(r) as never);
  for (const [k, v] of e.paramReads) m.caches.paramReads.set(k, v);
  m.persist.lastVpStakesLine = e.vpLine;
}

/**
 * decideReservesArrival through the verdict memo: `compute` is the real decision. Only an empty
 * verdict ({}) is stored; a placement is always computed.
 */
export function reservesVerdictMemo(c: AiContext, snapshot: Dict, reinforcementActions: readonly Dict[], player: number, compute: (cc: AiContext) => Dict): Dict {
  const m = c.mem;
  if (m.config.rolloutOverrides.some((ov) => (ov as Dict).used !== true)) return compute(c);
  const live = c.gameState.state as unknown;
  const G = globalThis as unknown as { __rm?: { calls: number; hits: number; liveDiff: number; keyMs: number; keyLen: number } };
  G.__rm ??= { calls: 0, hits: 0, liveDiff: 0, keyMs: 0, keyLen: 0 };
  G.__rm.calls += 1; if (live !== snapshot) G.__rm.liveDiff += 1;
  const tk = performance.now();
  const key = `${player}|${JSON.stringify(reinforcementActions)}|${JSON.stringify(snapshot)}${live !== snapshot ? `|${JSON.stringify(live)}` : ''}`;
  G.__rm.keyMs += performance.now() - tk; G.__rm.keyLen = Math.max(G.__rm.keyLen, key.length);
  let memo = memos.get(m);
  const hit = memo?.get(key);
  const aw = awareness(m);
  const GG = globalThis as unknown as { __rm2?: { keyFound: number; awMismatch: number; stored: number; mems: Set<unknown> } };
  GG.__rm2 ??= { keyFound: 0, awMismatch: 0, stored: 0, mems: new Set() };
  GG.__rm2.mems.add(m);
  if (hit !== undefined) { GG.__rm2.keyFound += 1; if (!hit.aw.every((x, i) => x === aw[i])) GG.__rm2.awMismatch += 1; }
  const usable = hit !== undefined && hit.aw.every((x, i) => x === aw[i])
    && (hit.logCaptured || c.log === SILENT_AI_LOG) && (hit.debugCaptured || c.debug === SILENT_AI_LOG);
  if (usable && !CHECK) {
    G.__rm.hits += 1;
    replay(c, hit);
    return {};
  }
  if (usable && CHECK) {
    // the replay's effects on a copy of the memory, compared with the real decision's
    const real = capture(c, compute, true);
    if (Object.keys(real.result).length !== 0) throw new ReservesMemoMismatch(`real decision placed a unit: ${JSON.stringify(real.result).slice(0, 200)}`);
    if (JSON.stringify(real.entry.lines) !== JSON.stringify(hit.lines)) throw new ReservesMemoMismatch('log / debug lines');
    if (JSON.stringify([real.entry.steps, real.entry.decisionRecords, real.entry.paramReads, real.entry.vpLine])
      !== JSON.stringify([hit.steps, hit.decisionRecords, hit.paramReads, hit.vpLine])) throw new ReservesMemoMismatch('memory effects');
    const bad = changedPaths(real.before!, real.after!).filter((p) => !ALLOWED.has(p));
    if (bad.length > 0) throw new ReservesMemoMismatch(`real decision wrote ${bad.join(', ')}`);
    return real.result;
  }
  // the memory diff (whatever else the verdict wrote) only in check mode: it costs ~2 ms a call
  const beforeJ = JSON.stringify(snapshot);
  const r = capture(c, compute, CHECK);
  {
    const afterJ = JSON.stringify(snapshot);
    const G3 = globalThis as unknown as { __rm3?: { byAfter: Map<string, string>; diffs: Map<string, number>; changedByCall: number } };
    G3.__rm3 ??= { byAfter: new Map(), diffs: new Map(), changedByCall: 0 };
    if (beforeJ !== afterJ) G3.__rm3.changedByCall += 1;
    const prev = G3.__rm3.byAfter.get(afterJ);
    if (prev !== undefined && prev !== beforeJ) {
      const a = JSON.parse(prev), b = JSON.parse(beforeJ);
      const walk = (x: unknown, y: unknown, path: string, d: number): void => {
        if (JSON.stringify(x) === JSON.stringify(y)) return;
        if (d >= 5 || x === null || y === null || typeof x !== 'object' || typeof y !== 'object') { G3.__rm3!.diffs.set(path.replace(/\.\d+(?=\.|$)/g, '.#'), (G3.__rm3!.diffs.get(path.replace(/\.\d+(?=\.|$)/g, '.#')) ?? 0) + 1); return; }
        for (const k of new Set([...Object.keys(x as Dict), ...Object.keys(y as Dict)])) walk((x as Dict)[k], (y as Dict)[k], `${path}.${k}`, d + 1);
      };
      walk(a, b, 's', 0);
    }
    G3.__rm3.byAfter.set(afterJ, beforeJ);
    const G4 = globalThis as unknown as { __rm4?: { last: string | null; diffs: Map<string, number> } };
    G4.__rm4 ??= { last: null, diffs: new Map() };
    if (Object.keys(r.result).length === 0) {
      if (G4.__rm4.last !== null) {
        const a = JSON.parse(G4.__rm4.last), b = JSON.parse(beforeJ);
        const walk = (x: unknown, y: unknown, path: string, d: number): void => {
          if (JSON.stringify(x) === JSON.stringify(y)) return;
          const pk = path.replace(/\.\d+(?=\.|$)/g, '.#');
          if (d >= 4 || x === null || y === null || typeof x !== 'object' || typeof y !== 'object') { G4.__rm4!.diffs.set(pk, (G4.__rm4!.diffs.get(pk) ?? 0) + 1); return; }
          for (const k of new Set([...Object.keys(x as Dict), ...Object.keys(y as Dict)])) walk((x as Dict)[k], (y as Dict)[k], `${path}.${k}`, d + 1);
        };
        walk(a, b, 's', 0);
      }
      G4.__rm4.last = beforeJ;
    }
  }
  if (Object.keys(r.result).length === 0 && (!CHECK || changedPaths(r.before!, r.after!).every((p) => ALLOWED.has(p)))) {
    if (memo === undefined) {
      memo = new Map();
      memos.set(m, memo);
    }
    if (memo.size >= MAX_ENTRIES) memo.clear();
    memo.set(key, r.entry); GG.__rm2.stored += 1;
  }
  return r.result;
}
