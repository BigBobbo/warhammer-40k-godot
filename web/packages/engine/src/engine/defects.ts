// The copied Godot defects as a rules switch (defect fix plan wave 0, .llm/defect-fix-plan.md §1).
//
// In Phases 1-3 every Godot rules defect the port found was COPIED (bit-exact parity with
// the Godot goldens and replays; .llm/godot-defects-copied.md). After Phase 4 they are fixed
// behind this switch so that Godot stays the frozen oracle:
//
//   godotDefect(ctx, id)  true = keep Godot's (defective) behaviour at that site. Each site
//                         carries a `GODOT DEFECT <id>` comment (test/godot-defects-lint.test.ts).
//   ctx.settings.godotDefects
//                         the set of defects reproduced. Absent = GODOT_FAITHFUL: every copied
//                         defect, so every golden / replay / parity tool stays Godot-exact.
//   meta.rules_profile    the game's own choice, stored IN the game state (saves, replay bundles,
//                         room snapshots carry it): { fixed: [ids] } = the defects this game plays
//                         FIXED. Absent / empty = Godot-faithful (every Godot save and recording).
//                         A game keeps the fixes it was created with: a defect copied or fixed by a
//                         later build stays faithful for it, so its replays never drift.
//
// A context built for a game (replay/context.ts createEngineContext, so the sim / what-if
// play-outs and the room) takes its set from the state's profile: godotDefectsForState.
// New games opt into the fixes this build has (FIXED_DEFECT_IDS) with rulesProfileChange.

