# Terrain Setup, step 2: spotting terrain in the wrong place

Plan, 4 Dec 2026. Builds on step 1 in `server/public/terrain/`:

- `layout.mjs`: card-orientation geometry and edge "anchors";
- `armap.mjs`: the board pinned from 3 tapped corners, never mirrored;
- `arguide.mjs`: the live AR guide.

Nothing here is built yet. Counts come from `server/public/calc/terrain-11e.mjs`; *(sim)* marks results of the
simulation in §3.

## 1. Intent and success criteria

**The job.** Pick both dispositions and the layout, then place terrain to the guide. While placing, and once at the
end, the app says which pieces are not where the card puts them and how to fix each, so nobody tape-measures every
piece.

| | |
|---|---|
| Who | A player at a club or store table, often alone with both hands full. A TO setting up 20–100 tables, who needs speed and a record. |
| Where | Mixed lighting, printed or textured mats, any terrain brand. Footprints may be MDF, acrylic or felt templates, printed on the mat, or absent (walls only). |
| Devices | Android with Chrome and ARCore has WebXR AR. **iPhone Safari has no `immersive-ar`** (caniuse: up to iOS 27.2), and nor does visionOS (Apple engineer, June 2026). iPhones need a photo path with the same verdicts. |
| Mistakes, worst first | A wrong piece; a piece turned or flipped; walls on the wrong side; the whole table mirrored or the wrong layout; a forgotten piece; a piece inches out. For errors under 1", step 1's measurement toggle plus a tape is the fix. |

**Each piece gets a status**, shown the same way on the 2D card map, in AR and on a photo. It is always an icon plus
words, never colour alone:

