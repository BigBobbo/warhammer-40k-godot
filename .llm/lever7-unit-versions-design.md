# Lever 7: per-unit content versions, so per-unit answers outlive unrelated actions (design note, C1)

Status: DESIGN ONLY. Nothing is built. The coordinator decides after the Phase A measurement.

## The problem

Per-unit answers are memoised per (tracked state, epoch) today, e.g. `memoHasEligibleTargets`
(rules/targeting-memo-cache.ts). Every applied batch bumps the epoch, so the memo is empty again on
the next action. The judge panel measured 0 hits in 1959 calls on tree 6. The pool is L5 at about 7%:
hasEligibleTarget 2.2% and the engaged checks 1.6%. Part of it sits in P1 movement, which lever 1
already removes.

## What a cross-action key must cover (pilot: hasEligibleTarget)

`hasEligibleTargetImpl(actor, board, deps)` reads:

1. **The actor unit:** owner, flags (`in_engagement`), keywords, models (alive, position, base,
   rotation, elevation), weapons (`getUnitWeapons`, `resolveBearerModel`), loadout stamps.
2. **Every enemy unit:** existence and order, alive models and geometry, keywords, flags (hidden,
   battle-shocked, embarked…), attachment (bodyguard/character targeting rules).
3. **Terrain:** array identity, terrainVersion, or content.
4. **Codex hooks through `deps.env`:** `weapon_gets_close_quarters`, Lone Operative, Psychic Veil,
   cannot-be-targeted effects. These can read ANY part of the state: phase_state, players, factions,
   stratagem_manager, missions.
5. **Static tables:** weapon profiles and data. These are stable for a game.

Items 1–3 fit per-unit and per-terrain versions. Item 4 is the risk: a hook's read set is open-ended.
So the key needs a coarse "everything that is not a unit" component as well. That rest-of-state
component changes on many actions (phase_state writes, CP and VP), which could cap the hit rate.

## Mechanism

- **Versions.** `unitVersion(state, id)` and `nonUnitVersion(state)`, kept in core/epoch.ts next to
  AI2's attachVersion.
  - The appliers bump a unit's version for any write under `units.<id>`.
  - They bump every unit (the set version) for writes to `units` or the root.
  - They bump nonUnitVersion for any write outside `units`. `history` and `phase_log` are excluded:
    nothing reads them for targeting. To be checked per consumer.
- **Direct writes.** The pipeline writes some unit fields directly. That is why the epoch caches are
  off during dispatch. Versions only see applier writes, so the consumer stays gated by
  `isTrackedState` (outside dispatch), exactly like today's memo. Its gain comes only from carrying
  answers across dispatches, never within one.
- **Audit.** The epoch-audit infrastructure (core/epoch-audit.ts) extends to versions. At every epoch
  boundary it compares a content fingerprint (JSON) per unit and for the rest of the state with the
  last one recorded. A changed fingerprint without a version bump is a failure. Writes that happen
  between dispatches outside the appliers (lazy loadout stamps, AUDIT_UNREAD_KEYS) are allowed as
  today.
- **Consumer key.** `(actor version, enemy-side combined version, terrain version, nonUnitVersion,
  ctxKey)`.
  - The enemy-side combined version is the sum of the enemy units' versions plus the unit-set
    version. It must be cheap: kept per side by the appliers.
  - Check mode `W40K_UNIT_VERSION_CHECK=1` recomputes on every hit and throws on a difference, as
    W40K_ASSERT_HET does.

## Phases

**A. Measure first (~2 h, no core change).**
- In a scratch build, compute content fingerprints directly (JSON) for: the actor, the enemy side, the
  terrain, and the rest of the state minus history and phase_log.
- Key a cross-action hasEligibleTarget memo on them.
- Count hits and misses over the bench roots and 50 mid-game play-outs, recomputing every hit to
  prove the key is complete.
- Expected risk: the rest-of-state fingerprint changes on most actions (phase_state, CP), which would
  cap the hit rate.
- Decision rule: if the hit rate × hasEligibleTarget share < ~1%, drop the lever. That number decides
  whether B–D are worth ~20 h.

**B. Versions in the appliers plus the audit (~6 h).**
- epoch.ts versions, applier calls (like noteAttachWrite), and audit extensions.
- Gate: the full suites under the audit, freeze mode, bench, and segment survey.

**C. Pilot consumer (~4 h).**
- memoHasEligibleTargets keyed on the versions, with its check mode.
- Gate: the full suites with the check mode on, bench --check normal + freeze, segment survey, and
  SIM mid-game 600/600.

**D. Roll-out (~8–10 h).**
- Engaged checks (erSet / erModelOf), movement validation and others, each with its own read-set
  analysis and check mode. Each consumer's dependency completeness is the medium-high risk the panel
  named. Its check mode plus the audit are the proof.

## Interactions

- **Lever 6** (flat model index per tracked state and epoch) and lever 7 both target the engaged
  scans. Do lever 6 first if AI3's lever-4 re-profile still shows >2%. Lever 7's D phase then applies
  to what remains.
- **AI2's attachVersion** (64d98c182 / 4d3277378) is the same applier-hook pattern. Lever 7's B phase
  should share its path parsing (one `noteWrite` that bumps the epoch, terrain, attach and unit
  versions in a single pass).

## Phase A result (2026-12-23): NO-GO, lever dropped

Measured in a scratch build on epic-bell 9a21f2a1d. ShootingPhase.hasEligibleTargets is the only caller,
and today it is not memoised. The memo was cross-action and cross-play-out, and every hit was
recomputed against a fresh answer.

| key | bench orks (224 calls) | bench ironhands (1188) | mid-game g20 R2, 50 play-outs (5876) |
|---|---|---|---|
| complete: whole state minus history/phase_log + unit | 0 hits | 0 hits | 0 hits |
| UNSAFE upper bound: units + terrain only | 0 hits | 0 hits | 601 (10%), 0 mismatches |
| hasEligibleTarget share of wall | 2.4% | 7.1% | 2.7% |
| projected saving | 0 | 0 | 0.33% (upper bound, key not proven complete) |

Every action changes some unit or phase_state, so a correct key never repeats; even the unsafe one
barely does. Well under the ~1% bar, so phases B–D are not built.