/** Every copied defect the switch can gate (plan §5, minus port notes / already fixed / data-only rows). */
export const GODOT_DEFECT_IDS = [
  'AI1-1', 'AI1-2', 'AI1-3', 'AI1-4', 'AI1-7', 'AI1-8', 'AI1-ADVANCED-ASSAULT', 'AI2-1', 'AI2-C1', 'AI2-CHARGE-FAIL-LISTED',
  'AI2-CHARGE-SOLID-TERRAIN', 'AI2-CHARGE-VALIDATE', 'AI2-F1', 'AI2-F2', 'AI2-F3', 'AI2-F4', 'AI2-FIGHT-ER', 'AI2-FIGHT-MOVE-COHERENCY',
  'AI2-HI-COHERENCY', 'AI2-HI-MODE', 'AI2-HI-VEHICLE', 'AI2-OVAL-CONSOLIDATE', 'AI2-PILEIN-TARGETS', 'AI3-1', 'AI3-2',
  'AI3-3', 'AI3-ADV-CAP', 'AI3-DOGLEG-WAYPOINT', 'AI3-EDGE-MARGIN', 'AI3-FALLBACK-GATES', 'AI3-MOVE-CAP',
  'AI3-MOVE-DEAD', 'AI3-MOVE-OVAL-COHERENCY', 'AI3-MOVE-STAGE-ROT', 'AI3-MOVE-TERRAIN', 'AI3-PATH-ENEMY', 'AI3-REPLAN-WAYPOINTS', 'AI3-RI1', 'AI3-SM-BOOT', 'AI4-1', 'AI4-AIRCRAFT-MOVE',
  'AI4-CO-ATTACHED', 'AI4-DISEMBARK-WHOLLY', 'AI4-REROLL-DOUBLE', 'AI4-RI-NULLPOS', 'AI4-RI-PLACE', 'AI4-SUGGEST-ALTS',
  'AI4-SUGGEST-DISEMBARK', 'AI4-SUPREME', 'AI5-CHARGE-REACH', 'AI5-ORK-AGGRESSION', 'AI5-RESERVE-PLACE', 'ATTACHED-ENGAGED', 'ATTACHED-RIDE', 'B-8',
  'BOARD-EDGE-TURNED', 'C1-1', 'CLEAVE-PER-MODEL', 'COHERENCY-LEADER-MOVE', 'COHERENCY-ONE-GROUP', 'CONSOLIDATE-CHOICE', 'CONSOLIDATE-OTHERWISE', 'D-CAT-1', 'D-CAT-2', 'D-CAT-3', 'D-CAT-4', 'D-CAT-5', 'D-DICE-1', 'D-DICE-2', 'D-DMG-1', 'D-DMG-2',
  'D-DMG-4', 'D-KW-1', 'D-STRAT-2', 'D-STRAT-3', 'D-STRAT-4', 'D-TGT-1', 'D-TGT-2', 'D-TGT-3', 'D-UNIT-WEAPONS', 'D-VS-1', 'DISCARD-BEFORE-SCORE', 'EMERGENCY-IN-WALL', 'EPIC-ONE-MODEL', 'ER-ONE-INCH', 'FIGHT-CARRIER', 'FIGHT-CLOSEST', 'FIGHT-MODEL-IDS', 'FIGHT-MODEL-TARGET', 'FIGHT-MOVE-MODELS', 'FIGHT-MOVE-WALL', 'FIGHT-SECOND-RANK', 'FIGHT-SKIP', 'GUN-COPIES', 'GUN-TWICE', 'HIDDEN-LIGHT', 'HIDDEN-SHOOTER', 'I-1', 'I-2',
  'I-6', 'IMMOBILE-MOVE', 'LEADER-LEFT-BEHIND', 'LEADER-WEAPON', 'MISSION-CARDS', 'MIXED-MOVE', 'PM1', 'PM3', 'R1', 'R1-5', 'R1-6', 'R1-8', 'R1-9', 'R2', 'R5', 'REDEPLOY-RESERVES', 'REDEPLOY-TURN', 'REPOSITION-ATTACHED', 'RES-UNDECLARED', 'RES-UNIT-CAP', 'REVIVE-SPOT', 'RULE-MOVE-END', 'SECONDARY-SWAP', 'SHOCK-REROLL', 'SIM-1', 'SNAP-CRIT', 'TERRAIN-FLAT-COST', 'U2', 'U3', 'WARLORD-BLOCKED', 'X1', 'X2', 'X3', 'X4',
  'X5', 'X6', 'X7', 'Y1-1', 'Y1-2', 'Y1-3', 'Y1-4', 'Y1-5', 'Y1-6', 'Y1-7', 'Y1-8', 'Y2-1', 'Y2-2', 'Y2-4', 'Y2-5',
  'Y3-1', 'Y3-2', 'Y3-3', 'Y3-4', 'Y3-5', 'Y3-STAGE-ROT', 'Y4-10', 'Y4-12', 'Y4-13', 'Y4-15', 'Y4-16', 'Y4-17',
  'Y4-18', 'Y4-19', 'Y4-2', 'Y4-20', 'Y4-3', 'Y4-4', 'Y4-5', 'Y4-6', 'Y4-7', 'Y4-9', 'Y5-2', 'Y5-5', 'Y5-REDEPLOY-ZONE', 'Y5-UI-1',
  'Y5-UI-V', 'Y6-10', 'Y6-12', 'Y6-13', 'Y6-16', 'Y6-17', 'Y6-18', 'Y6-19', 'Y6-20', 'Y6-5', 'Y6-6', 'Y6-7', 'Y6-8',
  'Y6-9', 'Z1-BG1', 'Z1-D3', 'Z1-E1', 'Z1-GEL-1', 'Z1-KR1', 'Z1-M1', 'Z1-P1', 'Z3-1', 'Z3-2', 'Z3-4', 'Z3-5', 'Z3-6',
  'Z3-7', 'Z3-8', 'Z4-1', 'Z4-2', 'Z4-5', 'Z4-6', 'Z4-7', 'Z5-A1', 'Z5-A2', 'Z5-B2', 'Z5-C1', 'Z5-C2',
] as const;

export type GodotDefectId = (typeof GODOT_DEFECT_IDS)[number];

const KNOWN: ReadonlySet<string> = new Set<string>(GODOT_DEFECT_IDS);

