# Board visual parity: Godot battlefield vs the web board (Z2, 2026-12-23)

**Sources**

- **Godot side:** every visual drawn in board space (`BoardRoot`, `TokenLayer`, `GhostLayer`). File:line refer to `40k/scripts/`. HUD panels and dialogs are excluded. Defaults are taken from `SettingsService.gd`: letter style, ring colour mode, labels on.
- **Web side:** `web/packages/board` as the game app (`web/apps/game`) mounts it.

**Web column values**

- **yes**: drawn as in Godot.
- **partial**: drawn, but simpler or only on some paths.
- **missing**: not drawn.
- **app-missing**: drawn only on the board demo page. The game app has no CSS for it. This was checked live on `web/dist/game/` in a hot-seat game: a token keeps a 2 px black outline under `selected`, `can-act`, `target`, `battle-shocked` and `highlight`.
- **n/a**: debug only, a dev tool, a non-default style, or never drawn in Godot itself ("Dead").

**Freq:** R = every turn of an Orks v Custodes game, S = sometimes, Rare.

## A. Per-token markers (TokenVisual.gd, TokenDrawUtils.gd)

| # | Visual (Godot file:line) | Freq | Web | Notes |
|---|---|---|---|---|
| 1 | Letter-style base fill + rim (TokenVisual.gd:1146-1161) | R | partial | base in player colour, 2px stroke |
| 2 | Two-ring token: army/unit-colour band + player-slot ring (TokenVisual.gd:387-417) | R | partial | single player-colour fill |
| 4 | Model art: sprite / tank hull / silhouette glyph / letter (TokenVisual.gd:1182-1204) | R | partial | `silhouettes.ts` (Z2 #13): the T15 glyphs (Godot's default letter style), all 7 categories, tinted with the contrast colour; not ported: dedicated unit sprites, the generic tank sprite (a tank shows the tank glyph), the letter counter under the base; evidence `13-silhouettes-grass-*.png` |
| 5 | Letter-counter label under base (TokenVisual.gd:85-87, 608-678) | R | missing | |
| 6 | Model-type ring for mixed profiles (TokenVisual.gd:1684-1693) | S | yes | `token-markers.ts` (Z3 #9); evidence `.llm/evidence/board-parity/9-*.png` |
| 8 | Wound pips (TokenDrawUtils.gd:80-109) | R | yes | parity #2 (Z2) |
| 9 | Health bar above base (TokenDrawUtils.gd:112-160; TokenVisual.gd:1383-1400) | R | yes | parity #2 (Z2) |
| 10 | Action status tick bar: moved / shot / charged / action / fought (TokenDrawUtils.gd:163-191) | R | yes | parity #3 (Z2) |
| 11 | Fought overlay: wash + green check (TokenDrawUtils.gd:194-225) | R | yes | parity #3 (Z2) |
| 12 | Engaged crossed-swords badge, fights-first/last tint (TokenDrawUtils.gd:228-281) | R | yes | parity #3 (Z2) |
| 13 | Secondary-action badge (TokenDrawUtils.gd:735-766) | S | missing | |
| 14 | Selection ring, pulsing, player border colour (TokenVisual.gd:1560-1573) | R | yes | the board SVG carries its state styles (pulsing yellow outline) |
| — | can-act / target / chosen / highlight / window-target outlines (board classes) | R | yes | target, chosen and window-target are the web equivalents of Godot rows 70, 77 and 89; the app's picked (chosen) charge target is yellow, real clicks: `game-test/scripts/charge-snap-app.ts`, evidence `1-picked-target-yellow-{desktop,phone}.png`. Godot paints a shooting target yellow only in the remote player's view (ShootingController.show_remote_target_assignment); locally it uses the chips and the line (#5) |
| 15 | Unit name plate "Name [alive/total]" (TokenVisual.gd:1724-1790) | R | yes | `token-markers.ts` (Z3 #9); evidence `.llm/evidence/board-parity/9-*.png` |
| 16 | Battle-shock marker: red glow ring + "!" badge (TokenVisual.gd:2301-2324) | S | yes | drawn per model from flags.battle_shocked |
| 17 | Ka'tah "K" readied badge (TokenVisual.gd:2345-2362) | R | yes | d81c8f852 |
| 18 | Special-weapon dashes (TokenVisual.gd:1526-1558) | R | yes | `token-markers.ts` (Z3 #9); evidence `.llm/evidence/board-parity/9-*.png` |
| 19 | Colour-blind shape badge (TokenVisual.gd:2420-2462) | S | missing | opt-in setting |
| 20 | Exhaustion dim of acted units (TokenVisual.gd:137-142, 305-310) | R | yes | parity #3 (Z2) |
| 21 | Token slide animation (Main.gd:15108-15120) | R | yes | `ai-turn.ts` (Z3 #10); evidence `.llm/evidence/board-parity/10-*.png` |
| 3, 7, 22-28 | Slot pulse, select-only number, MfD/Beacon/cracks/preview glow (non-letter styles), style art, debug, wound chip | — | n/a | not shown in Godot's default style, or Dead |

## B. Board surface, terrain, objectives, zones

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 29 | Board background + shader (BoardBackground.gd:30-33) | R | yes | `board-surface.ts` (Z2 #13): the grass texture tiled 20 x 20, Godot's grid colour, the wood + gold frame (BoardUI default; renderBoardSvg stays flat unless `surface: 'grass'`); not ported: the shader's +/-0.02 colour noise and normal map; evidence `13-silhouettes-grass-*.png` |
| 30 | Frame + 6" grid (BoardVisual.gd:110-131) | R | yes | 6" grid lines |
| 31 | Gothic ornaments (Main.gd:15278-15376) | R | yes | `board-surface.ts` gothicBorderSvg (Z2 #13): edges, corner brackets, midpoint ticks, with BoardUI's grass frame; evidence `13-silhouettes-grass-*.png` |
| 32 | Terrain pieces (TerrainVisual.gd:175-205) | R | partial | polygons, no texture shaders |
| 33 | Terrain walls (TerrainVisual.gd:247-268) | R | yes | `svg.ts` g.walls (Z2 #13): solid / window / door in TerrainVisual's colours and widths, over the pieces. Only legacy saves carry walls: the 11e layouts have `walls: []` (their walls are thin pieces), so the app's scenarios show none; board e2e on save audit_383; evidence `13-walls-*.png` |
| 34 | Terrain scatter (TerrainVisual.gd:328-563) | R | yes | `terrain-scatter.ts` (Z2 #13): _add_terrain_decorations, Godot's seeded props draw for draw (hash(id) + PCG32; checked against Godot 4.4.1 headless), the tilepack PNGs embedded; BoardUI default on (show_terrain_scatter); evidence `13-silhouettes-grass-*.png` |
| 36 | Terrain cover shields (TerrainCoverOverlay.gd:167-220) | S | yes | board/src/toggles.ts (off by default, as Godot) |
| 37 | Objective control area, controller colour (ObjectiveVisual.gd:135-175, 269-310) | R | yes | objective + objective-range, data-controller fill |
| 38 | Terrain-hosted objective areas (ObjectiveVisual.gd:105-130) | R* | missing | layout-dependent |
| 39 | Objective marker disc (ObjectiveVisual.gd:216-260) | R | partial | plain disc |
| 40 | Objective labels: id + control text (ObjectiveVisual.gd:180-211) | R | yes | `objective-markers.ts` (Z3 #8); evidence `.llm/evidence/board-parity/8-*.png` |
| 41 | Control-change flash (ObjectiveVisual.gd:323-383) | R | yes | `objective-markers.ts` (Z3 #8); evidence `.llm/evidence/board-parity/8-*.png` |
| 42 | Tempting Target / Loot / card-action badges (ObjectiveVisual.gd:385-461) | S | yes | `objective-markers.ts` (Z3 #8); evidence `.llm/evidence/board-parity/8-*.png` |
| 43 | Terrain card-action overlay (CardActionOverlay.gd:40-110) | S | missing | |
| 44 | Deployment zones: tint, marching border, hatching (DeploymentZoneVisual.gd:79-360) | R (deploy) | partial | tinted polygons |

## C. Deployment and reserves

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 45 | Placement ghost (GhostVisual.gd:57-132, 391-415) | R | yes | ghost placement legal/illegal |
| 46 | Ghost → nearest-model coherency line (GhostVisual.gd:176-213) | R | yes | `deploy-draft.ts` (Z3 92a4f8149: per-model deployment, Single default ec8617fbd; reserves arrivals per model 06733a1a3 / 251bbd517); evidence `11-deploy-per-model-*` |
| 47 | Exclusion clamp tether (GhostVisual.gd:134-168) | S | missing | |
| 49 | Coherency distance label (DeploymentController.gd:1516-1545) | R | yes | `deploy-draft.ts` (Z3 92a4f8149: per-model deployment, Single default ec8617fbd; reserves arrivals per model 06733a1a3 / 251bbd517); evidence `11-deploy-per-model-*` |
| 50 | 2" coherency circles round placed models (CoherencyCircleVisual.gd:47-77) | R | yes | `deploy-draft.ts` (Z3 92a4f8149: per-model deployment, Single default ec8617fbd; reserves arrivals per model 06733a1a3 / 251bbd517); evidence `11-deploy-per-model-*` |
| 51 | Infiltrator exclusion line (InfiltratorExclusionVisual.gd:124-252) | S | yes | `infiltrator-line.ts`; GODOT DEFECT Z3-5 copied (the label reads 9" at 8") (Z3 #11); evidence `.llm/evidence/board-parity/11-*.png` |
| 52 | Deep Strike / reserves exclusion bubbles (DeepStrikeExclusionVisual.gd:246-376) | S | yes | ca95dbd3 / e23b4447 |
| 53 | Strategic Reserves 6" band (StrategicReservesZoneVisual.gd:199-330) | S | yes | `reserves-band.ts` (Z3 #11); evidence `.llm/evidence/board-parity/11-*.png` |

## D. Movement

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 54 | Drag ghost(s) (GhostVisual.gd:57) | R | yes | |
| 55 | Ghost coherency lines (GhostVisual.gd:215-259) | R | yes | move-preview coherency |
| 56 | Inches-moved + coherency status label (MovementController.gd:3685-3740) | R | yes | move-readout |
| 57 | Drag ruler: budget-coloured, band ticks, waypoints (MovementRangeVisual.gd:86-200) | R | partial | ruler-run line |
| 58 | Movement reach circles (MovementController.gd:6685-6800) | R | yes | range-circle |
| 59 | Enemy ER rings while moving (MovementController.gd:6804-6845) | R | yes | er-overlay |
| 60 | Carried-model coherency ring (MovementController.gd:6907-6930) | R | partial | via coherency lines |
| 61-63 | Staged paths, planning arrows, confirmed trails (HumanMovementPathVisual.gd:79-271) | R | partial | move-trails, no arrowheads |
| 64 | Multi-select box + rings (MovementController.gd:6599-6646) | S | yes | select-box / group-ring |
| 65 | Disembark 3"/6" range outline (DisembarkController.gd:173-300) | S | partial | drawn under the per-model disembark draft (f4534911a) |
| 66 | Scout move visuals (Main.gd:16960-17560) | S | partial | as movement |

## E. Shooting

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 69 | Weapon range circles + RF / melta half-range (RangeCircle.gd:22-91) | R | yes | `shooting-aids.ts` (Z4 #5); evidence `.llm/evidence/board-parity/5-*.png` |
| 70 | Target eligibility rings, green / grey (ShootingController.gd:1826-1872) | R | partial | `target` class only |
| 71 | Per-target distance labels (ShootingController.gd:2351-2375) | R | yes | `shooting-aids.ts` (Z4 #5); evidence `.llm/evidence/board-parity/5-*.png` |
| 72 | Hover LoS line, clear/obscured/blocked (LOSLineVisual.gd:52-80) | R | yes | `shooting-aids.ts` (Z4 #5); evidence `.llm/evidence/board-parity/5-*.png` |
| 73 | Target letter chips A/B/C (ShootingController.gd:1990-2050) | R | yes | `shooting-aids.ts` (Z4 #5); evidence `.llm/evidence/board-parity/5-*.png` |
| 74 | Shooting line + tracer (ShootingLineVisual.gd:91-180) | R | yes | `shooting-aids.ts` (Z4 #5); evidence `.llm/evidence/board-parity/5-*.png` |
| 75 | AI targeting line + result float (ShootingController.gd:2855-2899) | R (v AI) | yes | `ai-turn.ts` (Z3 #10); evidence `.llm/evidence/board-parity/10-*.png` |

## F. Charge

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 76 | 12" declaration envelope (ChargeController.gd:5246-5410) | R | yes | `charge-aids.ts` (Z4 #7); evidence `.llm/evidence/board-parity/7-*.png` |
| 77 | Charge target squares (ChargeController.gd:2153-2177) | R | partial | target class |
| 78-79 | Charge line + animated arrow with roll result (ChargeArrowVisual.gd:90-200) | R | yes | `charge-aids.ts` (Z4 #7); evidence `.llm/evidence/board-parity/7-*.png` |
| 80 | Trajectory preview + min-roll (ChargeTrajectoryPreview.gd:122-230) | R | yes | `charge-aids.ts` (Z4 #7); evidence `.llm/evidence/board-parity/7-*.png` |
| 81 | Per-model charge reach rings after the roll (ChargeController.gd:5434-5500) | R | yes | Z2 gap sweep row 44: charge-aids.ts chargeMoveRingsSvg (was "partial", in fact missing: the move range-circle / ER overlay only ran in MOVEMENT) |
| 82 | Target ER rings (EngagementRangeVisual.gd:52-76) | R | yes | Z2 gap sweep row 44: chargeMoveRingsSvg (target models ringed at base + 2") |
| 83 | Charge ghost: green / red / cyan snapped (ChargeController.gd:2773-2913) | R | partial | legal / illegal |
| 84 | Direction feedback arrow (ChargeDirectionVisual.gd:45-150) | R | yes | `charge-aids.ts` (Z4 #7); evidence `.llm/evidence/board-parity/7-*.png` |

**Web deviation — Snap to Contact fallbacks (Z2, 5255990e2).** Stage 1 is the Godot port
(`flows.snapToContact` = ChargeController._on_auto_path_charge: base to base first, then widening
gaps, nearest target first). When the phase refuses that placement, the web adds two fallbacks
that Godot's snap does NOT have (`src/charge-fallback.ts`). Godot leaves the player to drag by hand.
1. AIDecisionMaker._compute_charge_move's formation, with attached CHARACTERs placed beside it.
2. A compact block around the target, retried with the models the phase's 11.04 verdict names
   placed first.

Why: all 209 recorded successful charges in the 19 replay fixtures pass with these fallbacks.
Without them, 93 were refused (e.g. a led unit: 14 Boyz + Warboss + Painboss, audit_372, where
the Godot snap breaks coherency and the characters riding the AI formation end apart).
Only a formation the phase accepts is ever run.
Since the staged charge (Z2, AI2 tutorial gap 10) a formation is never run by Snap itself: Snap, a fallback
or a drop PLACES the models (ghosts; each placement passes preview chargeModelDrop, as ChargeController's
per-model drop), and "Confirm Charge Moves" (#confirm-charge) sends the one APPLY_CHARGE_MOVE; "Undo Last
Model" (#undo-charge-model) sends the last placed model back (one model per press, also after a Snap: _moved_model_order). As in Godot (_on_auto_path_charge over models_to_move), a Snap with
models already placed keeps them and snaps only the rest; the two web fallbacks run only when nothing is placed. When nothing the board tries is accepted, Snap says "No legal charge
move found for this roll" next to Skip Charge (G5 desktop t8: the spots in range were all taken).

**Disembark placement (Z2, f4534911a; was a web deviation, AI2 tutorial gaps 7 + 11).** As Godot's
DisembarkController: the host's 'disembark' board move runs the board's per-model draft, one model per
click, each judged as `_validate_disembark_position` does (wholly within the set-up range of the hull,
on the board, clear of every model, out of Engagement Range unless a Combat Disembark), with Undo, the
range outline and the "Models: p/t" counter in `#disembark-place`; each draft goes to the host
(`onDraft`), whose Confirm sends CONFIRM_DISEMBARK. Escape (or the host's `cancelMove()`, for a unit
switch) ends the placement and calls `onMoveCancel(spec)`: the host closes its prompt and, for READIED
BRAWLERS, sends SKIP_ASSAULT_DISEMBARK, as MovementController._on_disembark_canceled does. The one-click
fitted squad placement (`src/disembark-fit.ts`) is no longer used by the host move.

## G. Fight / engagement

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 87 | Persistent engagement rings, any phase (PersistentEngagementOverlay.gd:49-82) | R | yes | `engagement.ts` (Z4 #6); evidence `.llm/evidence/board-parity/6-*.png` |
| 88 | Fighter ER circles (FightController.gd:1038-1069) | R | yes | `engagement.ts` (Z4 #6); evidence `.llm/evidence/board-parity/6-*.png` |
| 89 | Melee target highlights (FightController.gd:1071-1135) | R | partial | target class |
| 90 | Pile-in / consolidate 3" circles (FightController.gd:3273-3332) | R | partial | range-circle while dragging |
| 91 | Base-to-base lock "B2B" marker (FightController.gd:3334-3363) | R | yes | `engagement.ts` (Z4 #6); evidence `.llm/evidence/board-parity/6-*.png` |
| 92 | Pile-in arrows to the closest enemy (PileInMovementVisual.gd:56-185) | R | yes | `engagement.ts` (Z4 #6); GODOT DEFECT copied: the path "over" colour uses a hard-coded 3"; evidence `.llm/evidence/board-parity/6-*.png` |
| 93 | Pile-in coherency lines (FightController.gd:3432-3450) | R | yes | move-preview coherency |

## H. Damage, allocation, Command / Scoring

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 95 | Damage flash (DamageFeedbackVisual.gd:136-150) | R | yes | parity #4 (Z2) |
| 96 | Floating "-N" damage number (DamageFeedbackVisual.gd:152-185) | R | yes | parity #4 (Z2) |
| 97 | Death animation (DamageFeedbackVisual.gd:201-282) | R | partial | parity #4: ring, flash, debris, skull; the Kenney explosion flipbook not ported |
| 98 | "DESTROYED: Unit" notice (DamageFeedbackVisual.gd:283-322) | R | yes | parity #4 (Z2) |
| 99 | Attack context: attacker red / defender gold + arrow (AttackContextVisual.gd:58-78) | R | missing | |
| 100 | Casualty-pick highlights (WoundAllocationBoardHighlights.gd:62-100) | S | partial | save-picks rings |
| 102 | Battle-shock roll-call rings (CommandController.gd:1299-1344) | S | missing | |
| 103 | Out-of-coherency warning (CoherencyWarningVisual.gd:61-109) | S | yes | a404dd399 |
| 104 | Revive set-up preview (ReviveSetupPreview.gd:19-25) | S | missing | Orks |

## I. AI

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 106 | AI active-unit highlight (AIUnitHighlight.gd:30-50) | R (v AI) | yes | `ai-turn.ts`; the app sets BoardUI.aiSeats in web/apps/game play.ts (pending, outside Z2) (Z3 #10); evidence `.llm/evidence/board-parity/10-*.png` |
| 107 | AI movement trails (AIMovementPathVisual.gd:54-108) | R (v AI) | partial | move-trails |
| 108 | AI suggestion overlay (K) (AISuggestionBoardOverlay.gd:314-460) | S | yes | ai-suggestion-overlay |
| 109 | AI thought links (AIThoughtLinkVisual.gd:45-109) | S | missing | |

## J. Player tools

| # | Visual | Freq | Web | Notes |
|---|---|---|---|---|
| 110 | Measuring tape T (MeasuringTapeVisual.gd:33-150) | S | yes | |
| 112 | Tactical 1" grid G (Main.gd:15531-15583) | S | yes | board/src/toggles.ts (G; phone: Grid button) |
| 113 | Aura rings A (Main.gd:15440-15526) | S | yes | board/src/toggles.ts (A; phone: Rings button) |
| 115 | Threat overlay, Tab hold (ThreatOverlay.gd:608-660) | S | yes | board/src/toggles.ts (Z4; phone: Threat toggle) |
| 116 | LoS probe, X hold (LineOfSightVisual.gd:40-165) | S | yes | board/src/toggles.ts (X held; phone: Probe toggle) |
| 117 | Sight-line overlay, L hold (LoSDebugVisual.gd:104-215) | S | yes | |
| 118 | Vision map, Shift+L (VisionMapOverlay.gd:715-838) | S | yes | |

### Added from Z5's Godot visual-baseline mapping (UI-only scenarios with no Playwright twin; 2026-12-24)

| # | Visual (Godot scenario) | Freq | Web | Notes |
|---|---|---|---|---|
| 119 | Unit label hidden when zoomed out below 0.6 (T16_label_zoom_hide; TokenVisual.t16_apply_zoom) | R | missing | the board zooms now (Z2 25b2fb64d), labels do not hide yet |
| 120 | Status icons capped at 3 with a "+N" chip (T17_status_overflow) | S | missing | |
| 121 | Wound chip "N/M" (T18_wound_chip) | S | missing | rows 22-28 call the chip Dead in the default style; check the style first |
| 122 | Camera fit to the decision in hand (T22_auto_zoom_decision) | R | partial | the board pans the reveal targets above a covering panel (#fitView); no auto-zoom |
| 123 | Active player's frame tint on the board edge (T25_edge_tint) | R | missing | |
| 124 | R ruler tool (T31_ruler_tool) | S | missing | compare row 110 (the T measuring tape, yes) |
| 125 | Roster strip along the board (T37_roster_strip) | R | missing | the game app has a unit list in its HUD (ui-kit), not on the board |
| 126 | Roster filter chips (T38_filter_chips) | S | missing | with 125 |
| 127 | Camera zoom: wheel / pinch / +- anchored on the cursor, two-finger pan, Fit (BoardCamera, TouchInputAdapter; cursor_focused_zoom, scroll_wheel_zoom, wheel_zoom_ui_scoped) | R | yes | Z2 25b2fb64d; touch controls in the board panel (Godot: over the board); Z5 writes the 3 zoom twins; evidence `.llm/evidence/phase5/13-*` |
| 119, 120 | Pad reticle; plan-editor intent badges | Rare | n/a | pad / dev tool |

Godot-side defects the inventory found (not ported as defects):

- In letter style, the placement ghost never turns red. That style ignores `set_validity` (GhostVisual.gd:70-81 vs 391-415).
- The MfD / Beacon / damage cracks markers never show in the default style.
- The hover ring and the R ruler are dead.

## Proposed build order (missing / app-missing / partial, by frequency in an Orks v Custodes game)

1. **Unit state outlines in the app** (14, can-act / target / chosen / window-target, 70 / 77 / 89, 16 battle-shock):
   - the board brings its own state styles, so the app shows the selection, the units that can act, targets and battle-shock;
   - one change, and it unblocks every phase.
2. **Wounds** (8 pips, 9 health bar): Custodes are multi-wound everywhere.
3. **Per-unit status markers** (10 action ticks, 11 fought overlay, 12 engaged swords badge, 20 exhaustion dim).
4. **Damage feedback** (95 flash, 96 floating number, 97 death, 98 DESTROYED notice).
5. **Shooting aids** (69 weapon ranges, 71 distance labels, 72 hover LoS line, 73 target chips, 74 shooting line).
6. **Engagement** (87 persistent ER rings, 88 fighter ER, 91 B2B marker, 92 pile-in arrows).
7. **Charge aids** (76 12" envelope, 78-79 charge arrow + roll, 80 trajectory / min roll, 84 direction arrow).
8. **Objectives** (40 labels, 41 control flash, 42 mission / LOOT badges).
9. **Name plate** with alive/total (15), special-weapon dashes (18), model-type ring (6).
10. **AI turn visuals** (106 active-unit highlight, 75 AI targeting line), token slide (21).
11. **Deployment helpers** (46, 49, 50 coherency in deploy; 53 SR band; 65 disembark range; 51 infiltrator line).
12. **Toggles** (113 aura rings A, 115 threat Tab, 116 LoS probe X, 112 1" grid G, 36 cover shields).
13. **Cosmetic** (4 model art / silhouettes, 29 board shader, 31 ornaments, 33 walls, 34 scatter).

Each item gets a board e2e (desktop + phone) with a screenshot of the effect.
