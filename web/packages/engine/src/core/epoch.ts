// State epochs (engine core): a counter per state object, bumped by the diff appliers
// (applyChanges / applyStrictOps / applyReverse: every Tx batch, every replayed Godot
// diff, every undo) whenever they are handed a non-empty batch, and when the pipeline
// leaves the state (exitPipeline). Never serialised.
//
// Caches of derived rules answers (rules/visibility.ts, rules/wall-overlap.ts,
// weapons/catalog.ts) are keyed by (state, epoch) and only for TRACKED states (the ones the
// pipeline has run on) while NO pipeline call runs on them. Why that is exact:
//   * Inside dispatch / startPhase / endOfFrame, handlers write the live state directly in
//     places (Godot's own direct writes, copied: damage, revives, follow-ups, ...). No cache
//     is read or filled there (isTrackedState answers false), and leaving the pipeline bumps
//     the epoch, so nothing cached before it is read after it.
//   * Outside the pipeline (the AI deciding, hosts between actions), writes go through the
//     appliers (bump). The direct writes made there are enumerated in core/epoch-audit.ts
//     (token / loadout stamping: fields no cache reads), and the audit checks the rest at
//     run time in the tests (ai test/epoch-audit.test.ts).
//   * Any other object (an AI clone, a test fixture, a board built for one query) is never
//     tracked, so it is never cached: a direct write to it cannot leave a stale answer behind.

const epochs = new WeakMap<object, number>();
const tracked = new WeakSet<object>();

/** The state's epoch: 0 until its first applied batch. */
export function stateEpoch(state: object): number {
  return epochs.get(state) ?? 0;
}

/** Called by the diff appliers (and exitPipeline): the state has (possibly) changed. */
export function bumpStateEpoch(state: object): void {
  audit?.boundary(state);
  epochs.set(state, (epochs.get(state) ?? 0) + 1);
}

/** The pipeline runs on this state: its writes go through the appliers from now on. */
export function trackState(state: object): void {
  tracked.add(state);
}

// Pipeline depth per state: dispatch / startPhase / endOfFrame running on it. Handlers there may
// write the state directly (Godot's own direct writes, copied: damage, revives, follow-ups, ...),
// so no cache is read or filled while one runs, and leaving the outermost one bumps the epoch.
const pipelineDepth = new WeakMap<object, number>();

/** The pipeline starts running on this state (core/pipeline.ts). */
export function enterPipeline(state: object): void {
  audit?.boundary(state);
  pipelineDepth.set(state, (pipelineDepth.get(state) ?? 0) + 1);
}

/** The pipeline stops running on this state: whatever it wrote directly is a new epoch. */
export function exitPipeline(state: object): void {
  const depth = (pipelineDepth.get(state) ?? 1) - 1;
  if (depth > 0) pipelineDepth.set(state, depth);
  else pipelineDepth.delete(state);
  bumpStateEpoch(state);
}

/**
 * Run a READ-ONLY query on a tracked state with the caches on, even inside the pipeline (an
 * observer at a hash point, an offer list built while a handler runs). `fn` must not write the
 * state, directly or through the appliers; the lazy loadout stamps (core/epoch-audit.ts
 * AUDIT_UNREAD_KEYS) are the exception, as everywhere. The epoch is bumped on entry (whatever
 * the pipeline wrote directly so far is a new epoch) and on exit (nothing cached inside is read
 * after the pipeline writes again). Outside the pipeline this is just fn(). The epoch audit
 * checks the read-only claim: an epoch opened inside fn is compared at the exit bump.
 */
export function withEpochCaches<T>(state: object, fn: () => T): T {
  const depth = pipelineDepth.get(state);
  if (depth === undefined || !tracked.has(state)) return fn();
  pipelineDepth.delete(state);
  bumpStateEpoch(state);
  try {
    return fn();
  } finally {
    bumpStateEpoch(state);
    pipelineDepth.set(state, depth);
  }
}

/**
 * Whether the pipeline has run on this state (trackState), whatever runs on it now. For caches
 * keyed on terrainVersion, not on the epoch: terrainVersion moves with every applier write under
 * `board` (or the root), inside the pipeline too, and the board's terrain is never written
 * directly (rules/visibility.ts shared LoS table, rules/wall-overlap.ts).
 */
export function isPipelineState(state: unknown): state is object {
  return state !== null && typeof state === 'object' && tracked.has(state);
}

