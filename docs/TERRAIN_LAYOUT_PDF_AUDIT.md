# Terrain layouts vs the official Event Companion PDF - audit

Audit date: 2026-12-05. Scope: the 45 official 11th-edition terrain layouts the app ships
(`server/public/calc/terrain-11e.mjs`, generated from `40k/terrain_layouts/*.json`, which the game loads too),
measured against the layout cards of Games Workshop's *Warhammer 40,000 Event Companion*. Nothing in the app was
changed: this document, `scripts/40kdc/audit-layouts-vs-pdf.py` and `scripts/40kdc/layout-pdf-audit.json` are new.

## Verdict

- **All 45 layouts are flagged** under the rule below; 321 of 718 data footprints (terrain areas) are flagged,
  2 footprints on the cards have no data area at all, 137 of the 1001 measurable dimension
  labels printed on the cards disagree with the data by more than 0.25".
- The errors range from gross to small: 64 flagged footprints are more than 2" off (the worst - pieces swapped,
  flipped or moved by 5-24" - on p10 `take_and_hold_mirror_2` (24.1"), p20 `take_and_hold_vs_reconnaissance_3` (5.4"), p27 `disruption_vs_purge_the_foe_1` (10.6"), p28 `disruption_vs_purge_the_foe_2` (5.8"), p39 `disruption_vs_reconnaissance_1` (16.8"), p40 `disruption_vs_reconnaissance_2` (18.7"), p43 `disruption_vs_priority_assets_2` (16.3"), p44 `disruption_vs_priority_assets_3` (9.9")), 156 are 0.6-2" off (typically a 1" shift, e.g. the bottom-left
  Large ruin of `take_and_hold_mirror_1`: card 4" from the edge, data 3"), 101 are within 0.6" or are rotation-only.
- **Zones are right** on all 45 cards (same deployment, IoU >= 0.988). **Objective checks pass on 42 of 45**
  (same count per role, the card's icon sits on the data's host piece, home colours right); an objective still
  inherits any error of its host piece. The exceptions: `take_and_hold_mirror_2` (centre objective on the wrong
  pieces, because the data swaps the centre pieces), `disruption_vs_reconnaissance_2` (both home ruins 6" out of
  place) and `disruption_vs_priority_assets_3` (the card itself shows only one of the two expansion objectives).
- **Origin: the dataset, not our code.** All 718 audited data footprints were re-derived from the raw
  coordinates of `@alpaca-software/40kdc-data` **1.0.19** (2 Jul 2026, layouts marked `pre-launch-provisional`;
  44 of 45 have source `custom`) with the package's own resolver and our 90-degree frame rotation: they match
  `40k/terrain_layouts` to 7.1e-15" and `terrain-11e.mjs` to 0.007" (its 2-decimal rounding).
  Every footprint discrepancy is therefore already in the dataset's raw piece positions/rotations/templates.
- **A newer dataset would fix most, not all.** The newest release on npm, **1.5.4** (1 Dec 2026), and 1.4.5 (the
  version `scripts/40kdc/package.json` already pins, but whose layouts were never regenerated into the game)
  replace those layouts with `battlemaster-11e` imports. Audited the same way they are far closer (max error per
  layout 0.18-1.85", every gross error gone, 9 label contradictions instead of 80), but
  41 of 45 layouts are still flagged (190 footprints), including the 4"-vs-3" Large ruins of
  `take_and_hold_mirror_1`. See [Newer dataset](#does-a-newer-alpaca-software40kdc-data-change-the-flagged-layouts).

## Rebuilt 2026-12-05

After this audit the web apps' layouts (Combat Calc board, Terrain Setup) were **rebuilt from the cards**; the
findings below describe GW's dataset as the game still ships it (`40k/terrain_layouts/*.json` and the Godot game
were not changed).

- **Tool:** `scripts/40kdc/rebuild-layouts-from-pdf.py PDF --base BASE.json` (reuses this audit's PDF extraction;
  `BASE.json` is the uncorrected bundle, `cd server && node tools/gen-calc-terrain.mjs --base-json BASE.json`). It
  writes the committed, reviewable `server/tools/data/terrain-11e-pdf-layouts.json` (every polygon, changed parent
  and area links, added areas, objectives, the labels the card contradicts, notes, and per-piece provenance), which
  `server/tools/gen-calc-terrain.mjs` applies to build `server/public/calc/terrain-11e.mjs` (same format as before;
  it refuses a fixture that misses a layout or a piece).
- **Rules:** each area is a rigid fit of its template to the card's own outline (a trapezoid's hand decided by the
  outline's fill: 6 drawn as the mirror image of the data); a rectangle's 180-degree turn decided by the wall art; twins
  averaged to exact 180-degree symmetry; pieces within 0.53 degrees of square made square. Then the **printed labels
  win**, solved together by least squares: every label moves its piece (706 areas shifted, 176 turned; a turn is held
  to 1.5 degrees from the drawing, 51 pieces where the labels would turn it further), and **pieces the card draws
  touching stay touching** (145 drawn contacts, 0.06" or closer on the card, kept to 0.1"): a piece a label moves takes
  the piece it touches along, sliding along the shared edge where it can. Pieces the card draws apart never overlap.
- **Walls and features from the card's art:** each feature image (ruin walls EF/GH/AB/CD, short and tiny corners,
  generators, pipes, gantries, barricades, catwalks) is calibrated against the data (where a piece stands relative to
  its image, by consensus of the layouts that agree), then every data feature is paired one to one with the card's
  images and placed where its image is drawn, on the area under it (38 moved to another area). A ruin takes the
  outline its art is drawn with: EF and GH give 90 left and 90 right corners; AB and CD both give the right-hand
  balanced outline (as most of the data had it), the left only on p39, the one card that draws its AB art mirrored.
  **Added:** the four ruin walls the cards of p16, p22 and p29 draw and the data lacks (12 pieces). **Replaced:** 8
  data walls only another piece's art can take (p12, p13, p25, p38: removed in the fixture's `removed`, their
  replacements added). A feature with no art on its card keeps its place on its area: p29's and p32's catwalks (no
  catwalk image) and p29's four short corners (drawn with images no other card uses, so not calibrated). Each feature is averaged with its twin;
  page 43's barricades, drawn both pairs turned the same way, keep the first's turn and the twin is its exact 180-degree
  turn. A feature whose template overhangs its area is slid onto it (138, at most a few tenths of an inch).