- **In place** (green).
- **Check** (amber, not an alarm): "About 0.8" out. Check with the tape: this corner should be 6" from the left edge
  (now 6.8")."
- **Move** (red, with an arrow): "Move 1.6" toward the left edge, then turn it 8° clockwise (the far end moves
  0.9")."
- **Turned / flipped / wrong piece** (red): "Walls the wrong way round" · "This is a Medium; the card has a Short line
  here".
- **Missing** (red), **Extra** (amber) or **Not seen** (grey: "check from the other side").

Whole-table explanations come before per-piece alarms, so one cause gives one message:

- "This looks mirrored left to right."
- "This looks like Layout B, not A."
- "Everything is about 1" off in the same direction. Tap the corners again."

On the map, directions are relative to the card ("toward the left edge" of the portrait 44" × 60" card, drawn upright
as the layout's page in the Event Companion: the short 44" edges at the top and bottom). In AR they are relative to the
viewer ("toward you"). An arrow is always shown. Rotation is "clockwise, seen from above".

**Tolerance.** The *corner error* is the largest distance from any footprint corner to where it should be. So a turn
counts by how far it moves the corners: 8° on a Large ruin moves them 0.9".

| | Photo check | AR check |
|---|---|---|
| In place | ≤ 0.5" | ≤ 1.0" |
| Check (amber) | 0.5–1.0" | 1.0–1.5" |
| Move (red alarm) | > 1.0" | > 1.5" |
| Turned (90° or 180°), flipped, wrong template, walls on the wrong side, missing | red | red |

Why about 1" matters under the 11th edition rules (`docs/rules/40k_11th_edition_core_rules.txt`):

- **Objectives (14.01–14.02).** The terrain area *is* the objective. All 249 objectives sit in a footprint (270 host
  footprints, about 6 of each layout's 16), so a footprint that is 1" out moves an objective 1". These are checked
  first.
- **Lanes (13.10 Obscuring, 13.11 Solid).** Gaps between neighbouring footprints: median 4.9", and 10% are under 2.7".
  A 1" shift changes a firing or movement lane by 20–40%.
- **Cover and Hidden (13.08–13.09).** Both depend on being "within a terrain area", so on where the footprint edge
  is.
- **Deployment zones.** About 140 of the 718 footprints straddle a zone line, and 73 more are within 1" of one.
- **Battlefield edges.** The nearest footprint is 2.0" from an edge, and 16 are within 3". The sidebar by 13.02 says
  to leave room for big models there.
- **The floor.** The cards are drawn to about ½": two-thirds of their corner-to-edge distances are whole inches and
  10% are half inches. A tape gets about ¼". There is nothing finer worth chasing.
- **AR is wider.** On the user's tablet (ar-test, 24 Nov), ARCore averaged 0.51" error, worst 1.0" at 24". At that
  noise, an AR alarm at 1.0" would falsely flag about half of all tables *(sim)*.

**Budgets:**

- At most 1 false red per 20 table checks.
- At most 1 amber per table on average.
- Catch at least 95% of errors ≥ 1.5" (photo) or ≥ 2" (AR).
- Catch every missing piece and every whole-table mistake.
- Catch at least 90% of walls the wrong way round (automatic modes).
- When unsure, say "Not seen". Never guess.

## 2. Key insight: verification with a strong prior, not detection

**We know what should be where.** Every footprint is one of 5 templates:

- Large, 11.5 × 7;
- Trapezoid, sides 8 / 12.97 / 2 / 11.5;
- Medium, 6 × 4;
- Long line, 10 × 2.5;
- Short line, 6 × 2.

The card gives each footprint's pose, and the corner registration locates the table. So nothing has to be recognised.
For each expected piece, search a small window for the best-supported pose:

- ±3" and ±15° around the expected pose;
- the discrete alternatives: turned 90° or 180°, flipped, another template;
- an "empty mat" hypothesis, to ask "is anything there?".

Each search belongs to one piece, so there is no identity problem. It needs no training data, is deterministic and
unit-testable, and works with any terrain brand, because the footprints are standard.

**Work in board inches, not in the image.** Footprints are about 3 mm thick. A photo flattened onto the table plane
with the Combat Calc's homography (`photo.mjs` `warpToBoard`) therefore shows them at true shape and scale, with no
parallax. AR frames flatten the same way using their pose. One 2D matcher can then serve photos, a fixed camera and
AR. Only the walls (2–5" tall) need the camera position: the top of a 5" wall at the far side of a standing photo lands
5–8" beyond its base (pinhole model).

**Use the layouts' structure:**

- **180° turns.** All 45 layouts are exactly 180°-symmetric: footprints, walls, objectives and zones, worst mismatch
  0.01". So starting the corner taps at the other end changes nothing.
- **Mirrors.** No layout is mirror-symmetric. A mirrored table puts 12 or more of the 16 footprints over 1" out.
- **Variants.** The three layouts of one pairing share at most 4 of 16 footprints.
- **So** "mirrored" and "wrong layout" are cheap whole-table tests.
- **A shared shift.** If most pieces are out by the same small shift, the registration is at fault: re-fit, then
  re-grade. The app absorbs only up to the expected registration error and reports anything bigger, since the terrain
  may really have been measured from the wrong edge.

**The hard parts:**

- More than half the footprints touch a neighbour, so blob segmentation cannot split them; matching outlines can.
- Two pieces of the same template can be only 4" apart, so a piece moved more than 2" needs a joint assignment ("the
  Large ruin for X seems to be at Y").

## 3. Options

| Option | How | Accuracy | Effort | Devices | Fails on |
|---|---|---|---|---|---|
| **(a) Tap check** | The piece nearest the AR reticle is highlighted. Tap any 2–3 of its footprint corners. The solver tries every corner pairing, flips included, fits the piece rigidly, and shows a verdict and arrow at once. On iPhone, tap the corners on a flattened photo using the loupe. No computer vision. | AR, alarm at 1.5": 97% of 2" errors caught, 68% of 1.5". Photo, alarm at 1.0": 100% of 1.5", 66% of 1" *(sim)*. | S, 1–1.5 wk | AR: Android with ARCore. Photo: all | Slow over 16 pieces (estimate 1–2 min per table). Taps on a ruin floor (rejected when above the table plane). Wall facing: footprint taps cannot show it; needs an extra tap or step 1's ghost walls. |
| **(b) Live automatic AR** | Request `camera-access` (WebXR Raw Camera Access). `getCameraImage` gives an opaque texture aligned with the view, so the frame's pose and projection place the expected outlines in it. Warp each frame on the GPU into a board-space mosaic, match at 1–2 Hz, and fuse over frames before alarming. Optional `depth-sensing` adds "something tall here" for walls and masks out hands. | Limited by the registration, as (a): about 1.5–2", and the discrete errors. About 1" after a re-fit over many pieces. | L, 2–3 wk after (c) | Android Chrome or Samsung Internet with ARCore. Depth only on ARCore Depth devices. | Heat; consent prompt; blur; drift; low-contrast templates. The bundled Three.js (r187) has `renderer.xr.getCameraTexture`, but `three-calc.mjs` exports no `ShaderMaterial` or `WebGLRenderTarget`, so the warp needs raw WebGL. |
| **(c) Photo check, plus watch mode** | Take 1–2 photos from a long edge (phone at head height, a step back, all four corners in frame). Tap or confirm the corners (the `photoview` flow), flatten, match. For walls, the camera comes from the homography: the focal length is solved from the known rectangle. **Watch mode:** the phone sits on a stand streaming `getUserMedia`, with the corners tapped once and an empty-table frame kept. Whenever the scene goes still it diffs, re-checks, and chimes or speaks. | 12 MP from a long edge gives about 20–40 px per inch even at the far edge, so edges locate to about 0.1–0.2". Reliable at ≥ 1". | M, about 3 wk, plus 1 wk for watch mode | All phones and tablets, iPhone included | Walls hiding the far side (use a second photo from the other edge). Busy mats. Lens distortion (avoid ultra-wide). Watch mode needs a stand at head height for the whole table; otherwise it covers half. |
| **(d) Printed markers, for TOs** | An ArUco tag on each footprint template at a fixed spot, and on each table corner. One photo per table, no tapping: each tag gives identity and pose. | Best: sub-pixel, about 0.1". Chiral tags show turns and flips. | M, about 1.5 wk (js-aruco2, MIT) | All | Needs prepared terrain and a jig. Tags hidden by walls (put 2 per footprint). |
| **(e) Cloud vision model** | Opt-in. Send the photo and the expected layout to Claude via the server (the `calc-advise.js` pattern) and get coarse JSON: present? which side are the walls? wrong template? which layout? | Coarse. Anthropic: "coordinate and localization outputs are approximate". Images are capped at 2,576 px / 4,784 tokens of 28 × 28 px, about one token per inch of table. | S, about 0.5 wk | All, online | Never to the inch. Takes seconds. Needs a network (poor in stores). About 2–3¢ per photo at current Claude API prices. The photo leaves the phone. |

**Simulation of (a).** For each row, 4,000 trials over all 718 footprints:

1. Register the board from 3 noisy corner taps, fitted as `armath.registerBoard` does.
2. Take 3 noisy taps on the footprint's corners.
3. Fit the footprint rigidly.
4. Measure the corner error.

The tap noise per axis is assumed; 2a measures it on devices.

| Mode, noise per tap | Alarm at | Correct pieces flagged | 16-piece tables with a false alarm | 1" caught | 1.5" caught | 2" caught |
|---|---|---|---|---|---|---|
| AR, 0.25" | 1.0" | 4.0% | 48% | 69% | 97% | 100% |
| AR, 0.25" | 1.5" | 0.3% | 4% | 14% | 68% | 97% |
| AR, registration re-fitted (0.1") | 1.0" | 0.1% | 2% | 72% | 100% | 100% |
| Photo, 0.15" | 1.0" | 0.1% | 1% | 66% | 100% | 100% |

## 4. Recommendation and roadmap

1. **Verify, don't detect.** Each check is a local pose search in board inches, and whole-table explanations come
   first.
2. **2a first: a deterministic check engine plus the tap check**, in AR on Android and on a flattened photo on
   iPhone. It gives exact verdicts and arrows with no computer vision, and it measures the real tap noise. It also
   builds the UI, tests and labelling tool that later phases reuse.
3. **2b next: the automatic photo check and the hands-free watch mode.** This answers "tell me as I place it" on every
   phone, iPhones included. Photos are sharper than AR frames and do not drift, and all of it can be tested offline.
4. **2c, 2d and 2e.** 2c is the same matcher fed live from AR frames (Android only). 2d only if TOs are a target. 2e,
   the cloud model, is an opt-in second opinion for coarse errors, never for inches.

| Phase | What | Reuses | Effort | Done when |
|---|---|---|---|---|
| **2a Engine and tap check** | Pure `check.mjs`: corner-pairing rigid fit with flips; statuses and wording, using step 1's anchors ("should be 6" from the left edge"); whole-table tests (re-fit, mirror, variant). A "Check" tool in `arguide.mjs`, photo taps, statuses on the map. | `cardLayout`, `fitShape`, `tableFromTaps`, `photo.mjs`, the `photoview` loupe (exported, behaviour unchanged) | 6–8 days | Seeded Monte Carlo and unit tests within budget. e2e on the stand-in WebXR device: scripted taps on a misplaced piece give a red outline, arrow and words. One real-device run. |
| **2b Photo auto-check and watch mode** | `boardimg.mjs`: flatten plus a px-per-inch quality map (`localScale`). `matcher.mjs` in a worker: oriented edges, Felzenszwalb–Huttenlocher distance transform, footprint-versus-mat contrast, reference diff, coarse-to-fine search, alternatives, missing and extra pieces. The camera for walls. "Which layout is this?" over all 45. Overlays and watch mode. | 2a, `photo.mjs`, `view3d.buildTerrain` (synthetic photos) | 3–4 weeks | Synthetic corpus plus 20 or more real tables within the §1 budgets. |
| **2c AR auto-scan** | `camera-access` (and `depth-sensing`), GPU warp into the board mosaic, 2b matcher, fusion, live marks. | 2b, `renderer.xr.getCameraTexture` | 2–3 weeks | 20 fps or more for 10 minutes on the test tablet, no thermal throttling. Budgets met on devices. |
| **2d TO kit** | Tag sheets, one-photo checks, a sweep list with export. | 2a/2b UI, js-aruco2 | 1.5 weeks | 20 tables in under 10 minutes. |
| **2e Cloud second opinion** | `/api/terrain-check`, sent on request only: coarse JSON. Rate-limited, with a mock mode. | `calc-advise.js` | 2–4 days | Agrees with the local check on the corpus. Never overrides an inch verdict. |

**Build choices:**

- **No OpenCV.js.** The current npm build is one 13.3 MB file (3.8 MB gzipped), and the matcher needs only Sobel
  edges, non-maximum suppression and a distance transform (the homography is in `photo.mjs`). That is a few hundred
  lines of worker JavaScript, testable with node:test. WebAssembly SIMD (iOS Safari 16.4+) is there if a hot loop
  needs it.
- **No machine-learning model** unless textured mats defeat the classical matcher.
- **What 2a takes from step 1** (`layout.mjs` and `armap.mjs`, already written):
  - `cardLayout(id)`: each footprint's `poly`, `kind`, `twin`, `objective` and `anchors`, and its walls (`features`,
    with `poly` and `heightIn`);
  - `tableFromTaps(...)`: `toCard`, `toWorld`, and `flip` for the 180° placement;
  - `whereOnTable`, `describeAnchor` and `fmtLen` (inches, eighths or cm) for the wording;
  - `fitShape`, the template fit inside `layout.mjs` (every corner pairing, both mirror states). Export it unchanged
    and extend it to 2–3 tapped corners.
  - Still to add: re-pinning the table from a correction (the re-fit over many pieces).

**The loop.**

- **While placing:** on Android, tap two corners and read the verdict (with 2c, pieces just turn green or red as you
  look). On any phone in watch mode, glance at the propped-up phone or listen to it.
- **Final check:** a photo from each long edge, then an all-green summary with a time stamp (a TO record).

**Feedback UI:**

- **In AR:** the expected outline in white, as in step 1, and the observed outline in its status colour. A distance
  arrow, a rotation arc, a chip per piece, and a summary bar ("11 in place · 2 check · 1 move · 2 not checked").
- **On the map and photo:** the same marks, with dashed observed outlines, sorted by severity and then by rules
  impact (objective hosts first).
- **Tapping a piece** shows its fix and anchor distances, for finishing with a tape.

**Privacy:**

- Everything runs on the device by default, and AR frames are never stored.
- Photos are kept only if saved (IndexedDB, as `photoview.mjs` does) and can be deleted in one tap.
- The `camera-access` spec asks browsers for consent and a privacy indicator, so the app requests it only when
  automatic checking is on.
- The cloud check is opt-in each time. EXIF is stripped by re-encoding, and the server never logs or keeps the image
  (as `calc-advise.js` does).
- Test bundles are exported only at the user's request.

**Validation:**

| Layer | What | Measures |
|---|---|---|
| Unit (node:test) | Pose fit (exact, noisy, flipped, each template), thresholds and wording, re-fit, mirror and variant tests, the seeded Monte Carlo | Catch and false-alarm rates within budget |
| Synthetic 2D boards | Procedurally drawn flattened boards: plain, noise, grass and tile mats; MDF, felt, acrylic and printed footprints; shadows; hands | Per error class |
| Synthetic 3D photos | Playwright with `three-calc.mjs`, `view3d.buildTerrain` (walls with broken tops) and mat textures; standing camera positions; varied light; ground truth saved | The same, end to end, plus timing |
| e2e | The stand-in WebXR device from `e2e-calc.mjs` §1.129 (scripted hits and taps; later a fake `getCameraImage` serving a render), plus the photo flow | Right status, arrow and words; screenshots |
| Real devices | A `terrain-check-test.html` like `ar-test.html`: a tape-measured table, a printed list of deliberate errors, checks from fixed spots, JSON export | §1 budgets on 20 or more tables, 3 mats, 2 terrain types, Android and iPhone |

The error classes tested are:

- shifts of 0, 0.5, 1, 1.5, 2 and 3";
- turns of 5, 10 and 20°;
- 90° and 180° turns with walls;
- a trapezoid or L-shaped ruin flipped;
- the wrong template;
- missing and extra pieces;
- a mirrored table;
- the wrong variant;
- corners tapped 0.5" out.

**Risks:**

- **Layout data.** Only 12 of the 45 layouts have been compared with the Event Companion PDF (`rulesnote.mjs`), and a
  data error looks exactly like misplaced terrain. Finish the comparison before red alarms ship, or label unchecked
  layouts.
- **Busy mats.** Abstain rather than guess, use watch mode's reference diff, and fall back to the tap check.
- **Real walls differ from the card's.** Check walls for side and corner only.
- **Mats that are not 44 × 60.** Tap the mat's corners: fitting absorbs the difference.
- **Slow phones.** Use a worker, coarse-to-fine search and a time budget, with the tap check as fallback.

## 5. Decisions for you

1. Who comes first: players, or TOs with 20–100 tables? This decides whether 2d moves up.
2. In AR, is "in place" = within 1" acceptable, with ½" only from the photo check?
3. What is on your tables: MDF, acrylic or felt footprints, printed footprints, or walls only? This decides the
   matcher's first target.
4. Is a photo check plus watch mode enough for iPhones? Live AR there would need a native ARKit app.
5. Is a phone stand acceptable for watch mode?
6. For walls, check side and corner only (recommended, any brand), or exact positions (GW terrain only)?
7. Should the opt-in cloud check exist at all? The photo leaves the phone, it needs the server key, and it costs
   about 2–3¢ per photo.
8. Can you run the real-device protocol on your Android tablet and an iPhone?
9. Should Move alarms stay off for the 33 layouts not yet compared with the PDF?

## Sources

- WebXR Raw Camera Access Module (`getCameraImage`, consent, indicator): https://immersive-web.github.io/raw-camera-access
- Chromium Intent to Ship, WebXR Raw Camera Access (targeted M107, Android only): https://groups.google.com/a/chromium.org/g/blink-dev/c/LoCH4tthbsI
- caniuse, WebXR raw camera access (Chrome Android and Samsung Internet 21+ yes; iOS Safari no, up to 27.2): https://caniuse.com/wf-webxr-camera
- caniuse, WebXR AR (iOS Safari no, up to 27.2): https://caniuse.com/wf-webxr-ar
- Apple Developer Forums 826845 (Apple engineer, June 2026: no `immersive-ar` in visionOS): https://developer.apple.com/forums/thread/826845
- WebKit, "WebKit Features in Safari 26.0" (lists no WebXR for iOS): https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
- Google, ARCore vs WebXR (Depth API shipped in Chrome): https://developers.google.com/ar/develop/webxr/arcore-comparison
- Google, ARCore Depth API (most accurate at 0.5–5 m): https://developers.google.com/ar/develop/depth
- W3C WebXR Depth Sensing Module: https://www.w3.org/TR/webxr-depth-sensing-1/
- caniuse, WebAssembly SIMD (iOS Safari 16.4+): https://caniuse.com/wasm-simd
- `@techstark/opencv-js` 5.0.0-release.1 (`dist/opencv.js` measured 4 Dec 2026: 13.3 MB, 3.8 MB gzipped): https://registry.npmjs.org/@techstark/opencv-js/latest
- js-aruco2 (MIT, pure-JS ArUco): https://www.jsdelivr.com/package/npm/js-aruco2
- Anthropic, Vision (size tiers, token cost, limitations): https://platform.claude.com/docs/en/build-with-claude/vision
- Anthropic, Vision coordinates: https://platform.claude.com/docs/en/build-with-claude/vision-coordinates
- Felzenszwalb and Huttenlocher, "Distance Transforms of Sampled Functions" (2012): https://theoryofcomputing.org/articles/v008a019/
- 11th edition core rules 13.01–13.11 and 14.01–14.02: `docs/rules/40k_11th_edition_core_rules.txt`; https://wahapedia.ru/wh40k11ed/the-rules/core-rules/
- In the repo: `server/public/calc/arview.mjs` (AR accuracy note), `armath.mjs`, `photo.mjs`, `photoview.mjs`, `ar-test.html`, `server/calc-advise.js`, `server/tests/e2e-calc.mjs` §1.129, `server/public/js/vendor/three-calc.mjs` (r187: `camera-access` support, exported names)