/** Whether derived-answer caches may key on this state's epoch: tracked, and no pipeline running on it. */
export function isTrackedState(state: unknown): state is object {
  if (state === null || typeof state !== 'object' || !tracked.has(state) || pipelineDepth.has(state)) return false;
  audit?.read(state, epochs.get(state) ?? 0);
  return true;
}

/**
 * Whether the pipeline has run on this state, running now or not: for caches keyed on CONTENT
 * (terrain array identity + terrainVersion, model geometry in the key), never on the epoch. They
 * stay exact through the pipeline's direct writes, which never change terrain in place (terrain
 * is only ever replaced as a whole array; the epoch audit's terrain snapshots check it). Epoch-keyed
 * caches use isTrackedState.
 */
export function isContentTracked(state: unknown): state is object {
  return state !== null && typeof state === 'object' && tracked.has(state);
}

/**
 * Test-only observer (core/epoch-audit.ts): `read` at every cache lookup on a tracked state
 * (isTrackedState answering true), `boundary` just before the epoch moves on (a bump, a
 * pipeline entry). null in normal runs: one variable read per call.
 */
export interface EpochAuditHooks {
  read(state: object, epoch: number): void;
  boundary(state: object): void;
}
let audit: EpochAuditHooks | null = null;

/** Install (or, with null, remove) the epoch audit hooks. Returns the previous ones. */
export function setEpochAuditHooks(hooks: EpochAuditHooks | null): EpochAuditHooks | null {
  const prev = audit;
  audit = hooks;
  return prev;
}

// Terrain versions: bumped by the appliers for any write whose first path segment can hold
// terrain (`board`, top-level `terrain_features`, or the root itself). Caches of answers that
// read only terrain and the models named in their key (rules/visibility.ts checkLineOfSight)
// survive every other write.
const terrainVersions = new WeakMap<object, number>();

/** The state's terrain version: 0 until a write could have touched its terrain. */
export function terrainVersion(state: object): number {
  return terrainVersions.get(state) ?? 0;
}

/** Called by the appliers with each write's first path segment ('' / undefined: the root). */
export function noteStateWrite(state: object, firstSegment: unknown): void {
  if (firstSegment === 'board' || firstSegment === 'terrain_features' || firstSegment === '' || firstSegment === undefined) {
    terrainVersions.set(state, (terrainVersions.get(state) ?? 0) + 1);
  }
}

/** First segment of a dotted diff path (Godot's "a.b.c" / "a[0]" form; '' for the root). */
export function firstPathSegment(path: string): string {
  let i = 0;
  while (i < path.length && path[i] !== '.' && path[i] !== '[') i++;
  return path.slice(0, i);
}

// Attachment version per state (rules/attached.ts reverse index, perf, not in Godot): bumped by the
// appliers for every write that can change which units exist (their order included) or an
// attachment: the root, `units`, `units.<id>`, `units.<id>.attachment_data[...]`,
// `units.<id>.attached_to[...]`. Direct writes on a tracked state never touch those (the direct
// writes there are on copies / new clones: fight folded boards, snap boards, work boards, revived or
// split units added through diffs); rules/attached.ts can check every lookup against the scan
// (W40K_ATTACH_INDEX_CHECK=1).
const attachVersions = new WeakMap<object, number>();

/** The state's attachment version (see above). */
export function attachVersion(state: object): number {
  return attachVersions.get(state) ?? 0;
}

const ATTACH_KEYS = new Set(['attachment_data', 'attached_to']);

/** Called by the appliers with each write's path segments (or its dotted path). */
export function noteAttachWrite(state: object, path: string | ReadonlyArray<unknown>): void {
  let s0: unknown;
  let s1: unknown;
  let s2: unknown;
  if (typeof path === 'string') {
    // the first three segments of "a.b.c" / "a[0].b" without splitting the whole path
    const seg: string[] = [];
    let start = 0;
    for (let i = 0; i <= path.length && seg.length < 3; i++) {
      const ch = i < path.length ? path[i] : '.';
      if (ch === '.' || ch === '[' || ch === ']') {
        if (i > start) seg.push(path.slice(start, i));
        start = i + 1;
      }
    }
    s0 = seg[0] ?? '';
    s1 = seg[1];
    s2 = seg[2];
  } else {
    s0 = path[0] ?? '';
    s1 = path[1];
    s2 = path[2];
  }
  if (s0 === '' || s0 === undefined) attachVersions.set(state, (attachVersions.get(state) ?? 0) + 1);
  else if (s0 === 'units' && (s1 === undefined || s2 === undefined || ATTACH_KEYS.has(String(s2)))) attachVersions.set(state, (attachVersions.get(state) ?? 0) + 1);
}
