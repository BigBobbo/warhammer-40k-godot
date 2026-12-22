// State epochs (engine core): a counter per state object, bumped by the diff appliers
// (applyChanges / applyStrictOps / applyReverse: every Tx batch, every replayed Godot
// diff, every undo) whenever they are handed a non-empty batch. Never serialised.
//
// Caches of derived rules answers (rules/visibility.ts) are keyed by (state, epoch) and
// only for TRACKED states: the ones the pipeline (dispatch / startPhase) has run on, whose
// writes all go through those appliers. Any other object (an AI clone, a test fixture, a
// board built for one query) is never tracked, so it is never cached: a direct write to
// it cannot leave a stale answer behind.

const epochs = new WeakMap<object, number>();
const tracked = new WeakSet<object>();

/** The state's epoch: 0 until its first applied batch. */
export function stateEpoch(state: object): number {
  return epochs.get(state) ?? 0;
}

/** Called by the diff appliers: the state has (possibly) changed. */
export function bumpStateEpoch(state: object): void {
  epochs.set(state, (epochs.get(state) ?? 0) + 1);
}

/** The pipeline runs on this state: its writes go through the appliers from now on. */
export function trackState(state: object): void {
  tracked.add(state);
}

/** Whether derived-answer caches may key on this state's epoch. */
export function isTrackedState(state: unknown): state is object {
  return state !== null && typeof state === 'object' && tracked.has(state);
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