export function isGodotDefectId(id: unknown): id is GodotDefectId {
  return typeof id === 'string' && KNOWN.has(id);
}

/** Godot-faithful: every copied defect reproduced (the default of every context). */
export const GODOT_FAITHFUL: ReadonlySet<GodotDefectId> = new Set<GodotDefectId>(GODOT_DEFECT_IDS);

/** The defects whose fix this build implements (behind the switch). Wave 0: none. */
export const FIXED_DEFECT_IDS: readonly GodotDefectId[] = ['AI1-1', 'AI1-2', 'AI1-3', 'AI1-4', 'AI1-7', 'AI1-8', 'AI1-ADVANCED-ASSAULT', 'AI2-1', 'AI2-C1', 'AI2-CHARGE-FAIL-LISTED', 'AI2-CHARGE-SOLID-TERRAIN', 'AI2-CHARGE-VALIDATE', 'AI2-F1', 'AI2-F2', 'AI2-F3', 'AI2-F4', 'AI2-FIGHT-ER', 'AI2-FIGHT-MOVE-COHERENCY', 'AI2-HI-COHERENCY', 'AI2-HI-MODE', 'AI2-HI-VEHICLE', 'AI2-OVAL-CONSOLIDATE', 'AI2-PILEIN-TARGETS', 'AI3-1', 'AI3-2', 'AI3-3', 'AI3-ADV-CAP', 'AI3-DOGLEG-WAYPOINT', 'AI3-EDGE-MARGIN', 'AI3-FALLBACK-GATES', 'AI3-MOVE-CAP', 'AI3-MOVE-DEAD', 'AI3-MOVE-OVAL-COHERENCY', 'AI3-MOVE-STAGE-ROT', 'AI3-MOVE-TERRAIN', 'AI3-PATH-ENEMY', 'AI3-REPLAN-WAYPOINTS', 'AI3-RI1', 'AI3-SM-BOOT', 'AI4-1', 'AI4-AIRCRAFT-MOVE', 'AI4-CO-ATTACHED', 'AI4-DISEMBARK-WHOLLY', 'AI4-REROLL-DOUBLE', 'AI4-RI-NULLPOS', 'AI4-RI-PLACE', 'AI4-SUGGEST-ALTS', 'AI4-SUGGEST-DISEMBARK', 'AI4-SUPREME', 'AI5-CHARGE-REACH', 'AI5-RESERVE-PLACE', 'ATTACHED-ENGAGED', 'ATTACHED-RIDE', 'B-8', 'BOARD-EDGE-TURNED', 'C1-1', 'CLEAVE-PER-MODEL', 'COHERENCY-LEADER-MOVE', 'COHERENCY-ONE-GROUP', 'CONSOLIDATE-CHOICE', 'CONSOLIDATE-OTHERWISE', 'D-CAT-1', 'D-CAT-2', 'D-CAT-3', 'D-CAT-4', 'D-CAT-5', 'D-DICE-1', 'D-DICE-2', 'D-DMG-1', 'D-DMG-2', 'D-DMG-4', 'D-KW-1', 'D-STRAT-2', 'D-STRAT-3', 'D-STRAT-4', 'D-TGT-1', 'D-TGT-2', 'D-TGT-3', 'D-UNIT-WEAPONS', 'D-VS-1', 'DISCARD-BEFORE-SCORE', 'EMERGENCY-IN-WALL', 'EPIC-ONE-MODEL', 'ER-ONE-INCH', 'FIGHT-CARRIER', 'FIGHT-CLOSEST', 'FIGHT-MODEL-IDS', 'FIGHT-MODEL-TARGET', 'FIGHT-MOVE-MODELS', 'FIGHT-MOVE-WALL', 'FIGHT-SECOND-RANK', 'FIGHT-SKIP', 'GUN-COPIES', 'GUN-TWICE', 'HIDDEN-LIGHT', 'HIDDEN-SHOOTER', 'I-1', 'I-2', 'I-6', 'IMMOBILE-MOVE', 'LEADER-LEFT-BEHIND', 'LEADER-WEAPON', 'MISSION-CARDS', 'MIXED-MOVE', 'PM1', 'PM3', 'R1', 'R1-5', 'R1-6', 'R1-8', 'R1-9', 'R2', 'R5', 'REDEPLOY-RESERVES', 'REDEPLOY-TURN', 'REPOSITION-ATTACHED', 'RES-UNDECLARED', 'RES-UNIT-CAP', 'REVIVE-SPOT', 'RULE-MOVE-END', 'SECONDARY-SWAP', 'SHOCK-REROLL', 'SIM-1', 'SNAP-CRIT', 'TERRAIN-FLAT-COST', 'U2', 'U3', 'WARLORD-BLOCKED', 'X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7', 'Y1-1', 'Y1-2', 'Y1-3', 'Y1-4', 'Y1-5', 'Y1-6', 'Y1-7', 'Y1-8', 'Y2-1', 'Y2-2', 'Y2-4', 'Y2-5', 'Y3-1', 'Y3-2', 'Y3-3', 'Y3-4', 'Y3-5', 'Y3-STAGE-ROT', 'Y4-10', 'Y4-12', 'Y4-13', 'Y4-15', 'Y4-16', 'Y4-17', 'Y4-18', 'Y4-19', 'Y4-2', 'Y4-20', 'Y4-3', 'Y4-4', 'Y4-5', 'Y4-6', 'Y4-7', 'Y4-9', 'Y5-2', 'Y5-5', 'Y5-REDEPLOY-ZONE', 'Y5-UI-1', 'Y5-UI-V', 'Y6-10', 'Y6-12', 'Y6-13', 'Y6-16', 'Y6-17', 'Y6-18', 'Y6-19', 'Y6-20', 'Y6-5', 'Y6-6', 'Y6-7', 'Y6-8', 'Y6-9', 'Z1-BG1', 'Z1-D3', 'Z1-E1', 'Z1-GEL-1', 'Z1-KR1', 'Z1-M1', 'Z1-P1', 'Z3-1', 'Z3-2', 'Z3-4', 'Z3-5', 'Z3-6', 'Z3-7', 'Z3-8', 'Z4-1', 'Z4-2', 'Z4-5', 'Z4-6', 'Z4-7', 'Z5-A1', 'Z5-A2', 'Z5-B2', 'Z5-C1', 'Z5-C2'];