- **Objectives** are hosted by the area the card's icon marks (p44's missing expansion icon: the twin of the shown
  one). Links between pieces the card draws apart are removed (26 link changes; p10's centre mediums linked). p39
  gained the two short line areas under its catwalks.
- **Re-audit of the rebuilt data** (same thresholds, `--explain` attributes each flag to the fixture's provenance):
  45 audited, 0 PDF outlines without data, zones 45/45, 36 layouts / 98 footprints still flagged, **0 labels
  flagged, 0 unexplained**. Every remaining footprint flag is a card-internal contradiction: printed labels that move a
  piece off its drawn outline (45, "labels agree, drawing differs") or the card drawing a piece out of symmetry with
  its twin / off its template (53). Features: 1256 of 1260 on their card art (the 4 catwalks of p29 and p32, which
  have none), 0 card images without a feature; contacts: 145 drawn, 0 not kept. All 861 measurable labels are held to
  0.25" (834 to 0.1", 748 to 0.02"); the largest miss is p10's 7" at 6.77", where two labels and the drawn angle
  disagree.
- **Tests:** `server/tests/terrain-pdf-layouts.test.mjs` (bundle = fixture, exact symmetry, every area within 0.3" of
  its drawn outline plus its documented moves, the same 28 pieces on every card, every wall and feature where its card
  art stands and of its piece's shape, drawn contacts kept, facts read off p10, p11, p13, p15, p16, p22, p27, p29, p31,
  p33, p36, p39, p44, p46, p49). Overlays of all 45 cards are written by the audit's `--overlays`.

## Event Companion v1.4 (2026-12-09)

GW's Event Companion **v1.4** (93 pages, sha256 `a71bb588…114c`; not committed) redraws **26 of the 45 layout cards**
(its page 7 lists them; it also amends a mission card and the FAQs, page 4: not covered here). The redrawn cards are
single raster images (~29-50 px per inch), not vector art, so the v1.2 tool above cannot read them. Most move terrain
substantially and several change deployment (e.g. p10 Take and Hold vs Take and Hold B: Dawn of War to Search and
Destroy; p17: Hammer and Anvil to Sweeping Engagement).

- **Applied: all 26 redrawn cards** (p10, 11, 12, 14, 15, 16, 17, 19, 20, 23, 26, 27, 31, 32, 33, 35, 39-45, 47,
  51, 53; the 10 Take and Hold cards first, 2026-12-09, the other 16 and the printed-label solve 2026-12-10). The 19
  cards not listed as updated were compared with v1.2 page by page: identical drawings and text.
- **Tool:** `scripts/40kdc/ec14/rebuild-v14-layouts.py PDF --v12 V12.json --pages 10,11,...` (`V12.json` is the
  v1.2 bundle, `cd server && node tools/gen-calc-terrain.mjs --v12-json V12.json`; Python with numpy, scipy, opencv,
  PyMuPDF). It writes `server/tools/data/terrain-11e-v14-layouts.json`: whole-layout replacements (pieces, objectives,
  deployment, the card's icons, per-piece provenance), which `gen-calc-terrain.mjs` applies over the v1.2 layouts,
  refusing an entry without the standard kit (4 large, 2 trapezoid, 4 medium, 2 long line, 4 short line areas) or with
  a feature or objective on a missing area. `--overlays DIR` draws the fit over each card for review.
- **Method:** the board is the inner edge of the card's border; the red / blue zones are scored against every
  deployment. Terrain areas: each template is correlated over the card at every 2 degrees (footprint fill and dark
  outline), the best non-overlapping set of exactly the kit's 16 is chosen (branch and bound over the top candidates of
  twin pairs), then fitted jointly with exact 180-degree symmetry; near-square pieces are squared, pieces whose
  corners sit on the card's dotted guide lines are snapped to them, and a square piece within 0.12" of a whole inch
  from the table edges is moved onto it (the cards dimension in whole inches: p16's large ruin, printed 4" and 5",
  reads 4.05" and 5.08" off the raster). **Printed labels win** (`labels.py`): the numbers printed beside the guide
  lines are read with glyph templates cut at run time from the p16 card (`LABELS_AT`: p16's 21 labels, read by eye;
  no GW art is committed), each tied to the guide line drawn from a table edge (white or black, any background: a thin
  line standing out from the pixels either side for >= 70% of the way) and the dot it ends at, with the drawn length
  within 0.6" of the number. Each twin pair is then moved by one translation so its labelled corners sit at the
  printed distances (the twin taking the 180-degree turn); an unlabelled neighbour it would now overlap steps aside
  along an axis no label fixes; whole-inch snapping only touches axes no label set. p16: 21 of 21 labels read and
  tied; p10: 18 of 23 (the rest mark zone edges and the centre line). Every label used is kept in the fixture's
  `printed_labels`, the move in each area's provenance (`labels`, `labels_not_met`, `pushed_clear`). Areas take
  their category, height and traits from the kit placed on them. Eye / crossed-eye icons decide links (one area or
  separate). Walls and features: every area takes a v1.2 area's kit of the same template (any of its symmetries),
  scored against the card's green / gold art, with **the card's 28 pieces enforced** (a long ruin's art and a balanced
  one's are both L's: AB/CD vs EF/GH; a balanced ruin takes the right-hand outline, as the v1.2 audit found for
  AB/CD art), then nudged onto the art (at most 0.6" and never further off its area than the
  kit had it). Objectives come from the icons: home (red / blue tower), expansion (diamond), centre (skull); one centre
  icon on two touching areas is one objective hosted by both; two centre icons (p12, p14) are two.
- **Checks:** `server/tests/terrain-v14-layouts.test.mjs` (bundle = fixture, the kit on every card, every piece its
  template's exact shape, no overlaps, features on their areas, objectives on their icons' hosts, deployment fit, facts
  off p10, p11, p12, p14, p17; every labelled corner at its printed distance to 0.1"); `terrain-pdf-layouts.test.mjs`
  keeps its v1.2 checks for the cards not redrawn, and its symmetry and 28-piece checks for all 45.
- **Dense / light:** the document's key (p8) colours dense terrain green and light terrain yellow; the maps now do the
  same for walls and features (Combat Calc board, its thumbnails and shared image, 3D, AR; Terrain Setup map in
  light, dark and print), with a key on each map.
- **Limits:** positions are read from a raster at ~0.03" per pixel; unlabelled corners have no vector outline to read.
  Feature kits are v1.2 placements re-fitted to the new art, not the art itself.

## Inputs and how to reproduce

| Input | Value |
|---|---|
| PDF | *Warhammer 40,000 Event Companion* v1.2 (August 2026), 93 pages, sha256 `1f44d9fa0297f60be6c4367041a65d1a98710c68b221d8c8e22ecd1674e7525e`, created 2026-08-09. Layout cards on pages 9-53, one per page (A/B/C for each of the 15 force-disposition pairings). v1.3 (October 2026) lists "LAYOUTS UPDATED: None" (quoted in `server/public/calc/rulesnote.mjs`; v1.3 itself was not re-read for this audit). |
| PDF source | https://assets.warhammer-community.com/eng_wh40k_event_companion-pl87i44rzn-a7ieny8i9x.pdf - **not committed** (GW copyright); the script takes its path as an argument. |
| Data audited | `server/public/calc/terrain-11e.mjs` (`LAYOUTS`, `DEPLOYMENTS`, `MATCHUPS`), 45 layouts, 718 terrain areas. |
| Script | `scripts/40kdc/audit-layouts-vs-pdf.py` (Python 3 + PyMuPDF only). |
| Machine-readable result | `scripts/40kdc/layout-pdf-audit.json` (summary + one line per layout). |
| Overlays | 150 dpi PNG per layout (card + data drawn on top), written to the `--overlays` directory (called `<overlays>` below; for this run `/tmp/claude-0/s/469869252356/scratchpad/audit/overlays/`, not committed). Magenta = data footprints and objective markers, orange = flagged footprints, cyan = data walls/features, "NO DATA AREA" = card outline without a data area. |

```bash
curl -L -o /tmp/ec.pdf https://assets.warhammer-community.com/eng_wh40k_event_companion-pl87i44rzn-a7ieny8i9x.pdf
python3 -m venv /tmp/ecvenv && /tmp/ecvenv/bin/pip install pymupdf
/tmp/ecvenv/bin/python -I scripts/40kdc/audit-layouts-vs-pdf.py /tmp/ec.pdf \
    --json scripts/40kdc/layout-pdf-audit.json --overlays /tmp/layout-overlays
# one card:            --pages 9-9          or  --only take_and_hold_mirror_1
# another data file:   --data some.json     (same LAYOUTS / DEPLOYMENTS / MATCHUPS keys)
```

A full run takes about 75 s (about 2.5 min with overlays).

## Method

The cards are vector drawings, so everything except the wall art is read as geometry, not pixels.

**Board and units.** On each page the board is the 2.4pt dark border rectangle (detected per page; page 47's
differs slightly from the others). x and y scales are kept separate (about 7.731 vs 7.707 pt/in: the cards are ~0.3%
anisotropic), so the border maps exactly onto 44" x 60". The data frame is the same portrait board, origin top-left,
y down.

**Frame mapping (PDF -> data).** Four mappings are scored per page with all footprint edges: identity, 180-degree
rotation, left-right mirror, up-down mirror (score = length-weighted distance of each PDF edge to the nearest
collinear data edge). Identity and 180-degree rotation tie on all 45 cards (every layout's footprints are
point-symmetric about the board centre), and both mirrors are worse on every card (at least 1.66x the identity score). Identity is used:
it keeps the card's top at the data's top, and with it every zone matches its `DEPLOYMENTS` player and every home
icon colour matches the zone of the data's player. Mirroring would be the classic transform error; it is ruled out.

**Footprints (terrain areas).** Each area outline on a card is a 0.3pt dark vector path with a grey fill; its
straight segments are the area's true edges, its Bezier curves are rubble art overhanging the edge (ignored). The same
16 outlines appear on every card: 4 Large (11.5" x 7"), 2 trapezoids (11.5" base, parallel sides 8" and 2", the
12.97" diagonal drawn as rubble only), 4 Medium (6" x 4"), 2 long lines (10" x 2.5"), 4 short lines (6" x 2").
Each data area is paired with one outline (Hungarian assignment on centre distance + shape, shapes must be the same
template), then rigidly fitted to that outline's straight segments (rotation + translation, point-to-line ICP started from
four orientations 90 degrees apart, best kept; for rectangles 0 and 180 degrees are the same outline, so their rotation
error is folded into +-90 degrees). Reported per footprint: max corner error
(distance each data corner must move to sit on the card), per-edge perpendicular offsets and the corner errors they
imply, rotation error, fit residual, outline edges the data shape cannot explain. Outlines left without a data area
are reported. The cards draw pieces about 1% larger than nominal (Large: 7.05" x 11.64"), which shows up as
~0.05-0.07" of residual, not as error.

**Objectives.** Icons are vector shapes: red/blue circle = home, teal circle (skull) = centre, teal diamond =
expansion. In 11th edition the terrain area *is* the objective (rule 14.01), so the checks are: icon counts per
role; the footprint the icon marks on the card (the outline its disc overlaps - centre inside, else the nearest
outline within the icon radius, because cards often draw the icon straddling an edge) is the data host; the icon disc
overlaps the data host polygon; home icon colour = colour of the zone of the data player. The distance from the icon to
the data's marker point is reported but not flagged (median 1.02", 55 of 248 over 2", nearly all icons
drawn at the edge of a linked centre pair or on a misplaced host).

**Zones.** The red and blue zone fills are rasterised on a 0.25" grid and compared with
`DEPLOYMENTS[layout.deployment]` (IoU per player), and the best of the six deployments is reported.

**Dimension labels.** Every `N"` label (1014 on pages 9-53) is tied to the 0.6pt guide line it sits on (global
assignment; 1006 tied). The line's free end is traced to the footprint (or zone/territory boundary) it touches; the
same point is found on the data (inverse of that piece's rigid fit, snapped to the data corner) and the data's value
for the same distance is computed: label vs drawn length vs data. 1001 labels give a data value (859 to
footprints, 142 to zone/territory lines). When a line is drawn to the near board edge but its printed value is the distance
from the opposite edge (the two 26-inch labels on page 26), the opposite edge is used; that is decided from the card alone.

**Walls and other features: coarse only.** Walls, barricades, pipes and catwalks are raster art on the cards. The
script pairs each data feature with the nearest piece of art by bounding-box centre and reports differences over
1.25"; this is not flagged and is not evidence of a position error (art bounding boxes include rubble and padding).

**Flag rule (fixed before the run, not tuned).** A footprint is flagged when it has no PDF outline, when any corner is
more than **0.25"** from the PDF outline fit (rigid fit, or per-edge offsets where both edges at the corner are
measured), when the rotation differs by more than **1 degree**, or when the fit leaves more than 0.25" of residual
or outline edges unexplained. A label is flagged when label and data differ by more than 0.25". A layout is flagged
when any footprint, objective, zone or label is.

**What could not be measured, and known limits.**
- Wall/feature positions, heights and kits (AB/CD/EF/GH labels) - raster art; only the coarse centre check above
  (1248 data features: 195 more than 1.25" from the nearest art or unpaired, 306 pieces of art without a data
  feature; not used for any flag).
- The trapezoid's diagonal (rubble only on the cards): fitted through the other three sides and the stubs at the
  diagonal's ends.
- Rubble overhang, terrain category/height/traits: not on the cards in measurable form.
- The cards' own precision: drawn guide lengths differ from their printed values by 0.06" (median) and 0.18"
  (95th percentile); 10 lines differ by more than 0.25" (listed below). So differences of 0.25-0.4", especially
  on rotated pieces, can be drawing noise; the category column says whether the printed labels back them.
- 8 labels could not be tied to a line and 5 tied labels reach no footprint or zone line; they are not compared.
- 26 flagged footprints have corner errors within 0.25" and are flagged for rotation (> 1 degree) or residual only.

## Results for all 45 layouts

Max footprint error = worst corner error over the layout's footprints (rigid fit or edge offsets). "Labels
contradicted" = printed dimension labels that disagree with the data by > 0.25". The last column is the same audit
run on the newest dataset (1.5.4), see below.

| Page | Card | Layout id | Areas data / matched | Flagged footprints | Max footprint err (in) | Labels contradicted | Objectives | Zones (deployment, IoU red/blue) | Flagged | 1.5.4: max err / flagged |
|---|---|---|---|---|---|---|---|---|---|---|
| 9 | Take and Hold vs Take and Hold A | `take_and_hold_mirror_1` | 16 / 16 | 4 | 1.12 | 2 | ok | tipping_point, 1.00/1.00 | yes | 1.12 / 4 |
| 10 | Take and Hold vs Take and Hold B | `take_and_hold_mirror_2` | 16 / 16 | 11 | 24.10 | 8 | FLAG: obj_center | dawn_of_war, 1.00/1.00 | yes | 1.22 / 5 |
| 11 | Take and Hold vs Take and Hold C | `take_and_hold_mirror_3` | 16 / 16 | 6 | 2.51 | 3 | ok | search_and_destroy, 1.00/1.00 | yes | 0.87 / 2 |
| 12 | Take and Hold vs Purge the Foe A | `take_and_hold_vs_purge_the_foe_1` | 16 / 16 | 9 | 3.92 | 3 | ok | sweeping_engagement, 1.00/1.00 | yes | 0.34 / 9 |
| 13 | Take and Hold vs Purge the Foe B | `take_and_hold_vs_purge_the_foe_2` | 16 / 16 | 4 | 4.29 | 6 | ok | search_and_destroy, 1.00/1.00 | yes | 0.21 / 0 |
| 14 | Take and Hold vs Purge the Foe C | `take_and_hold_vs_purge_the_foe_3` | 16 / 16 | 6 | 3.11 | 3 | ok | hammer_anvil, 1.00/1.00 | yes | 0.62 / 7 |
| 15 | Take and Hold vs Disruption A | `take_and_hold_vs_disruption_1` | 16 / 16 | 8 | 1.10 | 2 | ok | sweeping_engagement, 1.00/1.00 | yes | 1.00 / 10 |
| 16 | Take and Hold vs Disruption B | `take_and_hold_vs_disruption_2` | 16 / 16 | 12 | 1.19 | 4 | ok | crucible_of_battle, 1.00/0.99 | yes | 0.54 / 6 |
| 17 | Take and Hold vs Disruption C | `take_and_hold_vs_disruption_3` | 16 / 16 | 2 | 1.13 | 1 | ok | hammer_anvil, 1.00/1.00 | yes | 0.20 / 0 |
| 18 | Take and Hold vs Reconnaissance A | `take_and_hold_vs_reconnaissance_1` | 16 / 16 | 4 | 1.02 | 1 | ok | tipping_point, 1.00/1.00 | yes | 0.32 / 2 |
| 19 | Take and Hold vs Reconnaissance B | `take_and_hold_vs_reconnaissance_2` | 16 / 16 | 8 | 1.09 | 0 | ok | dawn_of_war, 1.00/1.00 | yes | 1.07 / 10 |
| 20 | Take and Hold vs Reconnaissance C | `take_and_hold_vs_reconnaissance_3` | 16 / 16 | 6 | 5.35 | 3 | ok | search_and_destroy, 1.00/1.00 | yes | 0.40 / 3 |
| 21 | Take and Hold vs Priority Assets A | `take_and_hold_vs_priority_assets_1` | 16 / 16 | 6 | 0.62 | 0 | ok | crucible_of_battle, 1.00/1.00 | yes | 0.38 / 3 |
| 22 | Take and Hold vs Priority Assets B | `take_and_hold_vs_priority_assets_2` | 16 / 16 | 6 | 1.79 | 1 | ok | hammer_anvil, 1.00/1.00 | yes | 1.00 / 5 |
| 23 | Take and Hold vs Priority Assets C | `take_and_hold_vs_priority_assets_3` | 16 / 16 | 12 | 2.52 | 2 | ok | dawn_of_war, 1.00/1.00 | yes | 1.85 / 10 |
| 24 | Purge the Foe vs Purge the Foe A | `purge_the_foe_vs_purge_the_foe_1` | 16 / 16 | 8 | 1.19 | 4 | ok | search_and_destroy, 1.00/1.00 | yes | 1.02 / 6 |
| 25 | Purge the Foe vs Purge the Foe B | `purge_the_foe_vs_purge_the_foe_2` | 16 / 16 | 10 | 1.82 | 6 | ok | tipping_point, 1.00/1.00 | yes | 0.30 / 2 |
| 26 | Purge the Foe vs Purge the Foe C | `purge_the_foe_vs_purge_the_foe_3` | 16 / 16 | 9 | 2.54 | 5 | ok | sweeping_engagement, 1.00/1.00 | yes | 1.13 / 12 |
| 27 | Purge the Foe vs Disruption A | `disruption_vs_purge_the_foe_1` | 16 / 16 | 11 | 10.55 | 5 | ok | search_and_destroy, 1.00/1.00 | yes | 1.06 / 7 |
| 28 | Purge the Foe vs Disruption B | `disruption_vs_purge_the_foe_2` | 16 / 16 | 5 | 5.81 | 5 | ok | tipping_point, 1.00/1.00 | yes | 0.27 / 1 |
| 29 | Purge the Foe vs Disruption C | `disruption_vs_purge_the_foe_3` | 16 / 16 | 12 | 3.68 | 3 | ok | sweeping_engagement, 1.00/1.00 | yes | 1.12 / 11 |
| 30 | Purge the Foe vs Reconnaissance A | `purge_the_foe_vs_reconnaissance_1` | 16 / 16 | 7 | 1.04 | 2 | ok | hammer_anvil, 1.00/1.00 | yes | 0.31 / 4 |
| 31 | Purge the Foe vs Reconnaissance B | `purge_the_foe_vs_reconnaissance_2` | 16 / 16 | 11 | 1.30 | 1 | ok | dawn_of_war, 1.00/1.00 | yes | 0.64 / 8 |
| 32 | Purge the Foe vs Reconnaissance C | `purge_the_foe_vs_reconnaissance_3` | 16 / 16 | 2 | 1.14 | 2 | ok | crucible_of_battle, 1.00/1.00 | yes | 0.21 / 0 |
| 33 | Purge the Foe vs Priority Assets A | `purge_the_foe_vs_priority_assets_1` | 16 / 16 | 9 | 2.32 | 1 | ok | dawn_of_war, 1.00/1.00 | yes | 0.52 / 5 |
| 34 | Purge the Foe vs Priority Assets B | `purge_the_foe_vs_priority_assets_2` | 16 / 16 | 3 | 1.11 | 2 | ok | search_and_destroy, 1.00/1.00 | yes | 0.32 / 1 |
| 35 | Purge the Foe vs Priority Assets C | `purge_the_foe_vs_priority_assets_3` | 16 / 16 | 1 | 0.54 | 0 | ok | hammer_anvil, 1.00/1.00 | yes | 0.54 / 1 |
| 36 | Disruption vs Disruption A | `disruption_vs_disruption_1` | 16 / 16 | 6 | 1.47 | 3 | ok | crucible_of_battle, 1.00/1.00 | yes | 0.96 / 6 |
| 37 | Disruption vs Disruption B | `disruption_vs_disruption_2` | 16 / 16 | 2 | 0.79 | 0 | ok | tipping_point, 1.00/1.00 | yes | 0.29 / 2 |
| 38 | Disruption vs Disruption C | `disruption_vs_disruption_3` | 16 / 16 | 5 | 0.42 | 0 | ok | sweeping_engagement, 1.00/1.00 | yes | 0.23 / 1 |
| 39 | Disruption vs Reconnaissance A | `disruption_vs_reconnaissance_1` | 14 / 14 (+2 PDF outlines with no data area) | 12 | 16.77 | 9 | ok | tipping_point, 1.00/1.00 | yes | 0.24 / 1 |
| 40 | Disruption vs Reconnaissance B | `disruption_vs_reconnaissance_2` | 16 / 16 | 12 | 18.68 | 5 | FLAG: obj_home_1, obj_home_2 | dawn_of_war, 1.00/1.00 | yes | 0.77 / 4 |
| 41 | Disruption vs Reconnaissance C | `disruption_vs_reconnaissance_3` | 16 / 16 | 8 | 4.55 | 6 | ok | search_and_destroy, 1.00/1.00 | yes | 0.28 / 1 |
| 42 | Disruption vs Priority Assets A | `disruption_vs_priority_assets_1` | 16 / 16 | 10 | 2.35 | 5 | ok | sweeping_engagement, 1.00/1.00 | yes | 0.25 / 4 |
| 43 | Disruption vs Priority Assets B | `disruption_vs_priority_assets_2` | 16 / 16 | 6 | 16.31 | 7 | ok | tipping_point, 1.00/1.00 | yes | 0.50 / 1 |
| 44 | Disruption vs Priority Assets C | `disruption_vs_priority_assets_3` | 16 / 16 | 14 | 9.89 | 10 | FLAG: count expansion, obj_nml_1 | search_and_destroy, 1.00/1.00 | yes | 0.28 / 1 |
| 45 | Reconnaissance vs Reconnaissance A | `reconnaissance_vs_reconnaissance_1` | 16 / 16 | 7 | 2.74 | 4 | ok | sweeping_engagement, 1.00/1.00 | yes | 0.59 / 2 |
| 46 | Reconnaissance vs Reconnaissance B | `reconnaissance_vs_reconnaissance_2` | 16 / 16 | 6 | 3.11 | 3 | ok | crucible_of_battle, 1.00/1.00 | yes | 1.27 / 6 |
| 47 | Reconnaissance vs Reconnaissance C | `reconnaissance_vs_reconnaissance_3` | 16 / 16 | 5 | 3.60 | 2 | ok | tipping_point, 0.99/0.99 | yes | 0.32 / 5 |
| 48 | Reconnaissance vs Priority Assets A | `priority_assets_vs_reconnaissance_1` | 16 / 16 | 3 | 0.72 | 0 | ok | crucible_of_battle, 1.00/1.00 | yes | 0.66 / 3 |
| 49 | Reconnaissance vs Priority Assets B | `priority_assets_vs_reconnaissance_2` | 16 / 16 | 8 | 2.12 | 2 | ok | tipping_point, 1.00/1.00 | yes | 0.18 / 0 |
| 50 | Reconnaissance vs Priority Assets C | `priority_assets_vs_reconnaissance_3` | 16 / 16 | 8 | 2.10 | 2 | ok | sweeping_engagement, 1.00/1.00 | yes | 0.44 / 6 |
| 51 | Priority Assets vs Priority Assets A | `priority_assets_vs_priority_assets_1` | 16 / 16 | 6 | 3.41 | 2 | ok | sweeping_engagement, 1.00/1.00 | yes | 0.53 / 5 |
| 52 | Priority Assets vs Priority Assets B | `priority_assets_vs_priority_assets_2` | 16 / 16 | 7 | 1.18 | 2 | ok | crucible_of_battle, 1.00/1.00 | yes | 0.50 / 5 |
| 53 | Priority Assets vs Priority Assets C | `priority_assets_vs_priority_assets_3` | 16 / 16 | 4 | 1.08 | 0 | ok | tipping_point, 1.00/1.00 | yes | 1.08 / 3 |

Totals: 45 layouts audited, 45 flagged; 718 data footprints, 321 flagged
(80 contradict a printed label, 79 have printed labels that agree with the data while the drawing
differs, 162 are unlabelled); 2 card footprints without a data area (page 39); objective issues on
3 layouts; zone issues on 0; 137 of 1001 labels contradicted (0 of them on zone/territory lines),
on 38 layouts.

## Discrepancies

### How to read the per-layout tables

- *PDF outline* = the matched card footprint (straight edges only), *Data* = the app's polygon, both as x/y ranges in
  inches on the 44" x 60" portrait board (origin top-left). For rotated pieces the ranges are bounding boxes.
- *Corner err* = how far the data corners must move to sit on the card (rigid fit); "(edges ...)" is the same from the
  per-edge offsets when it differs. A large value with a large rotation means the piece is turned or flipped on the
  card; with a small rotation it is shifted.
- *Kind*: **contradicts labels** = a dimension printed on the card for this piece disagrees with the data (strongest
  evidence); **labels agree, drawing differs** = the printed dimensions agree with the data but the drawn outline is
  off by more than the tolerance (often rotation, or the card's drawing disagreeing with its own labels - lower
  confidence); **unlabelled, drawing differs** = no label touches this piece. The cards label only one of each
  point-symmetric pair: of the 162 unlabelled flagged pieces, 78 have a twin that contradicts the labels and
  69 a twin in the "labels agree" group.
- Labels in **bold** disagree with the data: `label (drawn length on the card) vs data value`.

### Where the card disagrees with itself

These guide lines are drawn at a length that differs from their own printed value by more than 0.25" (the audit
compares the data with the printed value):

| Page | Layout | Label | Measured from | Drawn | Data | Piece |
|---|---|---|---|---|---|---|
| 10 | `take_and_hold_mirror_2` | 7" | board edge y=0 | 6.62 | 7.00 | area-medium-19 |
| 16 | `take_and_hold_vs_disruption_2` | 9" | board edge y=60 | 8.63 | 8.00 | area-short-line-39 |
| 20 | `take_and_hold_vs_reconnaissance_3` | 7" | board edge y=60 | 5.89 | 7.00 | area-large-17 |
| 23 | `take_and_hold_vs_priority_assets_3` | 7" | board edge y=60 | 6.74 | 7.00 | area-short-line-21 |
| 27 | `disruption_vs_purge_the_foe_1` | 5" | board edge x=44 | 3.93 | 5.00 | area-short-line-31 |
| 31 | `purge_the_foe_vs_reconnaissance_2` | 18" | board edge y=0 | 18.84 | 18.01 | area-medium-27 |
| 31 | `purge_the_foe_vs_reconnaissance_2` | 5" | board edge y=60 | 5.50 | 5.40 | area-short-line-41 |
| 31 | `purge_the_foe_vs_reconnaissance_2` | 4" | board edge y=0 | 3.73 | 4.00 | area-large-15 |
| 42 | `disruption_vs_priority_assets_1` | 14" | board edge y=60 | 13.74 | 14.00 | area-short-line-29 |
| 46 | `reconnaissance_vs_reconnaissance_2` | 15" | board edge x=44 | 16.01 | 16.25 | area-trapezoid-4 |

Also: page 44 (`disruption_vs_priority_assets_3`) shows only one expansion diamond although the layout is
point-symmetric and every other card has two; the data's second expansion objective (on `area-large-24`) has no icon
to compare with.

### Per layout (flagged items only)

### p9 - Take and Hold vs Take and Hold, layout A - `take_and_hold_mirror_1`

Max footprint error **1.12"**; 4 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 2); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_mirror_1.png`. Newer dataset 1.5.4: max 1.12", 4 flagged (per card outline: 0 fixed, 4 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-medium-7 | unlabelled, drawing differs | x 26.89-32.94, y 8.88-12.87 (6.05 x 3.99) | x 28.00-34.00, y 9.00-13.00 | 1.12 | 0.0 deg | - |
| area-medium-8 | labels agree, drawing differs | x 10.99-17.04, y 47.12-51.11 (6.05 x 3.99) | x 10.00-16.00, y 47.00-51.00 | 1.04 | 0.0 deg | 9" ok (drawn 8.93, data 9.00) |
| area-large-2 | unlabelled, drawing differs | x 33.00-40.05, y 12.98-24.62 (7.05 x 11.64) | x 34.00-41.00, y 13.00-24.50 | 1.00 | 0.0 deg | - |
| area-large-1 | contradicts labels | x 3.94-10.99, y 35.47-47.10 (7.05 x 11.64) | x 3.00-10.00, y 35.50-47.00 | 1.00 | 0.0 deg | 13" ok (drawn 12.86, data 13.00); **4"** (drawn 4.01) vs data 3.00; **4"** (drawn 3.95) vs data 3.00 |

### p10 - Take and Hold vs Take and Hold, layout B - `take_and_hold_mirror_2`

Max footprint error **24.10"**; 11 of 16 footprints flagged (contradicting the card's labels: 4; labels agree but the drawing differs: 3; unlabelled: 4); objectives FLAGGED; zones dawn_of_war (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_mirror_2.png`. Newer dataset 1.5.4: max 1.22", 5 flagged (per card outline: 6 fixed, 5 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-14 | unlabelled, drawing differs | x 13.99-23.07, y 12.91-27.03 (8.13 x 11.63) | x 17.00-25.00, y 24.25-35.75 | 24.10 (edges 20.19) | -139.4 deg | - |
| area-trapezoid-13 | contradicts labels | x 20.92-30.07, y 32.91-47.02 (8.13 x 11.63) | x 19.00-27.00, y 24.25-35.75 | 24.01 (edges 20.09) | -138.9 deg | **14"** (drawn 13.93) vs data 19.00; **13"** (drawn 13.09) vs data 35.75; **17"** (drawn 16.83) vs data 25.00 |
| area-medium-3 | contradicts labels | x 18.90-24.95, y 25.99-29.98 (6.05 x 3.99) | x 14.17-21.33, y 14.00-20.30 | 13.16 | 27.3 deg | **19"** (drawn 18.98) vs data 14.17 |
| area-medium-4 | contradicts labels | x 18.90-24.95, y 30.10-34.10 (6.05 x 3.99) | x 22.67-29.83, y 39.70-46.00 | 13.15 | 27.3 deg | **19"** (drawn 19.01) vs data 24.50; **26"** (drawn 25.85) vs data 14.00 |
| area-short-line-26 | unlabelled, drawing differs | x 4.85-9.88, y 40.76-46.91 (6.07 x 2.00) | x 5.00-9.26, y 39.70-46.00 | 1.39 (edges 1.04) | -9.9 deg | - |
| area-medium-20 | unlabelled, drawing differs | x 3.01-10.24, y 46.94-53.43 (4.00 x 6.06) | x 3.00-10.14, y 46.04-53.00 | 1.38 (edges 0.71) | 11.3 deg | - |
| area-short-line-25 | labels agree, drawing differs | x 34.14-39.17, y 13.17-19.32 (6.07 x 2.00) | x 34.74-39.00, y 14.00-20.30 | 1.32 (edges 0.96) | -9.9 deg | 5" ok (drawn 4.94, data 5.00) |
| area-medium-19 | labels agree, drawing differs | x 33.78-41.01, y 6.64-13.14 (4.00 x 6.06) | x 33.86-41.00, y 7.00-13.96 | 1.30 (edges 0.64) | 11.3 deg | 7" ok (drawn 6.62, data 7.00); 3" ok (drawn 3.17, data 3.00); 10" ok (drawn 10.22, data 10.00) |
| area-large-2 | unlabelled, drawing differs | x 13.06-24.66, y 47.07-54.13 (11.60 x 7.07) | x 13.00-24.50, y 46.00-53.00 | 1.15 | -0.1 deg | - |
| area-large-1 | contradicts labels | x 19.39-30.99, y 5.99-13.06 (11.60 x 7.07) | x 19.50-31.00, y 7.00-14.00 | 1.02 | -0.1 deg | **6"** (drawn 5.94) vs data 7.00; 13" ok (drawn 13.04, data 13.00); **6"** (drawn 5.92) vs data 7.00 |
| area-long-line-35 | labels agree, drawing differs | x 31.57-37.88, y 39.51-49.79 (2.60 x 10.06) | x 31.70-38.00, y 39.84-50.00 | 0.36 | -0.8 deg | 6" ok (drawn 6.01, data 6.00) |

- objective obj_center: card icon at (24.2, 30.04): on the card it marks the outline matched to ('area-medium-3', 'area-medium-4'), not the data host ('area-trapezoid-13', 'area-trapezoid-14')

### p11 - Take and Hold vs Take and Hold, layout C - `take_and_hold_mirror_3`

Max footprint error **2.51"**; 6 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 1; unlabelled: 3); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_mirror_3.png`. Newer dataset 1.5.4: max 0.87", 2 flagged (per card outline: 4 fixed, 2 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-21 | contradicts labels | x 6.03-14.71, y 41.62-54.17 (7.05 x 11.64) | x 6.00-13.00, y 43.50-55.00 | 2.51 (edges 1.62) | 8.4 deg | 6" ok (drawn 6.03, data 6.00); **7"** (drawn 6.87) vs data 5.00; **6"** (drawn 5.86) vs data 5.00 |
| area-large-22 | unlabelled, drawing differs | x 29.29-37.98, y 5.82-18.37 (7.05 x 11.64) | x 31.00-38.00, y 5.00-16.50 | 2.50 (edges 1.61) | 8.4 deg | - |
| area-long-line-35 | contradicts labels | x 16.93-26.47, y 42.01-50.20 (2.61 x 10.05) | x 18.00-27.50, y 42.00-50.00 | 1.10 | -0.9 deg | 12" ok (drawn 11.99, data 12.00); 16" ok (drawn 15.86, data 16.00); **17"** (drawn 16.98) vs data 18.00 |
| area-long-line-36 | unlabelled, drawing differs | x 17.46-27.00, y 9.86-18.06 (2.61 x 10.05) | x 16.50-26.00, y 10.00-18.00 | 1.04 (edges 1.03) | -0.9 deg | - |
| area-large-44 | unlabelled, drawing differs | x 3.85-17.04, y 3.72-16.94 (7.07 x 11.63) | x 4.00-17.02, y 3.00-16.14 | 0.86 (edges 0.83) | 0.8 deg | - |
| area-large-43 | labels agree, drawing differs | x 26.99-40.18, y 43.98-57.20 (7.07 x 11.63) | x 26.98-40.00, y 43.86-57.00 | 0.27 (edges 0.22) | 0.8 deg | 3" ok (drawn 2.83, data 3.00); 12" ok (drawn 12.06, data 12.00); 4" ok (drawn 3.90, data 4.00) |

### p12 - Take and Hold vs Purge the Foe, layout A - `take_and_hold_vs_purge_the_foe_1`

Max footprint error **3.92"**; 9 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 4; unlabelled: 4); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_purge_the_foe_1.png`. Newer dataset 1.5.4: max 0.34", 9 flagged (per card outline: 0 fixed, 9 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-2 | contradicts labels | x 14.95-23.02, y 26.42-39.07 (8.11 x 11.63) | x 17.00-25.00, y 24.25-35.75 | 3.92 (edges 2.99) | 8.2 deg | **22"** (drawn 21.99) vs data 24.25; **15"** (drawn 15.01) vs data 17.00; **21"** (drawn 21.00) vs data 24.25 |
| area-trapezoid-1 | unlabelled, drawing differs | x 20.90-28.98, y 21.07-33.66 (8.11 x 11.63) | x 19.00-27.00, y 24.25-35.75 | 3.76 (edges 2.90) | 7.7 deg | - |
| area-long-line-23 | labels agree, drawing differs | x 31.90-40.84, y 23.22-32.18 (2.61 x 10.05) | x 32.17-40.83, y 22.98-32.00 | 0.34 (edges 0.27) | 1.7 deg | 5" ok (drawn 4.95, data 5.00); 10" ok (drawn 10.06, data 10.00); 28" ok (drawn 27.91, data 28.00) |
| area-medium-31 | labels agree, drawing differs | x 30.79-37.80, y 32.20-39.38 (6.07 x 3.99) | x 31.01-37.99, y 32.00-39.14 | 0.32 (edges 0.31) | -0.3 deg | 9" ok (drawn 9.06, data 9.00) |
| area-long-line-24 | unlabelled, drawing differs | x 2.99-11.92, y 28.18-37.14 (2.61 x 10.05) | x 3.17-11.83, y 28.00-37.02 | 0.29 (edges 0.19) | 1.7 deg | - |
| area-medium-44 | unlabelled, drawing differs | x 15.88-23.01, y 12.83-19.91 (3.99 x 6.06) | x 16.00-23.14, y 13.01-19.99 | 0.28 (edges 0.18) | -1.9 deg | - |
| area-medium-43 | labels agree, drawing differs | x 21.00-28.13, y 40.08-47.15 (3.99 x 6.06) | x 20.86-28.00, y 40.01-46.99 | 0.28 (edges 0.18) | -1.9 deg | 17" ok (drawn 17.02, data 17.00); 16" ok (drawn 15.84, data 16.00); 16" ok (drawn 15.81, data 16.00) |
| area-short-line-48 | unlabelled, drawing differs | x 17.67-23.28, y 8.55-14.32 (6.07 x 2.00) | x 17.80-23.28, y 8.67-14.49 | 0.23 (edges 0.19) | -1.8 deg | - |
| area-short-line-47 | labels agree, drawing differs | x 20.73-26.34, y 45.66-51.44 (6.07 x 2.00) | x 20.72-26.20, y 45.51-51.33 | 0.22 (edges 0.18) | -1.8 deg | 10" ok (drawn 9.99, data 10.00) |

### p13 - Take and Hold vs Purge the Foe, layout B - `take_and_hold_vs_purge_the_foe_2`

Max footprint error **4.29"**; 4 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 0; unlabelled: 2); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_purge_the_foe_2.png`. Newer dataset 1.5.4: max 0.21", 0 flagged (per card outline: 4 fixed, 0 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-2 | unlabelled, drawing differs | x 14.97-25.79, y 27.44-39.20 (11.63 x 8.11) | x 17.00-25.00, y 24.25-35.75 | 4.29 (edges 2.97) | -14.9 deg | - |
| area-trapezoid-1 | contradicts labels | x 18.24-28.99, y 20.90-32.67 (11.63 x 8.11) | x 19.00-27.00, y 24.25-35.75 | 4.16 (edges 2.89) | -14.4 deg | **18"** (drawn 17.99) vs data 17.00; **21"** (drawn 20.93) vs data 24.25; **15"** (drawn 14.99) vs data 17.00 |
| area-long-line-2 | contradicts labels | x 3.20-12.55, y 33.64-42.10 (2.61 x 10.05) | x 5.00-14.00, y 32.16-40.82 | 2.22 (edges 2.15) | 3.0 deg | **5"** (drawn 4.97) vs data 6.71; **11"** (drawn 10.81) vs data 12.29; **18"** (drawn 17.96) vs data 19.18 |
| area-long-line-1 | unlabelled, drawing differs | x 31.33-40.68, y 18.05-26.52 (2.61 x 10.05) | x 30.00-39.00, y 19.18-27.84 | 2.03 (edges 1.96) | 3.0 deg | - |

### p14 - Take and Hold vs Purge the Foe, layout C - `take_and_hold_vs_purge_the_foe_3`

Max footprint error **3.11"**; 6 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 2; unlabelled: 3); objectives ok; zones hammer_anvil (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_purge_the_foe_3.png`. Newer dataset 1.5.4: max 0.62", 7 flagged (per card outline: 0 fixed, 6 still flagged, 1 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-16 | unlabelled, drawing differs | x 14.97-26.74, y 22.19-32.04 (8.13 x 11.60) | x 16.25-27.75, y 25.00-33.00 | 3.11 (edges 2.01) | -8.9 deg | - |
| area-trapezoid-15 | contradicts labels | x 17.19-28.97, y 27.94-37.78 (8.13 x 11.60) | x 16.25-27.75, y 27.00-35.00 | 3.06 (edges 1.97) | -8.9 deg | **15"** (drawn 14.96) vs data 16.25; **24"** (drawn 23.99) vs data 25.00; **28"** (drawn 27.95) vs data 27.00 |
| area-short-line-34 | unlabelled, drawing differs | x 33.15-39.00, y 8.10-13.62 (2.00 x 6.06) | x 33.45-39.01, y 7.61-13.37 | 0.64 (edges 0.44) | 5.5 deg | - |
| area-medium-27 | labels agree, drawing differs | x 10.85-17.89, y 45.17-52.33 (6.07 x 3.99) | x 10.53-17.67, y 45.02-52.00 | 0.63 (edges 0.38) | 5.2 deg | 8" ok (drawn 7.77, data 8.00); 15" ok (drawn 15.01, data 15.00); 12" ok (drawn 12.01, data 12.00) |
| area-medium-28 | unlabelled, drawing differs | x 26.11-33.14, y 7.71-14.87 (6.07 x 3.99) | x 26.33-33.47, y 8.00-14.98 | 0.62 (edges 0.36) | 5.2 deg | - |
| area-short-line-33 | labels agree, drawing differs | x 5.00-10.85, y 46.42-51.94 (2.00 x 6.06) | x 4.99-10.55, y 46.63-52.39 | 0.60 (edges 0.40) | 5.5 deg | 5" ok (drawn 5.10, data 4.99) |

### p15 - Take and Hold vs Disruption, layout A - `take_and_hold_vs_disruption_1`

Max footprint error **1.10"**; 8 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 3; unlabelled: 4); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_disruption_1.png`. Newer dataset 1.5.4: max 1.00", 10 flagged (per card outline: 0 fixed, 8 still flagged, 2 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-40 | unlabelled, drawing differs | x 16.40-21.75, y 5.81-11.78 (6.07 x 2.00) | x 17.00-22.56, y 6.63-12.39 | 1.10 (edges 1.03) | 4.0 deg | - |
| area-medium-36 | unlabelled, drawing differs | x 14.91-22.12, y 11.22-18.14 (4.00 x 6.06) | x 15.00-22.00, y 10.57-17.69 | 1.08 (edges 0.57) | 8.5 deg | - |
| area-short-line-39 | contradicts labels | x 22.24-27.60, y 48.16-54.13 (6.07 x 2.00) | x 21.44-27.00, y 47.61-53.37 | 1.07 (edges 0.98) | 4.0 deg | **18"** (drawn 17.90) vs data 18.47; **6"** (drawn 5.98) vs data 6.63 |
| area-medium-35 | labels agree, drawing differs | x 21.88-29.08, y 41.91-48.83 (4.00 x 6.06) | x 22.00-29.00, y 42.31-49.43 | 1.03 (edges 0.52) | 8.5 deg | 22" ok (drawn 21.99, data 22.00); 15" ok (drawn 15.01, data 15.00); 15" ok (drawn 14.92, data 15.00) |
| area-short-line-44 | unlabelled, drawing differs | x 6.87-12.84, y 21.44-26.78 (6.06 x 2.00) | x 7.00-12.50, y 20.70-26.50 | 1.00 (edges 0.56) | -9.6 deg | - |
| area-short-line-43 | labels agree, drawing differs | x 31.08-37.05, y 33.37-38.71 (6.06 x 2.00) | x 31.50-37.00, y 33.50-39.30 | 0.84 (edges 0.43) | -9.6 deg | 7" ok (drawn 7.00, data 7.00) |
| area-long-line-21 | labels agree, drawing differs | x 30.38-38.97, y 24.15-33.42 (2.61 x 10.06) | x 31.00-39.00, y 24.00-33.50 | 0.69 (edges 0.33) | 4.4 deg | 5" ok (drawn 4.92, data 5.00); 24" ok (drawn 24.17, data 24.00); 7" ok (drawn 7.00, data 7.00) |
| area-long-line-22 | unlabelled, drawing differs | x 4.95-13.54, y 26.74-36.00 (2.61 x 10.06) | x 5.00-13.00, y 26.50-36.00 | 0.67 (edges 0.28) | 4.4 deg | - |

### p16 - Take and Hold vs Disruption, layout B - `take_and_hold_vs_disruption_2`

Max footprint error **1.19"**; 12 of 16 footprints flagged (contradicting the card's labels: 4; labels agree but the drawing differs: 2; unlabelled: 6); objectives ok; zones crucible_of_battle (IoU 1.00/0.99). Overlay: `<overlays>/take_and_hold_vs_disruption_2.png`. Newer dataset 1.5.4: max 0.54", 6 flagged (per card outline: 6 fixed, 6 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-38 | unlabelled, drawing differs | x 26.49-40.03, y 7.06-19.53 (7.08 x 11.62) | x 26.56-40.00, y 6.00-18.32 | 1.19 | -0.3 deg | - |
| area-large-32 | unlabelled, drawing differs | x 4.99-12.03, y 3.93-15.57 (7.05 x 11.64) | x 5.00-12.00, y 3.00-14.50 | 1.07 | 0.0 deg | - |
| area-large-37 | contradicts labels | x 3.87-17.41, y 40.63-53.10 (7.08 x 11.62) | x 4.00-17.44, y 41.68-54.00 | 1.03 | -0.3 deg | 8" ok (drawn 8.00, data 8.00); **7"** (drawn 6.92) vs data 6.00; 4" ok (drawn 4.00, data 4.00) |
| area-short-line-13 | contradicts labels | x 33.97-40.04, y 23.99-26.04 (6.05 x 2.00) | x 33.00-39.00, y 24.00-26.00 | 1.03 | 0.5 deg | **4"** (drawn 3.92) vs data 5.00; 24" ok (drawn 24.00, data 24.00) |
| area-large-31 | contradicts labels | x 31.93-38.97, y 44.49-56.13 (7.05 x 11.64) | x 32.00-39.00, y 45.50-57.00 | 1.01 | 0.0 deg | 5" ok (drawn 5.02, data 5.00); **4"** (drawn 3.85) vs data 3.00; 5" ok (drawn 5.05, data 5.00) |
| area-short-line-14 | unlabelled, drawing differs | x 4.00-10.07, y 34.07-36.12 (6.05 x 2.00) | x 5.00-11.00, y 34.00-36.00 | 0.99 | 0.5 deg | - |
| area-short-line-40 | unlabelled, drawing differs | x 22.14-28.24, y 8.66-13.78 (2.00 x 6.06) | x 22.02-28.12, y 8.00-13.02 | 0.78 (edges 0.73) | -1.1 deg | - |
| area-short-line-39 | contradicts labels | x 15.82-21.92, y 46.28-51.39 (2.00 x 6.06) | x 15.88-21.98, y 46.98-52.00 | 0.71 (edges 0.67) | -1.1 deg | 17" ok (drawn 17.03, data 17.00); **9"** (drawn 8.63) vs data 8.00 |
| area-long-line-18 | unlabelled, drawing differs | x 4.08-14.02, y 17.79-25.21 (2.61 x 10.05) | x 4.00-14.00, y 18.29-25.21 | 0.53 (edges 0.32) | -3.1 deg | - |
| area-long-line-17 | labels agree, drawing differs | x 30.02-39.96, y 34.68-42.10 (2.61 x 10.05) | x 30.00-40.00, y 34.79-41.71 | 0.42 (edges 0.20) | -3.1 deg | 23" ok (drawn 23.06, data 23.00); 4" ok (drawn 3.93, data 4.00); 14" ok (drawn 14.01, data 14.00) |
| area-medium-25 | labels agree, drawing differs | x 20.89-28.12, y 42.77-49.54 (4.00 x 6.06) | x 20.78-28.00, y 42.68-49.36 | 0.27 (edges 0.19) | -1.6 deg | 16" ok (drawn 16.03, data 16.00); 14" ok (drawn 13.99, data 14.00) |
| area-medium-26 | unlabelled, drawing differs | x 15.94-23.18, y 10.52-17.29 (4.00 x 6.06) | x 16.00-23.22, y 10.64-17.32 | 0.19 (edges 0.10) | -1.6 deg | - |

### p17 - Take and Hold vs Disruption, layout C - `take_and_hold_vs_disruption_3`

Max footprint error **1.13"**; 2 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 0; unlabelled: 1); objectives ok; zones hammer_anvil (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_disruption_3.png`. Newer dataset 1.5.4: max 0.20", 0 flagged (per card outline: 2 fixed, 0 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-11 | contradicts labels | x 30.92-32.91, y 35.06-41.13 (1.99 x 6.07) | x 31.00-33.00, y 34.00-40.00 | 1.13 | 0.0 deg | 11" ok (drawn 11.09, data 11.00); **19"** (drawn 18.87) vs data 20.00 |
| area-short-line-12 | unlabelled, drawing differs | x 11.02-13.01, y 19.00-25.07 (1.99 x 6.07) | x 11.00-13.00, y 20.00-26.00 | 1.00 | 0.0 deg | - |

### p18 - Take and Hold vs Reconnaissance, layout A - `take_and_hold_vs_reconnaissance_1`

Max footprint error **1.02"**; 4 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 2); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_reconnaissance_1.png`. Newer dataset 1.5.4: max 0.32", 2 flagged (per card outline: 2 fixed, 2 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-42 | unlabelled, drawing differs | x 31.99-33.98, y 28.03-34.10 (1.99 x 6.07) | x 33.00-35.00, y 28.00-34.00 | 1.02 | 0.0 deg | - |
| area-short-line-41 | contradicts labels | x 9.94-11.93, y 25.94-32.01 (1.99 x 6.07) | x 9.00-11.00, y 26.00-32.00 | 0.94 | 0.0 deg | **10"** (drawn 9.86) vs data 9.00 |
| area-medium-32 | unlabelled, drawing differs | x 22.19-28.24, y 8.93-12.92 (6.05 x 3.99) | x 22.50-28.50, y 9.00-13.00 | 0.32 | 0.0 deg | - |
| area-medium-31 | labels agree, drawing differs | x 15.72-21.76, y 47.16-51.16 (6.05 x 3.99) | x 15.50-21.50, y 47.00-51.00 | 0.31 | 0.0 deg | 9" ok (drawn 8.80, data 9.00) |

### p19 - Take and Hold vs Reconnaissance, layout B - `take_and_hold_vs_reconnaissance_2`

Max footprint error **1.09"**; 8 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 4; unlabelled: 4); objectives ok; zones dawn_of_war (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_reconnaissance_2.png`. Newer dataset 1.5.4: max 1.07", 10 flagged (per card outline: 0 fixed, 8 still flagged, 2 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-32 | unlabelled, drawing differs | x 6.29-12.20, y 30.71-36.14 (2.00 x 6.06) | x 7.15-12.53, y 30.12-36.00 | 1.09 (edges 0.75) | 10.0 deg | - |
| area-short-line-31 | labels agree, drawing differs | x 31.73-37.64, y 23.88-29.31 (2.00 x 6.06) | x 31.47-36.85, y 24.00-29.88 | 1.02 (edges 0.68) | 10.0 deg | 24" ok (drawn 23.89, data 24.00) |
| area-medium-36 | unlabelled, drawing differs | x 4.62-11.68, y 40.59-47.73 (6.06 x 3.99) | x 4.00-10.96, y 41.00-48.14 | 0.94 (edges 0.80) | -2.6 deg | - |
| area-short-line-42 | unlabelled, drawing differs | x 4.60-10.29, y 47.76-53.47 (2.00 x 6.07) | x 4.00-9.50, y 48.20-54.00 | 0.94 (edges 0.88) | 3.0 deg | - |
| area-short-line-41 | labels agree, drawing differs | x 34.27-39.96, y 6.18-11.88 (2.00 x 6.07) | x 34.50-40.00, y 6.00-11.80 | 0.29 (edges 0.22) | 3.0 deg | 4" ok (drawn 4.13, data 4.00) |
| area-medium-35 | labels agree, drawing differs | x 32.88-39.94, y 11.91-19.05 (6.06 x 3.99) | x 33.04-40.00, y 11.86-19.00 | 0.29 (edges 0.14) | -2.6 deg | 4" ok (drawn 4.05, data 4.00); 7" ok (drawn 6.89, data 7.00); 19" ok (drawn 19.05, data 19.00) |
| area-medium-28 | unlabelled, drawing differs | x 7.03-13.97, y 23.45-30.66 (6.07 x 3.99) | x 7.00-13.98, y 23.33-30.47 | 0.27 (edges 0.17) | 1.9 deg | - |
| area-medium-27 | labels agree, drawing differs | x 29.96-36.90, y 29.36-36.57 (6.07 x 3.99) | x 30.02-37.00, y 29.53-36.67 | 0.27 (edges 0.19) | 1.9 deg | 7" ok (drawn 7.05, data 7.00); 26" ok (drawn 25.92, data 26.00); 11" ok (drawn 10.95, data 11.00) |

### p20 - Take and Hold vs Reconnaissance, layout C - `take_and_hold_vs_reconnaissance_3`

Max footprint error **5.35"**; 6 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 2; unlabelled: 3); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_reconnaissance_3.png`. Newer dataset 1.5.4: max 0.40", 3 flagged (per card outline: 3 fixed, 3 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-40 | unlabelled, drawing differs | x 28.17-40.62, y 6.47-20.05 (11.64 x 7.07) | x 31.00-38.00, y 6.00-17.50 | 5.35 (edges 2.61) | -35.2 deg | - |
| area-large-39 | contradicts labels | x 3.18-15.63, y 40.14-53.73 (11.64 x 7.07) | x 6.00-13.00, y 42.50-54.00 | 5.08 (edges 2.37) | -35.2 deg | **9"** (drawn 8.96) vs data 13.00; **20"** (drawn 19.88) vs data 17.50; **10"** (drawn 9.98) vs data 6.00 |
| area-large-18 | unlabelled, drawing differs | x 5.00-12.05, y 5.87-17.51 (7.05 x 11.64) | x 5.00-12.00, y 7.00-18.50 | 1.13 | 0.0 deg | - |
| area-large-17 | labels agree, drawing differs | x 31.96-39.01, y 42.48-54.12 (7.05 x 11.64) | x 32.00-39.00, y 41.50-53.00 | 1.12 | 0.0 deg | 7" ok (drawn 5.89, data 7.00); 5" ok (drawn 5.00, data 5.00); 5" ok (drawn 5.00, data 5.00) |
| area-long-line-24 | unlabelled, drawing differs | x 4.95-14.66, y 19.27-27.18 (2.61 x 10.05) | x 5.00-14.50, y 19.00-27.00 | 0.40 (edges 0.30) | 1.9 deg | - |
| area-long-line-23 | labels agree, drawing differs | x 29.44-39.15, y 33.02-40.92 (2.61 x 10.05) | x 29.50-39.00, y 33.00-41.00 | 0.20 (edges 0.10) | 1.9 deg | 25" ok (drawn 25.00, data 25.00); 13" ok (drawn 12.97, data 13.00); 5" ok (drawn 5.07, data 5.00) |

### p21 - Take and Hold vs Priority Assets, layout A - `take_and_hold_vs_priority_assets_1`

Max footprint error **0.62"**; 6 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 3; unlabelled: 3); objectives ok; zones crucible_of_battle (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_priority_assets_1.png`. Newer dataset 1.5.4: max 0.38", 3 flagged (per card outline: 3 fixed, 3 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-21 | labels agree, drawing differs | x 27.80-33.83, y 38.58-43.83 (2.00 x 6.06) | x 27.87-33.93, y 38.16-43.24 | 0.62 (edges 0.54) | -2.0 deg | 16" ok (drawn 15.94, data 16.13) |
| area-short-line-22 | unlabelled, drawing differs | x 10.06-16.10, y 16.21-21.46 (2.00 x 6.06) | x 10.07-16.13, y 16.76-21.84 | 0.57 (edges 0.48) | -2.0 deg | - |
| area-large-27 | labels agree, drawing differs | x 2.99-16.55, y 38.93-51.29 (7.08 x 11.62) | x 3.00-16.44, y 38.68-51.00 | 0.35 (edges 0.31) | 0.7 deg | 3" ok (drawn 3.08, data 3.00); 7" ok (drawn 6.97, data 7.00); 9" ok (drawn 8.85, data 9.00) |
| area-medium-15 | labels agree, drawing differs | x 32.74-39.96, y 34.83-41.69 (4.00 x 6.06) | x 32.80-40.00, y 34.72-41.44 | 0.35 (edges 0.21) | -2.6 deg | 22" ok (drawn 22.05, data 22.00); 4" ok (drawn 4.00, data 4.00) |
| area-medium-16 | unlabelled, drawing differs | x 3.93-11.15, y 18.36-25.22 (4.00 x 6.06) | x 4.00-11.20, y 18.56-25.28 | 0.30 (edges 0.16) | -2.6 deg | - |
| area-large-28 | unlabelled, drawing differs | x 27.32-40.88, y 9.06-21.43 (7.08 x 11.62) | x 27.56-41.00, y 9.00-21.32 | 0.26 | 0.7 deg | - |

### p22 - Take and Hold vs Priority Assets, layout B - `take_and_hold_vs_priority_assets_2`

Max footprint error **1.79"**; 6 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 4); objectives ok; zones hammer_anvil (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_priority_assets_2.png`. Newer dataset 1.5.4: max 1.00", 5 flagged (per card outline: 1 fixed, 5 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-1 | contradicts labels | x 17.80-31.91, y 32.31-40.06 (11.61 x 8.12) | x 18.28-32.00, y 32.99-40.35 | 1.79 (edges 0.89) | 8.0 deg | **26"** (drawn 26.01) vs data 24.17; 27" ok (drawn 26.99, data 27.01); 12" ok (drawn 12.07, data 12.00) |
| area-trapezoid-2 | unlabelled, drawing differs | x 11.98-26.08, y 19.97-27.57 (11.61 x 8.12) | x 12.00-25.72, y 19.65-27.01 | 1.62 (edges 1.07) | 7.0 deg | - |
| area-long-line-4 | unlabelled, drawing differs | x 21.90-31.93, y 13.39-15.99 (10.03 x 2.61) | x 22.00-32.00, y 12.50-15.00 | 1.00 | -0.1 deg | - |
| area-medium-24 | unlabelled, drawing differs | x 25.88-31.92, y 19.03-23.02 (6.05 x 3.99) | x 26.00-32.00, y 20.00-24.00 | 0.99 | 0.0 deg | - |
| area-medium-11 | labels agree, drawing differs | x 5.98-12.02, y 47.74-51.73 (6.05 x 3.99) | x 6.00-12.00, y 47.00-51.00 | 0.74 | 0.0 deg | 6" ok (drawn 5.89, data 6.00) |
| area-medium-12 | unlabelled, drawing differs | x 31.89-37.94, y 9.37-13.36 (6.05 x 3.99) | x 32.00-38.00, y 9.00-13.00 | 0.38 | 0.0 deg | - |

### p23 - Take and Hold vs Priority Assets, layout C - `take_and_hold_vs_priority_assets_3`

Max footprint error **2.52"**; 12 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 5; unlabelled: 6); objectives ok; zones dawn_of_war (IoU 1.00/1.00). Overlay: `<overlays>/take_and_hold_vs_priority_assets_3.png`. Newer dataset 1.5.4: max 1.85", 10 flagged (per card outline: 4 fixed, 8 still flagged, 2 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-15 | labels agree, drawing differs | x 15.12-28.91, y 20.61-28.27 (8.13 x 11.60) | x 15.00-29.00, y 18.78-26.68 | 2.52 (edges 1.32) | 10.6 deg | 15" ok (drawn 15.03, data 15.00); 15" ok (drawn 15.05, data 15.00); 25" ok (drawn 24.91, data 25.00) |
| area-trapezoid-16 | unlabelled, drawing differs | x 15.12-28.91, y 31.74-39.40 (8.13 x 11.60) | x 15.00-29.00, y 33.32-41.22 | 2.52 (edges 1.31) | 10.6 deg | - |
| area-large-30 | unlabelled, drawing differs | x 13.88-20.92, y 44.48-56.12 (7.05 x 11.64) | x 14.00-21.00, y 45.50-57.00 | 1.03 | 0.0 deg | - |
| area-large-29 | contradicts labels | x 23.03-30.07, y 3.86-15.50 (7.05 x 11.64) | x 23.00-30.00, y 3.00-14.50 | 1.00 | 0.0 deg | 14" ok (drawn 13.99, data 14.00); **4"** (drawn 3.82) vs data 3.00; **4"** (drawn 3.92) vs data 3.00 |
| area-long-line-7 | labels agree, drawing differs | x 31.48-37.13, y 22.09-32.46 (2.60 x 10.06) | x 31.62-37.00, y 21.78-32.06 | 0.40 | 0.8 deg | 7" ok (drawn 6.96, data 7.00) |
| area-short-line-22 | unlabelled, drawing differs | x 12.81-18.20, y 5.42-11.38 (6.07 x 2.00) | x 13.00-18.44, y 5.69-11.53 | 0.34 (edges 0.33) | 1.5 deg | - |
| area-long-line-8 | unlabelled, drawing differs | x 6.79-12.44, y 27.64-38.01 (2.60 x 10.06) | x 7.00-12.38, y 27.94-38.22 | 0.33 (edges 0.32) | 0.8 deg | - |
| area-short-line-21 | labels agree, drawing differs | x 25.63-31.02, y 48.66-54.62 (6.07 x 2.00) | x 25.56-31.00, y 48.47-54.31 | 0.32 (edges 0.28) | 1.5 deg | 7" ok (drawn 6.74, data 7.00); 13" ok (drawn 13.06, data 13.00) |
| area-short-line-41 | labels agree, drawing differs | x 35.17-39.11, y 12.10-18.49 (6.07 x 2.00) | x 34.98-39.00, y 12.00-18.32 | 0.25 (edges 0.24) | 1.1 deg | 7" ok (drawn 6.96, data 7.15); 5" ok (drawn 4.87, data 5.00) |
| area-medium-26 | unlabelled, drawing differs | x 10.88-18.08, y 10.07-17.01 (4.00 x 6.06) | x 11.00-18.16, y 10.06-17.02 | 0.18 (edges 0.13) | 1.5 deg | - |
| area-medium-25 | labels agree, drawing differs | x 25.75-32.95, y 43.03-49.97 (4.00 x 6.06) | x 25.84-33.00, y 42.98-49.94 | 0.17 (edges 0.11) | 1.5 deg | 11" ok (drawn 10.99, data 11.00); 14" ok (drawn 13.88, data 14.00) |
| area-short-line-42 | unlabelled, drawing differs | x 5.00-8.94, y 41.55-47.93 (6.07 x 2.00) | x 5.00-9.02, y 41.68-48.00 | 0.14 | 1.1 deg | - |

### p24 - Purge the Foe vs Purge the Foe, layout A - `purge_the_foe_vs_purge_the_foe_1`

Max footprint error **1.19"**; 8 of 16 footprints flagged (contradicting the card's labels: 3; labels agree but the drawing differs: 1; unlabelled: 4); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_purge_the_foe_1.png`. Newer dataset 1.5.4: max 1.02", 6 flagged (per card outline: 2 fixed, 6 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-long-line-41 | contradicts labels | x 28.07-34.66, y 32.06-42.28 (2.61 x 10.06) | x 27.00-33.50, y 31.94-42.06 | 1.19 | -0.3 deg | **16"** (drawn 16.00) vs data 17.00; 19" ok (drawn 18.88, data 19.00); 27" ok (drawn 26.85, data 27.00) |
| area-long-line-42 | unlabelled, drawing differs | x 9.33-15.92, y 17.80-28.03 (2.61 x 10.06) | x 10.50-17.00, y 17.94-28.06 | 1.19 | -0.3 deg | - |
| area-trapezoid-1 | contradicts labels | x 16.92-27.95, y 43.18-56.09 (8.14 x 11.62) | x 16.95-27.87, y 44.28-57.00 | 1.09 | 0.1 deg | **15"** (drawn 14.89) vs data 14.00; **4"** (drawn 3.87) vs data 3.00; 21" ok (drawn 20.89, data 21.00) |
| area-short-line-38 | unlabelled, drawing differs | x 2.97-9.30, y 24.29-28.67 (6.06 x 2.00) | x 4.00-10.24, y 24.23-28.77 | 1.09 (edges 1.02) | -2.5 deg | - |
| area-short-line-37 | contradicts labels | x 34.70-41.02, y 31.41-35.79 (6.06 x 2.00) | x 33.76-40.00, y 31.23-35.77 | 1.07 (edges 1.02) | -2.5 deg | **3"** (drawn 2.98) vs data 4.00; 26" ok (drawn 25.97, data 26.00) |
| area-large-8 | unlabelled, drawing differs | x 4.98-12.02, y 4.89-16.52 (7.05 x 11.64) | x 5.00-12.00, y 4.00-15.50 | 1.02 | 0.0 deg | - |
| area-trapezoid-2 | unlabelled, drawing differs | x 16.01-27.04, y 3.84-16.75 (8.14 x 11.62) | x 16.13-27.05, y 3.00-15.72 | 1.02 | 0.1 deg | - |
| area-large-17 | labels agree, drawing differs | x 13.91-20.95, y 31.14-42.77 (7.05 x 11.64) | x 14.00-21.00, y 31.00-42.50 | 0.29 | 0.0 deg | 14" ok (drawn 13.93, data 14.00); 14" ok (drawn 14.04, data 14.00); 31" ok (drawn 31.20, data 31.00) |

### p25 - Purge the Foe vs Purge the Foe, layout B - `purge_the_foe_vs_purge_the_foe_2`

Max footprint error **1.82"**; 10 of 16 footprints flagged (contradicting the card's labels: 4; labels agree but the drawing differs: 1; unlabelled: 5); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_purge_the_foe_2.png`. Newer dataset 1.5.4: max 0.30", 2 flagged (per card outline: 8 fixed, 2 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-58 | unlabelled, drawing differs | x 14.84-21.08, y 20.24-25.00 (6.06 x 2.00) | x 16.65-22.85, y 20.26-25.00 | 1.82 | 0.1 deg | - |
| area-short-line-57 | contradicts labels | x 22.80-29.04, y 35.00-39.76 (6.06 x 2.00) | x 21.15-27.35, y 35.00-39.74 | 1.70 | 0.1 deg | 22" ok (drawn 21.90, data 22.00); **15"** (drawn 14.99) vs data 16.65 |
| area-medium-30 | unlabelled, drawing differs | x 4.04-10.08, y 19.02-23.02 (6.05 x 3.99) | x 3.00-9.00, y 19.00-23.00 | 1.08 | 0.0 deg | - |
| area-medium-52 | unlabelled, drawing differs | x 21.04-27.51, y 17.98-25.23 (3.99 x 6.07) | x 21.00-27.46, y 17.00-24.20 | 1.03 | 0.0 deg | - |
| area-medium-29 | contradicts labels | x 34.01-40.06, y 37.10-41.10 (6.05 x 3.99) | x 35.00-41.00, y 37.00-41.00 | 0.99 | 0.0 deg | 19" ok (drawn 19.00, data 19.00); **4"** (drawn 3.98) vs data 3.00; **4"** (drawn 3.90) vs data 3.00 |
| area-medium-51 | contradicts labels | x 16.48-22.95, y 34.88-42.13 (3.99 x 6.07) | x 16.54-23.00, y 35.80-43.00 | 0.93 | 0.0 deg | **18"** (drawn 18.03) vs data 17.00; **20"** (drawn 19.82) vs data 19.00; 20" ok (drawn 19.91, data 20.00) |
| area-large-45 | contradicts labels | x 26.40-38.00, y 25.95-33.01 (11.60 x 7.07) | x 25.88-37.50, y 26.00-33.20 | 0.60 (edges 0.58) | 0.9 deg | **6"** (drawn 5.98) vs data 6.50; 26" ok (drawn 25.96, data 26.20); 26" ok (drawn 25.96, data 26.00) |
| area-large-46 | unlabelled, drawing differs | x 6.02-17.62, y 26.94-34.00 (11.60 x 7.07) | x 6.50-18.12, y 26.80-34.00 | 0.57 (edges 0.55) | 0.9 deg | - |
| area-trapezoid-2 | unlabelled, drawing differs | x 4.64-17.85, y 7.95-15.92 (11.60 x 8.13) | x 4.89-18.00, y 8.00-15.75 | 0.30 | -0.1 deg | - |
| area-trapezoid-1 | labels agree, drawing differs | x 26.18-39.40, y 44.17-52.13 (11.60 x 8.13) | x 26.00-39.11, y 44.25-52.00 | 0.30 | -0.1 deg | 11" ok (drawn 11.05, data 11.00); 18" ok (drawn 17.94, data 18.00); 8" ok (drawn 7.94, data 8.00) |

### p26 - Purge the Foe vs Purge the Foe, layout C - `purge_the_foe_vs_purge_the_foe_3`

Max footprint error **2.54"**; 9 of 16 footprints flagged (contradicting the card's labels: 3; labels agree but the drawing differs: 2; unlabelled: 4); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_purge_the_foe_3.png`. Newer dataset 1.5.4: max 1.13", 12 flagged (per card outline: 2 fixed, 7 still flagged, 5 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-54 | unlabelled, drawing differs | x 6.00-12.06, y 19.29-24.48 (6.06 x 2.00) | x 8.00-12.74, y 19.30-25.50 | 2.54 (edges 1.68) | -23.9 deg | - |
| area-short-line-53 | contradicts labels | x 31.87-37.94, y 35.65-40.83 (6.06 x 2.00) | x 31.26-36.00, y 34.50-40.70 | 2.48 (edges 1.68) | -23.9 deg | **6"** (drawn 5.99) vs data 8.00; **21"** (drawn 20.77) vs data 20.30 |
| area-long-line-45 | contradicts labels | x 30.97-39.08, y 25.99-35.60 (2.61 x 10.06) | x 31.00-39.00, y 25.00-34.50 | 1.09 | -0.1 deg | 13" ok (drawn 13.08, data 13.00); 5" ok (drawn 5.09, data 5.00); 7" ok (drawn 6.87, data 7.00); **26"** (drawn 26.03) vs data 25.00 |
| area-large-13 | contradicts labels | x 14.43-26.03, y 33.01-40.08 (11.60 x 7.07) | x 15.50-27.00, y 33.00-40.00 | 1.07 | -0.1 deg | **26"** (drawn 26.06) vs data 27.00; **26"** (drawn 26.02) vs data 27.00; 20" ok (drawn 19.90, data 20.00) |
| area-large-14 | unlabelled, drawing differs | x 17.92-29.52, y 19.95-27.02 (11.60 x 7.07) | x 17.00-28.50, y 20.00-27.00 | 1.02 | -0.1 deg | - |
| area-long-line-46 | unlabelled, drawing differs | x 4.88-12.99, y 24.54-34.14 (2.61 x 10.06) | x 5.00-13.00, y 25.50-35.00 | 0.97 | -0.1 deg | - |
| area-trapezoid-2 | unlabelled, drawing differs | x 4.23-11.95, y 39.02-53.17 (8.12 x 11.63) | x 4.44-11.92, y 39.00-52.96 | 0.26 | 1.1 deg | - |
| area-medium-29 | labels agree, drawing differs | x 21.92-29.11, y 43.09-50.05 (4.00 x 6.06) | x 21.82-29.00, y 42.92-49.82 | 0.26 (edges 0.23) | -0.5 deg | 15" ok (drawn 15.01, data 15.00); 14" ok (drawn 13.86, data 14.00) |
| area-trapezoid-1 | labels agree, drawing differs | x 31.97-39.70, y 6.97-21.12 (8.12 x 11.63) | x 32.08-39.56, y 7.04-21.00 | 0.19 (edges 0.11) | 1.1 deg | 21" ok (drawn 20.99, data 21.00); 5" ok (drawn 5.03, data 5.00); 17" ok (drawn 16.98, data 17.00) |

### p27 - Purge the Foe vs Disruption, layout A - `disruption_vs_purge_the_foe_1`

Max footprint error **10.55"**; 11 of 16 footprints flagged (contradicting the card's labels: 3; labels agree but the drawing differs: 2; unlabelled: 6); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_purge_the_foe_1.png`. Newer dataset 1.5.4: max 1.06", 7 flagged (per card outline: 4 fixed, 7 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-1 | unlabelled, drawing differs | x 16.90-30.56, y 18.92-29.15 (8.12 x 11.62) | x 19.00-27.00, y 24.25-35.75 | 10.55 | 39.9 deg | - |
| area-trapezoid-2 | contradicts labels | x 13.46-27.12, y 30.78-41.01 (8.12 x 11.62) | x 17.00-25.00, y 24.25-35.75 | 10.48 | 39.9 deg | **24"** (drawn 23.93) vs data 33.18; **21"** (drawn 20.97) vs data 17.00; **17"** (drawn 16.91) vs data 23.67 |
| area-long-line-7 | contradicts labels | x 19.46-22.06, y 44.14-54.20 (2.60 x 10.06) | x 19.50-22.00, y 42.00-52.00 | 2.20 | 0.1 deg | **6"** (drawn 5.93) vs data 8.00; 22" ok (drawn 22.00, data 22.00) |
| area-short-line-3 | contradicts labels | x 22.02-28.07, y 42.14-44.14 (6.05 x 2.00) | x 22.00-28.00, y 40.00-42.00 | 2.14 | 0.0 deg | **16"** (drawn 15.92) vs data 18.00; 16" ok (drawn 15.91, data 16.00) |
| area-long-line-8 | unlabelled, drawing differs | x 21.95-24.54, y 6.02-16.09 (2.60 x 10.06) | x 22.00-24.50, y 8.00-18.00 | 1.98 | 0.1 deg | - |
| area-short-line-4 | unlabelled, drawing differs | x 15.94-21.99, y 16.08-18.08 (6.05 x 2.00) | x 16.00-22.00, y 18.00-20.00 | 1.92 | 0.0 deg | - |
| area-short-line-31 | labels agree, drawing differs | x 34.00-40.06, y 24.93-26.93 (6.05 x 2.00) | x 33.00-39.00, y 25.00-27.00 | 1.06 | 0.0 deg | 5" ok (drawn 3.93, data 5.00); 25" ok (drawn 24.95, data 25.00) |
| area-short-line-32 | unlabelled, drawing differs | x 3.98-10.03, y 33.05-35.05 (6.05 x 2.00) | x 5.00-11.00, y 33.00-35.00 | 1.02 | 0.0 deg | - |
| area-medium-20 | unlabelled, drawing differs | x 2.98-9.03, y 18.14-22.13 (6.05 x 3.99) | x 3.00-9.00, y 19.00-23.00 | 0.87 | 0.0 deg | - |
| area-large-39 | labels agree, drawing differs | x 4.23-14.59, y 40.03-53.30 (11.64 x 7.06) | x 4.71-14.71, y 39.98-53.00 | 0.57 (edges 0.39) | -1.9 deg | 8" ok (drawn 7.88, data 8.00); 20" ok (drawn 19.94, data 20.02); 9" ok (drawn 8.94, data 9.00); 7" ok (drawn 6.81, data 7.00) |
| area-large-40 | unlabelled, drawing differs | x 29.37-39.73, y 6.94-20.22 (11.64 x 7.06) | x 29.29-39.29, y 7.00-20.02 | 0.50 (edges 0.32) | -1.9 deg | - |

### p28 - Purge the Foe vs Disruption, layout B - `disruption_vs_purge_the_foe_2`

Max footprint error **5.81"**; 5 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 1; unlabelled: 2); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_purge_the_foe_2.png`. Newer dataset 1.5.4: max 0.27", 1 flagged (per card outline: 4 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-1 | contradicts labels | x 14.97-29.10, y 30.69-39.46 (8.12 x 11.61) | x 16.25-27.75, y 27.00-35.00 | 5.81 (edges 1.14) | -38.1 deg | **24"** (drawn 24.03) vs data 27.75; **15"** (drawn 15.01) vs data 18.79; **27"** (drawn 27.00) vs data 28.33 |
| area-trapezoid-2 | unlabelled, drawing differs | x 14.89-29.02, y 20.55-29.33 (8.12 x 11.61) | x 16.25-27.75, y 25.00-33.00 | 5.81 (edges 1.14) | -38.1 deg | - |
| area-large-8 | unlabelled, drawing differs | x 14.03-21.08, y 5.80-17.44 (7.05 x 11.64) | x 14.00-21.00, y 7.00-18.50 | 1.20 | 0.0 deg | - |
| area-large-7 | contradicts labels | x 22.93-29.97, y 42.51-54.15 (7.05 x 11.64) | x 23.00-30.00, y 41.50-53.00 | 1.15 | 0.0 deg | 14" ok (drawn 14.06, data 14.00); **6"** (drawn 5.82) vs data 7.00; **6"** (drawn 5.82) vs data 7.00 |
| area-short-line-19 | labels agree, drawing differs | x 32.87-34.86, y 46.17-52.24 (1.99 x 6.07) | x 33.00-35.00, y 46.00-52.00 | 0.28 | 0.0 deg | 8" ok (drawn 7.83, data 8.00); 9" ok (drawn 9.05, data 9.00) |

### p29 - Purge the Foe vs Disruption, layout C - `disruption_vs_purge_the_foe_3`

Max footprint error **3.68"**; 12 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 5; unlabelled: 6); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_purge_the_foe_3.png`. Newer dataset 1.5.4: max 1.12", 11 flagged (per card outline: 2 fixed, 10 still flagged, 1 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-4 | contradicts labels | x 14.99-23.09, y 26.53-38.83 (8.11 x 11.63) | x 17.00-25.00, y 24.25-35.75 | 3.68 (edges 3.09) | 5.2 deg | **16"** (drawn 16.06) vs data 17.00; **15"** (drawn 15.01) vs data 17.00; **22"** (drawn 21.88) vs data 24.25 |
| area-trapezoid-3 | unlabelled, drawing differs | x 20.89-29.00, y 21.36-33.60 (8.11 x 11.63) | x 19.00-27.00, y 24.25-35.75 | 3.51 (edges 2.98) | 4.7 deg | - |
| area-short-line-38 | unlabelled, drawing differs | x 6.00-11.07, y 46.48-53.34 (2.20 x 6.66) | x 6.00-10.90, y 46.00-52.14 | 1.13 | -2.7 deg | - |
| area-short-line-37 | labels agree, drawing differs | x 32.83-37.90, y 6.78-13.63 (2.20 x 6.66) | x 33.10-38.00, y 7.86-14.00 | 1.01 | -2.7 deg | 6" ok (drawn 5.95, data 6.00) |
| area-long-line-16 | unlabelled, drawing differs | x 12.02-19.90, y 13.55-23.29 (2.61 x 10.06) | x 12.00-20.00, y 14.00-23.50 | 0.51 (edges 0.39) | -2.1 deg | - |
| area-medium-32 | unlabelled, drawing differs | x 3.91-11.49, y 39.33-46.48 (6.55 x 4.44) | x 4.00-11.20, y 39.54-46.00 | 0.44 | 1.2 deg | - |
| area-medium-31 | labels agree, drawing differs | x 32.51-40.10, y 13.64-20.78 (6.55 x 4.44) | x 32.80-40.00, y 14.00-20.46 | 0.37 | 1.2 deg | 4" ok (drawn 3.96, data 4.00); 17" ok (drawn 16.98, data 17.00); 6" ok (drawn 6.02, data 6.00) |
| area-long-line-15 | labels agree, drawing differs | x 24.03-31.91, y 36.50-46.24 (2.61 x 10.06) | x 24.00-32.00, y 36.50-46.00 | 0.28 (edges 0.17) | -2.1 deg | 12" ok (drawn 12.04, data 12.00); 20" ok (drawn 19.95, data 20.00); 22" ok (drawn 22.12, data 22.00) |
| area-medium-24 | unlabelled, drawing differs | x 5.99-12.57, y 27.86-35.12 (3.99 x 6.07) | x 6.00-12.46, y 27.80-35.00 | 0.23 (edges 0.12) | 2.0 deg | - |
| area-short-line-27 | labels agree, drawing differs | x 33.75-39.94, y 32.32-37.23 (6.06 x 2.00) | x 33.90-40.00, y 32.20-37.18 | 0.22 (edges 0.16) | -1.5 deg | 4" ok (drawn 3.92, data 4.00) |
| area-medium-23 | labels agree, drawing differs | x 31.39-37.97, y 25.03-32.29 (3.99 x 6.07) | x 31.54-38.00, y 25.00-32.20 | 0.22 (edges 0.14) | 2.0 deg | 6" ok (drawn 6.02, data 6.00); 25" ok (drawn 25.01, data 25.00); 27" ok (drawn 27.06, data 27.00) |
| area-short-line-28 | unlabelled, drawing differs | x 4.02-10.20, y 22.91-27.83 (6.06 x 2.00) | x 4.00-10.10, y 22.82-27.80 | 0.15 (edges 0.11) | -1.5 deg | - |

### p30 - Purge the Foe vs Reconnaissance, layout A - `purge_the_foe_vs_reconnaissance_1`

Max footprint error **1.04"**; 7 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 3; unlabelled: 3); objectives ok; zones hammer_anvil (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_reconnaissance_1.png`. Newer dataset 1.5.4: max 0.31", 4 flagged (per card outline: 3 fixed, 4 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-21 | contradicts labels | x 4.00-11.04, y 29.44-41.07 (7.05 x 11.64) | x 3.00-10.00, y 29.50-41.00 | 1.04 | 0.0 deg | 19" ok (drawn 19.00, data 19.00); **4"** (drawn 3.96) vs data 3.00; **4"** (drawn 3.96) vs data 3.00 |
| area-large-22 | unlabelled, drawing differs | x 32.99-40.04, y 18.99-30.63 (7.05 x 11.64) | x 34.00-41.00, y 19.00-30.50 | 1.01 | 0.0 deg | - |
| area-trapezoid-16 | unlabelled, drawing differs | x 17.96-29.55, y 20.71-28.84 (11.60 x 8.13) | x 18.00-29.50, y 21.00-29.00 | 0.31 (edges 0.30) | 0.1 deg | - |
| area-large-1 | labels agree, drawing differs | x 19.29-30.89, y 45.09-52.16 (11.60 x 7.07) | x 19.50-31.00, y 45.00-52.00 | 0.27 | -0.1 deg | 8" ok (drawn 7.98, data 8.00); 13" ok (drawn 13.09, data 13.00); 8" ok (drawn 7.82, data 8.00) |
| area-trapezoid-15 | labels agree, drawing differs | x 14.38-25.97, y 31.09-39.22 (11.60 x 8.13) | x 14.50-26.00, y 31.00-39.00 | 0.25 | 0.1 deg | 21" ok (drawn 20.85, data 21.00); 29" ok (drawn 28.89, data 29.00); 18" ok (drawn 17.97, data 18.00) |
| area-long-line-7 | labels agree, drawing differs | x 29.65-40.01, y 34.49-39.62 (2.61 x 10.04) | x 29.70-40.00, y 34.57-39.43 | 0.16 (edges 0.12) | -1.1 deg | 23" ok (drawn 22.94, data 23.00); 4" ok (drawn 4.06, data 4.00); 23" ok (drawn 22.94, data 23.00) |
| area-long-line-8 | unlabelled, drawing differs | x 4.04-14.40, y 20.42-25.54 (2.61 x 10.04) | x 4.00-14.30, y 20.57-25.43 | 0.15 (edges 0.11) | -1.1 deg | - |

### p31 - Purge the Foe vs Reconnaissance, layout B - `purge_the_foe_vs_reconnaissance_2`

Max footprint error **1.30"**; 11 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 4; unlabelled: 6); objectives ok; zones dawn_of_war (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_reconnaissance_2.png`. Newer dataset 1.5.4: max 0.64", 8 flagged (per card outline: 3 fixed, 8 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-42 | unlabelled, drawing differs | x 8.90-14.78, y 3.92-9.41 (6.06 x 2.00) | x 9.00-15.20, y 3.66-8.40 | 1.30 (edges 0.81) | 11.1 deg | - |
| area-short-line-41 | contradicts labels | x 29.14-35.02, y 50.66-56.15 (6.06 x 2.00) | x 28.80-35.00, y 51.60-56.34 | 1.21 (edges 0.72) | 11.1 deg | 9" ok (drawn 9.01, data 9.00); **5"** (drawn 5.50) vs data 5.40 |
| area-medium-36 | unlabelled, drawing differs | x 10.96-17.93, y 7.91-15.11 (3.99 x 6.07) | x 11.54-18.00, y 7.80-15.00 | 1.03 (edges 0.34) | 11.0 deg | - |
| area-medium-35 | labels agree, drawing differs | x 25.99-32.96, y 44.95-52.15 (3.99 x 6.07) | x 26.00-32.46, y 45.00-52.20 | 0.94 (edges 0.24) | 11.0 deg | 15" ok (drawn 15.04, data 15.00); 18" ok (drawn 17.88, data 18.00) |
| area-medium-27 | labels agree, drawing differs | x 32.78-40.02, y 12.25-18.90 (6.06 x 4.00) | x 32.78-40.00, y 11.36-18.01 | 0.92 (edges 0.91) | -0.5 deg | 18" ok (drawn 18.84, data 18.01); 4" ok (drawn 3.97, data 4.00) |
| area-medium-28 | unlabelled, drawing differs | x 4.01-11.25, y 41.19-47.87 (6.06 x 4.00) | x 4.00-11.22, y 42.00-48.65 | 0.81 | 0.0 deg | - |
| area-short-line-31 | labels agree, drawing differs | x 34.95-39.92, y 7.07-13.25 (2.00 x 6.07) | x 35.02-40.00, y 6.37-12.47 | 0.78 | -0.7 deg | 4" ok (drawn 3.97, data 4.00); 9" ok (drawn 8.94, data 8.98) |
| area-short-line-32 | unlabelled, drawing differs | x 4.05-9.06, y 46.85-53.02 (2.00 x 6.07) | x 4.00-8.98, y 47.53-53.63 | 0.68 | -0.2 deg | - |
| area-trapezoid-22 | unlabelled, drawing differs | x 15.78-29.71, y 31.05-40.72 (8.12 x 11.62) | x 16.00-29.82, y 31.00-40.44 | 0.34 | -1.1 deg | - |
| area-trapezoid-21 | labels agree, drawing differs | x 14.27-28.20, y 19.48-29.16 (8.12 x 11.62) | x 14.18-28.00, y 19.56-29.00 | 0.32 (edges 0.26) | -1.1 deg | 21" ok (drawn 20.97, data 21.00); 16" ok (drawn 15.91, data 16.00); 29" ok (drawn 28.99, data 29.00) |
| area-long-line-8 | unlabelled, drawing differs | x 7.05-12.62, y 26.65-37.02 (2.60 x 10.06) | x 7.00-12.38, y 26.50-36.78 | 0.30 | 0.3 deg | - |

### p32 - Purge the Foe vs Reconnaissance, layout C - `purge_the_foe_vs_reconnaissance_3`

Max footprint error **1.14"**; 2 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 0; unlabelled: 1); objectives ok; zones crucible_of_battle (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_reconnaissance_3.png`. Newer dataset 1.5.4: max 0.21", 0 flagged (per card outline: 2 fixed, 0 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-28 | unlabelled, drawing differs | x 26.44-40.00, y 9.06-21.43 (7.08 x 11.62) | x 27.56-41.00, y 9.00-21.32 | 1.14 (edges 1.12) | 0.7 deg | - |
| area-large-27 | contradicts labels | x 3.98-17.54, y 38.71-51.07 (7.08 x 11.62) | x 3.00-16.44, y 38.68-51.00 | 1.12 (edges 1.09) | 0.7 deg | **4"** (drawn 4.00) vs data 3.00; 9" ok (drawn 9.00, data 9.00); **8"** (drawn 7.96) vs data 7.00 |

### p33 - Purge the Foe vs Priority Assets, layout A - `purge_the_foe_vs_priority_assets_1`

Max footprint error **2.32"**; 9 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 3; unlabelled: 5); objectives ok; zones dawn_of_war (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_priority_assets_1.png`. Newer dataset 1.5.4: max 0.52", 5 flagged (per card outline: 4 fixed, 5 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-medium-10 | unlabelled, drawing differs | x 4.91-12.12, y 33.27-40.20 (4.00 x 6.06) | x 5.00-11.80, y 34.59-41.79 | 2.32 (edges 1.53) | 13.9 deg | - |
| area-short-line-16 | unlabelled, drawing differs | x 5.80-11.15, y 27.29-33.26 (6.07 x 2.00) | x 6.00-10.40, y 28.31-34.59 | 1.89 (edges 1.22) | -13.2 deg | - |
| area-medium-9 | labels agree, drawing differs | x 31.83-39.04, y 19.34-26.27 (4.00 x 6.06) | x 32.20-39.00, y 18.21-25.41 | 1.85 (edges 1.08) | 13.9 deg | 5" ok (drawn 4.96, data 5.00); 23" ok (drawn 23.04, data 23.00) |
| area-short-line-15 | contradicts labels | x 32.80-38.15, y 26.28-32.25 (6.07 x 2.00) | x 33.60-38.00, y 25.41-31.69 | 1.50 (edges 0.88) | -13.2 deg | 6" ok (drawn 5.75, data 6.00); **11"** (drawn 11.04) vs data 10.40 |
| area-short-line-41 | labels agree, drawing differs | x 23.41-29.03, y 42.50-48.33 (2.05 x 6.07) | x 23.64-29.00, y 42.73-48.63 | 0.46 (edges 0.29) | 3.2 deg | 15" ok (drawn 15.06, data 15.00); 16" ok (drawn 15.98, data 16.00) |
| area-medium-37 | labels agree, drawing differs | x 23.77-31.02, y 46.88-54.04 (6.21 x 4.00) | x 23.82-31.00, y 47.18-54.08 | 0.41 (edges 0.24) | 3.5 deg | 9" ok (drawn 8.89, data 9.00); 13" ok (drawn 13.05, data 13.00) |
| area-trapezoid-32 | unlabelled, drawing differs | x 12.90-26.42, y 28.81-39.24 (11.62 x 8.11) | x 12.84-26.26, y 28.76-39.00 | 0.29 (edges 0.24) | 0.7 deg | - |
| area-short-line-42 | unlabelled, drawing differs | x 15.00-20.56, y 11.51-17.39 (2.05 x 6.07) | x 15.00-20.36, y 11.37-17.27 | 0.28 (edges 0.17) | 2.2 deg | - |
| area-medium-38 | unlabelled, drawing differs | x 12.89-20.16, y 5.86-12.99 (6.21 x 4.00) | x 13.00-20.18, y 5.92-12.82 | 0.24 (edges 0.14) | 2.5 deg | - |

### p34 - Purge the Foe vs Priority Assets, layout B - `purge_the_foe_vs_priority_assets_2`

Max footprint error **1.11"**; 3 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 1); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_priority_assets_2.png`. Newer dataset 1.5.4: max 0.32", 1 flagged (per card outline: 2 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-43 | contradicts labels | x 4.00-15.60, y 39.06-46.12 (11.60 x 7.07) | x 3.00-14.50, y 39.00-46.00 | 1.11 | -0.1 deg | 14" ok (drawn 13.83, data 14.00); **4"** (drawn 4.14) vs data 3.00; **4"** (drawn 4.05) vs data 3.00 |
| area-large-44 | unlabelled, drawing differs | x 28.40-40.00, y 13.96-21.03 (11.60 x 7.07) | x 29.50-41.00, y 14.00-21.00 | 1.10 | -0.1 deg | - |
| area-long-line-35 | labels agree, drawing differs | x 20.28-22.88, y 43.17-53.23 (2.60 x 10.06) | x 20.50-23.00, y 43.00-53.00 | 0.32 | -0.1 deg | 7" ok (drawn 6.86, data 7.00); 21" ok (drawn 21.13, data 21.00) |

### p35 - Purge the Foe vs Priority Assets, layout C - `purge_the_foe_vs_priority_assets_3`

Max footprint error **0.54"**; 1 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 0; unlabelled: 1); objectives ok; zones hammer_anvil (IoU 1.00/1.00). Overlay: `<overlays>/purge_the_foe_vs_priority_assets_3.png`. Newer dataset 1.5.4: max 0.54", 1 flagged (per card outline: 0 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-2 | unlabelled, drawing differs | x 17.02-28.62, y 8.76-15.83 (11.60 x 7.07) | x 17.50-29.00, y 9.00-16.00 | 0.54 | -0.1 deg | - |

### p36 - Disruption vs Disruption, layout A - `disruption_vs_disruption_1`

Max footprint error **1.47"**; 6 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 4); objectives ok; zones crucible_of_battle (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_disruption_1.png`. Newer dataset 1.5.4: max 0.96", 6 flagged (per card outline: 0 fixed, 6 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-8 | unlabelled, drawing differs | x 14.46-27.57, y 26.86-37.74 (11.62 x 8.11) | x 14.50-28.14, y 27.66-37.54 | 1.47 (edges 0.68) | 9.2 deg | - |
| area-trapezoid-7 | contradicts labels | x 16.14-29.25, y 22.46-33.34 (11.62 x 8.11) | x 15.86-29.50, y 22.46-32.34 | 1.20 (edges 0.59) | 9.2 deg | **28"** (drawn 27.89) vs data 29.00; **21"** (drawn 21.09) vs data 22.20; **15"** (drawn 14.87) vs data 14.50 |
| area-large-2 | unlabelled, drawing differs | x 4.93-18.47, y 3.33-15.80 (7.08 x 11.62) | x 5.00-18.46, y 4.08-16.00 | 0.97 (edges 0.52) | -4.1 deg | - |
| area-large-1 | labels agree, drawing differs | x 25.48-39.02, y 44.17-56.63 (7.08 x 11.62) | x 25.54-39.00, y 44.00-55.92 | 0.94 (edges 0.49) | -4.1 deg | 16" ok (drawn 15.86, data 16.00); 5" ok (drawn 4.98, data 5.00); 10" ok (drawn 10.02, data 10.00) |
| area-short-line-32 | unlabelled, drawing differs | x 14.06-16.05, y 16.73-22.80 (1.99 x 6.07) | x 14.00-16.00, y 16.50-22.50 | 0.31 | 0.0 deg | - |
| area-medium-20 | unlabelled, drawing differs | x 20.18-26.61, y 9.45-14.06 (4.00 x 6.05) | x 20.30-26.56, y 9.59-13.99 | 0.18 (edges 0.07) | -2.1 deg | - |

### p37 - Disruption vs Disruption, layout B - `disruption_vs_disruption_2`

Max footprint error **0.79"**; 2 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 1; unlabelled: 1); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_disruption_2.png`. Newer dataset 1.5.4: max 0.29", 2 flagged (per card outline: 0 fixed, 2 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-46 | labels agree, drawing differs | x 22.07-26.82, y 40.21-46.47 (2.00 x 6.07) | x 22.00-27.34, y 40.00-45.92 | 0.79 (edges 0.45) | -9.1 deg | 22" ok (drawn 21.99, data 22.00); 20" ok (drawn 19.83, data 20.00) |
| area-short-line-47 | unlabelled, drawing differs | x 17.14-21.89, y 13.71-19.97 (2.00 x 6.07) | x 16.66-22.00, y 14.08-20.00 | 0.67 (edges 0.29) | -9.1 deg | - |

### p38 - Disruption vs Disruption, layout C - `disruption_vs_disruption_3`

Max footprint error **0.42"**; 5 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 3; unlabelled: 2); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_disruption_3.png`. Newer dataset 1.5.4: max 0.23", 1 flagged (per card outline: 4 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-42 | unlabelled, drawing differs | x 5.03-11.00, y 30.38-35.73 (6.06 x 2.00) | x 5.00-10.74, y 30.31-35.89 | 0.42 (edges 0.19) | -4.9 deg | - |
| area-short-line-38 | unlabelled, drawing differs | x 5.90-11.23, y 35.74-41.74 (2.00 x 6.07) | x 6.00-11.02, y 35.88-41.98 | 0.40 (edges 0.23) | 4.4 deg | - |
| area-short-line-37 | labels agree, drawing differs | x 32.84-38.16, y 18.22-24.21 (2.00 x 6.07) | x 32.98-38.00, y 18.02-24.12 | 0.38 (edges 0.19) | 4.4 deg | 6" ok (drawn 5.99, data 6.00); 23" ok (drawn 22.89, data 23.00) |
| area-short-line-41 | labels agree, drawing differs | x 33.06-39.04, y 24.23-29.57 (6.06 x 2.00) | x 33.26-39.00, y 24.11-29.69 | 0.34 (edges 0.12) | -4.9 deg | 5" ok (drawn 4.91, data 5.00); 28" ok (drawn 27.95, data 28.24) |
| area-long-line-29 | labels agree, drawing differs | x 29.50-36.17, y 33.41-43.61 (2.61 x 10.06) | x 29.70-36.00, y 33.34-43.50 | 0.22 (edges 0.13) | 1.7 deg | 8" ok (drawn 7.90, data 8.00) |

### p39 - Disruption vs Reconnaissance, layout A - `disruption_vs_reconnaissance_1`

Max footprint error **16.77"**; 12 of 14 footprints flagged (contradicting the card's labels: 6; labels agree but the drawing differs: 0; unlabelled: 6); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_reconnaissance_1.png`. Newer dataset 1.5.4: max 0.24", 1 flagged (per card outline: 13 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-15 | unlabelled, drawing differs | x 13.25-26.54, y 30.03-40.73 (8.11 x 11.62) | x 14.52-28.37, y 30.66-40.00 | 16.77 (edges 9.72) | 168.1 deg | - |
| area-trapezoid-16 | contradicts labels | x 17.40-30.69, y 19.38-30.09 (8.11 x 11.62) | x 15.63-29.48, y 20.00-29.34 | 16.67 (edges 9.84) | 168.1 deg | 20" ok (drawn 19.99, data 20.00); **30"** (drawn 30.03) vs data 20.00; **15"** (drawn 14.95) vs data 27.00 |
| area-medium-39 | unlabelled, drawing differs | x 29.99-34.77, y 30.93-37.49 (3.98 x 6.07) | x 31.00-35.00, y 31.00-37.00 | 1.15 (edges 0.69) | 8.0 deg | - |
| area-long-line-8 | unlabelled, drawing differs | x 22.90-32.94, y 10.27-12.88 (10.03 x 2.61) | x 24.00-34.00, y 10.50-13.00 | 1.12 | -0.1 deg | - |
| area-large-2 | unlabelled, drawing differs | x 32.93-39.98, y 12.91-24.54 (7.05 x 11.64) | x 34.00-41.00, y 13.00-24.50 | 1.07 | 0.0 deg | - |
| area-long-line-7 | contradicts labels | x 11.02-21.05, y 47.10-49.71 (10.03 x 2.61) | x 10.00-20.00, y 47.00-49.50 | 1.07 | -0.1 deg | **11"** (drawn 10.99) vs data 10.00 |
| area-short-line-35 | unlabelled, drawing differs | x 32.77-39.05, y 29.20-32.03 (6.05 x 2.00) | x 33.00-39.00, y 29.00-31.00 | 1.06 (edges 0.68) | 8.0 deg | - |
| area-large-1 | contradicts labels | x 4.00-11.04, y 35.44-47.08 (7.05 x 11.64) | x 3.00-10.00, y 35.50-47.00 | 1.04 | 0.0 deg | **4"** (drawn 4.00) vs data 3.00; 13" ok (drawn 12.98, data 13.00); **4"** (drawn 4.00) vs data 3.00 |
| area-medium-40 | contradicts labels | x 9.16-13.85, y 22.55-29.06 (3.98 x 6.07) | x 9.00-13.00, y 23.00-29.00 | 0.97 (edges 0.57) | 7.0 deg | **10"** (drawn 9.90) vs data 9.00; 23" ok (drawn 23.01, data 23.00) |
| area-short-line-36 | contradicts labels | x 4.92-11.17, y 28.10-30.82 (6.05 x 2.00) | x 5.00-11.00, y 29.00-31.00 | 0.92 (edges 0.59) | 7.0 deg | 5" ok (drawn 5.03, data 5.00); **30"** (drawn 30.07) vs data 31.00 |
| area-large-21 | contradicts labels | x 22.86-29.91, y 42.46-54.10 (7.05 x 11.64) | x 23.00-30.00, y 43.00-54.50 | 0.56 | 0.0 deg | **6"** (drawn 5.91) vs data 5.50; 14" ok (drawn 14.06, data 14.00); **6"** (drawn 5.84) vs data 5.50 |
| area-large-22 | unlabelled, drawing differs | x 14.07-21.11, y 5.84-17.48 (7.05 x 11.64) | x 14.00-21.00, y 5.50-17.00 | 0.49 | 0.0 deg | - |

- PDF footprint outline with no data area: short-line (1.99, 6.07)" at (33.89, 49.18)
- PDF footprint outline with no data area: short-line (1.99, 6.07)" at (10.03, 11.04)

### p40 - Disruption vs Reconnaissance, layout B - `disruption_vs_reconnaissance_2`

Max footprint error **18.68"**; 12 of 16 footprints flagged (contradicting the card's labels: 3; labels agree but the drawing differs: 3; unlabelled: 6); objectives FLAGGED; zones dawn_of_war (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_reconnaissance_2.png`. Newer dataset 1.5.4: max 0.77", 4 flagged (per card outline: 8 fixed, 4 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-3 | contradicts labels | x 33.10-38.07, y 30.95-37.13 (6.07 x 2.00) | x 31.00-33.00, y 48.00-54.00 | 18.68 | -32.9 deg | **6"** (drawn 5.93) vs data 11.00; **31"** (drawn 30.99) vs data 48.00; **24"** (drawn 23.91) vs data 6.00 |
| area-short-line-4 | unlabelled, drawing differs | x 6.02-10.99, y 22.75-28.93 (6.07 x 2.00) | x 11.00-13.00, y 6.00-12.00 | 18.54 | -32.9 deg | - |
| area-large-1 | contradicts labels | x 32.95-40.00, y 42.49-54.12 (7.05 x 11.64) | x 33.00-40.00, y 36.50-48.00 | 6.12 | 0.0 deg | 4" ok (drawn 3.95, data 4.00); **6"** (drawn 5.89) vs data 12.00; 4" ok (drawn 3.93, data 4.00) |
| area-large-2 | unlabelled, drawing differs | x 4.01-11.06, y 5.91-17.55 (7.05 x 11.64) | x 4.00-11.00, y 12.00-23.50 | 6.09 | 0.0 deg | - |
| area-medium-8 | unlabelled, drawing differs | x 4.90-12.02, y 28.95-36.04 (3.99 x 6.06) | x 4.92-12.00, y 30.00-37.08 | 1.10 (edges 1.06) | 0.9 deg | - |
| area-medium-7 | contradicts labels | x 32.08-39.19, y 23.84-30.92 (3.99 x 6.06) | x 32.00-39.08, y 22.92-30.00 | 0.98 (edges 0.94) | 0.9 deg | 12" ok (drawn 12.01, data 12.00); **28"** (drawn 28.04) vs data 27.17 |
| area-short-line-36 | unlabelled, drawing differs | x 5.35-10.65, y 40.40-46.41 (6.07 x 2.00) | x 5.31-10.19, y 39.89-46.03 | 0.70 (edges 0.53) | -5.8 deg | - |
| area-medium-30 | unlabelled, drawing differs | x 4.02-11.26, y 46.43-53.21 (4.00 x 6.06) | x 4.00-11.14, y 46.04-53.00 | 0.68 (edges 0.33) | 5.8 deg | - |
| area-medium-29 | labels agree, drawing differs | x 32.77-40.00, y 6.84-13.61 (4.00 x 6.06) | x 32.86-40.00, y 7.00-13.96 | 0.63 (edges 0.28) | 5.8 deg | 4" ok (drawn 3.89, data 4.00); 10" ok (drawn 10.03, data 10.00); 7" ok (drawn 6.90, data 7.00) |
| area-short-line-35 | labels agree, drawing differs | x 33.41-38.65, y 13.61-19.66 (6.07 x 2.00) | x 33.81-38.69, y 13.97-20.11 | 0.62 (edges 0.48) | -4.8 deg | 7" ok (drawn 7.02, data 7.00); 15" ok (drawn 14.89, data 15.03) |
| area-long-line-12 | unlabelled, drawing differs | x 13.76-21.03, y 15.89-25.91 (2.61 x 10.06) | x 13.79-20.71, y 16.00-26.00 | 0.30 (edges 0.21) | 1.7 deg | - |
| area-long-line-11 | labels agree, drawing differs | x 23.03-30.29, y 34.06-44.08 (2.61 x 10.06) | x 23.29-30.21, y 34.00-44.00 | 0.24 (edges 0.15) | 1.7 deg | 16" ok (drawn 15.90, data 16.00); 16" ok (drawn 15.89, data 16.00); 26" ok (drawn 25.94, data 26.00) |

- objective obj_home_1: card icon at (36.53, 50.07): it is 2.07" from its data host ('area-large-1'), beyond the icon radius 1.65" (icon centre inside no data area; data marker 7.82" away)
- objective obj_home_2: card icon at (7.55, 9.77): it is 2.23" from its data host ('area-large-2'), beyond the icon radius 1.65" (icon centre inside no data area; data marker 7.98" away)

### p41 - Disruption vs Reconnaissance, layout C - `disruption_vs_reconnaissance_3`

Max footprint error **4.55"**; 8 of 16 footprints flagged (contradicting the card's labels: 4; labels agree but the drawing differs: 0; unlabelled: 4); objectives ok; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_reconnaissance_3.png`. Newer dataset 1.5.4: max 0.28", 1 flagged (per card outline: 7 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-medium-35 | contradicts labels | x 7.47-14.69, y 36.91-43.77 (6.06 x 4.00) | x 10.00-16.04, y 39.82-43.88 | 4.55 (edges 3.21) | 38.1 deg | 10" ok (drawn 9.85, data 10.00); **20"** (drawn 19.87) vs data 16.12 |
| area-medium-36 | unlabelled, drawing differs | x 29.12-36.34, y 16.27-23.13 (6.06 x 4.00) | x 27.96-34.00, y 16.12-20.18 | 4.49 (edges 3.09) | 38.1 deg | - |
| area-large-30 | unlabelled, drawing differs | x 25.94-38.55, y 2.66-16.20 (7.07 x 11.64) | x 28.96-42.00, y 3.00-16.12 | 4.10 (edges 3.35) | -7.5 deg | - |
| area-large-29 | contradicts labels | x 5.33-17.93, y 43.82-57.36 (7.07 x 11.64) | x 2.00-15.04, y 43.88-57.00 | 3.98 (edges 3.23) | -7.5 deg | **11"** (drawn 10.92) vs data 7.00; **12"** (drawn 11.93) vs data 11.22; **18"** (drawn 17.91) vs data 15.04 |
| area-short-line-26 | unlabelled, drawing differs | x 14.00-20.05, y 14.97-16.97 (6.05 x 2.00) | x 15.00-21.00, y 15.00-17.00 | 1.00 | 0.0 deg | - |
| area-short-line-25 | contradicts labels | x 23.93-29.98, y 43.15-45.15 (6.05 x 2.00) | x 23.00-29.00, y 43.00-45.00 | 1.00 | 0.0 deg | **14"** (drawn 14.05) vs data 15.00; 15" ok (drawn 14.81, data 15.00) |
| area-long-line-17 | contradicts labels | x 21.34-23.94, y 45.16-55.22 (2.60 x 10.06) | x 20.50-23.00, y 45.00-55.00 | 0.96 | -0.1 deg | **20"** (drawn 20.04) vs data 21.00; 5" ok (drawn 4.90, data 5.00) |
| area-long-line-18 | unlabelled, drawing differs | x 20.05-22.65, y 4.90-14.96 (2.60 x 10.06) | x 21.00-23.50, y 5.00-15.00 | 0.96 | -0.1 deg | - |

### p42 - Disruption vs Priority Assets, layout A - `disruption_vs_priority_assets_1`

Max footprint error **2.35"**; 10 of 16 footprints flagged (contradicting the card's labels: 3; labels agree but the drawing differs: 2; unlabelled: 5); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_priority_assets_1.png`. Newer dataset 1.5.4: max 0.25", 4 flagged (per card outline: 6 fixed, 4 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-11 | contradicts labels | x 29.92-40.02, y 27.31-41.08 (8.13 x 11.63) | x 31.00-41.00, y 29.46-43.04 | 2.35 (edges 2.34) | 0.1 deg | **14"** (drawn 13.96) vs data 13.00; **4"** (drawn 4.03) vs data 3.00; **25"** (drawn 24.94) vs data 23.00 |
| area-trapezoid-12 | unlabelled, drawing differs | x 3.98-14.07, y 18.82-32.59 (8.13 x 11.63) | x 3.00-13.00, y 16.96-30.54 | 2.26 (edges 2.25) | 0.1 deg | - |
| area-short-line-18 | unlabelled, drawing differs | x 12.02-14.01, y 31.01-37.08 (1.99 x 6.07) | x 12.00-14.00, y 29.00-35.00 | 2.08 | 0.0 deg | - |
| area-short-line-17 | contradicts labels | x 29.94-31.93, y 22.95-29.02 (1.99 x 6.07) | x 30.00-32.00, y 25.00-31.00 | 2.05 | 0.0 deg | 12" ok (drawn 12.08, data 12.00); **23"** (drawn 23.04) vs data 25.00; 12" ok (drawn 12.10, data 12.00) |
| area-large-6 | unlabelled, drawing differs | x 3.99-11.03, y 3.91-15.55 (7.05 x 11.64) | x 4.00-11.00, y 3.00-14.50 | 1.05 | 0.0 deg | - |
| area-large-5 | contradicts labels | x 32.99-40.04, y 44.51-56.15 (7.05 x 11.64) | x 33.00-40.00, y 45.50-57.00 | 0.99 | 0.0 deg | **4"** (drawn 3.92) vs data 3.00; 4" ok (drawn 4.04, data 4.00); 4" ok (drawn 4.00, data 4.00) |
| area-medium-33 | labels agree, drawing differs | x 21.88-29.12, y 40.29-46.99 (4.00 x 6.06) | x 21.80-29.00, y 40.15-46.73 | 0.33 (edges 0.22) | -1.8 deg | 15" ok (drawn 14.91, data 15.00) |
| area-medium-34 | unlabelled, drawing differs | x 14.80-22.04, y 13.10-19.80 (4.00 x 6.06) | x 15.00-22.20, y 13.27-19.85 | 0.32 (edges 0.23) | -1.8 deg | - |
| area-short-line-29 | labels agree, drawing differs | x 21.00-26.07, y 45.11-51.25 (6.07 x 2.00) | x 21.10-26.00, y 44.93-51.07 | 0.28 (edges 0.21) | -2.1 deg | 10" ok (drawn 9.95, data 10.00); 18" ok (drawn 17.90, data 18.00); 14" ok (drawn 13.74, data 14.00) |
| area-short-line-30 | unlabelled, drawing differs | x 17.85-22.91, y 8.84-14.97 (6.07 x 2.00) | x 18.00-22.90, y 8.93-15.07 | 0.19 (edges 0.15) | -2.1 deg | - |

### p43 - Disruption vs Priority Assets, layout B - `disruption_vs_priority_assets_2`

Max footprint error **16.31"**; 6 of 16 footprints flagged (contradicting the card's labels: 3; labels agree but the drawing differs: 0; unlabelled: 3); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_priority_assets_2.png`. Newer dataset 1.5.4: max 0.50", 1 flagged (per card outline: 5 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-medium-12 | unlabelled, drawing differs | x 19.98-26.98, y 19.12-24.83 (4.00 x 6.05) | x 31.00-37.00, y 9.00-13.00 | 16.31 | -18.5 deg | - |
| area-medium-11 | contradicts labels | x 17.03-23.99, y 35.28-40.91 (4.00 x 6.05) | x 7.00-13.00, y 47.00-51.00 | 16.20 | -17.5 deg | **17"** (drawn 16.93) vs data 7.00; **23"** (drawn 22.88) vs data 13.00; **21"** (drawn 20.96) vs data 9.00 |
| area-long-line-17 | contradicts labels | x 8.94-18.97, y 48.59-51.19 (10.03 x 2.61) | x 13.00-22.50, y 41.00-49.00 | 8.87 (edges 5.45) | 36.7 deg | **9"** (drawn 8.87) vs data 11.00; **9"** (drawn 9.06) vs data 14.50; **9"** (drawn 8.90) vs data 17.00 |
| area-long-line-18 | unlabelled, drawing differs | x 24.85-34.89, y 9.03-11.64 (10.03 x 2.61) | x 21.50-31.00, y 11.00-19.00 | 8.60 (edges 5.17) | 36.7 deg | - |
| area-large-34 | unlabelled, drawing differs | x 14.08-21.12, y 6.52-18.16 (7.05 x 11.64) | x 13.00-20.00, y 7.00-18.50 | 1.22 | 0.0 deg | - |
| area-large-33 | contradicts labels | x 22.97-30.02, y 41.54-53.18 (7.05 x 11.64) | x 24.00-31.00, y 41.50-53.00 | 1.04 | 0.0 deg | 7" ok (drawn 6.83, data 7.00); **14"** (drawn 14.00) vs data 13.00; 7" ok (drawn 6.76, data 7.00) |

### p44 - Disruption vs Priority Assets, layout C - `disruption_vs_priority_assets_3`

Max footprint error **9.89"**; 14 of 16 footprints flagged (contradicting the card's labels: 7; labels agree but the drawing differs: 0; unlabelled: 7); objectives FLAGGED; zones search_and_destroy (IoU 1.00/1.00). Overlay: `<overlays>/disruption_vs_priority_assets_3.png`. Newer dataset 1.5.4: max 0.28", 1 flagged (per card outline: 13 fixed, 1 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-24 | unlabelled, drawing differs | x 28.07-38.04, y 5.74-18.88 (7.06 x 11.64) | x 28.50-40.00, y 7.00-14.00 | 9.89 | -74.1 deg | - |
| area-large-23 | contradicts labels | x 6.02-15.99, y 41.20-54.34 (7.06 x 11.64) | x 4.00-15.50, y 46.00-53.00 | 9.80 | -74.1 deg | **6"** (drawn 6.02) vs data 4.00; **17"** (drawn 16.81) vs data 7.00; **16"** (drawn 15.95) vs data 15.50 |
| area-long-line-15 | contradicts labels | x 18.33-20.93, y 46.07-56.13 (2.60 x 10.06) | x 21.50-24.00, y 46.00-56.00 | 3.13 | -0.1 deg | 4" ok (drawn 3.86, data 4.00); **23"** (drawn 23.10) vs data 20.00 |
| area-long-line-16 | unlabelled, drawing differs | x 22.99-25.58, y 3.86-13.93 (2.60 x 10.06) | x 20.00-22.50, y 4.00-14.00 | 3.04 | -0.1 deg | - |
| area-short-line-11 | contradicts labels | x 20.99-27.04, y 44.05-46.05 (6.05 x 2.00) | x 24.00-30.00, y 44.00-46.00 | 3.02 | 0.0 deg | 14" ok (drawn 13.96, data 14.00); **17"** (drawn 17.00) vs data 14.00 |
| area-short-line-12 | unlabelled, drawing differs | x 16.87-22.93, y 13.95-15.95 (6.05 x 2.00) | x 14.00-20.00, y 14.00-16.00 | 2.93 | 0.0 deg | - |
| area-trapezoid-40 | unlabelled, drawing differs | x 4.97-18.17, y 17.80-28.59 (8.11 x 11.62) | x 4.00-17.09, y 17.88-28.51 | 1.11 | -0.5 deg | - |
| area-large-6 | unlabelled, drawing differs | x 5.03-12.08, y 4.00-15.64 (7.05 x 11.64) | x 4.00-11.00, y 4.00-15.50 | 1.09 | 0.0 deg | - |
| area-trapezoid-39 | contradicts labels | x 25.88-39.09, y 31.48-42.27 (8.11 x 11.62) | x 26.91-40.00, y 31.49-42.12 | 1.06 | -0.5 deg | 24" ok (drawn 23.94, data 24.00); **5"** (drawn 4.96) vs data 4.00; 19" ok (drawn 18.92, data 19.00) |
| area-short-line-29 | contradicts labels | x 32.98-39.04, y 20.98-22.98 (6.05 x 2.00) | x 32.00-38.00, y 21.00-23.00 | 1.03 | 0.0 deg | **5"** (drawn 4.99) vs data 6.00; 21" ok (drawn 20.90, data 21.00) |
| area-medium-34 | unlabelled, drawing differs | x 9.01-13.00, y 30.99-37.06 (3.98 x 6.07) | x 10.00-14.00, y 31.00-37.00 | 1.01 | 0.0 deg | - |
| area-large-5 | contradicts labels | x 32.00-39.05, y 44.39-56.03 (7.05 x 11.64) | x 33.00-40.00, y 44.50-56.00 | 1.00 | 0.0 deg | **5"** (drawn 4.96) vs data 4.00; 4" ok (drawn 4.04, data 4.00); **5"** (drawn 5.02) vs data 4.00 |
| area-medium-33 | contradicts labels | x 30.99-34.97, y 22.96-29.03 (3.98 x 6.07) | x 30.00-34.00, y 23.00-29.00 | 0.99 | 0.0 deg | **9"** (drawn 9.06) vs data 10.00 |
| area-short-line-30 | unlabelled, drawing differs | x 5.06-11.11, y 37.11-39.11 (6.05 x 2.00) | x 6.00-12.00, y 37.00-39.00 | 0.95 | 0.0 deg | - |

- objectives: card shows 1 expansion, data has 2

### p45 - Reconnaissance vs Reconnaissance, layout A - `reconnaissance_vs_reconnaissance_1`

Max footprint error **2.74"**; 7 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 2; unlabelled: 3); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/reconnaissance_vs_reconnaissance_1.png`. Newer dataset 1.5.4: max 0.59", 2 flagged (per card outline: 5 fixed, 2 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-1 | unlabelled, drawing differs | x 20.93-29.03, y 22.41-34.04 (8.10 x 11.63) | x 19.00-27.00, y 24.25-35.75 | 2.74 | 0.2 deg | - |
| area-trapezoid-2 | contradicts labels | x 15.06-23.16, y 25.37-37.00 (8.10 x 11.63) | x 17.00-25.00, y 24.25-35.75 | 2.32 (edges 2.31) | 0.2 deg | **23"** (drawn 23.00) vs data 24.25; **15"** (drawn 14.98) vs data 17.00; **15"** (drawn 14.98) vs data 17.00 |
| area-short-line-46 | unlabelled, drawing differs | x 5.03-11.00, y 30.38-35.73 (6.06 x 2.00) | x 5.00-11.22, y 30.92-35.58 | 0.71 (edges 0.28) | 9.6 deg | - |
| area-short-line-37 | labels agree, drawing differs | x 32.84-38.16, y 18.22-24.21 (2.00 x 6.07) | x 32.34-38.00, y 18.76-24.42 | 0.70 (edges 0.52) | -6.5 deg | 6" ok (drawn 5.99, data 6.00); 23" ok (drawn 22.89, data 23.00) |
| area-short-line-45 | contradicts labels | x 33.06-39.04, y 24.23-29.57 (6.06 x 2.00) | x 32.78-39.00, y 24.42-29.08 | 0.66 (edges 0.26) | 9.6 deg | 5" ok (drawn 4.91, data 5.00); **28"** (drawn 27.95) vs data 27.33 |
| area-short-line-38 | unlabelled, drawing differs | x 5.90-11.23, y 35.74-41.74 (2.00 x 6.07) | x 6.00-11.66, y 35.58-41.24 | 0.65 (edges 0.44) | -6.5 deg | - |
| area-long-line-25 | labels agree, drawing differs | x 29.50-36.17, y 33.41-43.61 (2.61 x 10.06) | x 29.70-36.00, y 33.34-43.50 | 0.22 (edges 0.13) | 1.7 deg | 8" ok (drawn 7.90, data 8.00) |

### p46 - Reconnaissance vs Reconnaissance, layout B - `reconnaissance_vs_reconnaissance_2`

Max footprint error **3.11"**; 6 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 4); objectives ok; zones crucible_of_battle (IoU 1.00/1.00). Overlay: `<overlays>/reconnaissance_vs_reconnaissance_2.png`. Newer dataset 1.5.4: max 1.27", 6 flagged (per card outline: 0 fixed, 6 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-4 | contradicts labels | x 15.06-27.88, y 29.04-40.13 (11.63 x 8.11) | x 14.60-27.75, y 27.05-37.61 | 3.11 (edges 2.51) | 5.2 deg | **24"** (drawn 23.85) vs data 26.98; **20"** (drawn 19.87) vs data 22.39; **15"** (drawn 16.01) vs data 16.25 |
| area-trapezoid-3 | unlabelled, drawing differs | x 16.01-28.93, y 19.94-30.97 (11.62 x 8.11) | x 16.25-29.40, y 22.39-32.95 | 2.91 (edges 2.45) | 4.2 deg | - |
| area-large-10 | unlabelled, drawing differs | x 4.93-18.47, y 3.33-15.80 (7.08 x 11.62) | x 5.00-18.46, y 4.08-16.00 | 0.97 (edges 0.52) | -4.1 deg | - |
| area-large-9 | labels agree, drawing differs | x 25.48-39.02, y 44.17-56.63 (7.08 x 11.62) | x 25.54-39.00, y 44.00-55.92 | 0.94 (edges 0.49) | -4.1 deg | 16" ok (drawn 15.86, data 16.00); 5" ok (drawn 4.98, data 5.00); 10" ok (drawn 10.02, data 10.00) |
| area-short-line-44 | unlabelled, drawing differs | x 14.06-16.05, y 16.73-22.80 (1.99 x 6.07) | x 14.00-16.00, y 16.50-22.50 | 0.31 | 0.0 deg | - |
| area-medium-22 | unlabelled, drawing differs | x 20.18-26.61, y 9.45-14.06 (4.00 x 6.05) | x 20.30-26.56, y 9.59-13.99 | 0.18 (edges 0.07) | -2.1 deg | - |

### p47 - Reconnaissance vs Reconnaissance, layout C - `reconnaissance_vs_reconnaissance_3`

Max footprint error **3.60"**; 5 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 1; unlabelled: 3); objectives ok; zones tipping_point (IoU 0.99/0.99). Overlay: `<overlays>/reconnaissance_vs_reconnaissance_3.png`. Newer dataset 1.5.4: max 0.32", 5 flagged (per card outline: 2 fixed, 3 still flagged, 2 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-8 | contradicts labels | x 16.19-29.38, y 21.96-29.95 (11.59 x 8.14) | x 16.25-27.75, y 25.00-33.00 | 3.60 (edges 2.14) | 14.1 deg | **18"** (drawn 18.21) vs data 16.25; **22"** (drawn 22.06) vs data 25.00; 25" ok (drawn 24.79, data 25.00) |
| area-trapezoid-7 | unlabelled, drawing differs | x 14.90-28.18, y 30.13-38.08 (11.59 x 8.14) | x 16.25-27.75, y 27.00-35.00 | 3.51 (edges 1.91) | 15.2 deg | - |
| area-short-line-33 | labels agree, drawing differs | x 22.18-26.92, y 40.19-46.46 (2.00 x 6.08) | x 22.00-27.20, y 40.00-46.00 | 0.66 (edges 0.36) | -7.1 deg | 22" ok (drawn 21.88, data 22.00); 20" ok (drawn 19.85, data 20.00) |
| area-short-line-34 | unlabelled, drawing differs | x 17.26-22.00, y 13.63-19.90 (2.00 x 6.08) | x 16.80-22.00, y 14.00-20.00 | 0.62 (edges 0.35) | -7.1 deg | - |
| area-large-2 | unlabelled, drawing differs | x 6.14-17.72, y 4.85-11.93 (11.59 x 7.08) | x 6.00-17.50, y 5.00-12.00 | 0.27 | -0.1 deg | - |

### p48 - Reconnaissance vs Priority Assets, layout A - `priority_assets_vs_reconnaissance_1`

Max footprint error **0.72"**; 3 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 1; unlabelled: 2); objectives ok; zones crucible_of_battle (IoU 1.00/1.00). Overlay: `<overlays>/priority_assets_vs_reconnaissance_1.png`. Newer dataset 1.5.4: max 0.66", 3 flagged (per card outline: 1 fixed, 2 still flagged, 1 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-medium-29 | labels agree, drawing differs | x 17.60-24.83, y 43.85-50.65 (4.00 x 6.06) | x 17.44-24.60, y 43.33-50.25 | 0.72 (edges 0.50) | 3.8 deg | 20" ok (drawn 19.89, data 20.00) |
| area-medium-30 | unlabelled, drawing differs | x 19.23-26.47, y 9.36-16.16 (4.00 x 6.06) | x 19.40-26.56, y 9.75-16.67 | 0.70 (edges 0.47) | 3.8 deg | - |
| area-long-line-34 | unlabelled, drawing differs | x 2.10-12.13, y 21.29-23.89 (10.03 x 2.61) | x 2.00-12.00, y 21.50-24.00 | 0.25 | -0.1 deg | - |

### p49 - Reconnaissance vs Priority Assets, layout B - `priority_assets_vs_reconnaissance_2`

Max footprint error **2.12"**; 8 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 2; unlabelled: 4); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/priority_assets_vs_reconnaissance_2.png`. Newer dataset 1.5.4: max 0.18", 0 flagged (per card outline: 8 fixed, 0 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-medium-39 | labels agree, drawing differs | x 31.03-35.01, y 29.05-35.12 (3.98 x 6.07) | x 31.00-35.00, y 27.00-33.00 | 2.12 | 0.0 deg | 9" ok (drawn 9.08, data 9.00) |
| area-short-line-35 | contradicts labels | x 33.05-39.10, y 27.05-29.05 (6.05 x 2.00) | x 33.00-39.00, y 25.00-27.00 | 2.05 | 0.0 deg | 5" ok (drawn 5.05, data 5.00); **27"** (drawn 27.03) vs data 25.00 |
| area-medium-40 | unlabelled, drawing differs | x 8.95-12.93, y 25.10-31.17 (3.98 x 6.07) | x 9.00-13.00, y 27.00-33.00 | 1.90 | 0.0 deg | - |
| area-short-line-36 | unlabelled, drawing differs | x 4.97-11.02, y 31.17-33.17 (6.05 x 2.00) | x 5.00-11.00, y 33.00-35.00 | 1.83 | 0.0 deg | - |
| area-short-line-27 | labels agree, drawing differs | x 20.37-26.42, y 44.07-46.07 (6.05 x 2.00) | x 21.50-27.50, y 44.00-46.00 | 1.13 | 0.0 deg | 14" ok (drawn 13.96, data 14.00) |
| area-short-line-28 | unlabelled, drawing differs | x 17.55-23.60, y 13.99-15.99 (6.05 x 2.00) | x 16.50-22.50, y 14.00-16.00 | 1.10 | 0.0 deg | - |
| area-large-2 | unlabelled, drawing differs | x 5.96-17.56, y 6.90-13.97 (11.60 x 7.07) | x 5.00-16.50, y 7.00-14.00 | 1.06 | -0.1 deg | - |
| area-large-1 | contradicts labels | x 26.46-38.06, y 46.06-53.13 (11.60 x 7.07) | x 27.50-39.00, y 46.00-53.00 | 1.05 | -0.1 deg | **6"** (drawn 5.78) vs data 5.00; 7" ok (drawn 6.83, data 7.00); 7" ok (drawn 6.97, data 7.00) |

### p50 - Reconnaissance vs Priority Assets, layout C - `priority_assets_vs_reconnaissance_3`

Max footprint error **2.10"**; 8 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 2; unlabelled: 4); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/priority_assets_vs_reconnaissance_3.png`. Newer dataset 1.5.4: max 0.44", 6 flagged (per card outline: 2 fixed, 6 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-short-line-41 | contradicts labels | x 19.90-25.37, y 46.63-52.52 (6.07 x 2.00) | x 20.00-26.20, y 46.26-51.00 | 2.10 (edges 1.17) | 19.1 deg | 12" ok (drawn 11.87, data 12.00); **9"** (drawn 8.84) vs data 10.74; 20" ok (drawn 20.01, data 20.00) |
| area-short-line-42 | unlabelled, drawing differs | x 18.49-23.96, y 7.63-13.53 (6.07 x 2.00) | x 17.80-24.00, y 9.00-13.74 | 1.90 (edges 0.97) | 19.1 deg | - |
| area-medium-45 | contradicts labels | x 20.25-27.43, y 41.16-48.14 (4.00 x 6.06) | x 20.89-27.35, y 41.00-48.20 | 1.50 (edges 0.48) | 19.5 deg | **16"** (drawn 15.87) vs data 17.00 |
| area-medium-46 | unlabelled, drawing differs | x 16.43-23.61, y 12.02-18.99 (4.00 x 6.06) | x 16.65-23.11, y 11.80-19.00 | 1.38 (edges 0.34) | 19.5 deg | - |
| area-short-line-37 | labels agree, drawing differs | x 32.81-38.50, y 33.59-39.30 (6.07 x 2.00) | x 32.89-38.45, y 33.13-38.87 | 0.53 (edges 0.48) | -1.7 deg | 7" ok (drawn 6.82, data 7.00) |
| area-short-line-38 | unlabelled, drawing differs | x 5.42-11.11, y 20.76-26.46 (6.07 x 2.00) | x 5.55-11.11, y 21.13-26.87 | 0.47 (edges 0.43) | -1.7 deg | - |
| area-long-line-23 | labels agree, drawing differs | x 30.98-39.91, y 26.00-34.96 (2.61 x 10.05) | x 31.00-40.00, y 26.00-34.66 | 0.32 (edges 0.21) | -2.0 deg | 4" ok (drawn 4.00, data 4.00); 26" ok (drawn 25.85, data 26.00); 13" ok (drawn 12.96, data 13.00) |
| area-long-line-24 | unlabelled, drawing differs | x 4.01-12.94, y 25.10-34.06 (2.61 x 10.05) | x 4.00-13.00, y 25.34-34.00 | 0.28 (edges 0.16) | -2.0 deg | - |

### p51 - Priority Assets vs Priority Assets, layout A - `priority_assets_vs_priority_assets_1`

Max footprint error **3.41"**; 6 of 16 footprints flagged (contradicting the card's labels: 2; labels agree but the drawing differs: 1; unlabelled: 3); objectives ok; zones sweeping_engagement (IoU 1.00/1.00). Overlay: `<overlays>/priority_assets_vs_priority_assets_1.png`. Newer dataset 1.5.4: max 0.53", 5 flagged (per card outline: 2 fixed, 4 still flagged, 1 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-trapezoid-25 | contradicts labels | x 29.77-38.06, y 26.91-41.10 (8.13 x 11.63) | x 27.92-38.00, y 26.47-40.00 | 3.41 (edges 1.81) | -15.0 deg | 6" ok (drawn 5.99, data 6.00); 28" ok (drawn 27.96, data 28.00); **19"** (drawn 18.88) vs data 20.00 |
| area-trapezoid-26 | unlabelled, drawing differs | x 5.84-14.45, y 19.21-33.39 (8.13 x 11.63) | x 6.00-16.08, y 20.00-33.53 | 2.94 (edges 1.52) | -12.8 deg | - |
| area-short-line-31 | contradicts labels | x 22.03-27.95, y 39.43-44.86 (2.00 x 6.06) | x 22.00-28.30, y 40.30-44.48 | 1.22 (edges 0.38) | -17.1 deg | 22" ok (drawn 21.91, data 22.00); **16"** (drawn 15.95) vs data 15.70 |
| area-short-line-32 | unlabelled, drawing differs | x 16.02-21.93, y 15.07-20.50 (2.00 x 6.06) | x 15.70-22.00, y 15.52-19.70 | 1.15 (edges 0.30) | -17.1 deg | - |
| area-short-line-42 | unlabelled, drawing differs | x 16.55-22.08, y 9.23-15.07 (6.07 x 2.00) | x 16.69-22.53, y 10.07-15.51 | 1.00 (edges 0.73) | 7.1 deg | - |
| area-short-line-41 | labels agree, drawing differs | x 21.91-27.44, y 44.85-50.70 (6.07 x 2.00) | x 21.47-27.31, y 44.49-49.93 | 0.92 (edges 0.65) | 7.1 deg | 18" ok (drawn 18.09, data 18.00); 14" ok (drawn 13.84, data 14.00) |

### p52 - Priority Assets vs Priority Assets, layout B - `priority_assets_vs_priority_assets_2`

Max footprint error **1.18"**; 7 of 16 footprints flagged (contradicting the card's labels: 1; labels agree but the drawing differs: 2; unlabelled: 4); objectives ok; zones crucible_of_battle (IoU 1.00/1.00). Overlay: `<overlays>/priority_assets_vs_priority_assets_2.png`. Newer dataset 1.5.4: max 0.50", 5 flagged (per card outline: 2 fixed, 5 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-40 | unlabelled, drawing differs | x 26.41-39.97, y 8.15-20.51 (7.08 x 11.62) | x 27.56-41.00, y 8.25-20.57 | 1.18 (edges 1.16) | 0.7 deg | - |
| area-large-39 | contradicts labels | x 3.91-17.47, y 39.52-51.89 (7.08 x 11.62) | x 3.00-16.44, y 39.43-51.75 | 1.07 (edges 1.04) | 0.7 deg | 14" ok (drawn 13.99, data 14.00); **4"** (drawn 4.04) vs data 3.00; **8"** (drawn 7.91) vs data 7.00 |
| area-short-line-30 | unlabelled, drawing differs | x 2.11-8.10, y 20.21-25.52 (2.00 x 6.06) | x 2.00-8.10, y 20.68-25.66 | 0.54 (edges 0.34) | -4.5 deg | - |
| area-short-line-29 | labels agree, drawing differs | x 35.95-41.94, y 34.44-39.75 (2.00 x 6.06) | x 35.90-42.00, y 34.34-39.32 | 0.51 (edges 0.30) | -4.5 deg | 2" ok (drawn 2.06, data 2.00); 24" ok (drawn 23.94, data 24.00); 7" ok (drawn 6.84, data 7.00) |
| area-medium-34 | unlabelled, drawing differs | x 8.81-12.79, y 26.82-32.88 (3.98 x 6.07) | x 9.00-13.00, y 27.00-33.00 | 0.28 | 0.0 deg | - |
| area-long-line-21 | labels agree, drawing differs | x 13.36-22.87, y 46.95-55.20 (2.61 x 10.05) | x 13.50-23.00, y 47.00-55.00 | 0.21 (edges 0.19) | -1.1 deg | 11" ok (drawn 10.93, data 11.00); 5" ok (drawn 4.84, data 5.00); 15" ok (drawn 14.91, data 15.00); 21" ok (drawn 21.13, data 21.00) |
| area-long-line-22 | unlabelled, drawing differs | x 21.05-30.55, y 4.83-13.08 (2.61 x 10.05) | x 21.00-30.50, y 5.00-13.00 | 0.14 (edges 0.10) | -1.1 deg | - |

### p53 - Priority Assets vs Priority Assets, layout C - `priority_assets_vs_priority_assets_3`

Max footprint error **1.08"**; 4 of 16 footprints flagged (contradicting the card's labels: 0; labels agree but the drawing differs: 2; unlabelled: 2); objectives ok; zones tipping_point (IoU 1.00/1.00). Overlay: `<overlays>/priority_assets_vs_priority_assets_3.png`. Newer dataset 1.5.4: max 1.08", 3 flagged (per card outline: 1 fixed, 3 still flagged, 0 newly flagged).

| Piece | Kind | PDF outline (card) | Data | Corner err (in) | Rotation err | Card labels on this piece |
|---|---|---|---|---|---|---|
| area-large-14 | unlabelled, drawing differs | x 32.95-39.99, y 14.94-26.58 (7.05 x 11.64) | x 33.00-40.00, y 14.00-25.50 | 1.08 | 0.0 deg | - |
| area-short-line-42 | unlabelled, drawing differs | x 15.97-20.92, y 14.74-21.03 (6.17 x 2.00) | x 16.00-20.86, y 15.00-21.16 | 0.27 | -0.1 deg | - |
| area-short-line-41 | labels agree, drawing differs | x 23.13-28.15, y 38.87-45.13 (6.17 x 2.00) | x 23.14-28.00, y 38.84-45.00 | 0.19 | -1.1 deg | 16" ok (drawn 15.92, data 16.06); 16" ok (drawn 16.05, data 16.00) |
| area-long-line-33 | labels agree, drawing differs | x 14.96-24.79, y 36.59-44.26 (2.61 x 10.05) | x 15.00-24.82, y 36.73-44.13 | 0.15 (edges 0.09) | -1.4 deg | 15" ok (drawn 15.09, data 15.00); 18" ok (drawn 17.75, data 18.00) |

## Where the discrepancies come from (lineage)

The chain from the dataset to the app:

1. `@alpaca-software/40kdc-data` **1.0.19** (published 2026-07-02): 45 layouts, 44 with `source: custom` and one
   (`take-and-hold-vs-purge-the-foe-2`) with `source: gw-11e`, all `game_version.dataslate: pre-launch-provisional`.
   Each piece is a template (`area-large`, `area-medium`, `area-trapezoid`, `area-long-line`, `area-short-line`, plus
   feature templates) placed by `position` and `rotation_degrees` on a 60" x 44" landscape board.
2. `scripts/40kdc/generate-terrain-layouts.mjs` -> `40k/terrain_layouts/<id>.json`: the package's `resolveLayout()`
   turns template + position + rotation into polygons; `transpose` rotates them 90 degrees clockwise into the game's 44" x 60"
   portrait frame, `[x, y] = [44 - y_dc, x_dc]`.
3. `server/tools/gen-calc-terrain.mjs` -> `server/public/calc/terrain-11e.mjs`: copies the polygons rounded to 2
   decimals and, for the 24 layouts in `server/tools/data/gdm-11e-six-objective-layouts.json`, splits the centre
   objective into one per centre piece.

**Our transforms are exact.** For every one of the 718 audited footprints (321 flagged) the raw 1.0.19
piece was resolved with the package's own `resolveLayout` and rotated with `[44 - y, x]`: the result equals
`40k/terrain_layouts` to 7.1e-15" and `terrain-11e.mjs` to 0.0070" (rounding). The frame check above rules out a
mirror or a wrong rotation, the zones match on all 45, and the centre-objective split matches the cards (1 centre icon
on 21 cards, 2 on 24; the counts agree on all 45). So every footprint discrepancy is in the
dataset's raw coordinates (wrong position, rotation or template of the piece as authored), and the objective issues on
pages 10 and 40 follow from those footprint errors. The card-internal inconsistencies above (and the missing diamond
on page 44) are in the PDF.

A pattern in the raw data points at how the 1.0.19 layouts were authored: 15 of the 45 layouts carry exactly the
same centre pair of trapezoids (x 17-25, y 24.25-35.75 and x 19-27, y 24.25-35.75). On 9 of them the card really has that pair (max error <= 0.25");
on the other 6 - p10 (24.10"), p12 (3.92"), p13 (4.29"), p27 (10.55"), p29 (3.68"), p45 (2.74") - the card's centre pieces are somewhere else and the data still has the shared pair,
consistent with layouts built from a shared starting point whose centre pair was not updated for those cards.

Raw 1.0.19 coordinates of the worst flagged piece of each layout (all 321 flagged pieces were checked the same way;
positions are the dataset's landscape frame, before the 90-degree rotation):

| Layout | Piece | Raw 1.0.19 (`layout`, template, position x,y, rotation) | Resolved + rotated to game frame (= app) | PDF outline | Err (in) |
|---|---|---|---|---|---|
| `take_and_hold_mirror_1` | area-medium-7 | `take-and-hold-mirror-1` (custom), area-medium, (11, 13), 90 deg | x 28.00-34.00, y 9.00-13.00 | x 26.89-32.94, y 8.88-12.87 | 1.12 |
| `take_and_hold_mirror_2` | area-trapezoid-14 | `take-and-hold-mirror-2` (custom), area-trapezoid, (31.15, 24.2), 90 deg | x 17.00-25.00, y 24.25-35.75 | x 13.99-23.07, y 12.91-27.03 | 24.10 |
| `take_and_hold_mirror_3` | area-large-21 | `take-and-hold-mirror-3` (custom), area-large, (49.25, 34.5), 0 deg | x 6.00-13.00, y 43.50-55.00 | x 6.03-14.71, y 41.62-54.17 | 2.51 |
| `take_and_hold_vs_purge_the_foe_1` | area-trapezoid-2 | `take-and-hold-vs-purge-the-foe-1` (custom), area-trapezoid, (31.15, 24.2), 90 deg | x 17.00-25.00, y 24.25-35.75 | x 14.95-23.02, y 26.42-39.07 | 3.92 |
| `take_and_hold_vs_purge_the_foe_2` | area-trapezoid-2 | `take-and-hold-vs-purge-the-foe-2` (gw-11e), area-trapezoid, (28.85, 24.2), 270 deg | x 17.00-25.00, y 24.25-35.75 | x 14.97-25.79, y 27.44-39.20 | 4.29 |
| `take_and_hold_vs_purge_the_foe_3` | area-trapezoid-16 | `take-and-hold-vs-purge-the-foe-3` (custom), area-trapezoid, (27.8, 23.15), 180 deg | x 16.25-27.75, y 25.00-33.00 | x 14.97-26.74, y 22.19-32.04 | 3.11 |
| `take_and_hold_vs_disruption_1` | area-short-line-40 | `take-and-hold-vs-disruption-1` (custom), area-short-line, (9.51, 24.22), 137 deg | x 17.00-22.56, y 6.63-12.39 | x 16.40-21.75, y 5.81-11.78 | 1.10 |
| `take_and_hold_vs_disruption_2` | area-large-38 | `take-and-hold-vs-disruption-2` (custom), area-large, (12.16, 10.72), 235.15 deg | x 26.56-40.00, y 6.00-18.32 | x 26.49-40.03, y 7.06-19.53 | 1.19 |
| `take_and_hold_vs_disruption_3` | area-short-line-11 | `take-and-hold-vs-disruption-3` (custom), area-short-line, (37, 12), 0 deg | x 31.00-33.00, y 34.00-40.00 | x 30.92-32.91, y 35.06-41.13 | 1.13 |
| `take_and_hold_vs_reconnaissance_1` | area-short-line-42 | `take-and-hold-vs-reconnaissance-1` (custom), area-short-line, (31, 10), 180 deg | x 33.00-35.00, y 28.00-34.00 | x 31.99-33.98, y 28.03-34.10 | 1.02 |
| `take_and_hold_vs_reconnaissance_2` | area-short-line-32 | `take-and-hold-vs-reconnaissance-2` (custom), area-short-line, (33.06, 34.16), 220 deg | x 7.15-12.53, y 30.12-36.00 | x 6.29-12.20, y 30.71-36.14 | 1.09 |
| `take_and_hold_vs_reconnaissance_3` | area-large-40 | `take-and-hold-vs-reconnaissance-3` (custom), area-large, (11.75, 9.5), 180 deg | x 31.00-38.00, y 6.00-17.50 | x 28.17-40.62, y 6.47-20.05 | 5.35 |
| `take_and_hold_vs_priority_assets_1` | area-short-line-21 | `take-and-hold-vs-priority-assets-1` (custom), area-short-line, (40.7, 13.1), 55 deg | x 27.87-33.93, y 38.16-43.24 | x 27.80-33.83, y 38.58-43.83 | 0.62 |
| `take_and_hold_vs_priority_assets_2` | area-trapezoid-1 | `take-and-hold-vs-priority-assets-2` (custom), area-trapezoid, (35.97, 18.27), 23.13 deg | x 18.28-32.00, y 32.99-40.35 | x 17.80-31.91, y 32.31-40.06 | 1.79 |
| `take_and_hold_vs_priority_assets_3` | area-trapezoid-15 | `take-and-hold-vs-priority-assets-3` (custom), area-trapezoid, (23.62, 21.68), 327.22 deg | x 15.00-29.00, y 18.78-26.68 | x 15.12-28.91, y 20.61-28.27 | 2.52 |
| `purge_the_foe_vs_purge_the_foe_1` | area-long-line-41 | `purge-the-foe-vs-purge-the-foe-1` (custom), area-long-line, (37, 13.75), 25.06 deg | x 27.00-33.50, y 31.94-42.06 | x 28.07-34.66, y 32.06-42.28 | 1.19 |
| `purge_the_foe_vs_purge_the_foe_2` | area-short-line-58 | `purge-the-foe-vs-purge-the-foe-2` (custom), area-short-line, (22.63, 24.25), 300 deg | x 16.65-22.85, y 20.26-25.00 | x 14.84-21.08, y 20.24-25.00 | 1.82 |
| `purge_the_foe_vs_purge_the_foe_3` | area-short-line-54 | `purge-the-foe-vs-purge-the-foe-3` (custom), area-short-line, (22.4, 33.63), 330 deg | x 8.00-12.74, y 19.30-25.50 | x 6.00-12.06, y 19.29-24.48 | 2.54 |
| `disruption_vs_purge_the_foe_1` | area-trapezoid-1 | `disruption-vs-purge-the-foe-1` (custom), area-trapezoid, (28.85, 19.8), 270 deg | x 19.00-27.00, y 24.25-35.75 | x 16.90-30.56, y 18.92-29.15 | 10.55 |
| `disruption_vs_purge_the_foe_2` | area-trapezoid-1 | `disruption-vs-purge-the-foe-2` (custom), area-trapezoid, (32.2, 20.85), 0 deg | x 16.25-27.75, y 27.00-35.00 | x 14.97-29.10, y 30.69-39.46 | 5.81 |
| `disruption_vs_purge_the_foe_3` | area-trapezoid-4 | `disruption-vs-purge-the-foe-3` (custom), area-trapezoid, (31.15, 24.2), 90 deg | x 17.00-25.00, y 24.25-35.75 | x 14.99-23.09, y 26.53-38.83 | 3.68 |
| `purge_the_foe_vs_reconnaissance_1` | area-large-21 | `purge-the-foe-vs-reconnaissance-1` (custom), area-large, (35.25, 37.5), 0 deg | x 3.00-10.00, y 29.50-41.00 | x 4.00-11.04, y 29.44-41.07 | 1.04 |
| `purge_the_foe_vs_reconnaissance_2` | area-short-line-42 | `purge-the-foe-vs-reconnaissance-2` (custom), area-short-line, (6.03, 31.9), 120 deg | x 9.00-15.20, y 3.66-8.40 | x 8.90-14.78, y 3.92-9.41 | 1.30 |
| `purge_the_foe_vs_reconnaissance_3` | area-large-28 | `purge-the-foe-vs-reconnaissance-3` (custom), area-large, (15.16, 9.72), 235.15 deg | x 27.56-41.00, y 9.00-21.32 | x 26.44-40.00, y 9.06-21.43 | 1.14 |
| `purge_the_foe_vs_priority_assets_1` | area-medium-10 | `purge-the-foe-vs-priority-assets-1` (custom), area-medium, (38.19, 35.6), 217 deg | x 5.00-11.80, y 34.59-41.79 | x 4.91-12.12, y 33.27-40.20 | 2.32 |
| `purge_the_foe_vs_priority_assets_2` | area-large-43 | `purge-the-foe-vs-priority-assets-2` (custom), area-large, (42.5, 35.25), 90 deg | x 3.00-14.50, y 39.00-46.00 | x 4.00-15.60, y 39.06-46.12 | 1.11 |
| `purge_the_foe_vs_priority_assets_3` | area-large-2 | `purge-the-foe-vs-priority-assets-3` (custom), area-large, (12.5, 20.75), 270 deg | x 17.50-29.00, y 9.00-16.00 | x 17.02-28.62, y 8.76-15.83 | 0.54 |
| `disruption_vs_disruption_1` | area-trapezoid-8 | `disruption-vs-disruption-1` (custom), area-trapezoid, (32.25, 22.8), 47.97 deg | x 14.50-28.14, y 27.66-37.54 | x 14.46-27.57, y 26.86-37.74 | 1.47 |
| `disruption_vs_disruption_2` | area-short-line-46 | `disruption-vs-disruption-2` (custom), area-short-line, (42.96, 19.33), 39 deg | x 22.00-27.34, y 40.00-45.92 | x 22.07-26.82, y 40.21-46.47 | 0.79 |
| `disruption_vs_disruption_3` | area-short-line-42 | `disruption-vs-disruption-3` (custom), area-short-line, (33.1, 36.13), 313.41 deg | x 5.00-10.74, y 30.31-35.89 | x 5.03-11.00, y 30.38-35.73 | 0.42 |
| `disruption_vs_reconnaissance_1` | area-trapezoid-15 | `disruption-vs-reconnaissance-1` (custom), area-trapezoid, (34.81, 22.57), 136.71 deg | x 14.52-28.37, y 30.66-40.00 | x 13.25-26.54, y 30.03-40.73 | 16.77 |
| `disruption_vs_reconnaissance_2` | area-short-line-3 | `disruption-vs-reconnaissance-2` (custom), area-short-line, (51, 12), 0 deg | x 31.00-33.00, y 48.00-54.00 | x 33.10-38.07, y 30.95-37.13 | 18.68 |
| `disruption_vs_reconnaissance_3` | area-medium-35 | `disruption-vs-reconnaissance-3` (custom), area-medium, (41.85, 30.98), 89.36 deg | x 10.00-16.04, y 39.82-43.88 | x 7.47-14.69, y 36.91-43.77 | 4.55 |
| `disruption_vs_priority_assets_1` | area-trapezoid-11 | `disruption-vs-priority-assets-1` (custom), area-trapezoid, (36.1, 7.69), 139.08 deg | x 31.00-41.00, y 29.46-43.04 | x 29.92-40.02, y 27.31-41.08 | 2.35 |
| `disruption_vs_priority_assets_2` | area-medium-12 | `disruption-vs-priority-assets-2` (custom), area-medium, (11, 10), 270 deg | x 31.00-37.00, y 9.00-13.00 | x 19.98-26.98, y 19.12-24.83 | 16.31 |
| `disruption_vs_priority_assets_3` | area-large-24 | `disruption-vs-priority-assets-3` (custom), area-large, (10.5, 9.75), 270 deg | x 28.50-40.00, y 7.00-14.00 | x 28.07-38.04, y 5.74-18.88 | 9.89 |
| `reconnaissance_vs_reconnaissance_1` | area-trapezoid-1 | `reconnaissance-vs-reconnaissance-1` (custom), area-trapezoid, (28.85, 19.8), 270 deg | x 19.00-27.00, y 24.25-35.75 | x 20.93-29.03, y 22.41-34.04 | 2.74 |
| `reconnaissance_vs_reconnaissance_2` | area-trapezoid-4 | `reconnaissance-vs-reconnaissance-2` (custom), area-trapezoid, (32.24, 23.15), 54.98 deg | x 14.60-27.75, y 27.05-37.61 | x 15.06-27.88, y 29.04-40.13 | 3.11 |
| `reconnaissance_vs_reconnaissance_3` | area-trapezoid-8 | `reconnaissance-vs-reconnaissance-3` (custom), area-trapezoid, (27.8, 23.15), 180 deg | x 16.25-27.75, y 25.00-33.00 | x 16.19-29.38, y 21.96-29.95 | 3.60 |
| `priority_assets_vs_reconnaissance_1` | area-medium-29 | `priority-assets-vs-reconnaissance-1` (custom), area-medium, (46.79, 22.98), 50.18 deg | x 17.44-24.60, y 43.33-50.25 | x 17.60-24.83, y 43.85-50.65 | 0.72 |
| `priority_assets_vs_reconnaissance_2` | area-medium-39 | `priority-assets-vs-reconnaissance-2` (custom), area-medium, (30, 11), 0 deg | x 31.00-35.00, y 27.00-33.00 | x 31.03-35.01, y 29.05-35.12 | 2.12 |
| `priority_assets_vs_reconnaissance_3` | area-short-line-41 | `priority-assets-vs-reconnaissance-3` (custom), area-short-line, (48.63, 20.9), 300 deg | x 20.00-26.20, y 46.26-51.00 | x 19.90-25.37, y 46.63-52.52 | 2.10 |
| `priority_assets_vs_priority_assets_1` | area-trapezoid-25 | `priority-assets-vs-priority-assets-1` (custom), area-trapezoid, (33.06, 10.76), 139.86 deg | x 27.92-38.00, y 26.47-40.00 | x 29.77-38.06, y 26.91-41.10 | 3.41 |
| `priority_assets_vs_priority_assets_2` | area-large-40 | `priority-assets-vs-priority-assets-2` (custom), area-large, (14.41, 9.72), 235.15 deg | x 27.56-41.00, y 8.25-20.57 | x 26.41-39.97, y 8.15-20.51 | 1.18 |
| `priority_assets_vs_priority_assets_3` | area-large-14 | `priority-assets-vs-priority-assets-3` (custom), area-large, (19.75, 7.5), 180 deg | x 33.00-40.00, y 14.00-25.50 | x 32.95-39.99, y 14.94-26.58 | 1.08 |

Example: `take-and-hold-mirror-1` / `area-large-1` is template `area-large` (11.5" x 7") centred at (41.25, 37.5),
rotation 0, so it spans x_dc 35.5-47.0 and y_dc 34.0-41.0 on the landscape board; rotated, that is game x 3.0-10.0,
y 35.5-47.0. The card prints 4" twice, from the left board edge to that ruin (drawn 4.01" and 3.95") and draws it at
x 3.94-10.99: the raw centre would have to be y_dc 37.5 - 1.0 = 36.5. Even the one layout 1.0.19 marks as GW-sourced
(`take-and-hold-vs-purge-the-foe-2`, page 13) is off by up to 4.29".

**Repository statements this contradicts** (not edited - no repo file was changed by this audit):
- `server/public/calc/rulesnote.mjs` `LAYOUTS_SOURCE` says the layout files come from "the 40kdc data (17 Sep 2026,
  after v1.2)" and that 12 of 45 layouts were compared by eye with the v1.3 PDF with "no difference found". The layout
  files equal the 1.0.19 data of 2 Jul 2026 (before v1.2), and this audit finds footprint differences on all 45 (gross
  ones on 8).
- `scripts/40kdc/package.json` pins 1.4.5 (17 Sep 2026) and `40k/data/40kdc/terrainLayouts.json` is that version's
  extract (45 `bm-*` layouts), but `40k/terrain_layouts/*.json` were never regenerated from it - and
  `generate-terrain-layouts.mjs` cannot do so as written: for the `battlemaster-11e` layouts `resolveLayout` emits the
  composite templates' features as extra pieces (44 resolved for 16 authored on `bm-assets-vs-assets-01`), which
  `convertLayout` rejects ("resolver emitted ... pieces for ... authored"). (Checked by calling the resolver, not by
  running the generator, which writes into the repo.)

## Does a newer @alpaca-software/40kdc-data change the flagged layouts?

`npm view @alpaca-software/40kdc-data` (2026-12-05): dist-tag `latest` = **1.5.4** (2026-12-01); the 1.5 line is 1.5.0
(11-08), 1.5.1 (11-13), 1.5.2 and 1.5.3 (11-24), 1.5.4 (12-01); a 2.0.0 exists (2026-09-15, between 1.4.3 and 1.4.4,
not tagged latest). 1.0.19 (for the lineage check), 1.4.5, 1.5.4 and 2.0.0 were fetched with `npm pack`, each into its
own scratch directory (no package file in the repo was touched).

- From 1.4.x on, the layouts are different data: 45 `battlemaster-11e` layouts ("Imported from Battlemaster REST API
  layout superwutz/..."), still marked `pre-launch-provisional`, each with exactly 16 areas built from composite
  templates (footprint with rubble overhang + walls), ids `bm-<pairing>-0N`, objectives on the pieces.
- 1.4.5 -> 1.5.4: positions and rotations identical for all 720 areas; only the long-line template ids were re-hashed
  (90 references). 2.0.0 has the 1.4.5 template ids and differs from 1.4.5/1.5.4 only in the two centre trapezoids
  of `bm-disrupt-vs-disrupt-01`, each moved 0.25" in x and y.

**How they were audited.** A scratch converter (not committed) resolved each layout with the package's `resolveLayout`,
reduced every composite footprint to its nominal shape (the straight runs of the template footprint - Large 11.5 x 7,
Medium 6 x 4, long line 10 x 2.5, short line 6 x 2, trapezoid 11.5/8/2 with the rubble-only diagonal - placed by the
rigid transform template -> resolved vertices, max residual 7.7e-5"), applied the same `[44 - y, x]` rotation, took
objectives from `objective_role`/`objective.position` (a linked centre pair = one centre objective, otherwise two),
mapped each layout to the app id by (`mission_matchup_id`, `variant`) - the deployments agree on all 45 - and ran this
same script with `--data`.

| Dataset | Layouts flagged | Footprints flagged | Contradict labels | Labels agree, drawing differs | Unlabelled | Card outlines without data | Objective issues |
|---|---|---|---|---|---|---|---|
| app (1.0.19) | 45 | 321 | 80 | 79 | 162 | 2 | 3 |
| 1.4.5 | 41 | 190 | 9 | 83 | 98 | 0 | 1 |
| 1.5.4 (latest) | 41 | 190 | 9 | 83 | 98 | 0 | 1 |
| 2.0.0 | 41 | 189 | 9 | 82 | 98 | 0 | 1 |

Per card outline (720), app data vs 1.5.4: **150 fixed**, 173 still flagged, 17 newly flagged, 380 fine in
both (vs 2.0.0: 151 / 172 / 17 / 380). Layouts with nothing flagged in 1.5.4: `take_and_hold_vs_purge_the_foe_2`, `take_and_hold_vs_disruption_3`, `purge_the_foe_vs_reconnaissance_3`, `priority_assets_vs_reconnaissance_2`.
The only 1.5.4 objective issue is page 44's missing diamond (a card issue).

What 1.5.4 still gets wrong, by kind:
- **Printed labels contradicted (9)**: p9 area-large-11: 4" label vs 3.00, 4" label vs 3.00; p19 area-large-03: 7" label vs 8.00; p23 area-short-line-16: 13" label vs 14.00; p26 area-long-line-07: 13" label vs 13.29; p26 area-short-line-08: 21" label vs 21.93; p31 area-medium-05: 15" label vs 15.40, 18" label vs 18.27; p31 area-short-line-06: 5" label vs 6.00; p33 area-short-line-08: 15" label vs 14.61; p52 area-large-15: 8" label vs 7.71.
- **Rotation**: 118 of its 190 flagged footprints are turned more than 1 degree from the drawing (up to 11.5),
  usually with the labelled anchor point right (e.g. page 10 short lines/mediums about 9-10 degrees, page 23 pieces
  8-11.5 degrees, page 15 4-9.4 degrees).
- **Shifts of about 1"**, e.g. page 9: both Large ruins and both Mediums of `take_and_hold_mirror_1` sit exactly
  where the app data has them (1.0-1.12" off the card; the card prints 4" for the Large ruin, both datasets give 3").
- Error sizes of its flagged footprints: 34 rotation-only, 103 at 0.25-0.6", 43 at 0.6-1.2", 10 above 1.2".

Per layout:

| Page | Layout | App data (1.0.19): max / flagged | 1.4.5 = 1.5.4: max / flagged | 2.0.0: max / flagged | Outlines vs 1.5.4: fixed / still / new |
|---|---|---|---|---|---|
| 9 | `take_and_hold_mirror_1` | 1.12 / 4 | 1.12 / 4 | 1.12 / 4 | 0 / 4 / 0 |
| 10 | `take_and_hold_mirror_2` | 24.10 / 11 | 1.22 / 5 | 1.22 / 5 | 6 / 5 / 0 |
| 11 | `take_and_hold_mirror_3` | 2.51 / 6 | 0.87 / 2 | 0.87 / 2 | 4 / 2 / 0 |
| 12 | `take_and_hold_vs_purge_the_foe_1` | 3.92 / 9 | 0.34 / 9 | 0.34 / 9 | 0 / 9 / 0 |
| 13 | `take_and_hold_vs_purge_the_foe_2` | 4.29 / 4 | 0.21 / 0 | 0.21 / 0 | 4 / 0 / 0 |
| 14 | `take_and_hold_vs_purge_the_foe_3` | 3.11 / 6 | 0.62 / 7 | 0.62 / 7 | 0 / 6 / 1 |
| 15 | `take_and_hold_vs_disruption_1` | 1.10 / 8 | 1.00 / 10 | 1.00 / 10 | 0 / 8 / 2 |
| 16 | `take_and_hold_vs_disruption_2` | 1.19 / 12 | 0.54 / 6 | 0.54 / 6 | 6 / 6 / 0 |
| 17 | `take_and_hold_vs_disruption_3` | 1.13 / 2 | 0.20 / 0 | 0.20 / 0 | 2 / 0 / 0 |
| 18 | `take_and_hold_vs_reconnaissance_1` | 1.02 / 4 | 0.32 / 2 | 0.32 / 2 | 2 / 2 / 0 |
| 19 | `take_and_hold_vs_reconnaissance_2` | 1.09 / 8 | 1.07 / 10 | 1.07 / 10 | 0 / 8 / 2 |
| 20 | `take_and_hold_vs_reconnaissance_3` | 5.35 / 6 | 0.40 / 3 | 0.40 / 3 | 3 / 3 / 0 |
| 21 | `take_and_hold_vs_priority_assets_1` | 0.62 / 6 | 0.38 / 3 | 0.38 / 3 | 3 / 3 / 0 |
| 22 | `take_and_hold_vs_priority_assets_2` | 1.79 / 6 | 1.00 / 5 | 1.00 / 5 | 1 / 5 / 0 |
| 23 | `take_and_hold_vs_priority_assets_3` | 2.52 / 12 | 1.85 / 10 | 1.85 / 10 | 4 / 8 / 2 |
| 24 | `purge_the_foe_vs_purge_the_foe_1` | 1.19 / 8 | 1.02 / 6 | 1.02 / 6 | 2 / 6 / 0 |
| 25 | `purge_the_foe_vs_purge_the_foe_2` | 1.82 / 10 | 0.30 / 2 | 0.30 / 2 | 8 / 2 / 0 |
| 26 | `purge_the_foe_vs_purge_the_foe_3` | 2.54 / 9 | 1.13 / 12 | 1.13 / 12 | 2 / 7 / 5 |
| 27 | `disruption_vs_purge_the_foe_1` | 10.55 / 11 | 1.06 / 7 | 1.06 / 7 | 4 / 7 / 0 |
| 28 | `disruption_vs_purge_the_foe_2` | 5.81 / 5 | 0.27 / 1 | 0.27 / 1 | 4 / 1 / 0 |
| 29 | `disruption_vs_purge_the_foe_3` | 3.68 / 12 | 1.12 / 11 | 1.12 / 11 | 2 / 10 / 1 |
| 30 | `purge_the_foe_vs_reconnaissance_1` | 1.04 / 7 | 0.31 / 4 | 0.31 / 4 | 3 / 4 / 0 |
| 31 | `purge_the_foe_vs_reconnaissance_2` | 1.30 / 11 | 0.64 / 8 | 0.64 / 8 | 3 / 8 / 0 |
| 32 | `purge_the_foe_vs_reconnaissance_3` | 1.14 / 2 | 0.21 / 0 | 0.21 / 0 | 2 / 0 / 0 |
| 33 | `purge_the_foe_vs_priority_assets_1` | 2.32 / 9 | 0.52 / 5 | 0.52 / 5 | 4 / 5 / 0 |
| 34 | `purge_the_foe_vs_priority_assets_2` | 1.11 / 3 | 0.32 / 1 | 0.32 / 1 | 2 / 1 / 0 |
| 35 | `purge_the_foe_vs_priority_assets_3` | 0.54 / 1 | 0.54 / 1 | 0.54 / 1 | 0 / 1 / 0 |
| 36 | `disruption_vs_disruption_1` | 1.47 / 6 | 0.96 / 6 | 0.96 / 5 | 0 / 6 / 0 |
| 37 | `disruption_vs_disruption_2` | 0.79 / 2 | 0.29 / 2 | 0.29 / 2 | 0 / 2 / 0 |
| 38 | `disruption_vs_disruption_3` | 0.42 / 5 | 0.23 / 1 | 0.23 / 1 | 4 / 1 / 0 |
| 39 | `disruption_vs_reconnaissance_1` | 16.77 / 12 | 0.24 / 1 | 0.24 / 1 | 13 / 1 / 0 |
| 40 | `disruption_vs_reconnaissance_2` | 18.68 / 12 | 0.77 / 4 | 0.77 / 4 | 8 / 4 / 0 |
| 41 | `disruption_vs_reconnaissance_3` | 4.55 / 8 | 0.28 / 1 | 0.28 / 1 | 7 / 1 / 0 |
| 42 | `disruption_vs_priority_assets_1` | 2.35 / 10 | 0.25 / 4 | 0.25 / 4 | 6 / 4 / 0 |
| 43 | `disruption_vs_priority_assets_2` | 16.31 / 6 | 0.50 / 1 | 0.50 / 1 | 5 / 1 / 0 |
| 44 | `disruption_vs_priority_assets_3` | 9.89 / 14 | 0.28 / 1 | 0.28 / 1 | 13 / 1 / 0 |
| 45 | `reconnaissance_vs_reconnaissance_1` | 2.74 / 7 | 0.59 / 2 | 0.59 / 2 | 5 / 2 / 0 |
| 46 | `reconnaissance_vs_reconnaissance_2` | 3.11 / 6 | 1.27 / 6 | 1.27 / 6 | 0 / 6 / 0 |
| 47 | `reconnaissance_vs_reconnaissance_3` | 3.60 / 5 | 0.32 / 5 | 0.32 / 5 | 2 / 3 / 2 |
| 48 | `priority_assets_vs_reconnaissance_1` | 0.72 / 3 | 0.66 / 3 | 0.66 / 3 | 1 / 2 / 1 |
| 49 | `priority_assets_vs_reconnaissance_2` | 2.12 / 8 | 0.18 / 0 | 0.18 / 0 | 8 / 0 / 0 |
| 50 | `priority_assets_vs_reconnaissance_3` | 2.10 / 8 | 0.44 / 6 | 0.44 / 6 | 2 / 6 / 0 |
| 51 | `priority_assets_vs_priority_assets_1` | 3.41 / 6 | 0.53 / 5 | 0.53 / 5 | 2 / 4 / 1 |
| 52 | `priority_assets_vs_priority_assets_2` | 1.18 / 7 | 0.50 / 5 | 0.50 / 5 | 2 / 5 / 0 |
| 53 | `priority_assets_vs_priority_assets_3` | 1.08 / 4 | 1.08 / 3 | 1.08 / 3 | 1 / 3 / 0 |

So upgrading the dataset would remove every gross error (150 card outlines fixed) but would not make the
layouts match the cards: 173 stay flagged and 17 become newly flagged. Neither dataset reproduces the cards within
0.25" / 1 degree; either would need a per-piece correction against the cards.