/**
 * Opt-in fixes: implemented behind the switch but NOT played by new games (FIXED_DEFECT_IDS). AI tuning rather than a
 * Godot defect (coordinator decision 2026-12-24: the first goal is a straight Godot transfer). A game plays one only
 * when its rules profile lists it; this build can play such a profile (canPlayRulesProfile).
 */
export const OPT_IN_DEFECT_IDS: readonly GodotDefectId[] = ['AI5-ORK-AGGRESSION'];

/** True = reproduce Godot's behaviour for `id` in this context. */
export function godotDefect(ctx: { readonly settings: { readonly godotDefects?: ReadonlySet<GodotDefectId> } }, id: GodotDefectId): boolean {
  return (ctx.settings.godotDefects ?? GODOT_FAITHFUL).has(id);
}

/** rollVariableCharacteristic's fixes for this context (rules/dice.ts DiceFixes): D-DICE-1 (NdK+M rolled), D-DICE-2 (fractions refused). */
export function diceFixes(ctx: { readonly settings: { readonly godotDefects?: ReadonlySet<GodotDefectId> } }): { ndm: boolean; fraction: boolean } {
  return { ndm: !godotDefect(ctx, 'D-DICE-1'), fraction: !godotDefect(ctx, 'D-DICE-2') };
}

/**
 * godotDefect for a ctx-less rules helper that is handed the game state (a "board"): the board's own
 * meta.rules_profile, the same source createEngineContext builds ctx.settings.godotDefects from.
 * A board without meta (a partial copy) reads as Godot-faithful.
 */
export function godotDefectOn(board: unknown, id: GodotDefectId): boolean {
  return godotDefectsForState(board).has(id);
}

/** GODOT_FAITHFUL minus `ids`: the set a fixed-mode test (or a game playing those fixes) runs with. */
export function godotDefectsWithout(...ids: GodotDefectId[]): ReadonlySet<GodotDefectId> {
  const out = new Set<GodotDefectId>(GODOT_DEFECT_IDS);
  for (const id of ids) out.delete(id);
  return out;
}

/**
 * Set `ctx.settings.godotDefects` to GODOT_FAITHFUL minus `ids` on an existing context and return it
 * (a fixed-mode test's context; a host building a game context should use the state's profile instead).
 */
export function withGodotDefectsFixed<C extends { settings: { godotDefects?: ReadonlySet<GodotDefectId> } }>(ctx: C, ...ids: GodotDefectId[]): C {
  ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout(...ids) };
  return ctx;
}

/** The stored form of a game's rules: the defects it plays fixed, sorted (meta.rules_profile). */
export interface RulesProfile {
  fixed: GodotDefectId[];
}

/** The `fixed` list of a meta.rules_profile value (anything else: none). Unknown ids are returned too, as strings. */
export function rulesProfileFixed(profile: unknown): string[] {
  if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) return [];
  const fixed = (profile as { fixed?: unknown }).fixed;
  return Array.isArray(fixed) ? fixed.map((x) => String(x)) : [];
}

/** Per profile object: its set (hot rules helpers ask godotDefectOn per call). */
const SETS = new WeakMap<object, ReadonlySet<GodotDefectId>>();

/** The defects a game with this meta.rules_profile reproduces: every copied defect but its fixed ones. */
export function godotDefectsFor(profile: unknown): ReadonlySet<GodotDefectId> {
  if (profile === null || typeof profile !== 'object') return GODOT_FAITHFUL;
  const hit = SETS.get(profile);
  if (hit !== undefined) return hit;
  const fixed = rulesProfileFixed(profile);
  let out: ReadonlySet<GodotDefectId> = GODOT_FAITHFUL;
  if (fixed.length > 0) {
    const s = new Set<GodotDefectId>(GODOT_DEFECT_IDS);
    for (const id of fixed) if (isGodotDefectId(id)) s.delete(id);
    out = s;
  }
  SETS.set(profile, out);
  return out;
}

/** godotDefectsFor(state.meta.rules_profile). */
export function godotDefectsForState(state: unknown): ReadonlySet<GodotDefectId> {
  const meta = state !== null && typeof state === 'object' ? (state as { meta?: unknown }).meta : undefined;
  return godotDefectsFor(meta !== null && typeof meta === 'object' ? (meta as { rules_profile?: unknown }).rules_profile : undefined);
}

/**
 * Can this build play a game with this profile? Every defect the game plays fixed must be one whose
 * fix this build implements (an unknown id comes from a newer build). `missing` lists the others.
 */
export function canPlayRulesProfile(profile: unknown, implemented: readonly string[] = [...FIXED_DEFECT_IDS, ...OPT_IN_DEFECT_IDS]): { ok: boolean; missing: string[] } {
  const have = new Set(implemented);
  const missing = rulesProfileFixed(profile).filter((id) => !have.has(id));
  return { ok: missing.length === 0, missing };
}

/**
 * The change that stamps a new game's profile (fixed = the defects it plays fixed, default: every fix
 * this build has). No fixes: no change at all (absent = Godot-faithful), so a faithful game's state,
 * saves and hashes are exactly as before the switch existed.
 */
export function rulesProfileChange(fixed: readonly GodotDefectId[] = FIXED_DEFECT_IDS): { op: 'set'; path: string; value: RulesProfile }[] {
  const ids = [...new Set(fixed)].sort();
  return ids.length === 0 ? [] : [{ op: 'set', path: 'meta.rules_profile', value: { fixed: ids } }];
}
