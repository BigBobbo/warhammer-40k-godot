# Defect fix plan: the copied Godot defects (after Phase 4)

Owner of this plan: C1. Docs only: no code changes yet.

Rule followed in Phases 1–3: when the port found a Godot rules defect, it **copied** it, so the web engine stays
bit-exact with the Godot goldens and replays. After Phase 4 the defects get **fixed**. This plan triages every entry
in `.llm/godot-defects-copied.md`, merged from all pushed branches on 2026-12-23. The branch-only entries are
R1-6, Y3-4/5, Z1-M1, Y6-7..11, AI3-RI1, AI3-PR1, AI2-D1/D2, Y4-17, SIM-1 and AI4-REROLL-DOUBLE.

For each entry the plan gives:
- the 11e rule;
- the class;
- the web fix;
- what changes and how to re-baseline it;
- the owner;
- the risk;
- the wave.

Rules text: `docs/rules/40k_11th_edition_core_rules.txt` (cited as `txt:<line>`), which is the local copy of
https://wahapedia.ru/wh40k11ed/the-rules/core-rules/. Codex rules: `.llm/codex_11e_wahapedia/`.

## 0. Status and counts

- **191 entries.** That is every ID in the merged list, with each duplicate section (from merges) triaged once.
  - Notes that had no ID got local labels, e.g. `Z3b-1`, `Y4-N1`, `PM-NC`.
  - List aliases share one entry: R1-5 = Y4-10 (one switch ID), AI4-2 = AI2-1, and the D-KW / D-PARSE / D-DICE / D-ENV aliases of items #3–#7.
- **By class:**

  | class | count |
  |---|---|
  | rules bug (including latent, AI-only path and diff-pipeline) | 71 |
  | crash / stall | 4 |
  | UI-only | 17 |
  | AI decision quality | 15 |
  | data defect | 8 |
  | Godot-intended | 4 |
  | already fixed / not copied | 32 |
  | port note, no action | 40 |

- **By wave:**

  | wave | count |
  |---|---|
  | 1 | 24 |
  | 2 | 27 |
  | 3 | 29 |
  | 4 | 111 |

  Of the 111 in wave 4, 76 need no action.
- **Actionable entries by owner:**

  | owner | count |
  |---|---|
  | Y4 | 34 |
  | Y1 | 13 |
  | Y6 | 10 |
  | AI2 | 7 |
  | Y3, Z4 | 6 each |
  | C1, Y5, Z5, Z1, AI4 | 5 each |
  | AI1, AI3, Y2 | 4 each |
  | Z3 | 2 |

- **Late entries:**
  - `Z3-4` (from Z3, dab8cb01f) and `Y6-12` (new from Y6) are added in §6, above §E.
  - `AI4-AIRCRAFT-MOVE` (AI4 b9cedd999) is added in §6, above `Z3-4`: wave 1, owner Y3.
- **Findings beyond the list's own text:**
  - **D-STRAT-3** was also a **crash in the web engine**, not only a double roll. That was a port gap (Godot plays on), now ported Godot-faithfully with a Godot oracle; see its entry. The double roll itself stays copied for wave 1.
  - **AI3-PR1 is not copied.** `phases/movement/reserves.ts arrivalChanges` already handles `[x, y]`; only Godot crashes.
  - **R1-6 is not AI-only.** The board's human "Shoot All Remaining" (`board/src/interact.ts:689`) sends the same atomic SHOOT, so in human-vs-AI games the AI defender also loses its reactive window. Under 11e the losses are the codex reactives (Smokescreen is a start-of-phase stratagem in 11e).
  - **SIM-1 is not hash-neutral** once fixed. `meta.points` feeds AI target picks, and about 40 committed recordings contain an UNLEASH split, so it is wave 3.
  - **R1 (pivot cost)** has a second, unmarked copy in `phases/fight/validate.ts:247-292`. Both copies must change.
  - **Y4-9's** duplicate offer can now happen in TS, because the Y4-14 fix sets `awaiting_confirmation`.
  - **Unmarked sites.** These have no `GODOT DEFECT` marker yet; the triage located them by function:
    - AI1-1..4, AI1-7/8;
    - Y4-17 (`attack/ranged.ts resolveAssignmentHits` ~:593);
    - R1-6 (`phases/shooting/phase.ts:1236`);
    - Z3-2/3, Z5-B2, Y6-8/10/11.

    Wave 0 adds the markers, so that the marker / plan lint test holds.
- **Reconciled across slices:**
  - R2, D-STRAT-2 and U1 each appeared in two slices; one entry is kept.
  - D-STRAT-2's owner is Y5, because it lives at the charge site.
  - R1-6's re-record follows §2: the Godot corpus stays frozen and faithful, and the fixed behaviour is pinned by a web-recorded fixed corpus. The entry's "Godot drops the human-only check at the freeze" applies only if the user un-freezes Godot.

## Progress

Wave 0 is landed: 7d943a008, 3d0d6200a, 80b817aa1, 99e560608. Faithful mode is proven identical (bench, survey, mid-game 600/600, full npm test).

Wave 1, C1 core items. Each fix sits behind its switch, has a fixed-mode test, and is listed in `FIXED_DEFECT_IDS`:

| ID | fix | test |
|---|---|---|
| D-STRAT-3 | 15.06 rolls once: no Bully Boyz second roll | `crushing-impact-goldens.test.ts` (fixed: the 16 Godot fall-through cases give `[]` and one RNG draw) |
| D-STRAT-4 | EXPLOSIVES is paid with its own 15.05 cost | `explosives-cost-fixed.test.ts` |
| D-CAT-1 | the board's datasheet weapon before the legacy table | `catalog-fixed.test.ts` |
| D-CAT-3 | derived keywords go into a fresh array (a query never writes the board) | `catalog-fixed.test.ts` |
| D-KW-1 | whole-rule keyword match (`wholeRuleHas`) in `weapons/keywords.ts` and `rules/attack-keywords.ts` | `keyword-token-fixed.test.ts` |
| X1 | XENOS HUNTER on the auto ranged copy | `xenos-hunter-auto-fixed.test.ts` |

Two core items are deferred, both latent with the shipped data:
- **U2**: `isOnBattlefield(u)` takes no ctx or board and has 134 call sites in the Orks / SW / SM codex code. Gating it means threading a board through other owners' code for a case no shipped data reaches (deployed units always have positions). Proposal: wave 4 / no action, or fold it into the next codex refactor.
- **I-6**: Conversion per attack needs the pooled hit dice split per attacking model (a structural change to the ranged hit roll). No shipped army has a Conversion weapon, and the 11e Conversion text is not in the repo. Proposal: wave 4, or wave 2 if an army brings Conversion.

Wave 1 owner items reported done, each behind its switch and gated (bench --check, survey):

| ID | owner | commit |
|---|---|---|
| Y2-1 | Y2 | 820e6cce (`claude/w40k-y2-command`) |
| Y3-1 / Y3-3 / Y3-4 / Y3-5 | Y3 | 095c685f (`claude/w40k-y3-movement`) |
| AI3-1 / AI3-RI1 | AI3 | 60c0d5c9d (`claude/w40k-ai3-movement`) |
| Y5-2 | Y5 | on `claude/w40k-y5-*` |

- AI3-RI1 lands with or after Y1's rules_profile stamping.
- Y3-5's fixed mode still needs a "back out" button in the Rapid Ingress placement prompt (ui-kit, Y5).

Also done:
- Y4-10 / Y4-13 (Y4 33c56771b);
- Z1-E1 (Z1 9723be3dc);
- AI2-F3 (AI2 9045a76e8);
- Y1-2..5 and PM1 (Y1 a7b50e99f);
- **rules_profile stamping on every new game** (Y1 8fb077616: hot-seat, online host and phone, asserted by the app e2e). AI3-RI1 can now land in the same wave.

- AI4-AIRCRAFT-MOVE (Y3 5b3c720ab2266367e530ce8acc4e75678667daf3, `claude/w40k-y3-movement`), behind the switch;
- Y2-4(b) (Z1 999a45052): the Army Builder warns and drops Razgit's Magik Map on import.

Wave 1 has no open owner items. U2 and I-6 move to wave 4 (approved).

Wave 1 owner items were sent to their owners on 2026-12-23:
- Y1: Y1-2..5
- Y2: Y2-1
- Y3: Y3-1/3/4/5
- Y4: Y4-10/13
- Y5: Y5-2
- Z1: Z1-E1
- AI2: AI2-F3
- AI3: AI3-1 and AI3-RI1

Wave 1, AI3 items (landed with claude/w40k-ai3-movement 60c0d5c9d, behind their switches, listed in `FIXED_DEFECT_IDS`):

| ID | fix | test |
|---|---|---|
| AI3-1 | Rapid Ingress alternates validated with `tryType` | `ai/test/rapid-ingress-fixed-ai3-1.test.ts` |
| AI3-RI1 | the human-active Rapid Ingress guard (validate on a copy, decline) | `ai/test/rapid-ingress-no-stall.test.ts` |

## 1. The defect switch (wave 0, C1, landed): fix without losing the Godot oracle

Godot stays **frozen** as the oracle. Every exactness gate keeps comparing against it, in **Godot-faithful mode**:
- goldens;
- the replay corpus and replay segments;
- the oracle tests;
- `bench-game --check` hashes;
- the segment survey;
- the SIM mid-game 600/600.

Games that opt in play the defects fixed.

What wave 0 built (`web/packages/engine/src/engine/defects.ts`, exported from `@w40k/engine/engine`):

- **`GODOT_DEFECT_IDS`**: every switchable ID in this plan. `GodotDefectId` is their union type, so a typo is a tsc error.
  - Not in the set: port notes, already-fixed entries, Godot-intended entries (except D-STRAT-1 / D-VS-1, which wait on §4), and fixes that change data only (AI2-D1 / D2).
  - Also not in the set: AI4-2 (alias of AI2-1), Y1b-T3 (a net option), Y6-11 (display only) and Z3-3 (data layer, nothing to gate).
- **`godotDefect(ctx, id)`**: true means reproduce Godot at this site.
  - The source is `ctx.settings.godotDefects`. Absent means `GODOT_FAITHFUL` (every ID). `DEFAULT_SETTINGS` carries `GODOT_FAITHFUL`.
  - So every existing caller stays faithful **without being touched**.
  - The AI reads the same set through the engine context it holds.
- **`meta.rules_profile = { fixed: [ids] }`**: the defects **this game plays fixed**.
  - It is game state, so saves, replay bundles (`initial_snapshot`) and room snapshots carry it with no new code.
  - Absent or empty means Godot-faithful, which covers every Godot save and recording.
  - Storing the *fixed* list rather than the faithful one means a game keeps the rules it was created with. A defect copied or fixed by a later build stays faithful for that game, so its replays never drift.
- **`FIXED_DEFECT_IDS`**: the fixes this build implements. Empty at wave 0; each fix PR appends its ID.
  - `rulesProfileChange(FIXED_DEFECT_IDS)` is the diff a **new game** applies to opt into them.
  - With no fixes it is `[]`, so wave 0 changes no state, save or hash.
  - The game app (apps/game, its owner) applies it when it creates a game.
- **Contexts follow the game.** `createEngineContext` (replay/context.ts) takes `godotDefects` from the state's profile, unless the caller passes `settings.godotDefects`. So:
  - replays, the sim and what-if play-outs play the rules of the game they come from;
  - the parity fixtures (Godot recordings, no profile) stay faithful automatically.
  - There is no separate sim / whatif `rules:` option: the profile is the single source.
  - A tool that must force faithful rules passes `settings.godotDefects: GODOT_FAITHFUL`.
- **Rooms** (`@w40k/net`):
  - The `Room` constructor refuses a context whose set differs from the state's profile.
  - `hello` / `watch` may carry `fixes` (the client build's `FIXED_DEFECT_IDS`; sent only when non-empty).
  - A client lacking a fix the game plays is refused, with a message naming the missing IDs (`canPlayRulesProfile`).
  - A faithful room joins exactly as before.
- **Markers.** Every switch ID has a `GODOT DEFECT <id>` comment at its site.
  - `test/godot-defects-lint.test.ts` checks:
    - each ID has a plan entry and a marker;
    - each `godotDefect(ctx, id)` call sits within 6 lines of its marker.
  - IDs whose site is still on the owner's unmerged branch are listed in the test with that branch (`MARKER_ON_OWNER_BRANCH`). They leave the list when the branch merges; the test fails if a marked ID stays listed.
  - The numbered items of sessions I / B got canonical IDs: #1 → `I-1`, #2 → `I-2`, #6 → `I-6`, #8 → `B-8`, #3/#18 → `D-KW-1`, #5/#9 → `D-DICE-1`.

How a fix lands (waves 1–3):
- Keep the Godot branch under `if (godotDefect(ctx, ID))`, add the corrected path, and append the ID to `FIXED_DEFECT_IDS`.
- Add a **fixed-mode** test, `describe('fixed: <ID>')`, that builds its context with `settings.godotDefects` minus the ID and cites the rule.
- Goldens that would flip are **not** re-exported, because Godot is frozen. They stay faithful.
- Hash baselines (`bench-game --save`, `whatif-midgame-session`, SIM perf trees): each wave that changes play-outs on a profiled root records a second baseline next to the faithful one, e.g. `perf13-orks.fixed.json`.
- Retiring Godot later means deleting the faithful branches per ID; `GODOT_FAITHFUL` shrinks to the empty set.

## 2. Re-recording (wave 3 only)

These defects change what an AI-vs-AI game does, so a faithful replay cannot pin the fixed behaviour:
- R1-6: the AI defender gets the shooting reactive window;
- AI-quality fixes that change decisions.

For them:
- The existing corpus (`40k/tests/replays`, the 898 save goldens, the coverage bundles) stays faithful and keeps gating.
- The fixed behaviour is pinned by a **web-recorded** corpus: a new `fixed/` bundle set produced by the web engine in fixed mode.
  - Its hashes are self-referential: a regression net, not an oracle.
  - Each recorded game is checked by the existing rules-level invariants (coherency, engagement, CP / VP accounting), plus a short review of the logs of the first games that exercise the fixed path, e.g. a Smokescreen used against an AI shooter.
- If Godot itself gets the fix later (only if the user un-freezes it), re-export the Godot corpus and fold the fixed corpus back into it.

## 3. Order

| wave | what | why first / last |
|---|---|---|
| 0 | the switch, `rules_profile` in saves / replays / rooms, fixed-mode default for apps/game + sim | everything else depends on it; changes no behaviour |
| 1 | crashes, stalls, softlocks, local rules bugs that pin nothing | player-visible, low blast radius |
| 2 | rules bugs confined to one phase / codex (fixed-mode tests; faithful goldens unchanged) | the bulk; owners work in parallel |
| 3 | cross-cutting changes to AI-vs-AI play (R1-6, AI-quality) | needs the fixed corpus + second baselines; SIM re-baselines once per wave |
| 4 | UI-only, data (dataset owners), cosmetic logs; no action for Godot-intended / already fixed / port notes | no rules effect, or no change |
| R | R1-6 (AI defender's shooting reactive window): fix Godot too, re-record the AI-vs-AI corpus, regenerate save goldens, re-run the replay oracles; the TS engine / AI change ships in the same step behind `godotDefect(ctx,'R1-6')` | changes every AI-vs-AI recording with a shooting attack (R1) |

Within a wave the order is: crash > a rule a player meets every game > codex-specific > edge case.

Each wave adds a changelog fragment (`.llm/changelog-fragments/`), because the fixes are player-facing.

## 4. Decisions for the user (rules calls before fixing)

**Decided 2026-12-23/24 (user, relayed by the coordinator).** All six recommendations below are accepted. Y2-4 was revised after the source check.
Each goes into the next defect wave behind the switch, with the usual gates.

| ID | decision | owner |
|---|---|---|
| D-STRAT-1 | keep Godot (01.07 bars it); delete the dead exemption (no behaviour change, no switch needed). **Done**: Y2 3ea301bf | Y2 |
| D-VS-1 | keep the 24.07 exclusivity; in fixed mode count [CLOSE-QUARTERS] (incl. codex grants) as the pistol category (24.27); skip it in close-quarters shooting. **Done**: Y4 dea9bf467 | Y4 |
| Y4-7 | fixed: every model costs 1 firing-deck slot (24.14). **Done**: Y4 dea9bf467 | Y4 |
| PM1 | fixed: no home-made HOLD POSITION (16.01: actions come from mission packs). **Done**: Y1 a7b50e99f | Y1 |
| Z1-P1 | fixed: Big Booms as the 11e text below. **Done**: Z1, on C1 as 8c5481121 | Z1 |
| Y2-4 | **revised**: Razgit's Magik Map is not 11e content (below). (a) fixed: no BEGIN_REDEPLOY offer for Razgit-marked units (**done**: Y2 ab31fceb); (b) the Army Builder does not offer it for 11e rosters (web-only, builder tests + e2e; **done**: Z1 999a45052, warns and drops it on import) | (a) Y2, (b) Z1 |

Source checks against the 11e source (Wahapedia):
- **Z1-P1.** https://wahapedia.ru/wh40k11ed/factions/orks/Kannonwagon (Warhammer Legends faction pack, 11e v1.2; the faction page lists the Kannonwagon only as a Legendary Proxy of the Gunwagon). "Big Booms", as Godot quotes it (UnitAbilityManager.gd:2918-2925). The 11e page was read on 2026-12-24 and matches it: same timing, one D6 per unit, 5+, D3 mortal wounds after the attacks, with the phrase "within 3\" of that unit" verbatim.
  - "In your Shooting phase, just after selecting a target for this model's supa-kannon, roll one D6 for the target unit and every other unit within 3\" of that unit: on a 5+, the unit being rolled for is struck by a concussive wave."
  - "After this model has finished making its attacks against that target unit this phase, each unit struck by a concussive wave this phase suffers D3 mortal wounds."
  - So it is 3" from the target unit; the 40kdc dataset's "aura-6" is wrong.
- **Y2-4.** https://wahapedia.ru/wh40k11ed/factions/orks/ (every detachment's enhancements read) has no "Razgit's Magik Map" and no Freebooter Krew detachment.
  - It is a 10th-edition Freebooter Krew enhancement (https://wahapedia.ru/wh40k10ed/factions/orks/): "ORKS model only. After both players have deployed their armies, select up to three ORKS INFANTRY units from your army and redeploy them. When doing so, you can set those units up in Strategic Reserves regardless of how many units are already in Strategic Reserves."
  - Its text does not exclude the bearer, so the RULINGS.md premise was wrong twice.

The original questions follow, kept for the record.

### D-STRAT-1: may INSANE BRAVERY be used on a battle-shocked unit?

Godot refuses it. Godot's exemption code exists but is dead: it compares `insane_bravery` with the
resolved id `insane_bravery_11e`.

> **01.07** "While a unit is battle-shocked: … Its controlling player cannot target that unit with
> stratagems (15)." (txt:212-219)
>
> **15.04 INSANE BRAVERY** "WHEN: Battle-shock step of your Command phase, just before you make a
> battle-shock roll for a friendly unit. TARGET: That unit. EFFECT: That battle-shock roll is
> automatically successful." (txt:2694-2708)

**Recommendation: keep Godot's behaviour, and delete the dead exemption** (no behaviour change).
- 15.04 has no exemption clause.
- Its WHEN only bites before the roll for a unit that is not yet shocked.
- A unit that is still shocked from an earlier turn is barred by 01.07.

### D-VS-1: per-model [PISTOL] exclusivity at 11e

Godot enforces "pistols or other guns" per model, but counts only [PISTOL] weapons as pistols.

> **24.07** "When using another shooting type, for each model in that unit (excluding MONSTER/VEHICLE
> models), you can only select one of the following to make attacks with: ▪ One or more of its
> [CLOSE-QUARTERS] weapons. ▪ One or more of its other …" (txt:3659-3665)
>
> **24.27** "[PISTOL] and [CLOSE-QUARTERS] are identical for all rules purposes." (txt:3836-3838)

**Recommendation: keep the exclusivity, and fix the category** (switch off):
- count a [CLOSE-QUARTERS] weapon as a pistol, including one granted by a codex;
- skip the rule in close-quarters shooting, which 24.07 excludes.

### Y4-7: firing deck, models or slots?

The dialog lets a player pick X models. The AI's auto plan charges a MEGA ARMOUR / JUMP PACK model 2 slots.

> **24.14 Firing Deck X** "1. Select up to X models embarked within this TRANSPORT (excluding models whose
> units have already been selected to shoot this phase)." (txt:3713-3717)

**Recommendation: count models** (fixed mode: every model costs 1 slot).
- Transport capacity is 18.01 (txt:2967), an embarking rule, not a firing-deck rule.

### PM1: does a generic HOLD POSITION action exist in 11e?

Godot registers a home-made default action, `hold_position` (ActionsManager.gd:35-50).
- Its comment says it was added "so the system is usable in live play even before a mission pack is provided" (ISS-057).
- It disappears whenever a mission card registers its own actions.

> **16.01** "The actions players can use can be found in other publications such as mission packs."
> (txt:2792-2796)

No 11e source defines HOLD POSITION: not the core rules, and not the 11e missions document
(`docs/rules/11th_edition_missions_gdm2026.md`).

**Recommendation: remove HOLD POSITION in fixed mode**, so only the mission pack's actions are offered.
- That is the opposite of the plan entry's first idea ("always register it"), which would make a house rule permanent.

### Z1-P1: Big Booms (Kannonwagon) never rolls

The text exists only as Godot's quotation of Wahapedia (UnitAbilityManager.gd:2918-2925):

> "In your Shooting phase, just after selecting a target for this model's supa-kannon, roll one D6 for
> the target unit and every other unit within 3 inches of that unit: on a 5+, the unit being rolled for is
> struck by a concussive wave. After this model has finished making its attacks against that target unit
> this phase, each unit struck by a concussive wave this phase suffers D3 mortal wounds."

The 40kdc dataset has a `big-booms` ability for the Kannonwagon:
- edition 11th, `pre-launch-provisional`;
- structured effect: D3 mortal wounds, aura 6";
- no prose.

The codex CSVs in `.llm/codex_11e_wahapedia/orks/` do not have it.

**Recommendation: fix it in fixed mode with the quoted text, after one check.** Someone checks the current
Wahapedia Kannonwagon datasheet, because the 40kdc structure (aura 6") disagrees with the quote (3"). No
shipped roster fields a Kannonwagon, so the risk is low either way.

### Y2-4: Razgit's Magik Map units offered BEGIN_REDEPLOY, then refused

The enhancement's text is not in the repo's 11e Orks CSVs. `RULINGS.md` (:83) treats it as the model for
Castellan's Mark and Kaptin's Hat: "up to three … units, redeployed or placed into Strategic Reserves …
(Razgit's Magik Map excludes its bearer by its own text)".

**Recommendation: make the offer work rather than hide it.** In fixed mode, accept BEGIN_REDEPLOY for the units
Razgit's Magik Map marked, up to three and excluding the bearer, as RULINGS.md reads it. Check the wording
on Wahapedia first. The Redeployment step also has no player controls yet (WP-O5); that is a UI task for
Y2 / Y5 and outside this defect.

## 5. Summary table (all entries, by wave; "no action" rows last within a wave)

§A..§E name the detail section below.

| wave | ID | class | owner | risk | fix in one line | detail |
|---|---|---|---|---|---|---|
| 3 | AI2-C1 | AI decision quality | AI2 | M | AI charge formations checked with the engine's 03.03 coherency over the attached group — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Y6-13 | rules bug (dispatch-only) | Y6 | L | refuse ROLL_DICE while staged_fight_state is set — FIXED (behind the switch, Y6 wave 13); `engine/test/w13-y6-fight-defects.test.ts` | §D |
| 2 | Z1-KR1 | rules bug (human UI path) | Y4 (+Y6, Z1) | L | accept an all-[EXTRA ATTACKS] weapon batch in the attack dialog (24.11 "if possible") — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 4 | Z1-GEL-1 | UI-only | Z1 | L | one melee log line per weapon over its own dice — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 4 | Z4-5 | UI-only | Z4 | L | colour the fight-move path against the unit's cap — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 4 | Z4-6 | UI-only | Z4 | L | draw the grid from state.board.size (44 × 60) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 4 | Z4-7 | UI-only | Z4 | L | the LoS probe skips dead models — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 4 | Z3-5 | UI-only | Z3 | L | label the Infiltrators line with the edition's distance (8" at 11e) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 4 | Z3-6 | rules-validation (copied) | Z3 | L | check unit coherency on an 11e reserves arrival — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 1 | AI4-AIRCRAFT-MOVE | UI-only (legal actions) | Y3 | L | skip AIRCRAFT in the BEGIN_* movement offers — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z3-4 | rules bug (online-only path) | Z3 (+C1) | M | open the phase start / end windows from an action result so the room mirrors them — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 3 | Y6-12 | rules bug (AI-only path) | Y6 | M | forward the AI's stratagem context in fight USE_STRATAGEM — FIXED (behind the switch, Y6 wave 13); `engine/test/fight-use-stratagem-context.test.ts` case 4 | §D |
| 2 | Y6-16 | rules bug | Y6 | L | the fight's attached-character check gets RulesEngine's 19.05 dead-bodyguard guard — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Y6-17 | UI-only | Y6 | L | the fight's Deadly Demise roll also goes to the Game Log (one line, a player's wording) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Y6-18 | rules-validation | Y6 | L | SELECT_FIGHTER refused while a COUNTER-OFFENSIVE offer is open (no stale offer) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Y6-19 | rules | Y6 | L | the consolidating unit's own fight is not reopened by its consolidation (12.08 forces only enemy units) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Y6-20 | rules | Y6 | L | an Engaging Consolidation forces every engaged enemy unit not yet selected to fight, including ones eligible earlier (12.08) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 1 | AI2-F3 | rules bug (AI-only path) | AI2 | L | decideFight answers melee saves with ALLOCATE_SAVES {} — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 1 | AI3-1 | rules bug (AI-only path) | AI3 | L | validate alternates with `tryType` — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 1 | AI3-RI1 | crash / stall | AI3 | L | land the ai3 human-active RI guard (validateOnCopy, decline) — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 1 | D-CAT-1 (#12) | rules bug (latent) | C1 | L | board weapons before the legacy table — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | D-CAT-3 (#14) | data defect | C1 | L | no in-place keyword append — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Y1-2 | rules bug | Y1 | L | owner filter in checkEnemyUnitDestroyedThisTurn — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y1-3 | rules bug | Y1 | L | owner filter in checkInfantryHordeDestroyed — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y1-4 | rules bug | Y1 | L | owner filter in checkMonsterVehicleDestroyed — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y1-5 | rules bug | Y1 | L | owner filter in checkOverwhelmingForce + events.ts — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y4-10 | crash / stall | Y1 | L | no options instead of UnportedRuleError on 10e missions (R1-5 is the burn-action port, wave 2) — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Y2-1 | rules bug | Y2 | L | refuse all but re-roll answers while the battle-shock pause is pending — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y3-1 | rules bug (latent) | Y3 | L | presence test instead of `if pos:` — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Y3-3 | crash / stall | Y3 | L | offer CONFIRM_UNIT_MOVE only when it validates — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Y3-4 | rules bug | Y3 | L | refuse BEGIN_* / REMAIN_STATIONARY / END_MOVEMENT during the Advance re-roll pause — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y3-5 | crash / stall | Y3 | L | let DECLINE/cancel clear an unplaced Rapid Ingress unit and refund CP — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | #3 / D-KW-1 (#18) | rules bug (latent) | Y4 | L | whole-token keyword match on special_rules | §A |
| 1 | I-6 (#6) | rules bug (latent) | Y4 | L | Conversion crit threshold per attacking model — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | D-STRAT-4 | rules bug (latent) | Y4 | L | EXPLOSIVES cost from its own entry — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | X1 (#28) | rules bug (latent) | Y4 | L | XENOS HUNTER in the auto ranged path — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Y4-13 | rules bug | Y4 | L | refuse RESOLVE_SHOOTING at the sequential pause — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | D-STRAT-3 | rules bug | Y5 | L | no second roll / no unported throw on empty CRUSHING IMPACT — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Y5-2 | rules bug | Y5 | L | refuse APPLY_CHARGE_MOVE while a re-roll decision is pending — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y5-UI-1 | UI defect | Y5 | L | unit card effects chip shows +1 to Hit / Wound and every re-roll scope — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y5-UI-V | UI defect | Y5 | L | V is the VP Timeline only; rotate_board gets Shift+V (fixed) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | RES-UNIT-CAP | rules bug | setup | L | reserves are capped at 50% of points only, not also 50% of units — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | Y5-REDEPLOY-ZONE | rules bug | Y5 | L | the redeploy own-deployment-zone check reads the zone's "poly" (refuses out of zone) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 1 | U2 | rules bug (latent) | Z1 | L | require a placed model in Ork isOnBattlefield — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 1 | Z1-E1 | rules bug | Z1 | L | engagement test on the passed board in wimpKickazUnits — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 12 | Z1-BG1 | rules bug | Z1 | L | 11e Formations/deployment leader checks honour Bodyguard (two leaders on Boyz) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 2 | Y1-1 | rules bug | Y1 | M | apply reserve alive=false before SMM report in turn-end.ts — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 2 | R1-5 | rules bug (= Y4-10) | Y1 (+Y4, AI1) | M | Port 5085ea6ed burn functions into missions/, wire actions-11e.ts behind !godotDefect('Y4-10') — FIXED (in FIXED_DEFECT_IDS; status §7) | §E |
| 2 | C1-1 | rules bug | Y4 | L-M | sw11eAssault ORs all four ranged_attacks_have_assault modules — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | D-DMG-2 (#21) | rules bug | Y4 | L | melta budget over devastating crits in the batch path — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 2 | D-TGT-2 (#25) | rules bug (suspected) | Y4 | M | engagement geometry instead of the flag — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 2 | Y4-16 | rules bug | Y4 | L | refuse / do not offer RESOLVE_SHOOTING mid-sequence (with Y4-13) — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 2 | Y4-2 | rules bug | Y4 | L | 13.09 last_shot stamp on the destroyed-targets branches — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 2 | Y4-3 | rules bug | Y4 | L | hazard rolls even with no wounds — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 2 | Z3-2 | rules bug (diff-pipeline) | Y4 (+Z3) | M | Magna / Orb ledger diffs applied by the attack sites via tx, not ledgerWriteNow — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z5-B2 | rules bug | Y4 (+Z5) | M | merge SMAbilitiesB optics erase after the window diffs so it is not re-set — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | D-DMG-4 (#23) | rules bug | Y6 | L | forgetRevived in Fight too — FIXED (behind the switch, Y6 wave 13): Fight passes forgetRevived; `engine/test/w13-y6-fight-defects.test.ts` | §A |
| 2 | R1 | rules bug | Y6 | L | no pivot cost on pile-in / consolidation (both copies) — FIXED (behind the switch, Y6 wave 13): no pivot cost in both copies; `engine/test/w13-y6-fight-defects.test.ts` | §A |
| 2 | X4 (#31) | rules bug | Y6 | L | below-half check on the resolving board — FIXED (behind the switch, Y6 wave 13): the resolving board; `engine/test/w13-y6-fight-defects.test.ts` | §A |
| 2 | Y6-10 | rules bug | Y6 | L | filter 15.01 already-targeted units from the CO offer list — FIXED (behind the switch, Y6 wave 13); `engine/test/w13-y6-fight-defects.test.ts` | §D |
| 2 | Y6-9 | rules bug | Y6 | L | refuse ASSIGN_ATTACKS after ROLL_DICE; clear pending_attacks at activation end — FIXED (behind the switch, Y6 wave 13); `engine/test/w13-y6-fight-defects.test.ts` | §D |
| 2 | Z1-D3 | rules bug | Z1 | L | pass the FNP rng to every attached component — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 2 | Z1-P1 | rules bug | Z1 | M | read meta.abilities for Big Booms, roll the wave — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 2 | Z3-1 | rules bug (diff-pipeline) | Z3 (+Y2) | L | Creeping Dread flags returned into the battle-shock tx, not written to live state — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z4-2 | rules bug (diff-pipeline) | Z4 (+Y2) | M | return the codex split diffs as the action's changes; drop the legacy 10e pass — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z4-1 | rules bug (diff-pipeline) | Z4 (+Y4) | M | takeSingleReroll returns spend diffs for the pipeline instead of mutating — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Y6-8 | rules bug | Z4 (+Y6) | M | push the on_unit_has_attacked erase into the fight result after the USE diffs — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | R5 | rules bug | Z5 | L | blocks_charge over all modules (PURGATION RUN) — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 2 | Z5-A1 | rules bug | Z5 | M | RNG for every component (FNP for characters) + spill = wounds actually left — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z5-A2 | rules bug | Z5 | L | normalise slug vs power key in the once-per-phase check (SM and SW sides) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z5-C2 | rules bug | Z5 | L | seekerActive passes terrain host areas (14.02 terrain objectives) — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | Z5-C1 | rules bug (diff-pipeline) | Z5 (+Y4) | M | Aquilon spend returned as diffs, applied by the attack pipeline — FIXED (in FIXED_DEFECT_IDS; status §7) | §D |
| 2 | D-VS-1 (#27) | Godot-intended (not a bug) | Y4 | L | keep the gate; count [CLOSE-QUARTERS] as the pistol category — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | AI4-RI-PLACE | rules bug (AI-only path) | AI4 (AI3) | M | validate RI placement on a copy before USE for every seat; decline if refused — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 3 | AI4-RI-NULLPOS | rules bug (engine + AI) | AI4 (Y3 engine, AI3 evaluator) | M | RI and PLACE_REINFORCEMENT offers skip units with no alive model; validator refuses a set-up with nothing / an alive model unplaced; AI skips such units — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 3 | AI4-CO-ATTACHED | rules bug (offer vs validation) | AI4 (engine: Y6-16) | M | AI weighs only the Counter-Offensive units the phase's validation accepts; the 19.05 engine side is Y6-16 — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI5-RESERVE-PLACE | AI quality (AI-only path) | AI loop | M | plan reserve set-ups the Movement phase accepts (walls, whole bases, several formations) — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI5-ORK-AGGRESSION | AI tuning (opt-in, not in FIXED_DEFECT_IDS) | AI loop | L | Orks' faction aggression 1.2 -> 2.2 (a profile value wins) — opt-in only (OPT_IN_DEFECT_IDS; status §7) | §B |
| 4 | AI5-CHARGE-REACH | AI quality (AI-only path) | AI loop | L | price a charge by its cheapest legal end position, not the line to the target's centre — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 3 | D-CAT-2 (#13) | rules bug | C1 | H | resolve profiles from the attacking unit's own datasheet — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | PM1 | rules bug | Y1 | M | always register hold_position in definitionsFor (confirm the action exists in 11e) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 3 | Y1-6 | rules bug | Y1 | M | base-aware edge/territory test in checkUnitsNearBoardEdges — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 3 | Y1-7 | rules bug | Y1 | M | on-battlefield status + base-overlap DZ test (Beacon 3 VP) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 3 | Y1-8 | rules bug | Y1 | M | base-aware territory test (Beacon 5 VP) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 3 | Z1-M1 | rules bug | Y3 | L | do not re-apply sync window diffs after the movement phase exit — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 3 | I-1 (#1) | rules bug | Y4 | M | judge "failed" on the modified wound roll in applyWoundModifiers — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | I-2 (#2) | rules bug | Y4 | M | drop the 9e Blast minimum (ranged.ts:200) — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | #5 / D-DICE-1 (#9) | rules bug | Y4 | H | roll NdN+M / ND3 in rollVariableCharacteristic | §A |
| 3 | B-8 (#8) | rules bug | Y4 | M | consume reroll_saves / plus_damage / ranged crit_hit_on effects — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | D-DMG-1 (#20) | rules bug | Y4 | M | 06.02 order for pool mortal wounds — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | D-TGT-3 (#26) | rules bug | Y4 | M | drop the 10e friendly-engagement gate — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | X2 (#29) | rules bug | Y4 | M | apply the overwatch wound modifier — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | X3 (#30) | rules bug | Y4 | M | route overwatch fallback through the 11e snap path — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | Y4-4 | rules bug | Y4 | M | kill scan before the completion check — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | Y4-5 | rules bug | Y4 | M | bodyguard check on the working board — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | Y4-7 | rules bug | Y4 | M | firing deck counts models, not slot cost (rules call) — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| R | R1-6 | rules bug | Y4 (+AI4, AI1, R1) | H | processShoot: open the reactive window for any defender when !godotDefect('R1-6'); re-record the corpus at the freeze — FIXED (in FIXED_DEFECT_IDS; status §7) | §E |
| 3 | R1-8 | rules bug (save/load) | R1 | L | validateUnitData: keep alive=false models with wounds left dead when !godotDefectOn(data, 'R1-8') — FIXED (behind the switch) | §E |
| 3 | R1-9 | rules bug (save/load) | R1 | L | validateUnitData: keep a fight-on-death pending model (alive, 0 wounds) alive when !godotDefectOn(data, 'R1-9') — FIXED (behind the switch) | §E |
| 3 | Y4-17 | rules bug | Y4 (Z4) | M | apply auto_single_reroll_hit on the atomic SHOOT path — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 3 | D-STRAT-2 | rules bug | Y5 | M | record CRUSHING IMPACT under crushing_impact with its cost — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | R2 | rules bug | Y5 | M-H | measure [x, y] charge paths — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 3 | Y5-5 | rules bug | Y5 | M | apply the HI move before completing the Charge phase — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 3 | X6 (#33) | rules bug | Y6 | M | swing-back writes as diffs — FIXED (behind the switch, Y6 wave 13): the two writes also as diffs; `engine/test/w13-y6-fight-defects.test.ts` | §A |
| 3 | Y6-7 | rules bug | Y6 (AI2) | H | forcedFightsPending true while active_fighter_id is set (engine flow.ts + AI gates.ts) — FIXED (behind the switch, AI2 wave 12); the 13 Godot-exact replays play faithful (unchanged); faithful board opens the attack dialog for the hidden forced fighter | §D |
| 3 | Y6-6 | rules bug | Y6 (+AI4) | M | owner/order checks in fight validate + AI driver acts for the fighter's owner — FIXED (behind the switch, Y6 wave 13): fightSeatGate applied in validate (+ the human defender's staged reveal of an AI fighter); AI driver acts for the fighter's owner with both seats; `engine/test/w13-y6-fight-defects.test.ts` | §D |
| 3 | SIM-1 | data defect | Z4 (+SIM) | M | unleashApply: split meta.points across the alive models (sum kept) when !godotDefect('SIM-1'); drop the forceCount workaround — FIXED (in FIXED_DEFECT_IDS; status §7) | §E |
| 3 | D-STRAT-1 | Godot-intended (not a bug) | Y2 | M | rules call: restore the 11e-id exemption or delete it | §A |
| 3 | Y6-1 | port note (no action) | Y6 | L / H hash | optional: skip the FEARSOME seed draw in fixed mode (with Y4-1) | §D |
| 4 | AI1-1 | AI decision quality | AI1 | L | take grenade targets from the stratagem's own list (LoS, unengaged, 8") — FIXED (behind the switch, AI1 wave 13) | §B |
| 4 | AI1-2 | AI decision quality | AI1 | M | threat.ts estimateUnitRangedStrength reads `ballistic_skill` — FIXED (behind the switch, AI1 wave 13; all three copies: threat.ts, eval/melee.ts, reactive/window.ts) | §B |
| 4 | AI1-3 | AI decision quality | AI1 | L | estimateUnitShootingValue: real BS, x model count, case-insensitive dice — FIXED (behind the switch, AI1 wave 13) | §B |
| 4 | AI1-4 | AI decision quality | AI1 | L | scoreGrenadeTarget sums `current_wounds` — FIXED (behind the switch, AI1 wave 13) | §B |
| 4 | AI2-1 | AI decision quality | AI2 | L | evaluateEpicChallenge uses entry.enemy_id / enemy_unit — FIXED (behind the switch, wave 13) | §B |
| 4 | AI2-D1 | data defect | AI2 | H | real hull footprints for 7 vehicles in overrides / dataset, regenerate | §B |
| 4 | AI2-D2 | data defect | AI2 | L | drop or price the cost-0 'Ardmob datasheets | §B |
| 4 | AI2-F1 | AI decision quality | AI2 | L | Sweeping Advance reads `obj.position` — FIXED (behind the switch, wave 13) | §B |
| 4 | AI2-F2 | AI decision quality | AI2 | M | consolidate wrap angles start at the real far side — FIXED (behind the switch, wave 13) | §B |
| 4 | AI2-F4 | AI decision quality | AI2 | L | Sweeping Advance / Acrobatic Escape move distance in inches (x 40 px) — FIXED (behind the switch, wave 13) | §B |
| 4 | AI2-FIGHT-ER | AI decision quality | AI2 | L | the AI's fight targets from the validator's own ER test (shape-aware, the fighter's own models vs the target's Attached unit) — FIXED (behind the switch) | §B |
| 4 | AI4-2 | AI decision quality | AI2 | L | alias of AI2-1 — FIXED with AI2-1 (wave 13; no own switch ID) | §B |
| 4 | AI3-2 | UI-only | AI3 | L | record the centroid of the placement used — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI3-3 | AI decision quality | AI3 | L | test each opponent zone polygon separately — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI4-1 | AI decision quality | AI4 | L | count destroyed units by alive models, not status >= 3 — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI4-REROLL-DOUBLE | AI decision quality | AI4 | L | one answer per reroll prompt in the movement retry — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI4-SUGGEST-ALTS | UI-only | AI4 | L | snapshot/restore `shootingAlternatives` in the preview — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI4-SUGGEST-DISEMBARK | UI-only | AI4 | L | suggestInProgressMove needs an active_moves entry — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | AI4-DISEMBARK-WHOLLY | AI decision quality | AI4 | L | check the disembark grids with the engine measure; fit wholly within 3" instead of the unchecked fallback — FIXED (behind the switch) | §B |
| 4 | D-CAT-4 (#15) | AI decision quality | C1 | L | average variable stats with the fixed parser — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | D-CAT-5 (#16) | data defect | C1 | L | unsigned AP read as negative — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | PM3 | UI-only | Y1 | L | contested only on a non-zero tie in queries.ts — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 4 | Y1b-T3 | UI-only | Y1 | L | count only the player's undeployed units in the deployment timeout | §C |
| 4 | Y2-2 | UI-only | Y2 | L | dedupe tested lists, log effective Leadership — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 4 | Y2-4 | UI-only | Y2 | L | stop offering BEGIN_REDEPLOY to Razgit units (or accept them) — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 4 | Y2-5 | UI-only | Y2 | L | offer DESIGNATE_WARLORD only to the Supreme Commander — FIXED (in FIXED_DEFECT_IDS; status §7) | §C |
| 4 | Y3-2 | UI-only | Y3 | L | return the rotation-restore diff on undo — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | D-DICE-2 (#10) | data defect | Y4 | L | reject fractional characteristic strings — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | D-TGT-1 (#24) | UI-only | Y4 | L | explain mirrors the eligible list — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | X5 (#32) | UI-only | Y4 | L | cover display flag from board.board terrain — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | X7 (#34) | UI-only | Y4 | L | MELTA log from the 11e budget — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | Y4-12 | UI-only | Y4 | L | range preview from eligible-target facts — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | Y4-15 | UI-only | Y4 | L | engine weaponName passes the board to getWeaponProfile — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | Y4-6 | AI decision quality | Y4 | L | rank by dice string / let the AI pick — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | Y4-9 | UI-only | Y4 | L | dedupe COMPLETE_SHOOTING_FOR_UNIT — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | Y6-11 | UI-only | Y6 | L | display-only deadly_demise_roll event from kill.ts / destruction.ts | §D |
| 4 | Y6-5 | UI-only | Y6 | L | gate END_FIGHT on !forcedFightsPending (ship with Y6-7) — FIXED (behind the switch, Y6 wave 13); `engine/test/w13-y6-fight-defects.test.ts` | §D |
| 4 | U3 | data defect | Z1 | L | one shared ability-name fold — FIXED (in FIXED_DEFECT_IDS; status §7) | §A |
| 4 | Z3-3 | data defect (latent) | Z3 | L | detKey: also map U+00A0 to space (no NBSP in data today) | §D |
| 4 | AI1-7 | AI decision quality | Z4 (AI1) | L | custodes other.ts aiScore scores GILDED CHAMPION (2.4/2.0) — FIXED (behind the switch, AI1 wave 13: the named heuristic scores it when the panel finds nothing) | §B |
| 4 | AI1-8 | AI decision quality | Z4 (AI1) | L | custodes fight.ts aiScore lifts HONOURED INTERRED over the 2.0 threshold — FIXED (behind the switch, AI1 wave 13: 2.2) | §B |
| 4 | AI1-ADVANCED-ASSAULT | AI decision quality | AI1 | L | sanitizeShootAssignments drops an Advanced unit's non-Assault weapons (10.05; the engine's own rule); none left: SKIP_UNIT — FIXED (behind the switch, AI1 wave 13) | §B |
| 4 | AI1-5 | port note (no action) | AI1 | L | none (snapshot vs live CP agree) | §B |
| 4 | AI1-6 | port note (no action) | AI1 | L | none (test harness grading point) | §B |
| 4 | AI2-2 | already fixed / not copied | AI2 | L | none (TS memory per game) | §B |
| 4 | AI3 note (disembark) | port note (no action) | AI3 | L | none (String abilities read as "") | §B |
| 4 | AI3-4 | port note (no action) | AI3 | L | none (unreachable) | §B |
| 4 | AI4-SUGGEST-SEED | port note (no action) | AI4 | L | none (seed injectable) | §B |
| 10 | AI4-SUPREME | AI decision (blocks the game) | AI4 (AI3) | L | chooseWarlord designates the Supreme Commander, behind the switch (**done**: AI3 4bdb7b5bf) — FIXED (in FIXED_DEFECT_IDS; status §7) | §B |
| 4 | D-CAT-6 (#17) | port note (no action) | C1 | L | none (index keys used consistently) | §A |
| 4 | HS-O | port note (no action) | C1 | L | tracked as C1-1 | §A |
| 4 | PN-2.1 | port note (no action) | C1 | L | none | §A |
| 4 | R6 | already fixed / not copied | C1 | L | none (fold kind) | §A |
| 4 | REG-U | already fixed / not copied | C1 | L | none | §A |
| 4 | REG-X1 | already fixed / not copied | C1 | L | none | §A |
| 4 | REG-X2 | already fixed / not copied | C1 | L | none | §A |
| 4 | REG-X3 | already fixed / not copied | C1 | L | none | §A |
| 4 | REG-X4 | already fixed / not copied | C1 | L | none | §A |
| 4 | U1 | port note (no action) | C1 | L | none (not copyable) | §A |
| 4 | Y4-N2 | port note (no action) | C1 | L | none | §A |
| 4 | Y5-HOOKS | port note (no action) | C1 | L | none (handled at the charge sites / generator) | §C |
| 4 | Z1-FW1 | already fixed / not copied | C1 | L | none (concatOf in Godot order) | §C |
| 4 | Z1-FW2 | already fixed / not copied | C1 | L | none (use diffs applied mid_action) | §C |
| 4 | Z1-FW3 | already fixed / not copied | C1 | L | none (generator OVERRIDES) | §C |
| 4 | Z2-FW | already fixed / not copied | C1 | L | none (apply hook kind `first`) | §C |
| 4 | Z4-HOOKREG | port note (no action) | C1 | L | none | §D |
| 4 | Z5-HOOKREG | port note (no action) | C1 | L | none | §D |
| 4 | N17 | port note (no action) | R1 | H (if early) | at the freeze: Godot normalises loadouts, re-record, delete godot-ui-effects.ts | §D |
| 4 | R1-3 | Godot-intended (not a bug) | R1 | L | None; recorded.ts PHASE_OWNED_ACTIVE_PLAYER stays | §E |
| 4 | Y5-4 | port note (no action) | R1 | L | none (replayer infers unrecorded completions) | §C |
| 4 | Y6-4 | port note (no action) | R1 | L | none until the freeze records the completing action | §D |
| 4 | Z3b-3 | port note (no action) | R1 | L | none (exporter _setup loads terrain) | §D |
| 4 | R1-1 | port note (no action) | R1 (+C1) | L | None; consequences fixed per ID (Z1-M1, Y6-4); do not reorder pipeline.ts apply-vs-transition | §E |
| 4 | R1-4 | port note (no action) | R1 (+Y1) | L | None; engine keeps deck rng in state (TS-only) and fromBundle strips it | §E |
| 4 | PM-NC | already fixed / not copied | Y1 | L | none (derived registry, use counts in state) | §C |
| 4 | PM2 | Godot-intended (not a bug) | Y1 | L | optional: move prompt clear into Sensor Sweep | §C |
| 4 | Y1b-K1 | port note (no action) | Y1 | L | none (11e-only; warning logged) | §C |
| 4 | Y1b-M1 | already fixed / not copied | Y1 | L | none (net routes it as opponent decision) | §C |
| 4 | Y1b-T1 | already fixed / not copied | Y1 | L | none (seat-actions reset) | §C |
| 4 | Y1b-T2 | already fixed / not copied | Y1 | L | none (each warning once) | §C |
| 4 | Y2-3 | port note (no action) | Y2 | L | none (already not offered; drop dead branch later) | §C |
| 4 | AI3-PR1 | already fixed / not copied | Y3 | L | none (TS handles [x, y]) | §B |
| 4 | Z3b-2 | already fixed / not copied | Y3 | L | none (advance.ts walks codex.results per module) | §D |
| 4 | R1-2 | port note (no action) | Y3 (+R1) | L | None; optional: skip removes of absent move flags after Godot retires | §E |
| 4 | #4 / D-PARSE-1 (#11) | port note (no action) | Y4 | L | dead code; parse NdM+K fully if ever used | §A |
| 4 | #7 / D-ENV-1 (#19) | already fixed / not copied | Y4 | L | none (port always unions attached keywords) | §A |
| 4 | D-DMG-3 (#22) | already fixed / not copied | Y4 | L | none (port emits CAREEN! diffs) | §A |
| 4 | NC-LOS | already fixed / not copied | Y4 | L | none | §A |
| 4 | Y4-1 | port note (no action) | Y4 | H | keep; extra seed draw only shifts RNG | §A |
| 4 | Y4-11 | already fixed / not copied | Y4 | L | none | §A |
| 4 | Y4-14 | already fixed / not copied | Y4 | L | none | §A |
| 4 | Y4-8 | already fixed / not copied | Y4 | L | none | §A |
| 4 | Y4-N1 | port note (no action) | Y4 | L | none | §A |
| 4 | Y6-NOTE-X6 | port note (no action) | Y4 | L | see X6 | §D |
| 4 | Z2-LOS | already fixed / not copied | Y4 | L | none (TS terrain-polygon bug fixed; exception removed) | §C |
| 4 | R3 | port note (no action) | Y5 | L | fix the Godot test to the 2" band | §A |
| 4 | Y5-1 | already fixed / not copied | Y5 | L | none (read-only validation) | §C |
| 4 | Y5-3 | port note (no action) | Y5 | L | none (optional immediate objective recompute) | §C |
| 4 | Y5b-1 | port note (no action) | Y5 | L | none | §D |
| 4 | Y6-NOTE-HI | port note (no action) | Y5 | L | none | §D |
| 4 | Y5b-TSPORT | already fixed / not copied | Y5 / Z5 | L | none (SM mobileHelps already reads terrainFeatures) | §D |
| 4 | R4 | port note (no action) | Y6 | L | none (port already returns false) | §A |
| 4 | Y6-2 | port note (no action) | Y6 | L | none (TS advances in process, not in validate) | §D |
| 4 | Y6-3 | port note (no action) | Y6 (C1) | L | none (afterAction is in-tx; optional fold into the result) | §D |
| 4 | Z1-A1 | already fixed / not copied | Z1 | L | none (loadout resolved on a copy) | §C |
| 4 | Z1-D1 | port note (no action) | Z1 | L | none (optionally use the action seed) | §C |
| 4 | Z1-D2 | port note (no action) | Z1 | L | none (write returned as diffs) | §C |
| 4 | Z1-E2 | port note (no action) | Z1 | L | none (RNG counter parity artifact) | §C |
| 4 | Z1-L1 | already fixed / not copied | Z1 | L | none (diffs returned once) | §C |
| 4 | Z2-D1 | port note (no action) | Z2 | L | none (secure_objective writes already in diffs) | §C |
| 4 | Z2-D2 | port note (no action) | Z2 | L | none (battle-shock writes as diffs only) | §C |
| 4 | Z2-FNP | already fixed / not copied | Z3 | L | none (CustodesKatah.fnp_vs registered) | §C |
| 4 | Z3-SITE | already fixed / not copied | Z3 | L | none (TS hook sites already match Godot) | §D |
| 4 | Z3b-1 | port note (no action) | Z3b | L | none (use.ts folds the record diffs) | §D |
| 4 | Z5-B1 | already fixed / not copied | Z5 | L | none | §D |

## 6. Per-defect detail

### §A: effects, attack goldens, weapons/dice, damage, movement/fight rules, targeting, setup hooks, stratagems, attack pipeline, Shooting (Y4-1..14), Movement (Y3-1..3)


Rules text: docs/rules/40k_11th_edition_core_rules.txt (online: https://wahapedia.ru/wh40k11ed/the-rules/core-rules/).
Paths below are relative to web/packages/engine unless they start with web/ or 40k/. "Switch" = `godotDefect(ctx, '<ID>')`
(not built yet: no `godotDefect` / `godotDefects` exists in web/packages today). Numbered items of the list (#n) are folded
into their coded alias where the list says "=" / "extends" / "same family".

---

#### I-1 (#1) — REROLL_FAILED wound re-roll judges "failed" on the raw roll
- **Rule**: 05.02 a wound is a roll "Equal to or greater than the required result" after modifiers (txt:755-777); the re-roll definition itself is only a pointer ("► Re-rolls", txt:181) — not in the txt.
- **Class**: rules bug
- **Fix (web)**: `src/rules/modifiers.ts` `applyWoundModifiers` (:82, defect at :87): when `!godotDefect(ctx,'#1')`, compare the roll after the ±1 wound modifier with `woundThreshold` (as the hit side does since r5:F6/F9).
- **Re-baseline**: faithful: `test/effects-modifiers-goldens.test.ts` (godot-effects-modifiers-goldens.json.gz), `test/attack-gut-ports.test.ts`, `test/modifier-stack-provenance.test.ts` unchanged. Add fixed-mode `modifiers-reroll-failed-fixed` cases (+1/-1 vs 3+). Replays where a "re-roll failed wounds" source meets a wound modifier need a fixed-mode re-record (not counted).
- **Owner**: Y4. **Risk**: M — common source of wound re-rolls; RNG stream shifts. **Wave**: 3

#### I-2 (#2) — 9e Blast minimum (3 attacks vs 6+ models) applied at 11e
- **Rule**: 24.05 "add one additional attack dice for every five models that were in the target unit" — no minimum (txt:3595-3608).
- **Class**: rules bug
- **Fix (web)**: `src/attack/ranged.ts:200` (call of `calculateBlastMinimum`, `src/weapons/keywords.ts:429`; duplicate in `src/rules/attack-keywords.ts:58`): skip the minimum when the switch is off; keep `calculateBlastBonus`.
- **Re-baseline**: faithful: `test/rules-kernels.test.ts`, `test/weapons-gut-ports.test.ts`, `test/effects-modifiers-goldens.test.ts`, attack goldens unchanged. Add fixed-mode `blast-no-minimum`. Any replay (replay-coverage / replay-astartes / replay-ai-parity) where an A1-2 [BLAST] weapon shoots a 6+ model unit changes: fixed-mode re-record.
- **Owner**: Y4. **Risk**: M — changes attack counts in recorded games. **Wave**: 3

#### #3 / D-KW-1 (#18) — keyword predicates are substring tests ("blasting", "lance" in "balance")
- **Rule**: 02.05 keywords / 24 abilities are named, not substrings; n/a beyond that — a matching defect.
- **Class**: rules bug (latent: a scan of 40k/armies/*.json `special_rules` found no non-token hit for blast/torrent/ignores cover/lance/melta/pistol/hazardous/… words)
- **Fix (web)**: `src/weapons/keywords.ts` `isBlastWeapon` / `hasIgnoresCover` / `isTorrentWeapon` (:94-102) and the `profileHas` family in `src/rules/attack-keywords.ts:30`: tokenise `special_rules` on `,`/`;` and compare whole tokens when the switch is off.
- **Re-baseline**: faithful unchanged (`test/rules-kernels.test.ts`, `test/weapons-gut-ports.test.ts`). Add fixed-mode `keyword-token-match` ("Blastajet", "balance"). No recording should move (latent).
- **Owner**: Y4. **Risk**: L — latent with shipped data. **Wave**: 1

#### #4 / D-PARSE-1 (#11) — `_parse_dice_notation` / `_parse_damage` mis-parse "2D6+2", "D3+1", "2D6"
- **Rule**: 01.05 "D6+1, 2D6+3 … Roll the stated number of dice and add the stated value" (txt:184-185).
- **Class**: port note (no action) — dead code in the game (the list says so); only display parsing.
- **Fix (web)**: `src/weapons/parse.ts:30-35` `parseDiceNotation`: if ever used, parse `NdM+K` fully behind the switch; otherwise none.
- **Re-baseline**: `test/rules-kernels.test.ts` (parseDiceNotation cases) stays faithful; none else.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### #5 / D-DICE-1 (#9) — `roll_variable_characteristic` does not roll NdN+M / ND3 / unknown notation
- **Rule**: 01.05 dice notation "2D6, 3D6 … roll the stated number … add" and "D6+1, 2D6+3" (txt:180-185).
- **Class**: rules bug (shipped: Ghazghkull "Mork's Roar – Point Blank" A 2D6+2 → 262 attacks; Stompa "Supa-gatler – Point Blank" A 3D6+3 → 363)
- **Fix (web)**: `src/rules/dice.ts` `rollVariableCharacteristic` (defect note :105): parse `N?D(3|6)(+K)?` and roll N dice (D3 = ceil(D6/2)) when the switch is off; "XD6"/"D4" (#5) should raise or roll, not `to_int`.
- **Re-baseline**: faithful: `test/rules-kernels.test.ts:121` ("D-DICE-1 pinned"), `test/weapons-gut-ports.test.ts`, `test/effects-modifiers-goldens.test.ts`. Add fixed-mode `dice-ndm-rolls`. 35 fixtures carry a Point Blank profile; recordings that FIRE it need fixed-mode re-record (which ones fire it: not checked); sim scenarios-ai-expected.json may move.
- **Owner**: Y4. **Risk**: H — 262/363 attacks is game-breaking when fired; RNG stream changes. **Wave**: 3

#### D-DICE-2 (#10) — "1.5" → 1
- **Rule**: n/a — no 11e characteristic is fractional (01.05, txt:172-185); a data-format guard.
- **Class**: data defect (latent)
- **Fix (web)**: `src/rules/dice.ts` `rollVariableCharacteristic`: reject non-integer non-dice strings (log + 1) behind the switch, or leave.
- **Re-baseline**: none (no shipped value; rules-kernels pins Godot's 1 in faithful mode).
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### I-6 (#6) — Conversion X+ crit threshold taken once from the closest model
- **Rule**: Conversion is a weapon ability (40k/data/40kdc/abilities.json id `conversion`); its codex text is not in .llm/codex_11e_wahapedia (not found). Per attack judgement as the list states.
- **Class**: rules bug (latent: no Conversion weapon in 40k/armies/*.json)
- **Fix (web)**: `src/rules/thresholds.ts` `getCriticalHitThreshold` (:271-282): return per-model thresholds (distance per attacking model) and let `src/attack/ranged.ts` apply per die, when the switch is off.
- **Re-baseline**: faithful: `test/effects-modifiers-goldens.test.ts`, `test/targeting-goldens.test.ts` unchanged. Add fixed-mode `conversion-per-attack`. None else.
- **Owner**: Y4. **Risk**: L — latent. **Wave**: 1

#### #7 / D-ENV-1 (#19) — ANTI attached-unit keyword union only when CharacterAttachmentManager exists; reads live state
- **Rule**: 19.03 "An attached unit has all of the keywords of all of its component units" (txt:3134-3136).
- **Class**: already fixed / not copied — the port always unions (live-game behaviour) and reads `board` (= live state at every game call site), `src/rules/thresholds.ts:198-210`, `src/attack/env.ts:55`.
- **Fix (web)**: none; drop the faithful note when Godot retires.
- **Re-baseline**: none.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### B-8 (#8) — 11e attack path never reads effect_reroll_saves / effect_plus_damage; ranged never reads effect_crit_hit_on
- **Rule**: 05.03 save rolls / 05.04 damage are what those effects modify (txt:783-841); the sources are stratagem texts parsed in `src/data/stratagems/parse.ts:428/436` (which shipped stratagems produce them: not checked).
- **Class**: rules bug
- **Fix (web)**: read `FLAG_REROLL_SAVES` in `src/damage/allocation-11e.ts` save rolls, `FLAG_PLUS_DAMAGE` (pass `plus_damage`, already an option at :58/:143) and `getEffectCritHitOn` in `src/attack/ranged.ts` as `src/attack/melee.ts:350` does; gated by the switch.
- **Re-baseline**: faithful attack goldens (`test/attack-goldens-11e.test.ts`, `test/attack-pipeline-goldens.test.ts`) unchanged. Add fixed-mode `effects-consumed-11e`. Replays where such an effect is active (Ork WAAAGH! keeps `effect_crit_hit_on` in `src/codex/orks/army-rules.ts:58`) need fixed-mode re-record.
- **Owner**: Y4 (with C1 for the effect vocabulary). **Risk**: M — re-enables dormant effects. **Wave**: 3

#### D-CAT-1 (#12) — legacy WEAPON_PROFILES ids shadow datasheet weapons
- **Rule**: n/a — profile lookup; datasheets define weapons (02.04, txt:234).
- **Class**: rules bug (latent: recorded games use typed ids such as `boltgun_ranged`; no replay fixture has `"weapon_id":"slugga|shoota|choppa|boltgun|flamer"`)
- **Fix (web)**: `src/weapons/catalog.ts` `getWeaponProfile` (:213-222): look up the board first, the legacy table only as fallback, when the switch is off.
- **Re-baseline**: faithful: `test/weapons-gut-ports.test.ts`, `test/attack-gut-ports.test.ts` unchanged; add fixed-mode `catalog-board-first`. None else expected.
- **Owner**: C1. **Risk**: L. **Wave**: 1

#### D-CAT-2 (#13) — `get_weapon_profile` returns the first matching weapon of the first unit
- **Rule**: 02.04 each datasheet's weapon profile is its own (txt:234); n/a otherwise.
- **Class**: rules bug (same-typed-id weapons on different datasheets share one profile; which shipped pairs differ: not checked)
- **Fix (web)**: `src/weapons/catalog.ts` `boardWeaponFor` (:236-261) — prefer the attacking unit's own `meta.weapons` (needs a unit id parameter threaded through `getWeaponProfile` callers); cross-cutting.
- **Re-baseline**: faithful `test/rules-kernels.test.ts:399` ("mega board … D-CAT-2") unchanged; add fixed-mode per-unit lookup test. If any recorded matchup has a colliding id with different stats, replays / attack goldens need fixed-mode re-record.
- **Owner**: C1. **Risk**: H — signature change across every profile caller. **Wave**: 3
- **Done (C1, wave 13, b06d37524)**: behind the switch. The lookup resolves from the attacking unit's own `meta.weapons`, then its attached characters', then the board scan; the owner is a dynamic scope (`withWeaponOwner`) around the attack / preview / validate / hazardous / targeting entry points. Test `engine/test/catalog-fixed-w13.test.ts`.

#### D-CAT-3 (#14) — a query appends keywords into a weapon's empty `keywords` array
- **Rule**: n/a — data mutation by a read.
- **Class**: data defect (latent: no shipped army has the key)
- **Fix (web)**: `src/weapons/catalog.ts:90/:174`: build into a fresh array when the switch is off.
- **Re-baseline**: none (`src/rules/targeting.ts:115/:324` and `src/attack/overwatch.ts:525` memo notes rely on the append being idempotent — keep them valid).
- **Owner**: C1. **Risk**: L. **Wave**: 1

#### D-CAT-4 (#15) — profile `attacks` / `damage` ints for "2D6+2" → 262, "2D6" → 26
- **Rule**: 01.05 (txt:180-185); rolls use `*_raw`, so no roll is wrong.
- **Class**: AI decision quality — the ints feed auto picks (e.g. Firing Deck pick, `src/phases/shooting/firing-deck.ts` via `fdNumericRank`); other readers not traced.
- **Fix (web)**: `src/weapons/catalog.ts` (note :22) — average with the fixed parser of #5 when the switch is off.
- **Re-baseline**: faithful `test/weapons-gut-ports.test.ts` / `test/rules-kernels.test.ts` unchanged; picks that read the int may change in recordings (not traced).
- **Owner**: C1. **Risk**: L. **Wave**: 4
- **Done (C1, wave 13, b06d37524)**: behind the switch. A variable stat is valued at ceil((min+max)/2) of its dice range ("2D6+2" → 9). Test `engine/test/catalog-fixed-w13.test.ts`.

#### D-CAT-5 (#16) — AP "2" (no sign) is +2 in profiles, −2 in `_parse_ap_value`
- **Rule**: 02.04 AP is a worsening of the save (05.04 "modifying the result by the attacking weapon's AP", txt:836-841).
- **Class**: data defect (latent; shipped AP strings carry a sign — not exhaustively checked)
- **Fix (web)**: `src/weapons/catalog.ts` (note :24): treat an unsigned AP as negative, like `parseApValue`.
- **Re-baseline**: none (add a fixed-mode unit case).
- **Owner**: C1. **Risk**: L. **Wave**: 4
- **Done (C1, wave 13, b06d37524)**: behind the switch. An unsigned AP "2" is read as -2. Test `engine/test/catalog-fixed-w13.test.ts`.

#### D-CAT-6 (#17) — `get_unit_melee_weapons` keys models "m<index>"
- **Rule**: n/a — internal key.
- **Class**: port note (no action) — consumers read it by index consistently (`src/phases/fight/flow.ts:778/815` `meleeByIndex`, `src/phases/fight/validate.ts:92`).
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: C1. **Risk**: L. **Wave**: 4

#### D-DMG-1 (#20) — pool mortal wounds can hit a CHARACTER before the bodyguard
- **Rule**: 06.02 "If a non-CHARACTER model in that unit has lost one or more wounds, you must select that model. Otherwise … non-CHARACTER models" (txt:1037-1056).
- **Class**: rules bug
- **Fix (web)**: `src/damage/mortal-wounds.ts` (:35, pool allocation): use the 06.02 order (`apply_mortal_wounds_to_unit`'s) when the switch is off; reached by Deadly Demise (`src/damage/deadly-demise.ts:9`), emergency disembark hazards, stratagem MW.
- **Re-baseline**: faithful: `test/damage-allocation*.test.ts`, `test/phase-deadly-demise.test.ts` (godot-phase-deadly-demise.json.gz) unchanged. Add fixed-mode `mortal-wounds-0602-order`. Replays with Deadly Demise / Explosives / Crushing Impact into attached units: fixed-mode re-record.
- **Owner**: Y4. **Risk**: M. **Wave**: 3
- **Done (C1, wave 13, b06d37524)**: behind the switch. Mortal wounds use the 06.02 order (`applyMortalWounds11e`: a wounded non-CHARACTER model first, a CHARACTER last). Test `engine/test/damage-fixed-w13.test.ts`.

#### D-DMG-2 (#21) — melta budget differs between the batch and the auto path
- **Rule**: 24.25 "add X to that weapon's D characteristic" for every attack while within half range (txt:3833-3847); 24.10 DW mortal wounds "equal to the D characteristic" (txt:3664-3676) — so devastating crits also get melta.
- **Class**: rules bug (batch path `resolve_allocation_batch_11e` omits devastating crits)
- **Fix (web)**: `src/damage/allocation-11e.ts:423`: spread the budget over every wound incl. devastating crits (auto-path behaviour) when the switch is off.
- **Re-baseline**: faithful: `test/damage-allocation-goldens.test.ts` (godot-allocation-damage-goldens.json.gz), `test/snap-human-saves.test.ts` unchanged. Add fixed-mode `melta-budget-devastating`. Batch path is the human / interactive one: AI recordings (auto path) unaffected.
- **Owner**: Y4. **Risk**: L. **Wave**: 2
- **Done (C1, wave 13, b06d37524)**: behind the switch. The melta budget counts devastating-wound crits too. Test `engine/test/damage-fixed-w13.test.ts`.

#### D-DMG-3 (#22) — CAREEN! moves models / erases flags without diffs
- **Rule**: n/a — diff / undo / network integrity (the CAREEN! rule itself is codex).
- **Class**: already fixed / not copied — the port reports the writes as diffs (`careenWrites`, `src/damage/deadly-demise.ts:13`, `src/damage/destruction.ts:185`); only the in-place write on env.state remains.
- **Fix (web)**: none needed for rules; optionally stop the in-place write.
- **Re-baseline**: none (`test/damage-destruction.test.ts`, `test/phase-deadly-demise.test.ts`).
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### D-DMG-4 (#23) — kill scan once-per-phase guard differs (Shooting re-reports a revived unit, Fight does not)
- **Rule**: 24.08 / destruction triggers fire "Each time a model … is destroyed" (txt:3670-3680); no once-per-phase limit.
- **Class**: rules bug (Fight path)
- **Fix (web)**: `src/damage/destruction.ts:135` / `src/phases/fight/kill.ts:62`: `forgetRevived: true` in Fight when the switch is off.
- **Re-baseline**: faithful `test/damage-kill-scan.test.ts` unchanged; add fixed-mode revived-unit-in-fight case. Replays with a revived-then-killed unit in Fight (rare): re-record if any.
- **Owner**: Y6. **Risk**: L. **Wave**: 2

#### R1 — 10e 2" pivot cost charged on pile-in / consolidation
- **Rule**: 03.01 "rotating a model does not count towards the distance it has moved" (txt:405-408).
- **Class**: rules bug
- **Fix (web)**: `src/rules/movement.ts` `fightPivotCostForModel` / `fightEffectiveMoveCap` (:99/:122) AND the unmarked live copy `src/phases/fight/validate.ts:247-292` (`pivotCost`): 0 when the switch is off.
- **Re-baseline**: faithful: `test/movement-fight-goldens.test.ts` (godot-movement-fight-goldens.json.gz), `test/movement-fight-gut-ports.test.ts:389` unchanged. Add fixed-mode `fight-move-no-pivot-cost`. Recorded moves only become more permissive: replays should still validate (not run).
- **Owner**: Y6. **Risk**: L. **Wave**: 2

#### R2 — charge path distance measures 0" for [x, y] array points
- **Rule**: 11.04 "MAXIMUM DISTANCE: Charge roll" (txt:1640-1641).
- **Class**: rules bug (live Charge phase validator shares it: `src/rules/charge.ts:31`)
- **Fix (web)**: `src/rules/charge.ts` `distancePolylineInches` (:79) and the 2.14 validator (:1013): accept [x, y] arrays as points when the switch is off; `src/preview/charge.ts:93` keeps its own measure.
- **Re-baseline**: faithful `test/movement-fight-goldens.test.ts`, `test/movement-fight-gut-ports.test.ts`, charge goldens unchanged. Add fixed-mode `charge-distance-array-paths`. Every recorded AI / network charge payload starts being distance-checked: run the replay corpus in fixed mode; any over-long recorded charge needs re-record.
- **Owner**: Y5. **Risk**: M — first real distance gate on AI / web charges. **Wave**: 3
- **Done (wave 13, Y5):** `src/rules/charge.ts chargePathInches` behind `!godotDefect(ctx,'R2')` at validateChargePaths and validateChargeMovementConstraints; in FIXED_DEFECT_IDS. Test `engine/test/charge-distance-array-paths.test.ts` (both profiles). Re-baseline: see the wave-13 report.

#### R3 — Godot test expects the 10e 1" band (test only)
- **Rule**: 03.04 engagement range "within 2" horizontally" (txt:542-544).
- **Class**: port note (no action) for web — the Godot test `40k/tests/test_b2b_rules_standalone_check.gd` is wrong, not the engine.
- **Fix (web)**: none; update the Godot test (Godot side, frozen-oracle owner).
- **Re-baseline**: none.
- **Owner**: Y5 (R1 if the Godot test tree is theirs). **Risk**: L. **Wave**: 4

#### R4 — objective consolidation with no objective selected raises a Godot script error
- **Rule**: 12.08 Objective Consolidation "select one of those objectives" (txt:1942-1975).
- **Class**: port note (no action) — the port returns false (`src/rules/movetypes/fight-moves.ts:270`), Godot's verdict without its error; false is the correct answer for an unselected mode.
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: Y6. **Risk**: L. **Wave**: 4

#### R5 — PURGATION RUN does not stop an 11e charge declaration
- **Rule**: Space Marines Land Speeder "Purgation Run": "This unit is not eligible to declare a charge until the end of the turn." (.llm/codex_11e_wahapedia/space-marines/wahapedia/Datasheets_abilities.csv).
- **Class**: rules bug (SM codex)
- **Fix (web)**: `src/rules/movetypes/charge-move.ts:88-91`: `ctx.codex.any('blocks_charge', …)` (all modules) when the switch is off.
- **Re-baseline**: faithful `test/codex-framework.test.ts` ("GODOT DEFECT R5") unchanged; add fixed-mode Land Speeder case. replay-astartes games where a Land Speeder used Purgation Run then charged (unlikely): check.
- **Owner**: Z5. **Risk**: L. **Wave**: 2

#### R6 — restrict_fight_candidates hook kind (registry)
- **Rule**: n/a — hook registry kind.
- **Class**: already fixed / not copied — generator override makes it `fold` (foldArg 1); `src/rules/fight-sequencer.ts:16` folds.
- **Fix (web)**: none.
- **Re-baseline**: none (`test/codex-framework.test.ts:354-356`).
- **Owner**: C1. **Risk**: L. **Wave**: 4

#### D-TGT-1 (#24) — `explain_target_ineligibility` does not mirror `get_eligible_targets`
- **Rule**: n/a — explanation text for the overlay (UI); the list itself is the gate.
- **Class**: UI-only
- **Fix (web)**: `src/rules/targeting.ts:566` `explainTargetIneligibility`: apply the Hunter filter, the [CLOSE-QUARTERS] relaxation and weapon-bearer measurement as the list does, behind the switch.
- **Re-baseline**: faithful `test/targeting-goldens.test.ts` (godot-targeting-goldens.json.gz), `test/targeting-gut-ports.test.ts` unchanged; add fixed-mode invariant test (explain == "" iff listed).
- **Owner**: Y4. **Risk**: L. **Wave**: 4
- **Done (C1, wave 13, b06d37524)**: behind the switch. The explanation mirrors `getEligibleTargets` ("" for a listed target; for an unlisted one the list's own Hunter filter and [CLOSE-QUARTERS] relaxation). Test `engine/test/targeting-fixed-w13.test.ts`.

#### D-TGT-2 (#25) — Pistol / Big Guns Never Tire gates read `flags.in_engagement`, not geometry
- **Rule**: 03.04 engaged = within engagement range (txt:542-552); 10.06 eligibility "Engaged" (txt:1522-1524).
- **Class**: rules bug (suspected; whether the flag and geometry disagree in a live phase: not verified)
- **Fix (web)**: `src/rules/targeting.ts:29` / `src/validate/shoot.ts:8`: use `isUnitEngaged` (`src/rules/engagement.ts:267`) when the switch is off.
- **Re-baseline**: faithful targeting goldens unchanged; add fixed-mode stale-flag case. Recordings move only if flag != geometry ever occurred (unknown).
- **Owner**: Y4. **Risk**: M — suspected only. **Wave**: 2
- **Done (C1, wave 13, b06d37524)**: behind the switch. Engagement is read from the board (`isAttachedUnitEngaged`); snap-shooting copies carry `snap_unengaged`. Test `engine/test/targeting-fixed-w13.test.ts`.

#### D-TGT-3 (#26) — 10e "target engaged with friendly units" gate still applied at 11e
- **Rule**: 04.02 target must be "Unengaged" unless otherwise stated (txt:638-642); 10.06 "Models in your unit can target enemy units your unit is engaged with" (txt:1530-1531); 17.03 engaged M/V targetable (txt:2898-2906).
- **Class**: rules bug — redundant for normal shooting, but too strict in close-quarters shooting when the target is also engaged with another friendly unit (`isTargetInFriendlyEngagement` excludes only the shooter, `src/rules/engagement.ts:251`).
- **Fix (web)**: `src/rules/targeting.ts` / `src/validate/shoot.ts`: drop the gate (the 11e shooting types' `target_allowed` already enforce 04.02 / 17.03) when the switch is off.
- **Re-baseline**: faithful targeting goldens unchanged; add fixed-mode CQ multi-engagement case. Replays: AI target lists may grow in multi-unit melees — fixed-mode re-record if any differ.
- **Owner**: Y4. **Risk**: M. **Wave**: 3
- **Done (C1, wave 13, 49158a4cf)**: behind the switch, narrowed to 10.06. The gate is waived only when the shooter is engaged and the target is within its engagement range; for an unengaged shooter it stays (04.02 Unengaged). Tests `engine/test/targeting-fixed-w13.test.ts`; game e2e `apps/game/e2e/w13-targeting.ts`.

#### D-VS-1 (#27) — per-model Pistol exclusivity still enforced at 11e
- **Rule**: 24.07 "When using another shooting type, for each model (excluding MONSTER/VEHICLE models), you can only select one of …" CQ weapons or other ranged weapons (txt:3659-3665); 24.27 [PISTOL] = [CLOSE-QUARTERS] (txt:3834-3840).
- **Class**: Godot-intended (not a bug) — the exclusivity is 11e law; the real gap is the inverse: `isPistolWeapon` (`src/weapons/keywords.ts:58-65`) tests PISTOL only, so a [CLOSE-QUARTERS] gun is "non-pistol" here.
- **Fix (web)**: `src/validate/shoot.ts:158-180`: count PISTOL or CLOSE-QUARTERS (incl. codex grant) as the CQ category when the switch is off; skip in close-quarters shooting.
- **Re-baseline**: none pinned beyond validate tests; add fixed-mode CQ+bolter rejection case.
- **Owner**: Y4. **Risk**: L. **Wave**: 2
- **Done (Y4 dea9bf467)**: behind the switch, with a fixed-mode test.
- **Second site (C1, wave 13)**: the same PISTOL-only test at the shooter gate, `ShootingPhase.canUnitShoot` (`_can_unit_shoot`): an engaged non-MONSTER/VEHICLE unit with only [CLOSE-QUARTERS] weapons (the 11e Ork Slugga) was never offered SELECT_SHOOTER. Fixed under the same switch: any [CLOSE-QUARTERS] / [PISTOL] weapon or a codex close-quarters grant (10.06). Tests: `engine/test/shooting-fixed-w13-dvs1.test.ts`; game e2e `apps/game/e2e/w13-targeting.ts` (vs1 cases).

#### NC-LOS — LoS memo key precision (not copied)
- **Rule**: n/a — cache key.
- **Class**: already fixed / not copied (TS keys exact numbers).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### HS-O — Assault-type hook site consults only SWArmyRules11e (session O finding)
- **Rule**: 10.05 eligibility "Has one or more [ASSAULT] weapons" (txt:1506-1509).
- **Class**: port note (no action) here — tracked as its own ID **C1-1** (def-union.md:288, another slice); `src/rules/shootingtypes/assault.ts` keeps Godot's per-site subset.
- **Fix (web)**: see C1-1. **Re-baseline**: see C1-1.
- **Owner**: C1. **Risk**: L. **Wave**: 4

#### U1 — codex dice helpers fall back to unseeded `randi_range`
- **Rule**: n/a — RNG plumbing.
- **Class**: port note (no action) — not copyable; `src/codex/common.ts` `needRng` throws without an RNG (:16, :538; `src/codex/orks/stratagems/movement.ts`).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: C1. **Risk**: L. **Wave**: 4

#### U2 — `OrkCodexCommon.is_on_battlefield` does not require a placed model
- **Rule**: n/a — "on the battlefield" helper (latent: a deployed unit always has positions).
- **Class**: rules bug (latent)
- **Fix (web)**: `src/codex/common.ts:195` `isOnBattlefield` (ORK_COMMON): require a positioned model like `isOnBattlefieldPlaced` when the switch is off.
- **Re-baseline**: none (`test/codex-framework.test.ts` pins the faithful shape).
- **Owner**: Z1. **Risk**: L. **Wave**: 1
- **Done (Z1, wave 13)**: behind the switch. `isOnBattlefield(u, board?)`: with `board` and U2 fixed there, an alive positioned model is also required; every Ork codex call site passes its state (65 sites). Test `engine/test/godot-defect-u2.test.ts` (Try Dat Button! eligibility of a deployed, unplaced Deff Dread).

#### U3 — Ork vs Custodes ability-name folds differ (backticks / "…")
- **Rule**: n/a — name normalisation.
- **Class**: data defect (latent: no shipped ability name has either character)
- **Fix (web)**: `src/codex/orks/abilities.ts:71` `fold` / `src/codex/custodes/index.ts` `fold`: one shared fold when the switch is off.
- **Re-baseline**: none.
- **Owner**: Z1 (with Z3). **Risk**: L. **Wave**: 4
- **Done (Z1, wave 13)**: behind the switch. One shared fold, `codex/common.ts foldAbilityName` (the Ork shape: backticks dropped like apostrophes — the reading chosen, since a backtick in a printed name stands for an apostrophe); Ork `fold` delegates to it (byte-identical); Custodes `has(u, slug, board?)` uses it when U3 is fixed in `board`. Test `engine/test/godot-defect-u3.test.ts` ("Seeker`s Instincts").

#### REG-U — registry kinds for FNP (`min_positive`) and `allocated_damage` (`pipe`)
- **Rule**: n/a — registry fix, not a Godot defect.
- **Class**: already fixed / not copied (`web/packages/engine/scripts/gen-codex-hooks.ts` OVERRIDES).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: C1. **Risk**: L. **Wave**: 4

#### PN-2.1 — session I's JS-case / `\s` copies vs Godot string semantics
- **Rule**: n/a.
- **Class**: port note (no action) — kept copies use Godot semantics (`src/data/godot-string.ts`, `WS`).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: C1. **Risk**: L. **Wave**: 4

#### D-STRAT-1 — INSANE BRAVERY cannot target / be used by a battle-shocked unit at 11e
- **Rule**: 01.07 battle-shocked: "Its controlling player cannot target that unit with stratagems (15)" (txt:212-219); 15.04 has no exemption clause (txt:2694-2711). 08.03 rolls battle-shocked units each turn (txt:1242-1255).
- **Class**: Godot-intended (not a bug) by the literal 11e text — Godot's exemption code is dead (`insane_bravery` vs resolved `insane_bravery_11e`). Needs a rules call before "fixing".
- **Fix (web)**: `src/stratagems/validate.ts:303-315`: either compare the resolved 11e id (restore the exemption) or delete the dead exemption; gate on the switch.
- **Re-baseline**: faithful `test/stratagems-godot-ports.test.ts` unchanged. insane_bravery appears in 95 fixtures (replay-coverage etc.); allowing it on shocked units changes offers → AI recordings need fixed-mode re-record if the exemption is restored.
- **Owner**: Y2. **Risk**: M — rules interpretation. **Wave**: 3
- **Done (Y2 3ea301bf)**: no switch. The two dead `insane_bravery` exemptions are removed (resolveCoreId always gives `insane_bravery_11e`), with a 01.07 comment recording the ruling. D-STRAT-1 leaves GODOT_DEFECT_IDS on Y2's branch.

#### D-STRAT-2 — CRUSHING IMPACT recorded under `tank_shock` with the 10e cost
- **Rule**: 15.01 "Each player cannot use the same stratagem more than once in the same phase" (txt:2495-2499); 15.06 1CP (txt:2673-2697).
- **Class**: rules bug
- **Fix (web)**: `src/stratagems/core/charge-fight.ts:271-279` `executeTankShock`: record the use under the resolved id `crushing_impact` with its 11e cost (as `executeGrenade` records `explosives`) when the switch is off.
- **Re-baseline**: faithful `test/charge-phase.test.ts` ("GODOT DEFECT D-STRAT-2") unchanged. 15 replay fixtures use `tank_shock` (e.g. replay-coverage g103/g113/g125, replay-astartes g33/g39): usage-history state changes → fixed-mode re-record.
- **Owner**: Y5. **Risk**: M. **Wave**: 3
- **Done (wave 13, Y5):** behind `!godotDefect(ctx,'D-STRAT-2')` in `executeTankShock`; in FIXED_DEFECT_IDS. Test `engine/test/crushing-impact-usage.test.ts` (both profiles). Re-baseline: see the wave-13 report.

#### D-STRAT-3 — 11e CRUSHING IMPACT with no MW falls through to the 10e Bully Boyz sweep and rolls again
- **Rule**: 15.06: one roll of T dice (txt:2688-2697).
- **Class**: rules bug.
  - **Port gap fixed 2026-12-23 (C1).** The web engine used to throw UnportedRuleError on this path, where Godot plays on.
  - The fall-through is now ported Godot-faithfully: `stratagems/apply.ts` sweep case "CRUSHING IMPACT" → `damage/mortal-wounds.ts resolveKrunchinDescent`.
  - Oracle: `40k/tools/parity/export_crushing_impact_goldens.gd` → `test/fixtures/godot-crushing-impact-goldens.json.gz`, checked by `test/crushing-impact-goldens.test.ts`. 80 cases (16 fall-throughs) match on diffs and RNG counter.
  - The 11e EXPLOSIVES / CRUSHING IMPACT resolvers now roll on a copy, as Godot's `create_snapshot()` does. They used to write the target's wounds into `state` in place.
- **Fix (web)**: `src/stratagems/apply.ts`. When the switch is off, stop after the 11e resolution, with no second roll.
- **Re-baseline**: `crushing-impact-goldens.test.ts` stays faithful. Add a fixed-mode `crushing-impact-no-reroll` test: the 16 fall-through counters give `[]` and one RNG draw.
- **Owner**: Y5. **Risk**: L. **Wave**: 1

#### D-STRAT-4 — EXPLOSIVES paid with the 10e GRENADE cost, logged / tracked as `grenade`
- **Rule**: 15.05 EXPLOSIVES 1CP (txt:2651-2670).
- **Class**: rules bug (latent: same cost today); the use is already recorded under `explosives`.
- **Fix (web)**: `src/stratagems/core/shooting-command.ts:116-122` `executeGrenade`: read the cost from the `explosives` entry (pins nothing); leave the `grenade` active-effect / log id (renaming it changes hashed state in 36 fixtures).
- **Re-baseline**: none for the cost-only fix.
- **Owner**: Y4. **Risk**: L. **Wave**: 1

#### X1 (#28) — auto ranged path never applies XENOS HUNTER
- **Rule**: XENOS HUNTER (Inquisitor Draxus, +1 to hit vs non-IMPERIUM/CHAOS — 40k/autoloads/RulesEngine.gd:2721); codex text not in .llm/codex_11e_wahapedia (not found).
- **Class**: rules bug (latent: no 40k/armies/*.json has Xenos Hunter)
- **Fix (web)**: `src/attack/ranged.ts:500` (`path` branch): apply the staged path's XENOS HUNTER +1 in the auto path when the switch is off.
- **Re-baseline**: faithful 11e attack goldens unchanged; add fixed-mode case. No recording has the ability.
- **Owner**: Y4. **Risk**: L. **Wave**: 1

#### X2 (#29) — overwatch fallback computes `wound_modifier` but never applies it
- **Rule**: 05.02 wound roll with modifiers (txt:755-777); 15.09 snap shooting resolves "as described in Making Attacks (04)" (txt:2749-2756).
- **Class**: rules bug
- **Fix (web)**: `src/attack/overwatch.ts:140`: apply the modifier, or route the fallback to the 11e snap path (see X3), when the switch is off.
- **Re-baseline**: faithful `test/movement-overwatch-godot-goldens.test.ts`, `test/attack-pipeline-paths.test.ts`, attack pipeline goldens unchanged. Recordings with FIRE OVERWATCH fallback / CALL DAT DAKKA?: fixed-mode re-record.
- **Owner**: Y4 (Z2 for CALL DAT DAKKA?). **Risk**: M. **Wave**: 3

#### X3 (#30) — overwatch fallback resolves damage the 10e way at 11e
- **Rule**: 05.03 groups / allocation order (txt:783-803), 24.10 / 24.23 / 24.36 crit abilities, 24.12 FNP (txt:3725-3733), 13.08 cover worsens BS (txt:2278-2290).
- **Class**: rules bug
- **Fix (web)**: `src/attack/overwatch.ts:196`: when the switch is off, build `build_snap_assignments_11e` and resolve through `resolve_shoot` (the rules-correct 11e snap path) instead of the 10e per-wound loop.
- **Re-baseline**: same files as X2; add fixed-mode `overwatch-fallback-11e`. Replays using the fallback: fixed-mode re-record.
- **Owner**: Y4. **Risk**: M — whole path swap. **Wave**: 3

#### X4 (#31) — below-half +A variant reads the LIVE GameState
- **Rule**: Custodes AVENGE THE FALLEN: "below starting strength … +2 A" (.llm/codex_11e_wahapedia/custodes/RULES.md:167); the flag is the generic MA-29 below-half variant.
- **Class**: rules bug (snapshot/live mismatch)
- **Fix (web)**: `src/attack/melee.ts:189`: evaluate below-half on the resolving board when the switch is off.
- **Re-baseline**: faithful attack goldens unchanged; at game call sites board == live state, so recordings should not move (not run).
- **Owner**: Y6. **Risk**: L. **Wave**: 2

#### X5 (#32) — 10e `has_cover` reads `board.terrain_features` (absent in game states)
- **Rule**: 13.08 (txt:2278-2290); 11e saves ignore the flag.
- **Class**: UI-only (display flag in `model_save_profiles[].has_cover`)
- **Fix (web)**: `src/attack/save-data.ts:66`: compute from `board.board` terrain or drop the field, behind the switch.
- **Re-baseline**: save-data goldens that carry `has_cover` (snap-human-saves, allocation goldens) stay faithful; add fixed-mode check.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### X6 (#33) — swing-back writes `alive` / `fought_this_phase` without diffs
- **Rule**: 12.04 each unit fights once (txt:1819-1859); n/a for the diff part.
- **Class**: rules bug — `fought_this_phase` never reaches the game state through the changes (the port writes the board in place too, `src/attack/melee.ts:840`).
- **Fix (web)**: `src/attack/melee.ts:840`: emit the two writes as diffs when the switch is off.
- **Re-baseline**: replays with swing-back (`test/fight-gut-ports.test.ts`, `test/attack-pipeline-paths.test.ts`, fight segments) — hashes may change: fixed-mode re-record.
- **Owner**: Y6. **Risk**: M. **Wave**: 3

#### X7 (#34) — auto ranged "MELTA +X damage" log condition is a 10e leftover
- **Rule**: n/a — log text.
- **Class**: UI-only (cosmetic log)
- **Fix (web)**: `src/attack/ranged.ts:1197`: log from the 11e budget when the switch is off.
- **Re-baseline**: game-log goldens if any compare the line (`test/game-log.test.ts`: not checked).
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### REG-X1 — `anti_threshold` neutral 0 (should be 6)
- **Rule**: n/a — registry. **Class**: already fixed / not copied — resolved in `scripts/gen-codex-hooks.ts` OVERRIDES (first / neutral 6; def-union.md:245).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4

#### REG-X2 — `apply_hit_bits` / `apply_wound_bits` signature mismatch across codices
- **Rule**: n/a — registry. **Class**: already fixed / not copied — per-site `CodexHooks.foldOf` subsets (def-union.md:245).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4

#### REG-X3 — `allocated_damage` kind (Praesidium Shield + Refuse to Yield on one attack)
- **Rule**: n/a — registry. **Class**: already fixed / not copied — `pipe` per REG-U (def-union.md:64).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4

#### REG-X4 — `magna_pick_index` kind `sum`
- **Rule**: n/a — registry. **Class**: already fixed / not copied — first / neutral -1 (def-union.md:245, :275).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4

#### Y4-1 — `OrkAbilities11e.after_unit_shot` draws a seed for every army's shot
- **Rule**: n/a — RNG stream side effect; no rule outcome is wrong (dice stay uniform).
- **Class**: port note (no action) — keep until Godot retires; removing it only reshuffles every codex-free recording.
- **Fix (web)**: `src/phases/shooting/phase.ts:1782`: skip the extra `ctx.seeds.make()` when the switch is off (the Ork body in Z1's `postShotStep` likewise).
- **Re-baseline**: every codex-free bundle (test/fixtures/replay*, `test/replay-codex-free.test.ts`, `test/shooting-segments.test.ts`, `test/rng-seeds.test.ts`), sim scenarios-ai-expected.json, what-if hashes — all need fixed-mode re-record if fixed.
- **Owner**: Y4 (Z1 for the Ork body). **Risk**: H if touched (every hash). **Wave**: 4

#### Y4-2 — "remaining targets destroyed" branches skip the 13.09 HIDDEN `last_shot_idx` stamp
- **Rule**: 13.09 hidden only while "That model's unit did not make one or more ranged attacks during this turn or during the previous turn" (txt:2292-2298).
- **Class**: rules bug
- **Fix (web)**: `src/phases/shooting/interactive.ts:642` and `:723`: add the stamp the other completions add, when the switch is off.
- **Re-baseline**: interactive (sequential) path only — AI recordings use the atomic SHOOT; add fixed-mode `sequential-hidden-stamp`. `test/visibility-hidden-cache.test.ts` unchanged.
- **Owner**: Y4. **Risk**: L. **Wave**: 2

#### Y4-3 — sequential path drops [HAZARDOUS] for a weapon that caused no wounds
- **Rule**: 24.15 "after that unit has resolved all of its attacks, make a number of hazard rolls … equal to the number of [HAZARDOUS] weapons you selected" — regardless of wounds (txt:3733-3745).
- **Class**: rules bug
- **Fix (web)**: `src/phases/shooting/interactive.ts:698` `finishWeaponResolution`: keep `hazardous_weapons` pending when there are no wounds, when the switch is off.
- **Re-baseline**: interactive path only; add fixed-mode `sequential-hazardous-no-wounds`. AI recordings unaffected.
- **Owner**: Y4. **Risk**: L. **Wave**: 2

#### Y4-4 — kill scan runs after the completion check (credits land in CHARGE)
- **Rule**: 24.08 Deadly Demise "Each time a model in this unit is destroyed … roll one D6" at once (txt:3670-3680); kills belong to the phase they happen in.
- **Class**: rules bug
- **Fix (web)**: `src/phases/shooting/index.ts:104` `afterAction` / `src/core/pipeline.ts:135`: run the kill scan before the completion check when the switch is off.
- **Re-baseline**: replay bundles record the credit at the next hash point (test/fixtures/replay*, `test/replay-phase-completions.test.ts`, `test/shooting-segments.test.ts`): fixed-mode re-record; secondary scoring may move.
- **Owner**: Y4 (C1 for the pipeline hook). **Risk**: M. **Wave**: 3

#### Y4-5 — AI auto-saves detach a wiped bodyguard on the LIVE state, not the working board
- **Rule**: 19.01 "An attached unit is a single unit for all rules purposes" (txt:3094-3100); detachment is Godot's model, not a 11e rule.
- **Class**: rules bug (state ordering)
- **Fix (web)**: `src/phases/shooting/phase.ts:1506`: run `checkBodyguardDestroyed` against `work` when the switch is off.
- **Re-baseline**: AI auto-save path is in every AI recording where a bodyguard is wiped mid-batch: fixed-mode re-record (count not checked).
- **Owner**: Y4. **Risk**: M. **Wave**: 3

#### Y4-6 — `_fd_numeric_rank` ranks the averaged damage int, not the dice string
- **Rule**: 24.14 the player selects the weapon (txt:3705-3724); the auto pick is policy.
- **Class**: AI decision quality (only the Godot comment is wrong; behaviour is consistent)
- **Fix (web)**: `src/phases/shooting/firing-deck.ts:122-160` `pickFiringDeckWeapon`: rank by dice string if desired; better: let the AI choose.
- **Re-baseline**: `test/shooting-firing-deck.test.ts` faithful; recordings with an Ork firing deck change pick if fixed (re-record).
- **Owner**: Y4 (AI1 for the choice). **Risk**: L. **Wave**: 4

#### Y4-7 — FiringDeckDialog counts selections; auto plan charges MEGA ARMOUR / JUMP PACK 2 slots
- **Rule**: 24.14 "Select up to X models embarked within this TRANSPORT" (txt:3713-3719) — counts models, so the DIALOG matches 11e and the auto plan's 2-slot cost (`firing-deck.ts:67-109`) is the deviation (unless a datasheet says otherwise: not found).
- **Class**: rules bug (in the auto plan; needs a rules call)
- **Fix (web)**: `src/phases/shooting/firing-deck.ts:89-92`: slot cost 1 when the switch is off.
- **Re-baseline**: `test/shooting-firing-deck.test.ts` faithful; Battlewagon / Ork firing-deck recordings carrying MEGA ARMOUR passengers change loans: fixed-mode re-record.
- **Owner**: Y4. **Risk**: M. **Wave**: 3
- **Done (Y4 dea9bf467)**: behind the switch, with a fixed-mode test.

#### Y4-8 — `validate_loaded_state` attribute access on a missing key
- **Rule**: n/a — save/load robustness.
- **Class**: already fixed / not copied — Godot errors; the port reads "" and returns false (`src/phases/shooting/queries.ts:319`).
- **Fix (web)**: none. **Re-baseline**: none (`test/shooting-queries.test.ts`).
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### Y4-9 — COMPLETE_SHOOTING_FOR_UNIT can be listed twice
- **Rule**: n/a — offer list.
- **Class**: UI-only (duplicate offer; reachable in TS now that Y4-14 sets `awaiting_confirmation`)
- **Fix (web)**: `src/phases/shooting/queries.ts:115-121`: skip the second push when one is present, when the switch is off.
- **Re-baseline**: none pinned; a uniform random (SIM legal) policy weights the duplicate — sim hashes at that pause may move.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### Y4-10 — 10e mission actions call six MissionManager functions that do not exist
- **Rule**: n/a — 10e missions (Scorched Earth / The Ritual / Terraform) are not 11e content.
- **Class**: crash / stall (Godot "Nonexistent function"; the port throws UnportedRuleError, `src/phases/shooting/actions-11e.ts:20/:54`)
- **Fix (web)**: answer no options / refuse the action on those missions instead of throwing, or hide the missions, when the switch is off.
- **Re-baseline**: `test/shooting-actions-11e.test.ts` (UnportedRuleError expectation) faithful; add fixed-mode "no burn options".
- **Owner**: Y1. **Risk**: L. **Wave**: 1

#### Y4-11 — phase-flag clears / engagement flags written without diffs
- **Rule**: n/a — diff integrity.
- **Class**: already fixed / not copied — the port emits the same writes as diffs (`src/phases/shooting/phase.ts:12`, `:300`, `:349-363`).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### Y4-12 — range-indicator preview is range-only (no LoS, bonuses, Lone Operative, attached grouping)
- **Rule**: 04.02 visible + in range (txt:638-642); 24.24 Lone Operative (txt:3813-3820) — preview only.
- **Class**: UI-only
- **Fix (web)**: `src/preview/shooting.ts:506` `rangeBands`: reuse `getEligibleTargets` facts and scan every shooter model, when the switch is off.
- **Re-baseline**: `test/preview-shooting.test.ts` faithful; add fixed-mode preview test; board screenshots change.
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### Y4-13 — RESOLVE_SHOOTING offered and accepted at the sequential pause, re-rolling the attack
- **Rule**: 04.03 each weapon makes its attacks once (txt:663-694); re-rolling a resolved attack is not allowed (15.02 is the only full re-roll, txt:2651-2673).
- **Class**: rules bug (exploit; a driver without Godot's UI can loop)
- **Fix (web)**: `src/phases/shooting/queries.ts` (offer) + `_validate_resolve_shooting` copy: refuse while `sequential_pause` / staged pause is active, when the switch is off.
- **Re-baseline**: faithful `test/shooting-gut-ports.test.ts:176` ("GODOT DEFECT Y4-13"), `web/packages/whatif/test/exit.test.ts:58`, `whatif/scripts/exit/scenario.ts` unchanged; add fixed-mode refusal test. Godot recordings never reach it (atomic SHOOT).
- **Owner**: Y4. **Risk**: L. **Wave**: 1

#### Y4-14 — `awaiting_confirmation` never set (fixed, not copied)
- **Rule**: n/a — offer list.
- **Class**: already fixed / not copied (`src/phases/shooting/interactive.ts:440`).
- **Fix (web)**: none; not in the switch set (not copied).
- **Re-baseline**: none (`test/shooting-single-miss.test.ts` pins the fix).
- **Owner**: Y4. **Risk**: L. **Wave**: 4

#### Y4-N1 — Ork / Custodes / SW window follow-ups in SHOOTING (note)
- **Rule**: n/a. **Class**: port note (no action) — "No copied defect"; goldens godot-shooting-followups.json.gz exact.
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y4. **Risk**: L. **Wave**: 4

#### Y4-N2 — FIRE OVERWATCH queries run on a snapshot (engine fix, not a defect)
- **Rule**: n/a. **Class**: port note (no action) — engine now uses `structuredClone` as Godot does (`src/stratagems/core/overwatch.ts`, `src/stratagems/validate.ts`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4

#### Y3-1 — `if pos:` treats a model at (0, 0) as unpositioned
- **Rule**: n/a — position-presence test; every model on the battlefield has a position (03.02, txt:491-511).
- **Class**: rules bug (latent: no recorded game has a model at (0, 0))
- **Fix (web)**: `src/phases/movement/geometry.ts:6` and the 9 `isZeroV` callers in `src/phases/movement/*.ts`: test for null/absent instead when the switch is off.
- **Re-baseline**: none (no recording hits it); add fixed-mode origin-model test.
- **Owner**: Y3. **Risk**: L. **Wave**: 1

#### Y3-2 — undo-last-model-move drops the rotation-restore diff when the model has an original position
- **Rule**: n/a — undo affordance (03.01 rotation is free, txt:405-408).
- **Class**: UI-only (undo; staged moves live in `active_moves`, so the common case is invisible)
- **Fix (web)**: `src/phases/movement/moves.ts:703` `processUndoLastModelMove`: return the rotation-restore diff in both branches when the switch is off.
- **Re-baseline**: none pinned (traced, not run); add fixed-mode undo-rotation test.
- **Owner**: Y3. **Risk**: L. **Wave**: 4
- **Done (wave 13, Y3)**: `moves.ts processUndoLastModelMove` returns the rotation-restore diff in both branches behind `!godotDefect(ctx,'Y3-2')`. Test `engine/test/movement-undo-rotation-y3-2.test.ts` (faithful: the written turn stays; fixed: the undo restores it; fails without the fix). No baseline moved: the web board writes no rotation into the state before CONFIRM, so nothing observable changes for players.

#### Y3-3 — CONFIRM_UNIT_MOVE offered for moves that cannot validate
- **Rule**: 03.01 ending a move: coherency + After Moving conditions, else "that unit cannot make that move" (txt:410-425); 09.07 fall-back "Your unit must be unengaged" (txt:1434-1435).
- **Class**: crash / stall (a random-offer policy can loop on a refused CONFIRM; RESET is always beside it)
- **Fix (web)**: `src/phases/movement/available.ts:128`: offer CONFIRM only when `_validate_confirm_unit_move` passes, when the switch is off.
- **Re-baseline**: faithful `test/movement-phase-gut-ports.test.ts:700-702` unchanged; add fixed-mode test. SIM legal-policy play-outs (web/packages/sim, scenarios-ai-expected.json) may change their picks.
- **Owner**: Y3. **Risk**: L. **Wave**: 1

---

#### Z3-8 — a Deep Strike arrival may be set up off the battlefield (bodyguard never bounds-tested)
- **Rule**: 24.09 DEEP STRIKE "set it up anywhere on the battlefield"; 03.02 / 20.04 (set-up is on the battlefield).
- **Class**: `rules bug` (accepts an illegal set-up). Godot: `_collect_arrival_groups` sets `check_board_bounds` for attached CHARACTERS only, and `IngressMove.validate_setup` has no on-board test. Live check: `.llm/evidence/z1-arrival-clicks/godot/result-ds-offboard.json`.
- **Fix (web)**: `engine/src/phases/movement/reserves.ts validateSetupOverlaps`, behind `!godotDefect(ctx,'Z3-8')`: test every arriving model with `modelOutsideBoard` (the shape-aware `Measurement.model_outside_board`). This covers PLACE_REINFORCEMENT and PLACE_RAPID_INGRESS_REINFORCEMENT.
- **Re-baseline**: none (faithful unchanged). Test `engine/test/movement-reinforcement-offboard.test.ts`.
- **Owner**: Z3. **Risk**: L. **Wave**: 1. In FIXED_DEFECT_IDS.

#### Z3-7 — a pending Rapid Ingress pick is lost on save / load (the CP stays spent)
- **Rule**: 15.07 RAPID INGRESS (the unit is set up at the end of the opponent's Movement phase, once the stratagem is used). Saving the game is not a rules event.
- **Class**: `state lost on load`. Godot: `MovementPhase._on_phase_enter` (MovementPhase.gd:286-289) clears the pick when the load re-enters the phase. The use record and the CP stay, the set-up is refused and Rapid Ingress is not offered again. Live check: `.llm/evidence/z1-arrival-clicks/godot/`.
- **Fix (web)**: `engine/src/phases/movement/index.ts onEnter`, behind `!godotDefect(ctx,'Z3-7')`: rebuild `_rapid_ingress_unit_id` / `_rapid_ingress_player` from the RAPID INGRESS use of this battle round, made in this Movement phase (record's active player = the phase's), on a unit still IN_RESERVES. Then emit `decision_required` kind `rapid_ingress` so the room re-opens the decision. Normal play never re-enters a phase holding such a record: the next Movement phase has the other active player.
- **Re-baseline**: none. Faithful mode is unchanged and no recording loads mid-pick. Tests: `engine/test/movement-rapid-ingress-load.test.ts` (both modes); game app `apps/game/e2e/z3-arrival-clicks.ts RI_LOAD=z3-7`.
- **Owner**: Z3 (save / load). **Risk**: L. **Wave**: 1. In FIXED_DEFECT_IDS.

#### Y3-STAGE-ROT: a staged model is checked at its stored rotation, not the rotation it ends the move with
- **Rule**: 03.04 / 13.xx: a model ends its move with its base where it is placed; no model may end on another model, off the board, or in a wall. The check is about the base as it will stand, i.e. at its final rotation.
- **Class**: rules (movement validation). Found by AI2 (wave 12): the TS AI's oval bases passed at rotation 0 where Godot refuses them (phone seq 564, Warbikers D m4/m5, refused at the stored 1.48 rad).
- **Godot**: `_validate_stage_model_move` (MovementPhase.gd:797-955) and `_position_overlaps_other_models` (:7557-7630) use the GameState model (stored rotation); `payload.rotation` is written only by CONFIRM_UNIT_MOVE. The human controller writes the turn first (MovementController.gd:4144), the AI does not (AIPlayer.gd:2897-2915, rotation 0.0).
- **Fix (web)**: `engine/src/phases/movement/moves.ts validateStageModelMove` checks the base at `payload.rotation` and `geometry.ts positionOverlapsOtherModels` reads staged models at their staged rotation, both with `!godotDefect(ctx,'Y3-STAGE-ROT')`. Faithful restores Godot (the TS port had checked payload.rotation since 287fa9a44).
- **Re-baseline**: faithful: see the wave-12 note (segment survey --check, replay-with-ai). Tests: `engine/test/movement-stage-rotation-y3.test.ts` (faithful + fixed), `board/test/rotate-move.test.ts` (the board's turned-base preview in the fixed profile; faithful checks the stored base).
- **Owner**: Y3. **Risk**: L. **Wave**: 12.

#### AI3-MOVE-OVAL-COHERENCY: the move planner's coherency tests treat every base as a circle of base_mm
- **Rule**: 03.03 / 05.03 unit coherency at the end of a move (2" to a mate, 9" to every model), measured between the real bases.
- **Class**: AI decision quality (the AI's CONFIRM_UNIT_MOVE is refused for coherency). Found by Y3 in the ironhands-vs-wolves fixed sweep (wave 13): Outrider Squads on 52x90 mm ovals planned 192 px apart, under the planner's 221 px limit for a 90 mm "circle"; the phase refuses the confirm (1 model out of coherency).
- **Godot**: `AIDecisionMaker._check_formation_coherency` (:24892) and the per-model `coherency_max_px` chain checks use `base_mm / 2` as a radius; `MovementPhase._validate_unit_coherency_after_move` checks the real bases (the unit's own models at their staged spots; an attached character is not in it). The TS port (`ai/src/move/collision.ts`) is the same.
- **Fix (web)**: `ai/src/move/collision.ts exactFormationIncoherent`, after the two `checkFormationCoherency` gates (tryMoveWithCollisionCheck, tryFormationMove): with `!godotDefect(c.engine,'AI3-MOVE-OVAL-COHERENCY')` the planned unit (destinations applied, unmoved models where they stand) must pass the engine's exact `checkUnitCoherency`, else the candidate is rejected and the planner retries shorter / another way.
- **Re-baseline**: faithful none. Fixed: ironhands-vs-wolves sweep ceilings lowered (CONFIRM coherency). Test `ai/test/oval-coherency-fixed-y3.test.ts` (fixture refusal-sweep/y3-oval-coherency-advance: copied = refused confirm; fixed = confirmed).
- **Owner**: Y3 (planner owner AI3). **Risk**: L. **Wave**: 13.

#### AI3-MOVE-STAGE-ROT: the planner tests a mover at its stored rotation, the AI stages it at rotation 0
- **Rule**: 05.03 a model cannot end a move on top of another model, measured between the real (turned) bases.
- **Class**: AI decision quality (the AI's STAGE_MODEL_MOVE refused, then its CONFIRM_UNIT_MOVE for coherency). Found by Y3 in the ironhands-vs-wolves fixed sweep, seeds 11-20 (seed 14, round 2): Outriders (52x90 mm ovals at rotation PI/2) re-planned for their Advance beside a friendly Scout Squad; the stage at rotation 0.0 turns m2's oval 90 degrees onto a Scout ("Cannot end move on top of another model") and the half-moved unit fails coherency (3 models).
- **Godot**: `AIPlayer._try_stage_and_confirm` (:2897, :2908) sends `"rotation": 0.0` for every waypoint and destination; the planner (`_try_move_with_collision_check`, `_try_formation_move`, `_resolve_movement_collision`: `_dest_really_overlaps`, `_path_blocked_by_solid_terrain`, `_path_crosses_monster_vehicle`) tests the mover at its stored rotation, while its own placed / intra-unit models carry no rotation (0.0). Godot's phase validates the stored rotation (Y3-STAGE-ROT, copied), which hides it at the stage. The TS port is the same. Surfaced in fixed play by Y3-STAGE-ROT (the phase validates the staged 0.0).
- **Fix (web)**: `ai/src/move/collision.ts moverRotation`: with `!godotDefect(c.engine,'AI3-MOVE-STAGE-ROT')` and Y3-STAGE-ROT fixed, the mover is tested at 0.0, the rotation it is staged and validated at (consistent with the planner's placed models); else the stored rotation, as the phase checks it. The AI3-PATH-ENEMY path test (`enemyPathTester`: the per-model, ring, formation, resolve and waypoint callers) turns the mover the same way (follow-up, AI3's review). Keeping the stored rotation in the stage instead was tried and rejected: the planner's own placed models are at 0.0, so the seed 1-20 ironhands sweep went from 2 to 75 refusals.
- **Re-baseline**: faithful none. Fixed: the seed 1-10 ceilings are unchanged (0); seeds 11-20, ironhands-vs-wolves fixed: 2 -> 0 (swap and orks stay 0). Test `ai/test/stage-rotation-fixed-y3.test.ts` (fixture refusal-sweep/y3-stage-rot-outriders: the re-planned Advance through the real driver `tryStageAndConfirm`; copied = stage refused, move not confirmed; fixed = staged and confirmed; fails without the fix; plus an enemy-path case: an Outrider passing a lone enemy 100 px off its path clips it at 0.0 and clears it at PI/2, and the fixed tester answers at 0.0; fails without the follow-up).
- **Owner**: Y3 (planner owner AI3). **Risk**: L. **Wave**: 13 follow-up.

#### Summary

### §B: AI1, AI2, AI4, AI3, Y4-15/16/17, AI3-RI1/PR1, AI2-D1/D2, AI4-REROLL-DOUBLE


Source: def-union.md lines 123-162, 182-183, 419-420, 425-426, 429, 436. Checked on branch `claude/w40k-c1-cleanup` (3da2b3702).
Branch-only entries were looked up with `git grep` on their origin branches (none of those branches is merged here).
Rules: docs/rules/40k_11th_edition_core_rules.txt (https://wahapedia.ru/wh40k11ed/the-rules/core-rules/). Codex: .llm/codex_11e_wahapedia/.
The `godotDefect` switch does not exist yet (no hit for `godotDefect` under web/packages). AI-side IDs read it through the AI options (AiContextOptions, ai/src/context.ts:497).
Recorded AI-vs-AI games below are the engine fixtures `web/packages/engine/test/fixtures/replay*/` (played by ai/test/ai-replay.test.ts / parity-games.test.ts / scripts/parity-games.ts). They stay in faithful mode. "In N replays" counts were grepped from those fixtures.

#### AI1: AI shooting

#### AI1-1: grenade target list uses model centres only (no LoS, no bases, engaged targets kept)
- **Rule**: 15.05 EXPLOSIVES: "Select one unengaged enemy unit within 8\" of and visible to that model" (txt:2667).
- **Class**: AI decision quality. Only the AI heuristic reads this list. The stratagem checks its own target list, so a bad pick gets refused instead of breaking a rule.
- **Fix (web)**: `ai/src/eval/stratagems.ts evaluateGrenadeUsage`, or the port `ai/src/ports/engine-ports.ts getGrenadeEligibleTargets`. With `!godotDefect(ctx,'AI1-1')`, take the targets from the stratagem's own list (StratagemManager.get_stratagem_enemy_targets 'explosives', `engine/src/stratagems/core/shooting-command.ts`) and keep `engine/src/rules/grenade-targets.ts` as the faithful path. No GODOT DEFECT marker yet; add one.
- **Re-baseline**: faithful: `engine/test/grenade-targets.test.ts` and `ai/test/shooting-oracle.test.ts` (grenade decisions in the traces) do not change. USE_GRENADE_STRATAGEM appears in 33 replay files, which stay faithful. Add a fixed-mode test `grenade-targets-los.test.ts` (an engaged target and an out-of-sight target are not picked).
- **Owner**: AI1. **Risk**: L (AI only). **Wave**: 4.

- **Done (wave 13, AI1)**: `ai/src/ports/engine-ports.ts` getGrenadeEligibleTargets: with the switch off, the targets are `stratagemEnemyTargets(engine, board, 'explosives', thrower)` (same `{unit_id, unit_name, model_count}` rows, board order). Test: `ai/test/ai1-defects-fixed.test.ts` (an engaged target 6" away is dropped; a unit whose centres are 8.6" away but whose base edges are within 8" is kept; faithful pins Godot's list).
#### AI1-2: `_estimate_unit_ranged_strength` reads `bs`, but weapons carry `ballistic_skill`
- **Rule**: n/a (AI heuristic).
- **Class**: AI decision quality. Every unit scores as BS 4+.
- **Fix (web)**: `ai/src/eval/threat.ts estimateUnitRangedStrength`. With the switch off, read `ballistic_skill`, then `bs`. Note: besides the grenade heuristic, this function also feeds the other stratagem scorers (eval/stratagems.ts:360, :427) and the turn plan (eval/turn-plan.ts:58, :96), so the fix reaches further than the entry says. Gate it with `godotDefect(ctx,'AI1-2')`.
- **Re-baseline**: ai/test oracles in faithful mode are unchanged (shooting-oracle, cf-decision-oracle, ai-replay). Add a fixed-mode unit test: a BS 2+ unit scores higher than a BS 5+ one.
- **Owner**: AI1. **Risk**: M (reaches the turn plan and the stratagem choices). **Wave**: 4.

- **Done (wave 13, AI1)**: `eval/threat.ts rangedStrengthBs` (`ballistic_skill`, then `bs`, "+" optional; a non-number such as a Torrent "N/A" keeps Godot's 4) and `ai12Fixed(c)`, used by all three copies of `_estimate_unit_ranged_strength` (threat.ts; eval/melee.ts for fight / charge scoring; reactive/window.ts for the swing-back defensive bonus). Test: `ai1-defects-fixed.test.ts` (BS 2+ > BS 5+ in every copy; faithful equal).
#### AI1-3: `_estimate_unit_shooting_value` uses BS 4 for everyone, ignores the model count and lower-case "d"
- **Rule**: n/a (AI heuristic: secondary / burn / ritual / terraform trade-off).
- **Class**: AI decision quality.
- **Fix (web)**: `ai/src/phases/shooting-actions.ts estimateUnitShootingValue`. With the switch off, read `ballistic_skill`, multiply by the alive model count, and parse dice case-insensitively (the `parseAverageDamage` helper in threat.ts).
- **Re-baseline**: faithful oracles unchanged (shooting-oracle PERFORM_SECONDARY_ACTION decisions). Add a fixed-mode test in `shooting-driver.test.ts` or a new unit test.
- **Owner**: AI1. **Risk**: L. **Wave**: 4.

- **Done (wave 13, AI1)**: `phases/shooting-actions.ts` `ai13Fixed(c)` + `estimateUnitShootingValue(snapshot, uid, fixed)`: the real BS, x the alive models, attacks via `parseAverageDamage` ("d6", "D3+1"). Test: `ai1-defects-fixed.test.ts`.
#### AI1-4: `_score_grenade_target` sums the profile wounds, not `current_wounds`
- **Rule**: n/a (AI heuristic).
- **Class**: AI decision quality.
- **Fix (web)**: `ai/src/eval/stratagems.ts scoreGrenadeTarget`. With the switch off, read `current_wounds ?? wounds`.
- **Re-baseline**: none in faithful mode. Add a fixed-mode test: a wounded target scores higher.
- **Owner**: AI1. **Risk**: L. **Wave**: 4.

- **Done (wave 13, AI1)**: `eval/stratagems.ts scoreGrenadeTarget(target, fixed)`: `current_wounds ?? wounds`. Test: `ai1-defects-fixed.test.ts` (a wounded target scores higher).
#### AI1-5: CP read from the snapshot vs read live
- **Rule**: n/a.
- **Class**: port note (no action). The two reads gave the same value in every traced call. Noted only because they could diverge.
- **Fix (web)**: none. Optionally a later clean-up could read the live CP in `getPlayerCpFromSnapshot` (eval/threat.ts).
- **Re-baseline**: none.
- **Owner**: AI1. **Risk**: L. **Wave**: 4.

#### AI1-6: Godot benchmark exam grading point is timing-dependent (test harness)
- **Rule**: n/a (Godot test harness `AIBenchmarkRunner._exam_watch_loop`).
- **Class**: port note (no action). This is not game logic. The TS harness reproduces Godot's grading point from the trace (`ai/test/support/exam-harness.ts`, `ai/test/fixtures/godot-exam-results.json`).
- **Fix (web)**: none in the engine or AI. When Godot is retired, grade at the end of the exam phase and drop `godot_stop.graded_after_decides`.
- **Re-baseline**: `ai/test/exams.test.ts` only when the harness changes.
- **Owner**: AI1 (R1 for the Godot side). **Risk**: L. **Wave**: 4.

#### AI1-7: the AI never uses GILDED CHAMPION
- **Rule**: codex Custodes GILDED CHAMPION (custodes/RULES.md:85, Auric Champions): "when a friendly ADEPTUS CUSTODES CHARACTER model has used a (Once per battle, per unit) datasheet ability".
- **Class**: AI decision quality. The codex `aiScore` returns 0.0 for it, so the named heuristic is dead code.
- **Fix (web)**: `engine/src/codex/custodes/stratagems/other.ts aiScore` case `gilded-champion-auric-champions`. With `!godotDefect(env.ctx,'AI1-7')`, return the named heuristic's 2.4 / 2.0 for a CHARACTER with a spent once-per-battle ability, or let `ai/src/eval/stratagems.ts scoreFactionStratagemUse` fall through to the named case when the panel scores 0.
- **Re-baseline**: faithful: `engine/test/custodes-stratagem-goldens.test.ts` (pins `aiScore`) and `ai/test/shooting-window-goldens.test.ts` (2,080 proactive "hold" calls) are unchanged. Add a fixed-mode test where the AI uses it after a spent ability.
- **Owner**: Z4 (codex aiScore; AI1 reviews). **Risk**: L. **Wave**: 4.

- **Done (wave 13, AI1)**: the second option: `eval/stratagems.ts scoreFactionStratagemUse` falls through to the named GILDED CHAMPION heuristic when the codex panel finds nothing (the codex `aiScore` 0.0 stays, so the custodes stratagem goldens are unchanged). Test: `ai1-defects-fixed.test.ts` (Auric Champions, Trajann's Moment Shackle spent: the AI uses it on Trajann at 2.4 and the engine applies it: 1 CP, `cus11e_gilded_champion`).
#### AI1-8: the proactive AI never uses HONOURED INTERRED (max score 1.5 < threshold 2.0)
- **Rule**: codex Custodes HONOURED INTERRED (custodes/RULES.md:130, Might of the Moritoi).
- **Class**: AI decision quality.
- **Fix (web)**: `engine/src/codex/custodes/stratagems/fight.ts aiScore` case `honoured-interred-might-of-the-moritoi`. With the switch off, score at least the threshold (e.g. 2.2 with two Custodes units in the aura near an enemy).
- **Re-baseline**: the same as AI1-7 (custodes-stratagem-goldens, shooting-window-goldens) stay faithful. Add a fixed-mode test.
- **Owner**: Z4 (AI1 reviews). **Risk**: L. **Wave**: 4.

- **Done (wave 13, AI1)**: `engine/src/codex/custodes/stratagems/fight.ts aiScore`: 2.2 (faithful 1.5) with two Custodes units in the 6" aura near an enemy. Test: `ai1-defects-fixed.test.ts` (Might of the Moritoi: the AI uses it and the engine accepts it; a lone unit still scores 0.0).

#### AI1-ADVANCED-ASSAULT: the AI assigns non-Assault weapons to a unit that Advanced
- **Rule**: 10.05 "You can only select [ASSAULT] weapons" for a unit that Advanced this turn (validate_shoot refuses the others unless an effect lets the unit shoot after Advancing).
- **Class**: AI decision quality (copied Godot gap): `_sanitize_shoot_assignments` (AIDecisionMaker.gd:231) checks targets, ranges, Blast and bearers but never Advanced / [ASSAULT], so the engine refuses the whole SHOOT. Found by Y3's fixed sweep on head 5 (ironhands-vs-wolves, seeds 1-20, both seat orders: ~120 SHOOT refusals, Scout Squads' Krak / Sniper / Frag, Bolt Pistols).
- **Fix (web)**: `ai/src/eval/shooting.ts sanitizeShootAssignments`: with `!godotDefect(ctx,'AI1-ADVANCED-ASSAULT')` an assignment is dropped when the rules port's `advanceForbidsWeapon` (the engine's own check: `flags.advanced`, `isAssaultWeapon`, `hasEffectAdvanceAndShoot`; `ai/src/ports/engine-ports.ts`) says so; a unit left with no assignment is skipped (SKIP_UNIT, the existing "no valid targets" path).
- **Re-baseline**: none (faithful unchanged: bench-game --check, segment survey). Test: `ai/test/ai1-advanced-assault-fixed.test.ts` (a sweep state).
- **Owner**: AI1. **Risk**: L. **Wave**: 13.
#### AI2: AI charge / fight + army data

#### AI2-1: EPIC CHALLENGE never finds an attached character (also listed as AI4-2)
- **Rule**: 15.03 EPIC CHALLENGE: "Select one CHARACTER model in your unit… that model's melee weapons have the [PRECISION] ability" (txt:2687-2690).
- **Class**: AI decision quality. `enemies[eid] === entry` never matches, so every entry is skipped.
- **Fix (web)**: `ai/src/reactive/charge-fight.ts evaluateEpicChallenge`. With `!godotDefect(ctx,'AI2-1')`, take `entry.enemy_id` / `entry.enemy_unit` directly.
- **Re-baseline**: faithful: `ai/test/reactive-evaluators.test.ts:269` (expects `{}`) and `ai/test/support/cf-decision-oracle.ts` epic_challenge decisions. USE_EPIC_CHALLENGE appears in 0 replays. Add a fixed-mode test: a CHARACTER engaged with a led unit uses it.
- **Owner**: AI2. **Risk**: L. **Wave**: 4.

#### AI2-F1: the Sweeping Advance Normal Move heads for (0, 0)
- **Rule**: codex Custodes Sweeping Advance (custodes/wahapedia/Datasheets_abilities.csv:41): "If this unit is unengaged, this unit can make a normal move". The move is legal; the destination is poor.
- **Class**: AI decision quality.
- **Fix (web)**: `ai/src/phases/fight.ts` (sweeping advance, ~:952). With the switch off, read the objective position from `obj.position` (fall back to top-level x/y).
- **Re-baseline**: faithful: `ai/test/fight-unit.test.ts:394` is unchanged. SWEEPING_ADVANCE appears in replay-coverage g111 and g115 and replay-extra g68, which stay faithful. Add a fixed-mode test: it heads for the nearest objective.
- **Owner**: AI2. **Risk**: L. **Wave**: 4.

#### AI2-F2: consolidation wrap angles: the "far side" is the near side
- **Rule**: 12.08 CONSOLIDATION MOVE: "end its move closer to the closest selected enemy unit, and engaged with it if possible" (txt:1969-1971). Both sides are legal.
- **Class**: AI decision quality.
- **Fix (web)**: `ai/src/move/consolidate.ts` wrapAngles (~:423). With the switch off, start at `baseAngle` (the real far side) and end at `baseAngle + PI`.
- **Re-baseline**: faithful: every AI consolidation in the replays and `ai/test/charge-move-oracle.test.ts` / cf-decision-oracle are unchanged. Add a fixed-mode test: the first wrap slot lies beyond the enemy.
- **Owner**: AI2. **Risk**: M (every AI consolidation moves). **Wave**: 4.

#### AI2-F4: the AI's Sweeping Advance and Acrobatic Escape move inches as pixels
- **Rule**: codex Custodes Sweeping Advance ("this unit can make a Normal Move / Fall Back move" of the given distance) and Acrobatic Escape (a Fall Back of D6"); the Fight phase measures the move in inches (`validateEscapeMove`).
- **Class**: AI decision quality. The moves are legal but 0.15" long: the escape never escapes and the Normal Move goes nowhere.
- **Godot**: the same. `_compute_sweeping_advance_action` (AIDecisionMaker.gd:29086 Fall Back, :29132 Normal Move) and `_compute_acrobatic_escape_action` (:29166) add `dir * move_distance` to a pixel position with move_distance in inches.
- **Fix (web)**: `ai/src/phases/fight.ts escapeMovePx`. With `!godotDefect(ctx,'AI2-F4')`, the distance is move_distance x 40 px per inch; the Normal Move stays capped at the objective. Found while fixing AI2-F1 (wave 13).
- **Re-baseline**: faithful: none (`ai/test/fight-unit.test.ts`'s sweeping case keeps its 6 px pin). Fixed-mode test: `ai/test/fight-unit.test.ts` "AI2-F4 fixed".
- **Owner**: AI2. **Risk**: L. **Wave**: 13.

#### AI2-FIGHT-ER: the AI assigns fight attacks at units its models are not in Engagement Range of
- **Rule**: 12.05 / 19.02: a model can only attack a unit it is in Engagement Range of; each part of an Attached unit attacks what its own models are engaged with.
- **Class**: AI decision quality (an ASSIGN_ATTACKS the phase refuses: "'<unit>' is not within Engagement Range of '<target>'", with "another part of its Attached unit is" for a bodyguard whose leader alone is engaged).
- **Godot**: the same. `AIDecisionMaker._assign_fight_attacks` takes its targets from `_get_engaging_enemy_units` (AIDecisionMaker.gd:12379): round bases of `base_mm` (an oval bike base is a circle of its length; the first model's base stands for every model), while `FightPhase._validate_assign_attacks` asks `RulesEngine`'s shape- and barricade-aware ER of the fighting unit's own models against the target's whole Attached unit.
- **Fix (web)**: `ai/src/phases/fight.ts assignFightAttacks`. With `!godotDefect(ctx,'AI2-FIGHT-ER')`, a target is every enemy Attached unit (`attachedUnitTargetId`) for which `checkUnitsInEngagementRange(fighter, {models: attachedUnitModels(target)})` holds: the validator's test (new additive engine export `@w40k/engine/rules/engagement`).
- **Re-baseline**: faithful: none (bench --check identical). Fixed: the whatif fixed sweep, root ironhands-vs-wolves seeds 1-20: the ER kind 1 -> 0 (no swap) and 4 -> 0 (swap). Fixed-mode test: `ai/test/fight-er-fixed-ai2.test.ts` (four sweep states).
- **Owner**: AI2. **Risk**: L. **Wave**: 13.

#### AI2-C1: the AI's charge formation coherency pre-check is weaker than the charge phase's
- **Rule**: 03.03 UNIT COHERENCY (within 2" of a mate AND within 9" of every other model), over the attached unit (04.01: CHARACTERs included).
- **Class**: AI decision quality (lost charges in AI-vs-AI play).
- **Fix (web)**: `ai/src/move/charge-move.ts computeChargeMove`. With `!godotDefect(c.engine,'AI2-C1')`, place the attached CHARACTER models too (path keys `<char unit>:<model>`), require each endpoint within the 9" span of every placed model, and judge the formation with the engine's `checkUnitCoherency`; still incoherent: SKIP_CHARGE as before.
- **Measured** (AI2, 2026-12-24): refused formations then SKIP_CHARGE: ironhands-vs-wolves 7/90 declared charges, orks-vs-custodes 10/88, g20 8/383; 23 of the 25 refusals were coherency.
- **Re-baseline**: faithful: none. Fixed: AI-vs-AI play changes (wave 3 second baselines). Fixed-mode test: `ai/test/charge-move-fixed-ai2-c1.test.ts`.
- **Owner**: AI2. **Risk**: M. **Wave**: 3.

#### AI2-OVAL-CONSOLIDATE: the AI's pile-in + consolidate collision check treats oval bases as circles and ignores walls
- **Rule**: 12.08 CONSOLIDATE moves follow the normal movement restrictions: no model may move through or end on another model, or through terrain it cannot cross. FightPhase refuses the move ("would overlap with <unit>/<i>", "would overlap with walls").
- **Class**: AI decision quality: the AI's CONSOLIDATE is refused. Found by Z2 in Y1's human-game dump (cf_g01 seq 846, U_DEFFKOPTAS_B 42x75 mm ovals: m4/m5 end 98 px apart along their 118 px long axis, and in a wall).
- **Godot**: the same. `_pile_in_position_collides` -> `_position_collides_with_deployed` (AIDecisionMaker.gd:21271, 24779) compares `_model_movement_radius_px` circles ((length + width) / 4 for ovals and rectangles, :24741) and checks no walls. The TS port is line for line (`ai/src/move/fight-move-common.ts pileInPositionCollides`, `util.ts`), and reproduces the recorded refused move exactly.
- **Fix (web)**: `ai/src/move/pile-in.ts` and `ai/src/move/consolidate.ts` (engagement and objective solvers), through `fight-move-common.ts exactFightMoveCollides`. With `!godotDefect(c.engine,'AI2-OVAL-CONSOLIDATE')`, a candidate must also pass the engine's exact test, as `fight/validate.ts validateNoOverlaps` runs it: oriented base shapes (`measurement.shapesOverlap`) against every other alive model, with the moving unit's models where this solve has put them, plus `modelOverlapsAnyWall`. Godot's circle check stays, so the fixed solver only rejects more candidates (none left: the model holds).
- **Pile-in**: the same check, the same defect (Y1: the Deffkoptas' PILE_IN refused for a wall overlap, seq 814); covered by the same id.
- **Re-baseline**: faithful: none (goldens and oracles unchanged). Fixed-mode test: `ai/test/fight-move-fixed-ai2-oval.test.ts` (the two dumps, consolidate seq 846 and pile-in seq 814: faithful = the refused move; fixed = accepted).
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-PILEIN-TARGETS: the AI's pile-in aims at the closest enemy of any unit, not the 12.03 pile-in targets
- **Rule**: 12.03 PILE IN: "If your unit is engaged, select every enemy unit it is engaged with. Otherwise, select one or more enemy units within 5\" of your unit." Each moved model must end closer to the closest pile-in target (FightPhase / PileInMove.model_move_allowed).
- **Class**: AI decision quality: the AI's PILE_IN is refused. Found by Y1 in the human game, fixed profile, phone run: cf_g01 seq 597, U_STORMBOYZ_B engaged with U_CUSTODIAN_GUARD_D; its m5 aims at U_CUSTODIAN_GUARD_B ("Model 4: each moved model must end closer to the closest pile-in target (12.03)").
- **Godot**: the same. Godot documents it and ships the fix switched off: `FIX_PILEIN_TARGETS_11E` (11e rules audit CH-09, AIDecisionMaker.gd:1997-2010, default 0.0; :21436). The TS port has the parameterised fix and reproduces the refused move exactly.
- **Fix (web)**: `ai/src/move/pile-in.ts computePileInMovements`. With `!godotDefect(c.engine,'AI2-PILEIN-TARGETS')`, the CH-09 path is on whatever the parameter says (it is still read first, so decision records keep it).
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/pile-in-fixed-ai2-targets.test.ts` (the dump: faithful = the recorded refused move; fixed = accepted).
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-FIGHT-MOVE-COHERENCY: the AI's pile-in / consolidate never re-checks the unit's coherency
- **Rule**: 03.03 UNIT COHERENCY after a pile-in / consolidation move (FightPhase validates the whole Attached unit: within 2" of a mate AND within 9" of every other model).
- **Class**: AI decision quality: the AI's PILE_IN / CONSOLIDATE is refused. Measured by the AI-vs-AI refusal sweep (whatif/scripts/ai-refusal-sweep.ts, orks-vs-custodes, 50 seeds, fixed profile): CONSOLIDATE "unit not in coherency" 28 + 18 and PILE_IN "Unit coherency broken" 10 + 10 refusals (normal + swapped seats).
- **Godot**: the same. Its solver says so itself ("coherency is not re-checked", the FIX_PILEIN_TARGETS_11E note, AIDecisionMaker.gd:2008).
- **Fix (web)**: `ai/src/move/fight-move-common.ts repairFightMoveCoherency`, called by `computePileInAction` and `computeConsolidateAction`. With `!godotDefect(c.engine,'AI2-FIGHT-MOVE-COHERENCY')`, while the phase would refuse the action (its own validate, on the AI's snapshot), the newest move of a model out of coherency is taken back (else the newest move of all), until the phase accepts it. If no subset is accepted, the solver's move goes as before, to the driver's failure path.
- **Measured fixed** (same sweep): every pile-in / consolidate coherency, overlap, engagement and objective-range refusal is gone. The PILE_IN / USE_COUNTER_OFFENSIVE refusals with a dead bodyguard are the fight phase's, routed to Y6.
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/fight-move-fixed-ai2-coherency.test.ts` (sweep dumps, fixtures/ai-sweep).
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-HI-COHERENCY: the AI's Heroic Intervention move has the charge move's weak coherency pre-check
- **Rule**: 03.03 over the attached unit, as ChargePhase validates the Heroic Intervention move.
- **Class**: AI decision quality: the AI's APPLY_HEROIC_INTERVENTION_MOVE is refused, and the driver then aborts the Heroic Intervention. Sweep: 8 + 17 refusals.
- **Godot**: the same. `_compute_charge_move` serves both moves with `_cm_unit_coherent` (2" mate only); AI2-C1 fixed it on the charge path only.
- **Fix (web)**: `ai/src/move/charge-move.ts` (full_coherency on the HI path) and `ai/src/phases/charge.ts`. With `!godotDefect(c.engine,'AI2-HI-COHERENCY')`, the HI move is planned with the engine's 11e coherency over the attached unit; if the phase would still refuse it, the AI returns ABORT_HEROIC_INTERVENTION_MOVE itself (the outcome the driver's failure path gave).
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/fight-move-fixed-ai2-coherency.test.ts`.
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-CHARGE-FAIL-LISTED: after a charge roll the list offers only the move, though SKIP_CHARGE is legal there
- **Rule**: 11e Charge phase: a charging unit that cannot make a legal charge move fails its charge.
- **Class**: engine action list (decision exposure). The AI sends SKIP_CHARGE for a rolled unit when no legal charge move exists ("cannot complete the charge move — charge fails"), as Godot's AI does. ChargePhase validates it there too: `_validate_skip_charge` checks only "already acted". But `get_available_actions` lists only APPLY_CHARGE_MOVE for a rolled unit. So a list-driven client (the board, Y1's human-game runner) sees an AI action that isn't offered: Y1 cf_g01 fixed-profile seq 661/662, U_STOMPA_A.
- **Godot**: the same (ChargePhase.gd get_available_actions, the "roll made" branch; AIDecisionMaker.gd:19974).
- **Fix (web)**: `engine/src/phases/charge/phase.ts chargeAvailableActions`. With `!godotDefect(ctx,'AI2-CHARGE-FAIL-LISTED')`, the rolled unit's entry adds `{type:'SKIP_CHARGE', description:'Charge fails — <name> does not make a charge move'}` after APPLY_CHARGE_MOVE. Validation and processing are unchanged.
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/charge-fail-listed-ai2.test.ts` (Y1's dump).
- **Owner**: AI2 (engine charge list: Y5 notified). **Risk**: L. **Wave**: 3.

#### AI2-HI-MODE: the AI picks the Heroic Intervention mode from the bodyguard alone, falling back to leap_to_defend
- **Rule**: 11e 15.11 Heroic Intervention. LEAP TO DEFEND: a charged enemy within 12". INTO THE FRAY: an enemy within 6". ChargePhase measures from the whole attached group (`closestHiTarget11e`).
- **Class**: AI decision quality. USE_HEROIC_INTERVENTION is refused with "No eligible charged enemy within 12" target (leap_to_defend)": the CP isn't spent and the window stays open until the AI declines. Sweep: 3 + 1 refusals.
- **Godot**: the same (AIDecisionMaker.gd:28005-28016, `_get_closest_model_distance_inches(best_unit, e)`; no target falls back to leap_to_defend).
- **Fix (web)**: `ai/src/reactive/charge-fight.ts evaluateHeroicIntervention`. With `!godotDefect(c.engine,'AI2-HI-MODE')`, keep the chosen mode if the engine's `closestHiTarget11e` finds a target for it, else the other mode if it does, else DECLINE_HEROIC_INTERVENTION.
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/charge-fixed-ai2-hi-mode-solid-terrain.test.ts`.
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-HI-VEHICLE: Heroic Intervention lists a CHARACTER VEHICLE that the USE refuses
- **Rule**: ChargePhase's own check (Godot `_validate_use_heroic_intervention`): a VEHICLE may use Heroic Intervention only if it is a WALKER.
- **Class**: rules bug (list vs validator). StratagemManager's eligible list lets a VEHICLE in when it is a WALKER **or a CHARACTER**, so Wazdakka Gutsmek (CHARACTER, MOUNTED, VEHICLE) is listed: the AI picks it and its USE_HEROIC_INTERVENTION is refused; the board's HI offer lists it too. Seen in AI2's wave-12 human game (cf_g01 desktop, seq 665), in both profiles.
- **Godot**: the same (StratagemManager.gd:4369 vs ChargePhase.gd:3789-3800).
- **Fix (web)**: `engine/src/stratagems/core/charge-fight.ts heroicInterventionEligibleUnits11e`. With `!godotDefect(ctx,'AI2-HI-VEHICLE')`, a VEHICLE is listed only if it is a WALKER (the validator's rule). The AI and the board read the same list.
- **Re-baseline**: faithful: none. Fixed-mode tests: `engine/test/hi-vehicle-ai2.test.ts`, `ai/test/hi-vehicle-ai2.test.ts`.
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-CHARGE-SOLID-TERRAIN: the AI's charge planner sends paths through solid terrain
- **Rule**: 13.06: a model that may not move through a terrain feature (e.g. a Vehicle through a ruin) can't charge through it.
- **Class**: AI decision quality. APPLY_CHARGE_MOVE is refused with "charge path is blocked by solid terrain (rule 13.06)", and the driver then skips the charge. Sweep: 0 + 1 refusals.
- **Godot**: the same. `_cm_feasible` prices terrain (the charge penalty) but never asks whether the base may cross it; ChargePhase `_validate_no_solid_terrain_on_paths` does.
- **Fix (web)**: `ai/src/move/charge-move.ts cmFeasible`. With `!godotDefect(c.engine,'AI2-CHARGE-SOLID-TERRAIN')`, a candidate whose straight path fails `canMoveThrough11e` (the validator's test) is infeasible.
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/charge-fixed-ai2-hi-mode-solid-terrain.test.ts`.
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-CHARGE-VALIDATE: the AI sends a charge move its own checks pass but the Charge phase refuses
- **Rule**: 11.04 charge move (every model that can end within 1" of a target must; 03.03 coherency over the attached unit), as ChargePhase validates it.
- **Class**: AI decision quality. The planner's own coherency and 1" sweep (`_cm_unit_coherent`, `_cm_repair_close_obligation`) differ from the validator at the edges, e.g. an unmoved rider. APPLY_CHARGE_MOVE is refused and the driver fails the charge. Sweep after the wave-10 train, fixed profile, 50 seeds × 2: 0 + 2 refusals, the last two CHARGE kinds.
- **Godot**: the same. AIDecisionMaker sends the planned move; AIPlayer's failure path then sends SKIP_CHARGE.
- **Fix (web)**: `ai/src/move/charge-move.ts validateChargeMove`, called from `ai/src/phases/charge.ts`. With `!godotDefect(c.engine,'AI2-CHARGE-VALIDATE')`, the phase validator vets the planned move. If it would be refused, models are taken back (they stay put), one and then two at a time, newest first. The first set the phase accepts is sent; otherwise the AI fails the charge itself (SKIP_CHARGE, listed via AI2-CHARGE-FAIL-LISTED).
- **Re-baseline**: faithful: none. Fixed-mode test: `ai/test/charge-fixed-ai2-validate.test.ts`.
- **Owner**: AI2. **Risk**: L. **Wave**: 3.

#### AI2-F3: the AI melee-save fallback sends an empty save list, so no damage is applied
- **Rule**: 05.03 SAVE ROLLS: "The opposing player makes one save roll for each attack that wounded the target" (txt:801), then 05.04 INFLICT DAMAGE (txt:805).
- **Class**: rules bug (AI-only path). It is reached only when an AI seat must answer APPLY_MELEE_SAVES. The web driver normally answers through `ALLOCATE_SAVES` (`ai/src/driver/loop.ts #answerAiDefenderSaves`). APPLY_MELEE_SAVES appears in 0 replays.
- **Fix (web)**: `ai/src/phases/fight.ts decideFight` (:75). With `!godotDefect(ctx,'AI2-F3')`, return `{type:'ALLOCATE_SAVES', player: defender, payload:{}}` (the overlay's auto flow) instead of the empty APPLY_MELEE_SAVES.
- **Re-baseline**: faithful: `ai/test/fight-unit.test.ts:145` is unchanged. Add a fixed-mode test: damage is applied.
- **Owner**: AI2. **Risk**: L. **Wave**: 1.
- **Correction (AI2, measured)**: the `player` of the ALLOCATE_SAVES answer is the owner of the `pending_melee_save_data` target. On the reachable path that is the deciding player itself, not `meleeOpponent`. The path is reached only when the engine sees the defender's seat as human while a driver plays it (rooms, per-seat / worker drivers); room games follow the game's profile, so they get the fix.
- **Built (AI2 9045a76e8)**: the fixed action is sent as the defender (the owner of the `pending_melee_save_data` target) through `_ai_player_override`, because on the reachable path the deciding seat is the attacker. Reach: only one driver playing both seats over an engine context whose seats are human. The shipped vs-AI room marks the AI seat, so it never pauses there.

#### AI2-2: `reset_caches()` keeps the fight-order scores and the unit-order card across games
- **Rule**: n/a (Godot process state, decision records / UI only).
- **Class**: already fixed / not copied. The TS memory is per game. Only the test oracle seeds it from the golden (`ai/test/support/cf-decision-oracle.ts:215`).
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: AI2. **Risk**: L. **Wave**: 4.

#### AI4: AI command / scoring / reactive + driver + suggestions

#### AI4-1: mission achievability counts units with `status >= 3` (MOVED) as destroyed
- **Rule**: n/a (AI heuristic for while-active missions).
- **Class**: AI decision quality.
- **Fix (web)**: `ai/src/eval/missions.ts evaluateMissionAchievability` (:169). With `!godotDefect(ctx,'AI4-1')`, count a unit as destroyed when no model is alive (or by the DESTROYED status value).
- **Re-baseline**: `ai/test/missions-scoring.test.ts` (the range checks hold). Faithful oracles are unchanged. Add a fixed-mode test: moved units are not counted as kills, dead units are.
- **Done (wave 13)**: `ai/src/eval/missions.ts` behind `!godotDefect(c.engine,'AI4-1')` (destroyed = has models, none alive); in FIXED_DEFECT_IDS. Test `ai/test/missions-achievability-ai4-1.test.ts` (fails before, passes after). Faithful oracles unchanged.
- **Owner**: AI4. **Risk**: L. **Wave**: 4.

#### AI4-2: alias of AI2-1
- **Rule**: see AI2-1. **Class**: AI decision quality (duplicate ID; one copy, `ai/src/reactive/charge-fight.ts`).
- **Fix (web)**: fixed by AI2-1. The switch should accept AI4-2 as an alias, or the ID should be dropped from the DefectId set.
- **Re-baseline**: see AI2-1. **Owner**: AI2. **Risk**: L. **Wave**: 4.

#### AI4-SUPREME: `_choose_warlord` ignores Supreme Commander, so formations never confirm
- **Rule**: codex SUPREME COMMANDER: "If this model is in your army, it must be your WARLORD" (orks/wahapedia/Datasheets_abilities.csv:35; custodes/wahapedia/Datasheets_abilities.csv:19).
- **Class**: AI decision (blocks the game). Godot's `_choose_warlord` never designates the Supreme Commander, so an army with one whose warlord the AI scored elsewhere (or that came with another warlord) can never confirm Formations (R1-7: FORMATIONS-start games loop on CONFIRM_FORMATIONS).
- **Fix (web)**: `ai/src/phases/formations.ts chooseWarlord`. It designated the Supreme Commander unconditionally; it is now behind the switch (`!godotDefect(c.engine,'AI4-SUPREME')`), so faithful contexts reproduce Godot and R1-7's loop.
- **Re-baseline**: faithful matches Godot. Tests: `ai/test/formations-supreme-commander.test.ts` (fixed and faithful), `web/tools/test/supreme-commander-game.test.mjs` (Trajann vs Ghazghkull, both seat orders: fixed reaches round 2 with each Supreme Commander as Warlord, faithful never leaves Formations).
- **Owner**: AI4 (built by AI3). **Risk**: L. **Wave**: 10 (with Y1's new-game stamp 8fb077616).
- **Done (AI3 4bdb7b5bf, `claude/w40k-ai3-movement`)**, behind the switch; the id is in FIXED_DEFECT_IDS on that branch (the merge takes the sorted union). The marker is on that branch.

#### AI4-RI-PLACE: a refused Rapid Ingress placement after USE (CP spent, unit stays in reserves)
- **Rule**: 15.07 RAPID INGRESS "Your unit makes an ingress move (20.04)" (txt:2727-2728). 03.03: a unit must "be set up and end any kind of move in coherency" (txt:519-520).
- **Class**: rules bug (AI-only path). With an AI active player the phase still ends. The human-active stall is AI3-RI1.
- **Fix (web)**: `ai/src/driver/reactive.ts rapidIngress`. With `!godotDefect(ctx,'AI4-RI-PLACE')`, validate the placement on a copy before USE for every seat and decline when it would be refused. This is AI3-RI1's guard without the "human active only" condition. Engine side (refund / decline after USE) is Y3-5 (not in this slice).
- **Re-baseline**: faithful: cf_g08 (#272, #465) and cf_g02 (#363) are unchanged in ai-replay / parity. USE_RAPID_INGRESS appears in 64 replay files. Fixed-mode: extend `ai/test/rapid-ingress-no-stall.test.ts` (ai3 branch) to AI-vs-AI.
- **Owner**: AI4 (driver), with AI3 (evaluator). **Risk**: M. **Wave**: 3.
- **Done (AI4 810b0401f, `claude/w40k-ai4-driver`)**, behind the switch: `rapidIngress` validates the placement on a copy before USE, for every seat, and declines when it would be refused. The id is in FIXED_DEFECT_IDS on that branch. The engine's refund half stays Y3-5. AI4 reports bench / survey / replay unchanged; on that branch it also drops AI4-REROLL-DOUBLE and AI4-AIRCRAFT-MOVE from MARKER_ON_OWNER_BRANCH (marked in its tree).

#### AI4-CO-ATTACHED: the Counter-Offensive offer lists a character whose bodyguard is destroyed; the phase refuses it
- **Rule**: 19.05 "If a Bodyguard unit is destroyed, the CHARACTER unit attached to it ... is no longer part of an Attached unit" (its own unit again). 15.12 COUNTER-OFFENSIVE: select one of your units that is eligible to fight.
- **Class**: rules bug (offer vs validation). StratagemManager.get_counter_offensive_eligible_units uses RulesEngine.is_attached_character (alive bodyguard), so it offers the character. FightPhase._validate_use_counter_offensive uses _fight_is_attached_character (any attached_to), so it refuses the character and would accept the dead bodyguard. Godot's AI picks the offered character and the USE is refused; a web room keeps waiting on the open decision (Y1 g70 seq 371).
- **Fix (web)**: `ai/src/driver/reactive.ts counterOffensive`. With `!godotDefect(ctx,'AI4-CO-ATTACHED')` the AI weighs only offered units whose USE_COUNTER_OFFENSIVE the phase's validation accepts (validateOnCopy); with none it declines. Engine side (offer and check agree on 19.05) is **Y6-16** (Y6, f6223d475). With Y6-16 also fixed the phase accepts the character, so the filter keeps it. The AI guard stays for the other offer-vs-validation gaps (the same fixture offers Stormboyz, which already fought; the phase refuses it). Backstop: a USE that is still refused is followed at once by DECLINE_COUNTER_OFFENSIVE (Y6's advice), so the offer never stays open.
- **Re-baseline**: faithful: none. Bench x4 identical, replay 39/39. Fixed: `ai/test/counter-offensive-attached.test.ts` (Y1's stall state as a fixture).
- **Owner**: AI4 (driver), with Y6 (engine). **Risk**: M. **Wave**: 3.

#### AI4-RI-NULLPOS: Rapid Ingress and own-turn reserves arrival offer, plan and accept a unit with no models left (all-null set-up)
- **Rule**: 20.04 INGRESS MOVE / 24.10: the arriving unit is set up (every model placed). A destroyed unit has nothing to set up. 03.03 coherency is checked over the whole unit.
- **Class**: rules bug (engine offer + validator) plus AI decision bug (evaluator). Found by Z2's human-game --active (cf_g01, human P2, seq 439): Deffkoptas B, Warbikers C and D destroyed in reserves (status still IN_RESERVES) were offered; the AI planned six null positions and the validator accepted them.
- **Fix (web)**, all with `!godotDefect(ctx,'AI4-RI-NULLPOS')`: `engine/src/phases/movement/end.ts rapidIngressEligibleUnits` skips units with no alive model. `engine/src/phases/movement/reserves.ts validatePlaceRapidIngressReinforcement` refuses a unit with no alive model and any alive model without a position. `ai/src/reactive/evaluators.ts evaluateRapidIngress` (and `ai/src/phases/movement-reactive.ts`) skips a unit with no alive model and requires the formation to place every alive model. PLACE_REINFORCEMENT (own-turn reserves arrival, same Godot gap; Y3 asked to fold it into this switch): `engine/src/phases/movement/available.ts` does not offer a reserve unit with no alive model; `reserves.ts validatePlaceReinforcement` refuses the same two cases (shared `arrivalNullPosErrors`); `ai/src/phases/reserves.ts decideReservesArrivalIn` skips a unit with no alive model and requires every alive model placed. UI side (not engine): the board's reserves tray (`board/src/interact.ts`) still lists a dead reserve unit as a disabled "not now" button, not as destroyed (Z2).
- **Re-baseline**: faithful: none (bench x4 identical, replay unchanged). Fixed: `ai/test/rapid-ingress-nullpos.test.ts` (Z2's state), `engine/test/movement-rapid-ingress-nullpos.test.ts`, `ai/test/reinforcement-nullpos.test.ts` (own-turn PLACE_REINFORCEMENT on Z2's state, P2's movement).
- **Owner**: AI4, with Y3 (movement engine) and AI3 (evaluator). **Risk**: M. **Wave**: 3.

#### AI5-RESERVE-PLACE: the AI plans reserve set-ups the phase refuses, and the units die in reserve
- **Rule**: 20.04 INGRESS MOVE: "Set up your unit wholly within the set-up distance of one or more battlefield edges"; 03.02 set-up may not overlap walls or models.
- **Class**: AI quality (AI-only path). _decide_reserves_arrival / evaluate_rapid_ingress test model centres against the 6" band, never look at walls, and know one formation (a block spaced by the round base size). The phase refuses the set-up, the five random retries (_handle_failed_reinforcement) fail the same way, and P1-37 destroys the unit at the end of round 3. Measured: 66 Ork units in 20 Search and Destroy games (3.3 of 17 per game) never arrived.
- **Fix (web)**: `ai/src/move/arrival-placement.ts findArrivalPlacement`, used by `ai/src/phases/reserves.ts` and `ai/src/reactive/evaluators.ts evaluateRapidIngress` with `!godotDefect(ctx,'AI5-RESERVE-PLACE')`: ranked spots x rows / blocks / columns spaced by the true base shape (two facings for ovals); the first one the Movement phase's own `validate` accepts. In FIXED_DEFECT_IDS.
- **Re-baseline**: none (recorded games and bench roots are faithful). Tests: `ai/test/reserve-charge-fixed-ai5.test.ts`.
- **Owner**: AI loop. **Risk**: M. **Wave**: 4.

#### AI5-CHARGE-REACH: a charge's terrain cost is priced on one line, to the target model's centre
- **Rule**: 11.04: a charging model may end anywhere within engagement range of its target; the engine's own roll check (_detour_charge_cost) tries 24 end positions round the target.
- **Class**: AI quality (AI-only path). _evaluate_best_charge adds _estimate_charge_terrain_penalty over closest pair centre-to-centre, so a target reachable round a corner reads as a 20-35" climb and is skipped as under 3%.
- **Fix (web)**: `ai/src/move/charge-move.ts chargeReachNeed`, used by `ai/src/phases/charge.ts evaluateBestCharge` with `!godotDefect(ctx,'AI5-CHARGE-REACH')`: when the straight line pays terrain, the roll needed is the cheapest legal end position (the charge move's own feasibility checks), never above Godot's price. In FIXED_DEFECT_IDS.
- **Re-baseline**: none. Tests: `ai/test/reserve-charge-fixed-ai5.test.ts`.
- **Owner**: AI loop. **Risk**: L. **Wave**: 4.

#### AI5-ORK-AGGRESSION: the Orks play for objectives and leave charges on the table
- **Rule**: n/a (AI playing style).
- **Class**: AI quality. The user asked for Orks that take risks to destroy units. FACTION_AGGRESSION_ORKS is 1.2, under the 1.5 at which the charge scorer seeds a gang-up.
- **Fix (web)**: `ai/src/eval/threat.ts getFactionAggression` (charge.ts reads it too). With `!godotDefect(ctx,'AI5-ORK-AGGRESSION')` Orks use 2.2 unless a profile / config sets another value. **Opt-in only: NOT in FIXED_DEFECT_IDS** (tuning, not a Godot defect; coordinator decision 2026-12-24, the first goal is a straight Godot transfer). A game opts in with a rules profile that lists it (`rulesProfileChange([...FIXED_DEFECT_IDS, 'AI5-ORK-AGGRESSION'])`; bench: `--bench-rules-profile=fixed,+AI5-ORK-AGGRESSION`, see web/tools/ai-lab/README.md; `OPT_IN_DEFECT_IDS` in engine/src/engine/defects.ts). Measured over 40 Search and Destroy games: +30% charges declared and made, kills and VP unchanged within noise.
- **Re-baseline**: none. Test: `ai/test/reserve-charge-fixed-ai5.test.ts`.
- **Owner**: AI loop. **Risk**: L. **Wave**: 4.

#### AI4-SUGGEST-ALTS: a K-key preview in SHOOTING eats `_shooting_alternatives`
- **Rule**: n/a (suggestion preview; decision records only, no state or RNG effect).
- **Class**: UI-only.
- **Fix (web)**: `ai/src/memory.ts snapshotPlanningState / restorePlanningState`. With the switch off, save and restore `persist.shootingAlternatives` (a deep copy of the Map). Referenced from `ai/src/suggest.ts suggestAction`.
- **Re-baseline**: `ai/test/suggest.test.ts` compares records outside SHOOTING only. Add a fixed-mode check that records match in SHOOTING too. `suggestion-goldens.test.ts` stays faithful.
- **Done (wave 13)**: in `ai/src/suggest.ts suggestAction` (the memory helpers have no ctx for the switch): with `!godotDefect(c.engine,'AI4-SUGGEST-ALTS')` the stash is deep-copied before the preview and restored after. Test `ai/test/suggest-fixed-ai4.test.ts` (fixed: second ask and the AI's next decision keep the records in SHOOTING; faithful shows the defect).
- **Owner**: AI4. **Risk**: L. **Wave**: 4.

#### AI4-SUGGEST-SEED: an unseeded preview seed differs from Godot's (float vs int printing)
- **Rule**: n/a.
- **Class**: port note (no action). Not a Godot defect. Seeded AIs (web seats, replays) are unaffected.
- **Fix (web)**: none. `ai/src/rng.ts BoardSeedFn` is already injectable (`SuggestionOptions.boardSeed`).
- **Re-baseline**: none. `ai/test/suggestion-goldens.test.ts` injects Godot's seed.
- **Owner**: AI4. **Risk**: L. **Wave**: 4.

#### AI4-SUGGEST-DISEMBARK: the K card treats a disembarked unit's CONFIRM_UNIT_MOVE as a move in progress
- **Rule**: n/a (suggestion card; Accept is refused with "No active move for unit").
- **Class**: UI-only.
- **Fix (web)**: `ai/src/suggest.ts suggestInProgressMove`. With the switch off, return `{}` when `phase_state.movement.active_moves[uid]` is missing, so `decide()` plans normally.
- **Re-baseline**: faithful: golden case `disembark_then_move` in `ai/test/suggestion-goldens.test.ts` is unchanged. Add a fixed-mode case: an acceptable plan, no refusals.
- **Done (wave 13), different site than planned**: in TS the disembark DOES open the unit's NORMAL move, by call_deferred (`_deferred_disembark_init`, flushed by the next action's process() or a harness end-of-frame); Accept's RESET_UNIT_MOVE is what removes it. Fix in `ai/src/suggest.ts runAcceptedSuggestion` behind `!godotDefect(drv.c.engine,'AI4-SUGGEST-DISEMBARK')`: no reset when nothing is staged (open move with no staged moves, or still queued); the plan is staged onto it and confirmed. 11e reading: a unit that disembarks can still make its Normal move (24.11 / 11.05), so the plan is kept rather than dropped. Tests `ai/test/suggest-fixed-ai4.test.ts` (harness + room paths; fail before, pass after), e2e twin `ai_suggestion_disembark_then_move_fixed` (game-test suggest-scenarios, fixed profile; screenshots).
- **Owner**: AI4. **Risk**: L. **Wave**: 4.

#### AI4-DISEMBARK-WHOLLY: the AI's disembark fallback grid is not wholly within 3"
- **Rule**: 11e 18.04: a disembarking unit is set up wholly within 3" of the transport. The engine measures the base's farthest point from the hull.
- **Class**: AI decision quality (the AI's CONFIRM_DISEMBARK is refused: a driver marks the unit failed, a human-game reports an illegal move).
- **Fix (web)**: `ai/src/phases/disembark.ts computeDisembarkPositions`. With the switch off:
  - each of Godot's four grids must pass `disembarkPlacementLegal` (the engine's measures);
  - otherwise `fitDisembarkPositions` replaces the fallback;
  - when nothing fits, `[]` (stay embarked).
- **Re-baseline**: none in faithful (bench, survey and replay unchanged). Fixed-profile games that hit the fallback now disembark.
- **Done**: test `ai/test/disembark-wholly-ai4.test.ts`. Human-game g70 desktop fixed: 0 refused disembarks.
- **Owner**: AI4. **Risk**: L. **Wave**: 13+.

#### AI4-REROLL-DOUBLE: the movement retry's DECLINE answers before the queued deferred reroll answer, which is then refused
- **Rule**: 15.02 COMMAND RE-ROLL (txt:2651, 2670). Orks Waaagh! "Re-roll advance rolls" (orks/RULES.md:76). Only one answer may be given.
- **Class**: AI decision quality (driver). The refused action changes no state, but the AI drops its reroll handler's choice, and that choice could have been USE.
- **Fix (web)**: (branch `origin/claude/w40k-ai4-driver`) `ai/src/driver/movement.ts executeAiMovement` (:222). With `!godotDefect(ctx,'AI4-REROLL-DOUBLE')`, cancel the pending deferred `commandReroll` answer (`src/driver/reactive.ts`) and let it answer once, or skip the sync decline when an answer is already queued.
- **Re-baseline**: the ai4-driver branch's `ai/test/support/movement-oracle.ts:584` filter ("(movement retry)") stays faithful. Replays are unchanged (refused actions change no state). The SIM g20 mid-game refused-action count drops in fixed mode.
- **Owner**: AI4. **Risk**: L. **Wave**: 4.

#### AI3: AI movement

#### AI3-1: Rapid Ingress alternates are validated with the unit's own reserve_type
- **Rule**: 20.04 INGRESS MOVE: "Set up your unit wholly within the set-up distance of one or more battlefield edges and more than 8\" horizontally from all enemy units" (txt:3264-3266) vs 24.09 DEEP STRIKE (txt:3649-3661).
- **Class**: rules bug (AI-only path). An alternate can be judged by the wrong placement rules, so the engine refuses it (feeds AI4-RI-PLACE) or a legal spot is dropped.
- **Fix (web)**: `ai/src/phases/movement-reactive.ts` (:137). With `!godotDefect(ctx,'AI3-1')`, pass `tryType` instead of `reserveType`.
- **Re-baseline**: none. Traced, not run; no recorded game reaches the alternate path. Add a fixed-mode unit test.
- **Owner**: AI3. **Risk**: L. **Wave**: 1.

- **Wave 13**: the driver's live copy, `ai/src/reactive/evaluators.ts evaluateRapidIngress` (AIPlayer's reactive handler), had the same Godot behaviour unmarked ("(kept)"), so the AI3-1 fix never reached live Rapid Ingress decisions. It now follows the same switch; test added to `ai/test/rapid-ingress-fixed-ai3-1.test.ts`.
#### AI3-2: the recorded `centroid` is candidate 0 even when an alternate was used
- **Rule**: n/a (log line and decision record only).
- **Class**: UI-only (log / decision record).
- **Fix (web)**: `ai/src/phases/reserves.ts` (:205) and `ai/src/phases/movement-reactive.ts` (:163). With the switch off, record the centroid of the formation actually used.
- **Re-baseline**: none found (no test pins the centroid of an alternate placement).
- **Owner**: AI3. **Risk**: L. **Wave**: 4.
- **Done (wave 13)**: fixed behind the switch in `phases/reserves.ts`, `phases/movement-reactive.ts` and the driver's live copy `reactive/evaluators.ts` (unmarked before): the centroid is `util.ts formationCentroid` of the placed formation. In FIXED_DEFECT_IDS. Test `ai/test/zones-reserves-fixed-ai3.test.ts` (cf_g08 Deffkoptas: candidate 0 at (1470, 2270) logged, unit placed round (235, 198)).

#### AI3-3: strategic-reserve candidates merge every opponent zone into one polygon
- **Rule**: 20.04 "Before the Third Battle Round: … no models can be set up within your opponent's deployment zone" (txt:3267-3269).
- **Class**: AI decision quality. Only candidate filtering is affected. The final `isValidReinforcementPosition` (reserves.ts:569-578) checks each zone separately.
- **Fix (web)**: `ai/src/phases/reserves.ts generateStrategicReservesCandidates` / `opponentZonePoly`. With the switch off, keep a list of polygons and test each one.
- **Re-baseline**: none in faithful mode. Fixed mode matters only on maps where the opponent has more than one zone polygon. Add a unit test.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.
- **Done (wave 13)**: fixed behind the switch in `phases/reserves.ts generateStrategicReservesCandidates` and the driver's live copy `reactive/evaluators.ts` (unmarked before): each opponent zone polygon (`util.ts opponentZonePolys`) is tested on its own. In FIXED_DEFECT_IDS. Test `ai/test/zones-reserves-fixed-ai3.test.ts` (two corner zones: Godot's merged polygon keeps 4 candidates inside them and drops 2 free spots; fixed: none inside, none dropped). 11e reading kept: the zone ban applies in battle round 2 only, as the generator's round gate already does (reserves cannot arrive in round 1).

#### AI3-4: the intent `dest` can be INF for a unit with no positioned model (latent)
- **Rule**: n/a.
- **Class**: port note (no action). It cannot be reached from the decider today (`ai/src/eval/turn-plan.ts:276`).
- **Fix (web)**: none. Optionally skip units without a centroid.
- **Re-baseline**: none.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3 port note (unnamed): `_score_disembark_benefit` calls `.get("name")` on String abilities
- **Rule**: n/a.
- **Class**: port note (no action). In Godot this is a runtime error. The port reads such abilities as `""` (`ai/src/phases/disembark.ts`). No recorded game disembarks.
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3-RI1: a refused Rapid Ingress placement holds a human active player forever (stall, Z4-5)
- **Rule**: 15.07 (txt:2727-2728), 20.04 (txt:3264), 03.03 coherency (txt:519-520).
- **Class**: crash / stall. The human active player waits on the AI.
- **Fix (web)**: already on branch `origin/claude/w40k-ai3-movement`: `ai/src/driver/reactive.ts rapidIngress` (:100) plus `AiDriver.validateOnCopy`, active only when the active player is human. Land that branch. With the switch off, widen it to every seat (that is AI4-RI-PLACE). The engine half (refund / decline after USE) is Y3-5.
- **Re-baseline**: none for the human-only guard (AI-vs-AI unchanged). Test `ai/test/rapid-ingress-no-stall.test.ts` (ai3 branch). The y2-command branch's `engine/test/movement-rapid-ingress-stuck.test.ts` pins the engine side.
- **Owner**: AI3. **Risk**: L. **Wave**: 1.

#### AI3-MOVE-CAP: a normal move's placement fallbacks cap raw distance only, so a spot across difficult ground is refused
- **Rule**: 13.03 / 13.08 movement through terrain: the engine charges distance + `_get_movement_terrain_penalty` (difficult ground +2" per piece, vertical climb) against the unit's Move.
- **Class**: AI decision quality. STAGE_MODEL_MOVE is refused with "Model m# would exceed movement cap", and the driver then keeps the unit where it is. Sweep (fixed, 50 seeds): 10 + 4 refusals; regression net (seeds 1-10) on the checkpoint-22 merged tree: 1 (seed 8, R4, Telemon Heavy Dreadnought: 9.0" + 4.0" difficult ground > 10").
- **Godot**: the same. With `FIX_MOVE_TERRAIN_11E` at its shipped 0.0, the per-model clamp uses the charge penalty (28" on that path, so a 1" target), the collision resolver (`_resolve_movement_collision` spiral) and the formation fallback then place the model by raw distance <= `move_cap_px` (the terrain-aware tests and `_move_terrain_gate_failure` run only with the flag on). MovementPhase `_validate_stage_model_move` uses the movement penalty.
- **Fix (web)**: `ai/src/move/collision.ts tryMoveWithCollisionCheck` / `tryFormationMove`. With `!godotDefect(c.engine,'AI3-MOVE-CAP')` (and the flag off), a placement whose engine cost (`compute.ts engineMoveCapFailure` = `@w40k/engine/preview/movement legCostInches`, the validator's own distance + penalty) exceeds the planner's cap is rejected, and the caller's fraction ladder retries shorter.
- **Re-baseline**: faithful: none. Fixed mode: the what-if refusal sweep net (`whatif/test/ai-refusal-sweep.test.ts`, seed 8 no longer refused); unit test `ai/test/move-cap-fixed-ai3.test.ts`.
- **Owner**: AI3 (fixed at checkpoint 22). **Risk**: L. **Wave**: 3.
#### AI3-SM-BOOT: a save without a stratagem_manager section keeps the BOOT armies' faction stratagems
- **Rule**: faction stratagems belong to the army's faction / detachment (11e Core Rules, Stratagems; codex detachment rules). A Custodes Shield Host army has Shield Host stratagems, not Ork Kult of Speed ones.
- **Class**: wrong rules state. GameState.load_from_snapshot restores StratagemManager only `if state.has("stratagem_manager")` (GameState.gd:1780-1784). GameState._ready's _load_default_armies (recon_stomps for P1, custodes_lions for P2) has registered Kult of Speed / Lions of the Emperor definitions and lists, and they stay. So the loaded armies' own faction stratagems are missing, and the boot ones are offered instead. This is the same class as Godot's F5 / LIVE-4 fix, which covers only saves WITH the section. Oracle: `40k/tools/parity/export_boot_manager_goldens.gd` (all 43 committed fixtures without the section; their armies all differ from the boot ones).
- **Fix (web)**: `engine/src/stratagems/boot.ts applyBootStratagemManager`, called at load (game-test prepareLoadedState, the scenario harness). Faithful: the boot lists, plus `stratagem_manager.registry_factions` (TS-only, outside the extended hash) so the registry keeps the boot definitions; load_faction_stratagems_for_player clears it, as in Godot. Fixed: load_all_faction_stratagems for the loaded factions. In FIXED_DEFECT_IDS.
- **Re-baseline**: none for recorded games (their saves have the section). Scenario rows on the 43 fixtures can change in faithful mode (the boot stratagems are offered): see AI3's report.
- **Owner**: AI3 (load), Y2 (stratagem registry). **Risk**: M. **Wave**: 4.

#### AI3-ADV-CAP: an Advance resolved at once stages destinations planned for M+2"
- **Rule**: 10.05 ADVANCE: the unit's Move for the move is M + the D6 rolled. A plan made for M+2" can exceed a roll of 1.
- **Class**: AI quality (AI-only path). AIPlayer._execute_next_action (AIPlayer.gd:2715-2727) re-plans for the rolled cap only when BEGIN_ADVANCE paused (re-roll offer / stratagem window, `_execute_pending_advance_move`). When the roll resolves at once (no CP, re-roll used this phase), `_execute_ai_movement` stages the M+2" plan: on a roll of 1 the engine refuses every model ("would exceed movement cap"), and the retries recompute at 75/50/25% of M; on a roll of 3+ the extra inches are unused. Found by AI2's AI-vs-AI refusal sweep (`.llm/evidence/ai2-sweep/ai3-stage-move-cap.json.gz`: Allarus M7, roll 1, cap 8", planned 8.55").
- **Fix (web)**: `ai/src/driver/movement.ts afterMovementBegin`. With `!godotDefect(ctx,'AI3-ADV-CAP')`, BEGIN_ADVANCE goes through `executePendingAdvanceMove` with the phase's real cap. In FIXED_DEFECT_IDS.
- **Re-baseline**: none (recorded games and bench roots are faithful). Fixed-profile AI play changes.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3-MOVE-DEAD: the movement retries continue for a unit its own move destroyed
- **Rule**: a destroyed unit is not on the battlefield and cannot be selected to move (11e Core Rules).
- **Class**: AI-only (refused actions, no state change). A battle-shocked unit's Fall Back takes Desperate Escape tests at BEGIN_FALL_BACK; if they destroy it, the staging fails and AIPlayer._execute_ai_movement (AIPlayer.gd:2771-2870) re-begins the move at each scale, tries Desperate Escape and REMAIN_STATIONARY: the engine refuses each ("unit not on the battlefield"). Evidence: `.llm/evidence/ai2-sweep/ai3-fall-back-not-on-board.json.gz`.
- **Fix (web)**: `ai/src/driver/movement.ts executeAiMovement`. With `!godotDefect(ctx,'AI3-MOVE-DEAD')`, a unit with no models alive stops after a failed attempt (its movement intent is cleared). In FIXED_DEFECT_IDS.
- **Re-baseline**: none.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3-MOVE-TERRAIN: the Normal/Advance planner ignores the engine's terrain cost and 13.06 gate
- **Rule**: 13.06 Terrain and Movement: climbing onto terrain costs the vertical distance; dense features block a model's path.
- **Class**: AI quality (AI-only path). Godot already has the fix as the AI param FIX_MOVE_TERRAIN_11E (AIDecisionMaker.gd:1909-1928, _estimate_move_terrain_penalty / _move_path_blocked / _move_terrain_gate_failure), but it ships at 0: the planner prices a Normal/Advance move with the charge cost and gates it with the legacy polygon rule, so the engine refuses a destination that pays a climb ("would exceed movement cap": a Battlewagon Advance re-plan of 13.0" + 2" climb over a 14" cap) or crosses dense terrain. Evidence: AI3's sweep re-run, `ai/test/fixtures/refusal-sweep/ai3-stage-climb-*.json.gz`.
- **Fix (web)**: `ai/src/move/compute.ts moveTerrainFixOn`. With `!godotDefect(ctx,'AI3-MOVE-TERRAIN')` the fix is on whatever the param (same seat rule). In FIXED_DEFECT_IDS.
- **Re-baseline**: none (recorded games and bench roots are faithful).
- **Owner**: AI3. **Risk**: M (changes fixed-profile movement plans). **Wave**: 4.

#### AI3-FALLBACK-GATES: the fall-back planner checks neither 13.06 dense terrain, the terrain cost nor coherency
- **Rule**: 13.06 (dense terrain, climb cost); 05.03 unit coherency at the end of a move.
- **Class**: AI quality. AIDecisionMaker._compute_fall_back_destinations / _try_fall_back_positions check the path with the legacy polygon rule and the cap with the straight-line distance, and never check coherency after the perpendicular collision offsets: the engine refuses the stage ("Dense terrain blocks this model's path (rule 13.06)") or the confirm ("Unit coherency broken"). Evidence: `.llm/evidence/ai2-sweep/ai3-stage-dense-terrain.json.gz`, `ai3-confirm-coherency.json.gz`; AI3's re-run `ai/test/fixtures/refusal-sweep/ai3-stage-fallback-order.json.gz` (Meganobz m1 staged onto m3).
- **Fix (web)**: `ai/src/phases/engaged.ts computeFallBackDestinations` + `fallBackGateFailure`. With `!godotDefect(ctx,'AI3-FALLBACK-GATES')` a candidate is skipped (next fraction / direction) when a model's path fails can_move_through_11e on its own base, its distance plus the engine terrain cost exceeds M, a model would land on a mate the driver has not staged yet (the engine checks each stage against the mates at their start), or the unit would be out of coherency. In FIXED_DEFECT_IDS. Wave 13 (Y3, same switch): a model's path crosses a MONSTER / VEHICLE base, friendly or enemy (MovementPhase._path_crosses_monster_vehicle_bases, applied by the phase in every mode; the unit can FLY or move through models: not checked); found by the ironhands-vs-wolves fixed sweep (Wulfen with Storm Shields / Eradicators falling back across a vehicle, refused 'Cannot move through Monster or Vehicle models'). Test `ai/test/fallback-mv-path-fixed-y3.test.ts` (fixture refusal-sweep/y3-fallback-through-vehicle).
- **Re-baseline**: none.
- **Owner**: AI3. **Risk**: M. **Wave**: 4.

#### AI3-EDGE-MARGIN: model centres are clamped 30 px from the board edge, inside a 40 mm base
- **Rule**: a model cannot be placed beyond the battlefield edge (engine: the base's bounds inside the board).
- **Class**: AI quality. AIDecisionMaker.BASE_MARGIN_PX = 30 px is the centre margin at every clamp of the movement planner; a 40 mm base's radius is 31.5 px (bigger bases more), so the engine refuses the stage ("Model cannot be placed beyond the board edge"). Evidence: `.llm/evidence/ai2-sweep/ai3-stage-board-edge.json.gz`.
- **Fix (web)**: `ai/src/move/collision.ts edgeMarginPx` (max(30 px, bounding radius + 0.5 px)), used by tryMoveWithCollisionCheck, tryFormationMove, resolveMovementCollision and the fall-back planner (`phases/engaged.ts`). Not changed: scout, reserves, reactive placements, pile-in/consolidate/charge (AI2). The dogleg waypoint is checked under AI3-DOGLEG-WAYPOINT. In FIXED_DEFECT_IDS.
- **Re-baseline**: none.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3-DOGLEG-WAYPOINT: the TWO-LEG waypoint is checked against terrain only
- **Rule**: a model cannot end a move (here: the staged waypoint) on top of another model.
- **Class**: AI quality. AIDecisionMaker._plan_dogleg picks the waypoint around a solid feature with terrain checks only; AIPlayer stages the waypoint first and the engine refuses it when it lands on another model ("Cannot end move on top of another model"), then the straight line, which crosses the dense feature the dogleg was for. Evidence: AI3's sweep re-run, `ai/test/fixtures/refusal-sweep/ai3-stage-dogleg-waypoint.json.gz` (Telemon around catwalk-25); every movement refusal left after the other fixes (18 in 200 games) is this one.
- **Fix (web)**: `ai/src/move/compute.ts planDogleg` + `doglegWaypointOccupied`. With `!godotDefect(ctx,'AI3-DOGLEG-WAYPOINT')` a waypoint where a model of the unit would overlap another model is skipped. In FIXED_DEFECT_IDS. Also (found by the ironhands-vs-wolves sweep once COHERENCY-ONE-GROUP changed those games): a waypoint that puts a model over the board edge is skipped, and if a model's waypoint would stand on a squad mate at the moment it is staged (`waypointOnSquadMate`), the move is planned again without a dogleg.
- **Re-baseline**: none.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3-REPLAN-WAYPOINTS: a re-planned move keeps the old (or no) TWO-LEG waypoints
- **Rule**: 13.06 Terrain and Movement: a model cannot move through a dense feature over 2".
- **Class**: AI quality (AI-only path). AIPlayer._execute_pending_advance_move (AIPlayer.gd:1688-1693) and the staging-failure retries replace a move's destinations with a re-plan but not its waypoints: a re-plan that doglegs round a solid feature (TWO-LEG) is staged as a straight line through it, which the Movement phase refuses, and an earlier plan's waypoints stay with the new destinations. Found by AI2's fixed-profile sweep on the wave-10 epic-bell (seed 27, the only movement refusal left): `ai/test/fixtures/refusal-sweep/ai3-stage-dense-generator-s27.json.gz` (Battlewagon Advance re-rolled to 15", dogleg round generator-38).
- **Fix (web)**: `ai/src/driver/movement.ts executePendingAdvanceMove` and the retries in `executeAiMovement`. With `!godotDefect(ctx,'AI3-REPLAN-WAYPOINTS')` the re-plan's own waypoints (attachMoveWaypoints over the new destinations) are staged with it. In FIXED_DEFECT_IDS.
- **Re-baseline**: none. Test `ai/test/replan-waypoints-fixed-ai3.test.ts`.
- **Owner**: AI3. **Risk**: L. **Wave**: 4.

#### AI3-PATH-ENEMY: the movement planner sends a Normal / Advance path through enemy bases
- **Rule**: a model making a Normal move or an Advance cannot move through enemy models (FLY and move-through-models units excepted).
- **Class**: AI quality (AI-only path). AIDecisionMaker's per-model placement (`_try_move_with_collision_check`, `_resolve_movement_collision`, the formation and ring fallbacks) checks the destination (engagement range, overlaps, walls), solid terrain and MONSTER / VEHICLE paths, never a path through ordinary enemy bases; the Movement phase refuses the stage ("Cannot move through enemy models during Normal Move or Advance", MovementPhase._path_crosses_enemy_bases). Reproduces in faithful with every AI3 switch off. Found by AI3's fixed-profile `--swap` sweep (seed 4): `ai/test/fixtures/refusal-sweep/ai3-stage-advance-through-enemies.json.gz` (Battlewagon Advance, re-roll declined, cap 15"; the re-plan sends m1 through enemy bases).
- **Fix (web)**: `ai/src/move/collision.ts enemyPathTester` (the phase's own `pathCrossesEnemyBases`, with its FLY / move-through-models / mode gates; only for a NORMAL or ADVANCE move). With `!godotDefect(ctx,'AI3-PATH-ENEMY')` a straight path through enemy bases sends the model to collision resolution, and the resolver, the ring fallback and the formation fallback refuse such candidates; a TWO-LEG dogleg clears solid terrain only if neither leg crosses an enemy base (`move/compute.ts pathBlockedBySolidTerrain`, and the per-model waypoint in `computeMovementTowardTarget`; from Y3's review). In FIXED_DEFECT_IDS.
- **Re-baseline**: none (faithful byte-exact). Test `ai/test/movement-path-enemy-fixed-ai3.test.ts` (the seed-4 dump, and the s27 dogleg state with an enemy beside the waypoint).
- **Owner**: AI3. **Risk**: L. **Wave**: 13.

#### AI3-PR1: Godot `_process_place_reinforcement` SCRIPT ERRORs on `[x, y]` array positions
- **Rule**: n/a (wire format; Godot's own UI sends Vector2).
- **Class**: already fixed / not copied. The engine's `engine/src/phases/movement/reserves.ts arrivalChanges` (:247) handles arrays (`Array.isArray(pos) ? pv.x : pos.x`). Only Godot crashes.
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: Y3 (engine movement); R1 if Godot is ever patched. **Risk**: L. **Wave**: 4.

#### AI2 branch-only: army data (origin/claude/w40k-ai2-charge-fight)

#### AI2-D1: hull / large models get a 32 mm round base
- **Rule**: n/a (data). The Wahapedia datasheets give "Use model" for these, e.g. orks/wahapedia/Datasheets_models.csv Trukk / Battlewagon. 01.02 / 01.04 measure from the base or the model (txt:120, 163).
- **Class**: data defect. `40k/data/40kdc/units.json` has `{shape:'hull', draft:true}` with no dimensions (still true here). `web/packages/builder-core/src/gameformat.mjs` (:551-558) falls back to 32 mm. `BASE_SIZE_OVERRIDES` (:69) covers only stompa and wazbom-blastajet.
- **Fix (web)**: add hull footprints (rectangle / oval dimensions) to `BASE_SIZE_OVERRIDES` or to the dataset for Battlewagon, Big'ed Bossbunka, Gargantuan Squiggoth, Gunwagon, Mek Gunz, Trukk, Anathema Psykana Rhino, then regenerate the armies (builder-core and scripts/40kdc). This is data, so `godotDefect` cannot gate it. Godot loads the same data, so the faithful parity tests must keep the old army files, or be re-exported from Godot together with the new data.
- **Re-baseline**: `engine/test/army-data-goldens.test.ts` (ai2 branch) is re-exported. Replays carry their own initial state and are unaffected. Any test that loads `40k/armies/*.json` fresh (setup / deployment goldens) needs a check.
- **Owner**: AI2 (army data loaders). **Risk**: H (footprints change deployment, engagement, charges and terrain for every vehicle). **Wave**: 4.

#### AI2-D2: the 'Ardmob datasheets cost 0 points
- **Rule**: n/a (data). There is no 'Ardmob row in .llm/codex_11e_wahapedia/orks/wahapedia/Datasheets.csv (not found), so no codex price exists.
- **Class**: data defect.
- **Fix (web)**: exclude cost-0 'Ardmob datasheets from the converters / builder pick list (builder-core gameformat.mjs, scripts/40kdc generate-armies), or source a price.
- **Re-baseline**: `engine/test/army-data-goldens.test.ts` (ai2 branch) and the builder unit tests if the list changes.
- **Owner**: AI2 (army data). **Risk**: L. **Wave**: 4.

#### Y4: shooting (Y4-15, Y4-16 in the slice; Y4-17 branch-only)

#### Y4-15: the staged pause's weapon name comes from `get_weapon_profile` with no board, so it shows the id
- **Rule**: n/a (presentation).
- **Class**: UI-only. The board and ui-kit already show the datasheet name (`board/src/flows.ts:435`, `ui-kit/src/shooting.ts:155`).
- **Fix (web)**: `engine/src/phases/shooting/interactive.ts weaponProfile / weaponName` (:65-72). With `!godotDefect(ctx,'Y4-15')`, call `getWeaponProfile(id, sp.state, tables)`. After that the board / ui-kit workarounds can go.
- **Re-baseline**: staged dice / progress `weapon_name` in `engine/test/shooting-gut-ports.test.ts` (:206, :243 keys) stays faithful. Not hashed (phase_state). `board/test/shooting-stage.test.ts:57` is unaffected.
- **Owner**: Y4. **Risk**: L. **Wave**: 4.

#### Y4-16: RESOLVE_SHOOTING accepted mid-sequence; it re-resolves the attack and the unit can SHOOT again
- **Rule**: 10.02 SHOOT: "A unit is eligible to shoot if it is on the battlefield and has not already been selected to shoot this phase" (txt:1469-1470).
- **Class**: rules bug. It shares a root with Y4-13 (RESOLVE_SHOOTING is offered whenever `confirmed_assignments` is non-empty).
- **Fix (web)**: `engine/src/phases/shooting/phase.ts` validate case RESOLVE_SHOOTING (:761) and `queries.ts` offer (:73). With `!godotDefect(ctx,'Y4-16')`, refuse and do not offer it while `resolution_state.mode` is sequential / sequential_staged with a weapon under way. Fix together with Y4-13.
- **Re-baseline**: faithful: `engine/test/shooting-staged-resolve-defect.test.ts` and `shooting-gut-ports.test.ts` "GODOT DEFECT Y4-13" are unchanged. RESOLVE_SHOOTING appears in 0 replays. Add a fixed-mode test: refused at the hit pause. The SIM legal-policy play-outs could have picked it, so check the sim tests.
- **Owner**: Y4. **Risk**: L. **Wave**: 2.

#### Y4-17: PRIME TARGET's free hit re-roll is never applied on the atomic SHOOT path
- **Rule**: codex Custodes PRIME TARGET (custodes/RULES.md:158): "Your unit's ranged attacks can: Re-roll one hit roll. Re-roll one wound roll. Re-roll one damage roll." Ruling: .llm/codex_11e_wahapedia/RULINGS.md:54 (auto / AI re-rolls the first failed hit).
- **Class**: rules bug. The SM Aquilon Optics ability uses the same single-re-roll grant (RULINGS.md:439).
- **Fix (web)**: `engine/src/attack/ranged.ts resolveAssignmentHits` (:593, `if (!staged)`). `resolveShootUntilWounds` uses path 'staged' for the AI's SHOOT (`shooting/phase.ts resolveAiShoot` :1295) as well as for the human dock. Add an `autoRerolls` flag passed from the atomic SHOOT / non-staged RESOLVE_SHOOTING. With `!godotDefect(ctx,'Y4-17')`, call `auto_single_reroll_hit` there. Keep the human staged dock's manual pick. No GODOT DEFECT marker in this tree; the y2-command branch has only the ledger line.
- **Re-baseline**: faithful replays that use the grant stay as they are: replay-coverage g111 / g124, replay-extra g68 (Custodes PRIME TARGET), replay-astartes g27 / g45 and replay-ai-parity g54 (Gladiator Lancer grant). Y6's `export_shooting_goldens.gd` goldens (y6 branch) also stay. Fixed mode changes those games and the sim / what-if hashes. Add a fixed-mode test: a failed hit is re-rolled on SHOOT.
- **Owner**: Y4 (with Z4 for the Custodes hook). **Risk**: M. **Wave**: 3.

#### Y4-18: a staged weapon left with no eligible models crashes the wound stage; the shooter is stuck
- **Rule**: 10.07 / 13 SELECT TARGETS: a model that cannot see or reach the target makes no attacks; the unit's other weapons still resolve. Godot re-validates at resolve time (`RulesEngine._resolve_assignment_hits` SPLIT-FIRE filter, RulesEngine.gd:2216-2228) and returns `hit_context {}` with "No eligible models in range/LoS".
- **Class**: rules bug (crash). In the staged dock path `_staged_roll_hits` stashes that empty context and (Fast roll) `_staged_continue_to_wounds` calls `resolve_shoot_wounds({})`; `_resolve_assignment_wounds` reads `hit_context["assignment"]` off the empty dict (a GDScript runtime error). The port throws reading `actor.id` (Custodes `merge_attack_mods`), so CONTINUE_SEQUENCE / CONTINUE_TO_WOUNDS are rejected: app-turn gap G12 ("Next weapon (N left)" does nothing; only Complete shooting moves on), on cp15 the board's auto-continue retry loop (G13).
- **Fix (web)**: `engine/src/attack/ranged.ts resolveShootWounds`. With `!godotDefect(ctx,'Y4-18')` (env.ctx), an empty hit context resolves as no wounds (`save_data_list: []`), so the shared no-wounds tail goes on to the next weapon. In FIXED_DEFECT_IDS (new games).
- **Re-baseline**: none faithful. (Merge of claude/w40k-y4-shooting 56ad41904: Y4's 4b9e8f86b verified the faithful outcome headless on Godot 4.4.1: after the SCRIPT ERROR at RulesEngine.gd:3096 the typed `resolve_shoot_wounds` returns `{ dice [], no_wounds false, save_data_list [] }` and ShootingPhase finishes the weapon as one that caused no wounds; the faithful path now answers exactly that instead of throwing. Fixed mode answers `no_wounds: true`.) Godot's recorded games never reach it (their AI uses the atomic SHOOT, whose `resolveShootUntilWounds` returns on an empty context). Repro: `.llm/repro/g12-g13-continue-sequence-cp15.json.gz`; the AI4 strict app gate (`game-test/scripts/app-turn.ts --strict --rules-profile fixed`) on desktop T1 P1 (the Caladius's third weapon). Pinned by `engine/test/shooting-staged-resolve-defect.test.ts` (Y4-18 tests).
- **Owner**: Y4 (fixed at checkpoint 21). **Risk**: L. **Wave**: 2.

#### Y4-19: validate_shoot accepts a weapon none of whose bearers can reach the target (the board refuses it)
- **Rule**: 04.02 / 10.03: a model makes ranged attacks with a weapon only at a target within that weapon's range of it and visible to it (docs/rules/40k_11th_edition_core_rules.txt, SELECT TARGETS).
- **Class**: rules bug (board-vs-engine mismatch). `RulesEngine._check_target_visibility` (RulesEngine.gd:6750) passes when ANY model of the shooting unit is in range / LoS, so `validate_shoot` (SHOOT, and ASSIGN_TARGET through `_validate_assign_target`) accepts an assignment whose bearers are all out of reach; the resolution's per-model safety net (`_resolve_assignment_hits` SPLIT-FIRE filter) then drops every bearer: 0 attacks, the unit marked shot. The AI's AIR-2 sanitizer uses the same unit-level `weapons_in_range`, so it fires such weapons. The board checks per bearer (`splitFireOptions` / `getEligibleShooterModels`) and says "can't fire on … (range / line of sight)". Found by Y1's head-2 human-game --active (g70, Orks human: faithful #145, fixed #266): Warbikers Beta's only Busta Rokkit bearer 24.42" from Allarus Custodians (range 24").
- **Fix (web)**: `engine/src/validate/shoot.ts`: with `!godotDefectOn(board, 'Y4-19')`, refuse an assignment with no listed model (none listed: no bearer) in `getEligibleShooterModels`. `ai/src/eval/shooting.ts sanitizeShootAssignments`: keep only the bearers that can fire (new optional `RulesPort.eligibleShooterModels`), drop the assignment if none, so the fixed engine never refuses the AI's SHOOT (a refused SHOOT makes the driver skip the whole unit).
- **Re-baseline**: none faithful. Tests: `engine/test/shooting-bearer-reach-y4-19.test.ts`, `ai/test/shoot-bearer-reach-fixed-y4-19.test.ts` (fixture `engine/test/fixtures/g70-busta-out-of-reach-seq145.json.gz`).
- **Owner**: Y4 (AI1 for the sanitizer). **Risk**: L. **Wave**: 13.

#### Y4-20: the attacker's shooting actions are accepted while the defender's reactive stratagem window is open
- **Rule**: codex WHEN "Your opponent's Shooting phase, when an enemy unit targets a friendly unit" (e.g. custodes VIGIL UNENDING): the stratagem is used after targets are selected and before the attacks are made.
- **Class**: rules bug (ordering) reachable only in a networked / asynchronous game. ShootingPhase sets `awaiting_reactive_stratagem` (CONFIRM_TARGETS, the atomic SHOOT) but no validate checks it (Godot ShootingPhase.gd has no gate either: its AI answers inside the signal, a human defender's dialog is modal). Seen in human-game --active g70 --human 1 --profile fixed (Y4, seq 223-226): Battlewagon A's CONFIRM_TARGETS opened P2's window, the human's RESOLVE_SHOOTING / SELECT_SHOOTER / a GRENADE went through before the AI answered, the flag stayed set and the stale P2 prompt produced a refused click ("Player ID mismatch").
- **Fix (web)**: `engine/src/phases/shooting/phase.ts` validate + `queries.ts availableActions`: with `!godotDefect(ctx, 'Y4-20')`, an allow-list: while the window is open only `REACTIVE_RESPONSES` (USE / DECLINE_REACTIVE_STRATAGEM) is accepted; every other shooting-phase action (`REACTIVE_LOCKED_ACTIONS` = SHOOTING_ACTIONS minus those two) is refused and not offered. The board waits on it: `board/src/flows.ts reactiveWindowWait` -> interact's `#reactive-wait` notice ("Waiting for Player N's stratagem decision"), no shooter list / firing order / Shoot All / GRENADE.
- **Re-baseline**: none faithful (bench-game --check identical). Tests: `engine/test/shooting-reactive-window-lock-y4-20.test.ts` (cf_g01 Smokescreen window), `board/test/reactive-window-wait-y4-20.test.ts`, board e2e `--only reactivewait` (cus11e_c7_enemy_shoot, seat P1, desktop + phone, fixed and faithful).
- **Owner**: Y4. **Risk**: L. **Wave**: 13.

#### Summary

### §C: Z2, targeting findings, Y1 secondaries / primary missions, Y1b turn timer, Y5 charge, Z1 Orks, Y2 command, Y3-4/5, Z1-M1


Rules text: docs/rules/40k_11th_edition_core_rules.txt (online: https://wahapedia.ru/wh40k11ed/the-rules/core-rules/).
Code checked on branch claude/w40k-c1-cleanup (HEAD 3da2b3702); Y3-4/Y3-5 read from origin/claude/w40k-y3-movement and
Z1-M1 from origin/claude/w40k-z1-orks (git show, read-only). Unlabelled findings get a local ID (marked "local ID").

#### Codex: Orks stratagems (session Z2)

#### U1 — unseeded randi_range fallback (cross-reference only)
- **Rule**: n/a — RNG plumbing.
- **Class**: `already fixed / not copied` (not copyable: `codex/common.ts:16,538`, `codex/orks/stratagems/movement.ts:438`).
- **Fix (web)**: none. Full triage belongs to the session U section (def-union.md:62), not repeated here.
- **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Z2-D1 — DUBIOUS RESTRAINT secures the objective in place (difference, not a copy)
- **Rule**: 14.03 "that objective remains under their control ... until their opponent's level of control ... is greater" (txt:2430); codex orks/wahapedia/Stratagems.csv DUBIOUS RESTRAINT.
- **Class**: `port note (no action)` — port returns the `mission_manager.*` writes as apply diffs (`codex/orks/stratagems/movement.ts:8`); same final state.
- **Fix (web)**: none. **Re-baseline**: none (ork-stratagem-goldens.test.ts already matches).
- **Owner**: Z2. **Risk**: L. **Wave**: 4.

#### Z2-D2 — IMPENDING KRUNCH battle-shock written in place and as diffs (difference)
- **Rule**: codex Stratagems.csv IMPENDING KRUNCH "Each enemy unit engaged with your unit makes a battle-shock roll, with -1".
- **Class**: `port note (no action)` — port returns diffs only, reads via a scratch copy (`codex/orks/stratagems/deps.ts:349-365`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Z2. **Risk**: L. **Wave**: 4.

#### Z2-LOS (local ID) — Stompa -> Deffkilla Wartrike line of sight differed (2.2 targeting)
- **Rule**: 06.01 "Line of sight is used to determine visibility between models" (txt:1025).
- **Class**: `already fixed / not copied` — a TS port bug, not a Godot defect: fixed when `terrainPieceInches` read the save's PackedVector2Array polygons; the named exception was removed (`test/ork-stratagem-goldens.test.ts:26`, UPSTREAM list now empty).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y4. **Risk**: L. **Wave**: 4.

#### Z2-FNP (local ID) — CustodesKatah.fnp_vs missing for FLYIN' HEADBUTT mortal wounds
- **Rule**: 24.12 "Each time a model with this ability would lose a wound, roll one D6" (txt:3731-3733).
- **Class**: `already fixed / not copied` (entry says resolved: Z3 registered it; FLYIN' HEADBUTT case matches).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Z3. **Risk**: L. **Wave**: 4.

#### Z2-FW (local ID) — codex `apply` hook combined as concat dropped `{diffs, followup}`
- **Rule**: n/a — framework (hook kind), not a Godot defect.
- **Class**: `already fixed / not copied` (fixed by Z5: hook kind `first`, owner-only answer).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Missions / secondaries / scoring (session Y1)

#### Y1-1 — reserves destroyed at end of Round 3 never reach SecondaryMissionManager
- **Rule**: 20.04 "At the end of the third battle round ... all strategic reserves units that have not made one or more ingress moves are destroyed" (txt:3276-3277); kill cards no-prisoners / bring-it-down / a-grievous-blow (40k/data/40kdc/missionCards.json).
- **Class**: `rules bug` (M: whether "destroyed this turn" kill cards should count these is a timing question; end of round is after the turn's end-of-turn scoring).
- **Fix (web)**: `src/phases/scoring/turn-end.ts` (`_destroy_remaining_reserves` port, ~line 161): behind `!godotDefect(ctx,'Y1-1')` apply the alive=false diffs to the tx (`mid_action`) before `checkAndReportUnitDestroyedTx`, so SMM sees dead models.
- **Re-baseline**: faithful: `test/scoring-phase.test.ts:120` unchanged; add fixed-mode test asserting `secondary_missions.units_destroyed_this_turn` holds R and E. Recorded games reaching round-3 END_SCORING with undeployed reserves: not checked, re-record if any.
- **Owner**: Y1. **Risk**: M (rules timing ambiguity; may alter VP in round 4). **Wave**: 2.

#### Y1-2 — `_check_enemy_unit_destroyed_this_turn` has no owner filter
- **Rule**: missionCards.json "no-prisoners": "Score per enemy unit destroyed this turn". Condition not used by the 11e deck (the 11e path is the owner-filtered counter `countEnemyUnitsDestroyed`).
- **Class**: `rules bug` (latent: unreachable on the 11e deck; `events.ts:73` while-active path also has no owner filter).
- **Fix (web)**: `src/missions/secondary/conditions.ts` `checkEnemyUnitDestroyedThisTurn` (:416): skip `d.owner === player` when `!godotDefect(ctx,'Y1-2')` (needs ctx threaded into the SmmView).
- **Re-baseline**: none pins it; add a fixed-mode unit test. **Owner**: Y1. **Risk**: L. **Wave**: 1.
- **Done (Y1 a7b50e99f, on `claude/w40k-y1-missions-scoring` 03d0da479)**: behind the switch, with a fixed-mode test.

#### Y1-3 — `_check_infantry_horde_destroyed` has no owner filter
- **Rule**: missionCards.json "a-grievous-blow": "Score per enemy unit with a Starting Strength of 13 or more destroyed". Not on the 11e deck.
- **Class**: `rules bug` (latent). **Fix (web)**: `conditions.ts` `checkInfantryHordeDestroyed` (:424): owner filter behind `!godotDefect(ctx,'Y1-3')`.
- **Re-baseline**: none; add fixed-mode unit test. **Owner**: Y1. **Risk**: L. **Wave**: 1.
- **Done (Y1 a7b50e99f, on `claude/w40k-y1-missions-scoring` 03d0da479)**: behind the switch, with a fixed-mode test.

#### Y1-4 — `_check_monster_vehicle_destroyed` has no owner filter
- **Rule**: missionCards.json "bring-it-down": "Score per enemy model with a Wounds characteristic of 10 or more destroyed". Not on the 11e deck.
- **Class**: `rules bug` (latent). **Fix (web)**: `conditions.ts` `checkMonsterVehicleDestroyed` (:435): owner filter behind `!godotDefect(ctx,'Y1-4')`.
- **Re-baseline**: none; add fixed-mode unit test. **Owner**: Y1. **Risk**: L. **Wave**: 1.
- **Done (Y1 a7b50e99f, on `claude/w40k-y1-missions-scoring` 03d0da479)**: behind the switch, with a fixed-mode test.

#### Y1-5 — `_check_overwhelming_force` has no owner filter
- **Rule**: missionCards.json "overwhelming-force": "Score per enemy unit that started the turn within range of one or more objectives and was destroyed". The 11e card scores via the counter.
- **Class**: `rules bug` (latent for the boolean check; `events.ts:75` while-active branch has the same gap). **Fix (web)**: `conditions.ts` `checkOverwhelmingForce` (:467) and `events.ts` :73-75: owner filter behind `!godotDefect(ctx,'Y1-5')`.
- **Re-baseline**: `test/secondary-deck-11e.test.ts:104` reads the scoring row only (unchanged); add fixed-mode test. **Owner**: Y1. **Risk**: L. **Wave**: 1.
- **Done (Y1 a7b50e99f, on `claude/w40k-y1-missions-scoring` 03d0da479)**: behind the switch, with a fixed-mode test.

#### Y1-6 — Outflank edge / territory test uses model centres (suspected)
- **Rule**: 01.04 "measure to or from the closest part of that model's base" (txt:166-169); missionCards.json "outflank": "within 6 inches of one or more battlefield edges and not within your territory".
- **Class**: `rules bug`.
- **Fix (web)**: `conditions.ts` `checkUnitsNearBoardEdges` (:688): behind `!godotDefect(ctx,'Y1-6')` subtract the base radius from the edge distance and make `isUnitPartlyInRect` base-aware (any part of a base inside = within).
- **Re-baseline**: faithful unchanged; `test/secondary-score.test.ts` (18 recorded bundles' SCORING entries) and replay corpus need fixed-mode re-record where Outflank was active; add fixed-mode unit tests.
- **Owner**: Y1. **Risk**: M (changes VP in AI games). **Wave**: 3.

#### Y1-7 — Beacon 3 VP: centre test vs deployment zone, status not read (suspected)
- **Rule**: 01.04 (txt:166-169); missionCards.json "beacon": "3 VP if the beacon unit is on the battlefield and not within your deployment zone".
- **Class**: `rules bug`.
- **Fix (web)**: `conditions.ts` `checkUnitOutsideOwnDz` (:767): behind `!godotDefect(ctx,'Y1-7')` require status on the battlefield and test base overlap with the DZ polygon (distance to polygon <= base radius).
- **Re-baseline**: as Y1-6 (secondary-score.test.ts bundles, replay corpus with Beacon); fixed-mode unit tests. **Owner**: Y1. **Risk**: M. **Wave**: 3.

#### Y1-8 — Beacon 5 VP: model centres vs territory (suspected)
- **Rule**: 01.04 (txt:166-169); missionCards.json "beacon": "5 VP if it is on the battlefield and not within your territory".
- **Class**: `rules bug`.
- **Fix (web)**: `conditions.ts` `checkUnitOutsideOwnTerritory` (:799): base-aware `isUnitPartlyInRect` behind `!godotDefect(ctx,'Y1-8')` (share the helper with Y1-6).
- **Re-baseline**: as Y1-7. **Owner**: Y1. **Risk**: M. **Wave**: 3.

#### Primary missions / ActionsManager (session Y1-primary)

#### PM1 — no Hold Position action when a card registers a mission action
- **Rule**: 16.01 "The actions players can use can be found in other publications such as mission packs" (txt:2794-2796). A generic HOLD POSITION action: not found in the core txt or docs/rules/11th_edition_missions_gdm2026.md.
- **Class**: `rules bug` (inconsistent availability; first confirm whether Hold Position exists in 11e at all — if not, the fix is to remove it everywhere instead).
- **Fix (web)**: `src/missions/primary/actions.ts` `definitionsFor` (:168): behind `!godotDefect(ctx,'PM1')` always include `hold_position` alongside the derived `mission_*` actions.
- **Re-baseline**: faithful unchanged (`test/actions-iss057-11e.test.ts`, `test/shooting-actions-11e.test.ts`, board `test/shoot-all.test.ts`); fixed mode changes AI action choices in Sabotage / Vanguard Operation / Gather Intel games -> AI-vs-AI recordings re-record; add fixed-mode test.
- **Owner**: Y1. **Risk**: M. **Wave**: 3.
- **Done (Y1 a7b50e99f, on `claude/w40k-y1-missions-scoring` 03d0da479)**: behind the switch, with a fixed-mode test.

#### PM2 — `get_pending_relic_setup_11e` query clears the prompt flag
- **Rule**: n/a — implementation side effect; the outcome ("a consumed marker (sweep) closes the setup window") is Godot's tested intent.
- **Class**: `Godot-intended (not a bug)` (behaviour right, placement wrong).
- **Fix (web)**: optional cleanup: move the `_relic_setup_prompt_pending` clear into the Sensor Sweep completion (`src/missions/primary/prompts.ts:378-391`, `phases/command/missions-port.ts:116`); no switch needed if final state is identical.
- **Re-baseline**: `test/card-action-prompts-11e.test.ts` unchanged. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### PM3 — objective summary counts every uncontrolled objective as contested
- **Rule**: 14.02 "If both players have the same level of control ... that objective is not controlled by either player" (txt:2409-2419); display only.
- **Class**: `UI-only`.
- **Fix (web)**: `src/missions/primary/queries.ts:74`: count `contested` only when both players have level > 0 and tie; else `uncontrolled`, behind `!godotDefect(ctx,'PM3')`.
- **Re-baseline**: `test/objective-goldens.test.ts` / `missions-core.test.ts` if they read the summary (faithful unchanged); add fixed-mode test. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### PM-NC (local ID) — mission action registry / use counts kept in state (not copied)
- **Rule**: n/a — state-model fixes (Godot load_state never re-registers mission actions; static `_use_counts` leak across games).
- **Class**: `already fixed / not copied` (`actions.ts:10-30`, `mission_manager.action_use_counts` outside the extended hash).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### @w40k/net turn timer (session Y1b) — not rules

#### Y1b-T1 (local ID) — auto-timeout action resets the consecutive-timeout count
- **Rule**: n/a — room policy. **Class**: `already fixed / not copied` (`net/src/turn-timer.ts:31,184`, default `seat-actions`; `any-action` reproduces Godot).
- **Fix (web)**: none. **Re-baseline**: none (no hash depends on it). **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### Y1b-T2 (local ID) — warning loop re-announces thresholds
- **Rule**: n/a — UI. **Class**: `already fixed / not copied` (`turn-timer.ts:32-34,151`: each threshold once).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### Y1b-T3 (local ID) — deployment timeout counts every unit of both players
- **Rule**: n/a — room timer policy (docstring says units to deploy).
- **Class**: `UI-only` (timer length only).
- **Fix (web)**: `net/src/turn-timer.ts` deployment timeout (DEPLOYMENT_PER_UNIT_MS, :50-52): count only the deciding player's UNDEPLOYED units; plain net option (engine switch not involved).
- **Re-baseline**: net turn-timer unit tests only. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### Y1b-K1 (local ID) — no 10e primary scoring fallback when 11e cards are absent
- **Rule**: n/a — plan §10.1 11e-only divergence. **Class**: `port note (no action)` (`missions/primary/lifecycle.ts:209-213` logs a warning; every `initializeMission` state has 11e cards).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### Y1b-M1 (local ID) — when-drawn dialog submits RESOLVE_MARKED_FOR_DEATH / TEMPTING_TARGET as the drawer
- **Rule**: n/a — Godot multiplayer authority gap. **Class**: `already fixed / not copied` (@w40k/net routes it as a decision, `net/src/decisions.ts:83`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y1. **Risk**: L. **Wave**: 4.

#### Charge phase (session Y5)

#### R2 (confirmation) — live charge distance cap never applied to [x, y] array paths
- **Rule**: 11.02 "Make a charge roll by rolling 2D6: the result is the maximum distance for the charge move" (txt:1624); 11.04 "MAXIMUM DISTANCE: Charge roll." (txt:1641).
- **Class**: `rules bug` (affects every AI / network / replay APPLY_CHARGE_MOVE). Base R2 entry: def-union.md:42 (session R); triaged here once.
- **Fix (web)**: `src/rules/charge.ts` `validateChargeMovementConstraints` (~:987-1013) and `preview/charge.ts:93`: behind `!godotDefect(ctx,'R2')` convert array points before `distance_polyline` so the cap applies.
- **Re-baseline**: faithful unchanged; fixed mode can refuse recorded AI moves that overshoot -> replay corpus / AI-vs-AI recordings need fixed-mode re-record; add fixed-mode test (array path longer than the roll is refused). No named unit test found that pins R2 explicitly.
- **Owner**: Y5. **Risk**: H (AI charge planner may rely on the missing cap). **Wave**: 3.

#### Y5-1 — validation writes post-roll target selection into pending_charges
- **Rule**: n/a — validation side effect. **Class**: `already fixed / not copied` (`phases/charge/phase.ts:21-24`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y5. **Risk**: L. **Wave**: 4.

#### Y5-2 — APPLY_CHARGE_MOVE accepted while a re-roll decision is pending
- **Rule**: 15.02 COMMAND RE-ROLL "WHEN: Any phase, just after you make one of the following rolls ... Charge roll" (txt:2651-2672).
- **Class**: `rules bug` (move made with dice still being re-rolled; decision then re-rolls a charge that already moved).
- **Fix (web)**: `src/phases/charge/phase.ts` `validateApplyChargeMove` (:356): behind `!godotDefect(ctx,'Y5-2')` refuse while `l.awaiting_reroll_decision || l.awaiting_ability_reroll` (same guard as :240).
- **Re-baseline**: none found pins it (AI answers the pause first); add fixed-mode test in `test/charge-phase.test.ts`. **Owner**: Y5. **Risk**: L. **Wave**: 1.

#### Y5-UI-1 — the shooter readout never shows "+1 to Hit" / "+1 to Wound" (wrong flag names)
- **Rule**: n/a (display). Godot `ShootingController._refresh_shooter_status` (:1509-1531) reads `effect_plus_one_to_hit` / `effect_plus_one_to_wound`, which nothing sets (EffectPrimitives.gd:196/201 write `effect_plus_one_hit` / `effect_plus_one_wound`), and knows only the `ones` / `all` re-roll scopes (`failed`, the Orks' `non_crit` show nothing).
- **Class**: `UI defect` (the player is not told of an active +1 to hit / wound).
- **Fix (web)**: ui-kit `unit-card.ts effectTags` / `unitCardView`: behind `!godotDefect(ctx,'Y5-UI-1')` the "▸" effects chip reads the engine vocabulary (+1 to Hit / Wound, Re-roll failed / non-critical); the faithful profile shows Godot's readout exactly. In `FIXED_DEFECT_IDS` (new games play it fixed).
- **Re-baseline**: none (UI only). Tests: ui-kit `test/unit-card-effects.test.ts` (both profiles). **Owner**: Y5. **Risk**: L. **Wave**: 1.

#### Y5-UI-V — V is bound twice: the board view never turns by key
- **Rule**: n/a (controls). Godot `KeybindingManager._register_defaults` binds both `rotate_board` (:40) and `toggle_vp_timeline` (:128) to V; `Main._input` (:7115) handles the VP Timeline first, so `rotate_board` (`Main._unhandled_input` :7399) never fires — the view turns only by the touch toolbar's "Board" button.
- **Class**: `UI defect` (a documented key that does nothing).
- **Fix (web)**: ui-kit `hotkeys.ts gameBindings` (used by `ui/mount.ts` for the board, the HUD and the hotkey card): faithful = `rotate_board` unbound, V is the HUD's VP Timeline; fixed = `rotate_board` on Shift+V (agreed with C1, 2026-12-24); a player's own rebinding is kept. The HUD's V handler ignores V with a modifier. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (controls only). Tests: ui-kit `test/game-bindings.test.ts` (both profiles), ui-kit `test/vp-timeline.test.ts` (Shift+V is not the timeline), `e2e/player-features.ts` step 1. **Owner**: Y5. **Risk**: L. **Wave**: 12.

#### RES-UNIT-CAP — reserves are also capped at half the units
- **Rule**: 11e 20.01: the combined points of all strategic reserves units cannot exceed 50% of the points limit. There is no unit-count cap; that was last edition's (Chapter Approved 2025-26).
- **Class**: `rules bug`. Godot `FormationsPhase._validate_declare_reserves` / `_validate_declare_leader_attachment`, `DeploymentPhase._validate_place_in_reserves`, `PlanValidator._validate_reserves_caps` and `AIDecisionMaker._plan_reserve_units` also refuse more than 50% of the units.
- **Fix (web)**: behind `!godotDefect(ctx,'RES-UNIT-CAP')` only the points cap applies (`engine/phases/setup/deployment.ts`, `formations.ts`, `ai/plans/consume.ts`, `match.ts`, `validate.ts`). In `FIXED_DEFECT_IDS`. The AI's own reserves choice (`ai/phases/formations.ts`) still stops at half its units: its caution, not a rule.
- **Re-baseline**: none (faithful goldens unchanged). Tests: `engine/test/reserves-unit-cap.test.ts`, `ai/test/reserves-unit-cap.test.ts` (both profiles). **Risk**: L.

#### RES-UNDECLARED — an undeclared unit can go to reserves during Deploy Armies
- **Rule**: 11e 20.01: "Before the battle, in the Declare Battle Formations step, you can select one or more friendly units (excluding FORTIFICATIONS) to place in strategic reserves." Event Companion, Deploy Armies: players set up their units "(excluding those in strategic reserves) … wholly within their deployment zone". 03.02.01 covers only units set up by a move; nothing sends an unplaceable unit to reserves at deployment.
- **Class**: `rules bug`. Godot `DeploymentPhase._validate_place_in_reserves` checks only the caps.
- **Fix (web)**: behind `!godotDefect(ctx,'RES-UNDECLARED')` PLACE_IN_RESERVES is refused while `findDeploymentPlace` finds a place (AIRCRAFT excepted). With no place, it is allowed past the caps (nearest reading: the text is silent, and the game must go on). The old AI's plan retrofit is off, and its failed-deploy fallback takes the found place.
- **Not covered**: 03.02.02 (a model too large for the zone touches your battlefield edge) is not in the engine; such a unit still goes to reserves. The online turn timer still reserves undeployed units (`auto_timeout`, a house rule).
- **Re-baseline**: none (faithful goldens unchanged). Tests: `engine/test/reserves-undeclared.test.ts`. **Risk**: M.

#### ATTACHED-ENGAGED — a unit whose attached character is engaged counts as unengaged
- **Rule**: 11e 19.01: "An attached unit is a single unit for all rules purposes"; 03.04: while one of its models is engaged, the unit is engaged.
- **Class**: `rules bug`. Godot `RulesEngine.is_unit_engaged`, `_check_units_in_engagement_range`, `_is_target_in_friendly_engagement`, `MovementPhase._is_unit_engaged` and `ChargePhase._is_unit_in_engagement_range` measure the bodyguard unit and its characters one by one. A unit with only its leader engaged could make a normal move, be shot at (even with [BLAST]) and declare a charge.
- **Fix (web)**: behind `!godotDefect(ctx,'ATTACHED-ENGAGED')` those tests take every model of the Attached unit, on both sides (`engine/rules/engagement.ts` `attachedGroupOf`; `phases/movement/geometry.ts`, `phases/charge/queries.ts`, `rules/charge.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/attached-engaged.test.ts` (both profiles). Found by the new AI's referee. **Risk**: M.

#### D-UNIT-WEAPONS — a unit named `U_GRETCHIN_A` is armed from a debug table
- **Rule**: 11e 02.04: a unit's weapons are the ones on its datasheet.
- **Class**: `rules bug`. Godot `RulesEngine.get_unit_weapons` reads the debug table `UNIT_WEAPONS` first. Its ids include `U_GRETCHIN_A`, `U_BOYZ_A` and `U_INTERCESSORS_A`, which real armies use too, and it lists models m1-m5 only: models 6-10 of the default Ork army's Gretchin never shot.
- **Fix (web)**: `data/loadout/stamping.ts` `getUnitWeapons`: with the fix on, the table only serves a unit that has no weapons of its own. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/unit-weapons-legacy.test.ts` (both profiles). Found by the new AI's referee. **Risk**: L.

#### ATTACHED-RIDE — a leader taken along with its unit can end in a wall
- **Rule**: 11e 19.01 an Attached unit is one unit, so its leader keeps to 03.01 (on the table, not on a model), 03.03, 03.04, 11.04 and 13.06 like the rest.
- **Class**: `rules bug`. Godot `ChargePhase._charge_attached_character_changes` and `MovementPhase._move_attached_characters` move a leader nobody placed by the bodyguard's step and only nudge it off other models.
- **Fix (web)**: behind `!godotDefect(ctx,'ATTACHED-RIDE')` `engine/rules/ride-along.ts` takes the nearest spot that keeps all of these, else the leader stays where it is. The other way round too (only the leader was given a place): Godot shifts the whole unit by its step with no check at all; fixed, each model takes the nearest legal spot. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/attached-ride.test.ts` (both profiles). Found by the new AI's referee. **Risk**: M.

#### MISSION-CARDS — sixteen primary missions and Forward Position score differently from the published cards
- **Rule**: Warhammer Event Companion v1.4, the Primary Mission and Secondary Mission decks; 11e 16.01 (actions), 14.02 (a unit controls an objective), 19.01.
- **Class**: `rules bug`. Godot `PrimaryMissionData` / `MissionManager`: Determined Acquisition pays per new objective and counts home; Purge and Secure only looks at where the destroyed unit died; Secure Asset, Sabotage, Vanguard Operation and Gather Intel pay for standing there without the action; Surveil the Foe has no action; no action is checked for control when it completes, or cancelled by a move; Forward Position takes any one expansion objective. Triangulation, Smoke and Mirrors, Vital Link, Extract Relic, Locate and Deny (Sensor Sweep) and Death Trap (Booby Trap) ask at the end of the turn instead of being actions; Smoke and Mirrors counts objectives that were ever decoyed; Consecrate needs control and a kill in the player's own turn; Delaying Action takes any objective in No Man's Land; Punishment never offers a unit that destroyed one of yours last turn; "destroyed this turn" counts the whole battle round, and each part of an Attached unit (19.02).
- **Fix (web)**: `engine/missions/primary/published.ts`. A game that plays the fix draws `publishedCard(card)` (so a saved game keeps its cards), offers the cards' actions with their targets (`START_ACTION` `payload.target_id`), completes them only when the card says so, notes who destroyed what from where, and cancels an action when its unit moves (`onActionApplied`). Forward Position: `holds_enemy_home_or_each_expansion`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/mission-cards-published.test.ts` (both profiles). **Risk**: M.

#### BOARD-EDGE-TURNED — an oval or rectangular base near the board edge is measured as if it were never turned
- **Rule**: 11e 03 Moving / setting up: a model is set up and ends its move wholly on the battlefield, with its base as it stands (it may be turned any amount).
- **Class**: `rules bug`. Godot `Measurement.model_outside_board(pos, model)` takes the unturned bounds of the base. A bike turned along the board edge is refused although it is wholly on the board, and one turned across it may hang over.
- **Fix (web)**: `modelOutsideBoard(pos, model, state, rotation)` (`engine/phases/setup/placement.ts`) measures the turned base behind `!godotDefectOn(state,'BOARD-EDGE-TURNED')`; every caller passes the state (deployment, reserves, leaders taken along, reactive moves, charge drops). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/board-edge-turned.test.ts` (both profiles). Found by the new AI deploying an Ork bike list. **Risk**: L.

#### COHERENCY-LEADER-MOVE — a move is checked for coherency without the leader, and with the bases unturned
- **Rule**: 11e 03.03: a move ends with the unit in coherency; 19.01: an Attached unit is one unit.
- **Class**: `rules bug`. Godot `MovementPhase._validate_unit_coherency_after_move` reads the bodyguard's models only, so a unit may leave its leader behind; it also finds a staged model by its id alone, so the leader's "m1" counts as the unit's own "m1", and it measures the bases as they were turned before the move. A legal move could be refused, with no other way to end it.
- **Fix (web)**: `wholeUnitCoherency` (`engine/phases/movement/moves.ts`), behind `!godotDefect(ctx,'COHERENCY-LEADER-MOVE')`: every living model of the Attached unit where it will stand, as it was turned; whoever was not placed goes along as before. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/coherency-leader-move.test.ts` (both profiles); `ai/test/oval-coherency-fixed-y3.test.ts` holds it back where it shows the old refusal. Found by a new AI match that could not end (Warbikers with a Deffkilla Wartrike). **Risk**: M.

#### COHERENCY-ONE-GROUP — a unit standing in two separate groups passes the coherency check
- **Rule**: 11e 03.03 and its FAQ: "Q: When checking coherency for my unit can my unit be in multiple groups? A: No, it must be in a single contiguous group"; 19.01: an Attached unit is one unit.
- **Class**: `rules bug`. Godot `AttackSequence.check_unit_coherency` only asks that each model has one mate within 2" and every other within 9", so two pairs 5" apart pass, and `attached_coherency_offenders` clears a leader left out of reach of its unit because a lone model is coherent on its own. Neither lost models at the End of Turn step.
- **Fix (web)**: behind `oneGroup(board)` (`engine/rules/coherency.ts`) every coherency check also needs one group, and the End of Turn step reads the Attached unit as one unit. Offenders: the models outside the largest group. A leader that follows its unit (nobody placed it) now looks for a spot in coherency. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/coherency-one-group.test.ts` (both profiles). Found by the new AI's referee. **Risk**: M.

#### HIDDEN-LIGHT — light terrain does not hide anybody
- **Rule**: 11e 13.09 Hidden: an INFANTRY/BEASTS/SWARM model within a terrain area that contains one or more **light/dense** terrain features, whose unit made no ranged attacks this turn or the previous turn (read 2026-12-30).
- **Class**: `rules bug`. Godot `TerrainManager.is_model_hidden` asks for a dense piece in the terrain area. The three default boards have two (A, C) or four (B) areas with light terrain only, where infantry could be seen from any distance.
- **Fix (web)**: behind `!godotDefectOn(board,'HIDDEN-LIGHT')` light pieces count too (`engine/rules/visibility.ts` isModelHidden). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/hidden-light.test.ts` (both profiles). Found while writing `.llm/40k-turn-guide.md`. **Risk**: L.

#### GUN-TWICE — one gun named twice in one SHOOT rolls its dice twice
- **Rule**: 11e 04.01: "For each model in the attacking unit, select which weapons that model will make attacks with"; 04.02, for each weapon selected, while shooting: "Select one enemy unit to be the target of that weapon" (read 2027-01-01). 04.01.03: a weapon with more than one profile uses one of them.
- **Class**: `rules bug`. Godot `RulesEngine.validate_shoot` checks every assignment on its own, so the same gun of the same model at two targets (or twice at one) is accepted. A person's own clicks (`ASSIGN_TARGET`) already leave out models that are aimed elsewhere with that weapon.
- **Fix (web)**: `gunsUsedTwice` (`engine/validate/shoot.ts`) behind `!godotDefectOn(board,'GUN-TWICE')`: a gun of a model once, at one target. A unit of one model may use a gun as often as its wargear lists it ("4x Big shoota"). In `FIXED_DEFECT_IDS`.
- **Two profiles (04.01.03)**: refused too, at any target. "Shoot All Remaining" and "All → target" keep one profile of each gun per model, the one expected to do most (`oneProfilePerGun`, `engine/preview/shooting.ts`); a single click on the other profile is refused until the first is cleared.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/gun-twice-hidden-shooter.test.ts` (both profiles). Found while scoping the new AI's shooting model. **Risk**: L.

#### LEADER-WEAPON — an attached character's weapon is rolled with the unit's profile
- **Rule**: 11e 04.01: "For each model in the attacking unit, select which weapons that model will make attacks with." 02.04 gives each weapon its own characteristics on its datasheet; 19.03: an attached unit does not make one model's profile another's (read 2027-01-01).
- **Class**: `rules bug`. The D-CAT-2 fix looks a weapon id up on the attacking unit first, then its characters. A character's weapon with the same name as one of the unit's (Warboss and Nobz "Kustom Choppa": A6 WS2+ S7 against A4 WS3+ S5) took the unit's, in shooting, in the hit roll of a fight, in the previews and in Overwatch.
- **How often**: 98 of 383 leader-and-unit pairs in random lists (26%): 46 with a ranged weapon, 55 with a melee weapon. Typical difference: one better BS or WS, and in melee 1 to 3 more attacks.
- **Fix (web)**: behind `!godotDefectOn(board,'LEADER-WEAPON')`. Shooting: `getUnitWeapons` (`engine/data/loadout/stamping.ts`) gives such a weapon the id "<character>~<id>", which `getWeaponProfile` reads from that character, so range, targeting, dice, previews and Overwatch follow. A fight: the strikes are looked up as the part of the unit that strikes (`engine/attack/melee.ts`). The new AI counts it as another gun (`new-ai/facts/attack.ts`); the ported AI sends it at the same target (`ai/eval/shooting.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/leader-weapon.test.ts` (both profiles). **Risk**: M (weapon ids of some attached characters differ in new games).

#### HIDDEN-SHOOTER — every model of a unit shoots a hidden unit as soon as one of them is within 15"
- **Rule**: 11e 13.09: "While a model is hidden, it can only be visible to enemy models that are within its detection range. Unless otherwise stated, a model's detection range is 15""; 04.02: the target must be "Visible to the model that has that weapon" (read 2027-01-01).
- **Class**: `rules bug`. Godot `get_eligible_targets` asks for the detection range per pair of models, `get_eligible_shooter_models` only for range and line of sight.
- **Fix (web)**: behind `!godotDefectOn(board,'HIDDEN-SHOOTER')` `getEligibleShooterModels` (`engine/rules/targeting.ts`) asks for both of the same pair; so do the dice, the validator and the board, which all read it. [INDIRECT FIRE] weapons need no sight (10.07), as before. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/gun-twice-hidden-shooter.test.ts` (both profiles). Found while scoping the new AI's shooting model. **Risk**: L.

#### FIGHT-MODEL-IDS — strikes ordered with model ids roll no dice
- **Rule**: 11e 04.02: a model with a melee weapon whose target it is engaged with makes its attacks.
- **Class**: `rules bug`. Godot `FightPhase._validate_assign_attacks` accepts model ids as well as places in the unit, `RulesEngine._melee_weapon_swingers` knows places only: the strike is accepted and nobody swings.
- **Fix (web)**: `attackingModelRefs` (`engine/phases/fight/helpers.ts`) turns ids into places for the checks and for what is kept, behind `!godotDefect(ctx,'FIGHT-MODEL-IDS')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: L.

#### FIGHT-MODEL-TARGET — a model engaged with X strikes Y because a mate stands next to Y
- **Rule**: 11e 04.02, WHILE FIGHTING: "Each target must be engaged with the model that has that weapon."
- **Class**: `rules bug`. Godot checks the target against the whole unit, and the models against any enemy.
- **Fix (web)**: behind `!godotDefect(ctx,'FIGHT-MODEL-TARGET')` a named model that is not engaged with the target is refused (`engine/phases/fight/validate.ts`). An assignment without a model list (the whole unit, as the phone's form and the older AI send it) stays legal: `byReach` (`flow.ts`) sends who cannot reach the target to an enemy it is engaged with, the added [EXTRA ATTACKS] and left-out models too. The attack dialog makes a section per set of reachable enemies (`board/attack-dialog.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: M.

#### FIGHT-CARRIER — a weapon nobody in reach carries is swung by the others
- **Rule**: 11e 04.01 (while fighting): "You must select one melee weapon that model has."
- **Class**: `rules bug`. Godot `RulesEngine._melee_weapon_swingers`: no carrier among the selected models means all of them swing it (a dead Nob's klaw; an [EXTRA ATTACKS] weapon added by itself while its bearer is out of reach).
- **Fix (web)**: behind `!godotDefect(ctx,'FIGHT-CARRIER')` nobody swings it, if some model of the unit (alive or dead) is listed with it; a weapon no model lists is rolled as before (`engine/attack/melee.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: L.

#### FIGHT-CLOSEST — a fight move may fall back from the closest enemy
- **Rule**: 11e 12.03 "Each model that is moved must end its move closer to the closest pile-in target, and engaged with it if possible."; 12.08 "closer to the closest selected enemy unit"; 01.04.02 "If two or more are equally close, the controlling player ... selects which is the closest".
- **Class**: `rules bug`. Godot (`PileInMove`, `ConsolidationMove`) compares the distance to the nearest of all targets before and after.
- **Fix (web)**: behind `!godotDefect(ctx,'FIGHT-CLOSEST')` the unit closest before the move is the one the model must close on (`engine/rules/movetypes/fight-moves.ts`). In `FIXED_DEFECT_IDS`. The test referee now measures against the targets that may be selected, not against every enemy.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts`, `new-ai/test/referee.test.ts`. **Risk**: M.

#### FIGHT-SECOND-RANK — a model in base contact with a friend at the enemy fights too
- **Rule**: 11e 03.04: "While a friendly model is within engagement range of one or more enemy models, those models – and the units they belong to – are engaged with each other"; 04.02 as above. The published core rules have no rule for a friend behind it (searched 2026-12-31).
- **Class**: `rules bug`. Godot `RulesEngine.get_eligible_melee_model_indices` keeps last editions' second rank; it mattered for big bases only, since behind a small base a model is within 2" itself.
- **Fix (web)**: no chain pass behind `!godotDefectOn(board,'FIGHT-SECOND-RANK')` (`engine/rules/fight.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: L.

#### FIGHT-SKIP — a unit that can strike may be skipped
- **Rule**: 11e 12.01: "you have to fight with all units that can, but you don't have to pile in or consolidate with a unit if you don't want to."
- **Class**: `rules bug`. Godot `FightPhase._validate_skip_unit` accepts it for whichever unit was selected.
- **Fix (web)**: behind `!godotDefect(ctx,'FIGHT-SKIP')` SKIP_UNIT is refused while `legalStrikes` (`engine/phases/fight/flow.ts`) finds one. A unit that has nothing to strike with ends its activation by itself. The older AI sends such a strike where it skipped (`ai/phases/fight.ts` skipOrStrike), the phone's form has no Skip then. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: M.

#### FIGHT-MOVE-MODELS — pile-in and consolidation are checked for the unit, not for each model
- **Rule**: 11e 12.03, 12.08: "Each model that is moved must end its move closer to the closest pile-in target, and engaged with it if possible"; "Each model that started this move engaged with an enemy unit must still be engaged with that enemy unit" (12.08: an Ongoing Consolidation).
- **Class**: `rules bug`. Godot asks that the unit as a whole stays engaged, and never looks at "if possible".
- **Fix (web)**: `engine/phases/fight/move-rules.ts`, behind `!godotDefect(ctx,'FIGHT-MOVE-MODELS')`. "If possible" is refused only with proof: the same move with this one model at a spot found on a straight, free way is legal. Not refused: models the player did not move, ways round a corner, equally close targets, a model that ends engaged with another target. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: M.

#### CONSOLIDATE-CHOICE — an Engaging Consolidation must reach every enemy within 3", an Objective one may end engaged
- **Rule**: 11e 12.08: Engaging: "you must select this mode and select one or more of those enemy units"; Objective: "Your unit must be unengaged and within range of the selected objective"; 12.03 for an unengaged unit: "select one or more enemy units within 5" of your unit".
- **Class**: `rules bug`. Godot takes all of them as selected and refuses a legal move at one of two; it does not check the Objective mode's "unengaged".
- **Fix (web)**: behind `!godotDefect(ctx,'CONSOLIDATE-CHOICE')` a move is legal if it is legal for one choice of targets (`selections` in `move-rules.ts`; an action may name its own in `chosen_targets`), the drag preview follows (`preview.ts`), and the Objective mode ends unengaged (`rules/movetypes/fight-moves.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: M.

#### FIGHT-MOVE-WALL — INFANTRY can end a pile-in or consolidation standing in a wall
- **Rule**: 11e 13.06.01: "a model cannot end a move such that any part of it is through any enclosed part of that terrain feature that is 3" or less from ground level" (read 2027-01-01).
- **Class**: `rules bug`. The fight moves ask whether the unit may move through the terrain; INFANTRY may, so they may end in it (as EMERGENCY-IN-WALL).
- **Fix (web)**: behind `!godotDefect(ctx,'FIGHT-MOVE-WALL')` the end of a fight move is asked without keywords (`endsInWall`, `engine/phases/fight/move-rules.ts`, used by `validate.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: L. Found by a practice game of the new AI (seed 31600029, not reproduced here). Normal moves of INFANTRY can still end in a wall (left open at EMERGENCY-IN-WALL).

#### CONSOLIDATE-OTHERWISE — a unit within 3" of an enemy can be moved to an objective
- **Rule**: 11e 12.08, BEFORE MOVING: "Engaging Consolidation: Otherwise, if your unit is within 3" of one or more enemy units, you must select this mode"; "Objective Consolidation: Otherwise, if your unit is within 3" of one or more objectives, you must select this mode" (read 2027-01-01).
- **Class**: `rules bug`. The 3" is measured with Godot's distance, up to 0.14" long between bases that are not round, so a unit 2.96" off gets the Objective mode; and an action naming a mode that does not apply is accepted and judged as the one that does.
- **Fix (web)**: behind `!godotDefect(ctx,'CONSOLIDATE-OTHERWISE')` the enemies within 3" are found with the distance between the bases as drawn (`outlineDistancePx`, `rules/state-geometry.ts`; `rules/movetypes/fight-moves.ts`), and a mandatory mode cannot be named otherwise (`phases/fight/validate.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: L. The same long reading still applies to every other distance between such bases.

#### EPIC-ONE-MODEL — Epic Challenge gives [PRECISION] to the whole attached unit
- **Rule**: 11e 15.03: "Select one CHARACTER model in your unit. Until the end of the phase, that model's melee weapons have the [PRECISION] ability."
- **Class**: `rules bug`. Godot flags the unit it was used on (the bodyguard) and every attached CHARACTER, and only the bodyguard loses it when the phase ends.
- **Fix (web)**: behind `!godotDefect(ctx,'EPIC-ONE-MODEL')` one CHARACTER gets it: `character_id` of USE_EPIC_CHALLENGE (one offer per CHARACTER when there is a choice), else the strongest one at the enemy. The flag is per unit, so a unit with several CHARACTER models of its own still has it on all of them. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/fight-published-rules.test.ts` (both profiles). **Risk**: L.

#### GUN-COPIES — a model with several copies of one gun fires one of them
- **Rule**: 11e 04.01: "For each model in the attacking unit, select which weapons that model will make attacks with" — "You can select one or more ranged weapons that model has"; 04.02, for each weapon selected: "Select one enemy unit to be the target of that weapon"; 24.26.01: "If a model is equipped with more than one of the same weapon with the [ONE SHOT] ability (e.g. 2 hunter-killer missiles), that model can shoot with each of those weapons once per battle" (read 2027-01-01). The count is the datasheet wargear ("This model can be equipped with up to 4 Big Shoota.", Battlewagon), which the army list holds as "4x Big shoota".
- **Class**: `rules bug`. Godot lists each weapon name once per model, so a "4x Big shoota" rolls one Big shoota.
- **Fix (web)**: `engine/rules/gun-copies.ts`, behind `!godotDefectOn(board,'GUN-COPIES')`. A model named once for a gun fires every copy; named more often (split fire) each naming is one; `counted` payloads (the board's split picker, pending assignments) list one id per gun. A squad's count is per model: total / models, only when every model carries the gun and it divides, otherwise one. In `FIXED_DEFECT_IDS`.
- **Melee**: a model selects one melee weapon (04.01), so copies add nothing there; [EXTRA ATTACKS] copies are not counted.
- **Not covered**: squads where only some models carry two (a Vanguard Veteran with two pistols): the list does not say which, so one. The trained nets' cards and `facts/threat.ts` still count one gun per model (their inputs must not change).
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/gun-copies.test.ts` (dice). **Risk**: M.

#### CLEAVE-PER-MODEL — [CLEAVE] dice are added once for a whole group of models
- **Rule**: 11e 24.06 (txt:3621-3640): "Each time you gather attack dice for a [CLEAVE] weapon, if you only selected one target for all of that weapon's attacks, add X additional attack dice for every five models that were in the target unit in the Select Targets step (rounding down)."
- **Class**: `rules bug`. Godot and the port add the dice once per assignment: five [CLEAVE 1] weapons into five models gain one die, not five.
- **Fix (web)**: `engine/attack/melee.ts` `cleaveDice`, behind `!godotDefectOn(board,'CLEAVE-PER-MODEL')`: once for every striking model. The attack dialog's "≈ attacks" and damage breakdown count them too. In `FIXED_DEFECT_IDS`.
- **OPEN**: 24.05 / 24.06 count the models "in the Select Targets step"; the size is still read when the dice are rolled, so a second group counts fewer after the first group's kills ([CLEAVE] and ranged [BLAST]). Godot is unchanged.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/cleave-per-model.test.ts`. **Risk**: M.

#### LEADER-LEFT-BEHIND — a leader whose last bodyguard is removed for coherency stays attached to the dead unit
- **Rule**: 11e published leader text: when the Bodyguard unit is destroyed, "the Leader units attached to it become separate units"; 03.03: models out of coherency are removed at the end of the turn.
- **Class**: `rules bug`. Godot frees the leader after losses to attacks, not after models removed for coherency (`ScoringPhase._handle_remove_model_for_coherency`, `PhaseManager._enforce_coherency_11e`). The leader then cannot be picked to move or charge for the rest of the game.
- **Fix (web)**: `freeLeaders` in `engine/rules/free-leaders.ts`, behind `!godotDefect(ctx,'LEADER-LEFT-BEHIND')`, called by both removals and whenever a phase ends (`engine/context.ts` `onPhaseExit`), for bodyguards killed by mortal wounds outside attacks (a bomb run in the Movement phase, hazard rolls). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/leader-left-behind.test.ts` (both profiles). Found by a new AI match that could not end. **Risk**: L.

#### MIXED-MOVE — every model of an attached unit moves its bodyguard's distance
- **Rule**: 11e 03.01.01: "if different models in the moving unit have different M characteristics, the maximum distance for that move will be different for those models"; Wolf-Touched (Saga of the Beastslayer): "This model has: +2" M.", the bearer alone (both read 2026-12-31).
- **Class**: `rules bug`. Godot keeps one `move_cap_inches` per move, from the bodyguard's M: a slower leader (Mega Armour, Gravis) goes too far, a faster one not far enough. Wolf-Touched's +2" went to the whole unit.
- **Fix (web)**: `capFor` in `engine/phases/movement/moves.ts` adds `ownMoveDifference` (`engine/rules/movement.ts`: the leader's M and its own bonuses against the unit's) for staged moves and leaders taken along, behind `!godotDefect(ctx,'MIXED-MOVE')`; the drag preview reads the same; Wolf-Touched behind `godotDefectOn(state,'MIXED-MOVE')`. Moves of a set distance (reactive, surge) are the same for everyone. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/mixed-move.test.ts` (both profiles). Found by the new AI's referee. **Risk**: M.

#### WARLORD-BLOCKED — a list whose named Warlord may not be one cannot start the game
- **Rule**: 11e: one CHARACTER is the Warlord; Anathema Psykana: "cannot be your WARLORD" (Force of Untamed Destruction the same).
- **Class**: `rules bug`. Another Warlord is only offered when at least two CHARACTERS may be it, so with one allowed CHARACTER and a forbidden one named in the list, Confirm Battle Formations is refused for ever.
- **Fix (web)**: `getAvailableActions` in `engine/phases/setup/formations.ts` offers the one that may, behind `!godotDefect(ctx,'WARLORD-BLOCKED')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/warlord-blocked.test.ts` (both profiles). Found by the new AI playing random lists. **Risk**: L.

#### REDEPLOY-RESERVES — units sent to strategic reserves before the battle are lost, and the game stops after the third
- **Rule**: 11e Chariots of the Storm, Hunter's Guile, Defensive Mastery, Cyber-familiar: "you can set those units up in strategic reserves, regardless of how many units are already in strategic reserves" (up to three units); 20.02: the whole attached unit.
- **Class**: `rules bug`. `RedeploymentPhase._process_send_to_strategic_reserves` sets UNDEPLOYED (no reserve type, leaders stay on the table), so the unit never arrives; with the three used up `get_available_actions` offers nothing for the units still pending, and the phase never ends.
- **Fix (web)**: `engine/phases/setup/redeployment.ts`, behind `!godotDefect(ctx,'REDEPLOY-RESERVES')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/redeploy-reserves.test.ts` (both profiles). Found by the new AI playing random lists. **Risk**: L.

#### ER-ONE-INCH — two places still measure Engagement Range as 1"
- **Rule**: 11e 03.04: "A model's engagement range is the area of the battlefield within 2\" horizontally and 5\" vertically of it."
- **Class**: `rules bug` (a 10th edition distance). The "not within Engagement Range" check of From Golden Light, Guerrilla Tactics, Webway Shunt Generator and Teleportation Matrix, and Hammer of Wrath's count of engaged models, use 1" and no height.
- **Fix (web)**: `engine/phases/scoring/scoring.ts`, `engine/codex/space_marines/abilities-c.ts`, behind `!godotDefect(ctx,'ER-ONE-INCH')`. In `FIXED_DEFECT_IDS`. The core's other checks already use 2". Acrobatic Escape's 3" and Teleport Homer's 1" are those abilities' own distances.
- **Re-baseline**: none. Test: `engine/test/er-one-inch.test.ts` (both profiles). **Risk**: L.

#### REPOSITION-ATTACHED — a unit returning to reserves leaves its Leader behind
- **Rule**: 11e 19.01 "An attached unit is a single unit for all rules purposes" (19.04: a unit ability applies to every model in it). From Golden Light: "if this unit is not within Engagement Range of one or more enemy units, you can remove it from the battlefield and place it into Strategic Reserves".
- **Class**: `rules bug`. `ScoringPhase` handlers for From Golden Light, Guerrilla Tactics, Webway Shunt Generator, Teleportation Matrix (end-turn redeploy) and Acrobatic Escape (vanish) move only the unit that carries the ability: its Leader stays on the table alone (or the unit stays, when the Leader carries it). The distance check looks at that unit only, and counts an enemy with no position (in reserves) as standing in the board's corner. The other effects that return units to reserves already take the whole attached unit.
- **Fix (web)**: `engine/phases/scoring/scoring.ts` (whole attached unit, off the table, distance over all of it and only against models on the table) and `phases/movement/reserves.ts` (the marks are cleared on arrival), behind `!godotDefect(ctx,'REPOSITION-ATTACHED')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/reposition-attached.test.ts` (both profiles). Found by the new AI's command model review. **Risk**: L.
- **Not changed**: the redeploy distance stays 1" as in Godot (11e Engagement Range is 2"): not looked into.

#### REDEPLOY-TURN — the game stops before round 1 when only player 1 may redeploy
- **Rule**: 11e: a redeployment rule is its owner's to use, whoever deployed last.
- **Class**: `rules bug`. `RedeploymentPhase._on_phase_enter` hands the turn to player 2 when only that player has units to redeploy, but leaves it with player 2 when only player 1 has; nothing is offered to player 2 and the phase never ends.
- **Fix (web)**: `engine/phases/setup/redeployment.ts`, behind `!godotDefect(ctx,'REDEPLOY-TURN')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/redeploy-reserves.test.ts` (both profiles). Found by the new AI playing random lists. **Risk**: L.

#### REVIVE-SPOT — models that heal back stand on top of others
- **Rule**: 11e 02.02.04 (heal), 01.02.03 (a model that comes back is set up in coherency, unengaged unless its unit is already engaged with that enemy, clear of other models).
- **Class**: `rules bug`. Helix Gauntlet, Narthecium, Healing Balms, Crude Surgery and the like wake the model where it fell, whoever stands there now; the Orks' stratagem already did it right.
- **Fix (web)**: `engine/codex/heal.ts`, used by the healing of every army, behind `!godotDefect(ctx,'REVIVE-SPOT')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/revive-spot.test.ts` (both profiles). Found by the new AI playing random lists. **Risk**: M.

#### RULE-MOVE-END — moves a rule makes end in walls or on other models
- **Rule**: 11e 13.06.01: no model may end a move in an enclosed part of a terrain feature; 03.01: nor on another model.
- **Class**: `rules bug`. `ReactiveMove.validate` asks about walls with the unit's keywords, which lets INFANTRY through; the fall-back of Tactical Fluidity asks whether a distance is below zero, which it never is; a model that heals back is set up with the unit's keywords too (Healing Balms put an Assault Intercessor in a wall).
- **Fix (web)**: `engine/rules/reactive-move.ts`, `engine/codex/space_marines/abilities-b-effects.ts`, `engine/codex/orks/stratagems/movement.ts` (`revivePosition`), behind `!godotDefect(ctx,'RULE-MOVE-END')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/revive-spot.test.ts` (both profiles). Found by the new AI playing random lists. **Risk**: L.

#### SHOCK-REROLL — a failed battle-shock test may be re-rolled with Command Re-roll
- **Rule**: 11e 15.02 COMMAND RE-ROLL: "WHEN: Any phase, just after you make one of the following rolls for a friendly unit or model: Advance roll, Charge roll, Damage roll, Hazard roll, Hit roll, Save roll, Wound roll, A roll to determine the number of attacks generated with a weapon." No battle-shock or Leadership roll (read 2026-12-31).
- **Class**: `rules bug`. `CommandPhase._handle_battle_shock_test` pauses a failed test for the stratagem.
- **Fix (web)**: `engine/phases/command/battle-shock.ts`: the pause is behind `godotDefect(ctx,'SHOCK-REROLL')`. The re-roll's handlers stay for games saved with the question open. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/command-turn-end-published.test.ts` (both profiles). **Risk**: L.

#### SECONDARY-SWAP — a secondary card can be swapped in every Command phase, at any time, and goes back into the deck
- **Rule**: Warhammer Event Companion, Select Secondary Missions: "(Once per battle) At the end of your Command phase, you can spend 1CP to discard one of your active Secondary Mission cards and draw one new Secondary Mission card." (read 2026-12-31).
- **Class**: `rules bug`. `SecondaryMissionManager.replace_drawn_mission` / `CommandPhase._handle_replace_secondary_mission`: only cards drawn this turn, once per Command phase, as they are drawn, and the card returns to the deck.
- **Fix (web)**: `engine/phases/command/swap.ts` (when it may be done), `phase.ts`, `actions.ts`, `engine/missions/secondary/deck.ts` (`replaceDrawnMission` discards the card and notes `swapped_in_round`), behind `!godotDefect(ctx,'SECONDARY-SWAP')`. Any active card, once per battle, after the battle-shock tests; after it only the card's own questions and END_COMMAND are left. The screen asks with "End Command Phase?" (`ui-kit/src/endphase.ts`); the review of the drawn cards says so (`ui-kit/src/missions.ts`). In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/command-turn-end-published.test.ts` (both profiles), `ui-kit/test/secondary-swap.test.ts`. **Risk**: M.

#### DISCARD-BEFORE-SCORE — a card that is about to score can be discarded and its points are lost
- **Rule**: Warhammer Event Companion, Achieving Secondary Missions: "First, if you met the conditions on one or more Secondary Missions, you can gain the VP specified on that card. If you do [...] discard that Secondary Mission – it is achieved. Then, if it is your turn and you are using Tactical Secondary Missions, you can discard one or more of your active Secondary Missions. If you do, you gain 1CP." (read 2026-12-31).
- **Class**: `rules bug`. Godot books a met card's points (`pending_score_vp`) until the turn ends and lets DISCARD_SECONDARY take the card before that.
- **Fix (web)**: `canVoluntarilyDiscard` (`engine/missions/secondary/deck.ts`) and DISCARD_SECONDARY's check (`engine/phases/scoring/scoring.ts`) refuse it, with the reason, behind `!godotDefectOn(state,'DISCARD-BEFORE-SCORE')`. "You can gain the VP": a player who chooses Hold may still discard the card. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/command-turn-end-published.test.ts` (both profiles). **Risk**: L.

#### Fight phase: WIND-SWIFT EVASION in the other player's turn stopped the game (port gap, not a Godot defect)
- **Class**: `port gap`. `FightPhase.get_pending_stratagem_window_decider` (FightPhase.gd:69) names the player who makes the move; the web handler lacked it, so the room waited on the other player, whose every action was refused.
- **Fix (web)**: `engine/phases/fight/index.ts` (`fightPendingWindowDecider`, `fightAllowsCrossTurnAction`), for every game. Test: `net/test/room-waiting-on-followup.test.ts`. Found by a match of the new AI (seed 9564005). **Risk**: L.

#### EMERGENCY-IN-WALL — passengers of a destroyed transport are set up inside walls
- **Rule**: 11e 18.05 sets each model up as close as possible to the transport; 13.06.01: a model cannot end with any part through an enclosed part of a terrain feature that is 3" or less from the ground.
- **Class**: `rules bug`. `RulesEngine.resolve_transport_destruction` asks whether the unit may move through the terrain; INFANTRY may, so they were set up standing in walls.
- **Fix (web)**: `engine/damage/transport-destruction.ts` asks without keywords, behind `!godotDefect(ctx,'EMERGENCY-IN-WALL')`. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none. Test: `engine/test/emergency-in-wall.test.ts` (both profiles). Found by the new AI's referee. **Risk**: L. Still open: a player may end a normal move of INFANTRY standing in a wall (the game only checks what the unit may cross); the current AI does that, so it was left.

#### TERRAIN-FLAT-COST — crossing terrain on the ground costs vehicles and monsters extra inches
- **Rule**: 11e 13.06 Terrain and Movement: exposed and light terrain features are moved through freely; a dense feature a model cannot cross must be gone round (or climbed). 13.06.01 adds only the distance moved vertically. There is no "difficult ground".
- **Class**: `rules bug`. Godot `TerrainManager.calculate_movement_terrain_penalty` / `calculate_charge_terrain_penalty` add +2" per difficult-ground piece touched, and `MovementPhase` adds the piece's height (up to 6") when the move ends inside its outline, although the model stands on the ground floor. A vehicle needed up to 8" more to reach an objective in a terrain area.
- **Fix (web)**: behind `!godotDefect(ctx,'TERRAIN-FLAT-COST')` both costs are 0 (`engine/phases/movement/geometry.ts`, `engine/rules/charge.ts`, `board/charge-aids.ts`). Paths through solid dense features are still refused. In `FIXED_DEFECT_IDS`. The current AI's own estimates (`ai/context.ts`) keep the old cost: it only moves shorter than it could.
- **Re-baseline**: none (faithful goldens unchanged). Test: `engine/test/terrain-flat-cost.test.ts` (both profiles). **Risk**: M.

#### Y5-REDEPLOY-ZONE — a redeploy is never held to the player's deployment zone
- **Rule**: 11e Redeploy abilities (e.g. Razgit's Magik Map): the unit is set up again "as described in the Deploy Armies step" — wholly within its own deployment zone (Infiltrators excepted).
- **Class**: `rules bug`. Godot `RedeploymentPhase._is_in_deployment_zone` (:514) reads `zone["polygon"]`, but `board.deployment_zones` entries carry `poly`; the empty polygon makes it return true, so `_validate_set_redeploy_model_pos` (:203) never refuses a position outside the zone.
- **Fix (web)**: `web/packages/engine/src/phases/setup/redeployment.ts`: behind `!godotDefect(ctx,'Y5-REDEPLOY-ZONE')` the check reads `zone.polygon ?? zone.poly` (the model's centre in the zone polygon, as Godot's check intends); faithful keeps `polygon` only. In `FIXED_DEFECT_IDS`.
- **Re-baseline**: none (no recorded faithful game redeploys out of zone; faithful goldens unchanged). Tests: engine `test/redeploy-zone.test.ts` (both profiles), `apps/game/e2e/player-features.ts` step 7b (fixed profile: the refused out-of-zone redeploy, desktop + phone). **Owner**: Y5. **Risk**: L. **Wave**: 12.

#### Y5-3 — deferred objective recompute lands in the next action
- **Rule**: 14.02 "At the end of each phase and turn, to determine a player's level of control" (txt:2409) — mid-phase timing is not a rules requirement.
- **Class**: `port note (no action)` (timing artifact of `call_deferred`; copied as `_deferred_objective_check`, `phase.ts:17-20,204,961`).
- **Fix (web)**: none required; optional fixed-mode immediate recompute in the move action.
- **Re-baseline**: if done: recorded games cf_g02 #361, cf_g06 #309/#749 (objective_control_state moves one action earlier) need fixed-mode re-record. **Owner**: Y5. **Risk**: L. **Wave**: 4.

#### Y5-4 — phase-completing actions are never recorded (oracle gap)
- **Rule**: n/a — Godot recording (`PhaseManager.transition_to_phase` disconnects `action_taken` first).
- **Class**: `port note (no action)` — replayer infers them (`PhaseHandler.unrecordedCompletion`, `src/engine/windows/handler.ts:98`); fix lives in Godot recording if ever.
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: R1. **Risk**: L. **Wave**: 4.

#### Y5-5 — end-of-phase Heroic Intervention move applied after FIGHT entry
- **Rule**: 15.11 HEROIC INTERVENTION "WHEN: End of your opponent's Charge phase ... Resolve a charge with your unit (11.02)" (txt:2741-2747); 11.04 "Until the end of the turn, each model in your unit has the Fights First ability" (txt:1641-1665).
- **Class**: `rules bug` (FightPhase entry eligibility / `fight_priority` miss the counter-charging unit).
- **Fix (web)**: `src/phases/charge/phase.ts` `processApplyHeroicInterventionMove` (:1211, the `completeAfterHeroicInterventionIfPending` call ~:1241): behind `!godotDefect(ctx,'Y5-5')` apply the move changes (`tx.apply('mid_action')`) before completing the phase.
- **Re-baseline**: faithful unchanged; fixed mode: `test/replay-charge-segments.test.ts`, `replay-unrecorded-completion.test.ts`, `replay-fight-segments.test.ts` (laterChanges / `deferred` paths in `src/replay/segments.ts:127`) and AI-vs-AI games with an HI re-record; add fixed-mode test that FIGHT entry sees the HI unit with Fights First.
- **Owner**: Y5 (with Y6 for fight entry). **Risk**: M. **Wave**: 3.
- **Done (wave 13, Y5):** behind `!godotDefect(ctx,'Y5-5')` the move is applied before the phase completes; in FIXED_DEFECT_IDS. Test `engine/test/heroic-intervention-before-fight.test.ts` (both profiles; the HI unit's priority stays NORMAL — `_get_fight_priority` gives heroic_intervention units no Fights First, a separate rule). Re-baseline: see the wave-13 report.

#### D-STRAT-2 (charge-phase reach) — CRUSHING IMPACT executed via execute_tank_shock
- **Rule**: 15.06 CRUSHING IMPACT 1CP (txt:2673-2690); 15.01 "Each player cannot use the same stratagem more than once in the same phase" (txt:2498).
- **Class**: `rules bug`. Base entry def-union.md:70 (session S); this is only the call site (`phases/charge/phase.ts:1040` -> `stratagems/core/charge-fight.ts:271-275`).
- **Fix (web)**: in `executeTankShock`, behind `!godotDefect(ctx,'D-STRAT-2')` charge the 11e cost and record the use under `crushing_impact`.
- **Re-baseline**: `test/charge-phase.test.ts:478` (faithful); fixed-mode test; AI-vs-AI recordings with a VEHICLE charge (CP totals) re-record. **Owner**: C1 (stratagem core) with Y5. **Risk**: M. **Wave**: 3.

#### Y5-HOOKS (local ID) — charge hook-registry findings (charge_roll_modifier, charge_roll_bonus, roll_bonus/fervour_bonus, charge_reroll_source)
- **Rule**: n/a — hook kinds/signatures, not Godot defects.
- **Class**: `port note (no action)` — handled at the sites: `phase.ts:622-642` (sum, only when registered; Custodes returns the new bonus), `scripts/gen-codex-hooks.ts:464,532,580-584` (SM roll_bonus split into two added hooks), `phases/charge/queries.ts:455` (`first` over all sources, superset of Godot's list).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Orks non-stratagem (session Z1)

#### Z1-E1 — Wimp-kickaz engagement test reads live state, not the passed board
- **Rule**: codex orks/wahapedia/Enhancements.csv Wimp-kickaz: "When an enemy unit engaged with this unit is selected to make a fall-back move: That enemy unit must select the desperate escape mode".
- **Class**: `rules bug` (latent: only differs when a caller passes a hypothetical board).
- **Fix (web)**: `src/codex/orks/enhancements.ts` `wimpKickazUnits` (:653): behind `!godotDefect(ctx,'Z1-E1')` run `unitsEngaged` on `board` when it has units.
- **Re-baseline**: `test/ork-enhancement-goldens.test.ts`, `ork-enhancements-11e.test.ts` faithful unchanged; add fixed-mode test with a moved board. **Owner**: Z1. **Risk**: L. **Wave**: 1.
- **Done (Z1, applied on C1 as 2d36f4bd3)**: behind the switch, with a fixed-mode test.

#### Z1-BG1 — 11e Formations / deployment leader checks never read Bodyguard (Boyz cannot take their second leader)
- **Rule**: Codex: Orks (11e) Boyz, Bodyguard / Extra Leader Attachment: "This unit can have two Leader units attached to it." Godot's own `CharacterAttachmentManager.can_attach` (:116) grants the cap of 2.
- **Class**: `rules bug`. `FormationsPhase._validate_declare_leader_attachment` (FormationsPhase.gd:240-247) counts one unit per role at 11e; the deployment ATTACH_CHARACTER_DEPLOYMENT check does the same (max 2 attached); the Formations offers use the 10e dual-leader rule (20 models + WARBOSS). So Boyz never get their second leader in a game.
- **Fix (web)**: behind `!godotDefect(ctx,'Z1-BG1')`: `src/phases/setup/formations.ts` validateLeader (leader slot 2 on a Bodyguard unit) and formationsAvailableActions (offer what that check accepts); `src/phases/setup/deployment.ts` validateAttach (leader slot 2, max 3 attached with the support).
- **Re-baseline**: none (faithful messages unchanged; no golden has a second leader). Tests `engine/test/ork-bodyguard-z1-bg1.test.ts` (both profiles); formations-panel e2e `apps/game/e2e/z1-ork-reach.ts` `bodyguard_two_leaders` (desktop + phone). **Owner**: Z1. **Risk**: L. **Wave**: 12.
- **Done (Z1, coordinator-approved 2026-12-25)**: behind the switch, listed in `FIXED_DEFECT_IDS`.

#### Z1-E2 — enhancement `_apply_use` draws an RNG for every slug
- **Rule**: n/a — RNG counter artifact, no dice outcome changes rules.
- **Class**: `port note (no action)` (`codex/orks/enhancements.ts:993`; counter scheme is the parity contract). Delete with the faithful branch when Godot retires.
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Z1. **Risk**: L. **Wave**: 4.

#### Z1-A1 — `_madcap_effect` stamps loadout into live hashed state
- **Rule**: Datasheets_abilities.csv Madcap Artillery (Mek Gunz) — rule effect unchanged.
- **Class**: `already fixed / not copied` (resolved on a copy, `codex/orks/abilities-helpers.ts:418`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Z1. **Risk**: L. **Wave**: 4.

#### Z1-P1 — Big Booms concussive wave never rolls; RNG still ticks
- **Rule**: Kannonwagon "Big Booms" (text quoted at 40k/autoloads/UnitAbilityManager.gd:2918-2925); not found in .llm/codex_11e_wahapedia/orks CSVs.
- **Class**: `rules bug` (ability dead: checks top-level `abilities`, army units keep `meta.abilities`).
- **Fix (web)**: `src/codex/orks/phases/shooting.ts` (~:403): behind `!godotDefect(ctx,'Z1-P1')` read `meta.abilities` and roll the wave; confirm the ability exists on an 11e datasheet first.
- **Re-baseline**: `test/ork-shooting-goldens.test.ts` (faithful unchanged); fixed-mode test; any recording with a supa-kannon target assignment (Godot notes active rosters field Battlewagon, so likely none). **Owner**: Z1. **Risk**: M (rule text source not in 11e data). **Wave**: 2.
- **Done (Z1, applied on C1 as 8c5481121 (the Kannonwagon itself is rolled for when within 3" of the target: the literal text))**: behind the switch, with a fixed-mode test.

#### Z1-D1 — OrkDetachments11e._rng ignores the action seed
- **Rule**: n/a — RNG source, no rules effect in the engine (`ctx.seeds.make()` is deterministic).
- **Class**: `port note (no action)` (`codex/orks/detachments.ts:218,852`).
- **Fix (web)**: none (optionally use the action seed in fixed mode; would change recordings, wave 3). **Re-baseline**: none. **Owner**: Z1. **Risk**: L. **Wave**: 4.

#### Z1-D2 — Supa-glowy Fing on_targets_confirmed writes in place
- **Rule**: Enhancements.csv Supa-glowy Fing — effect unchanged.
- **Class**: `port note (no action)` (port returns the write at the head of `ug_on_targets_confirmed` diffs, `detachments.ts:828`; same final state).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Z1. **Risk**: L. **Wave**: 4.

#### Z1-D3 — mortal_wounds_to_unit rolls FNP only for the first component of an Attached unit
- **Rule**: 24.12 "Each time a model with this ability would lose a wound, roll one D6" (txt:3731-3733); 06.02 spill order (txt:1037-1060); 19.04 (txt:3154).
- **Class**: `rules bug` (spilled-over CHARACTER's FNP never rolled; callers Try Dat Button `detachments.ts:781`, Hop Splat `:925`).
- **Fix (web)**: `src/codex/orks/detachments.ts` `mortalWoundsToUnit` (:349): behind `!godotDefect(ctx,'Z1-D3')` pass the rng to every component.
- **Re-baseline**: `test/ork-detachments-11e.test.ts`, `ork-shooting-goldens.test.ts` faithful unchanged; fixed-mode test (Hop Splat on a led unit with an FNP leader); AI-vs-AI games with Hop Splat into attached units shift RNG -> re-record if any. **Owner**: Z1. **Risk**: L. **Wave**: 2.
- **Done (Z1, wave 13)**: behind the switch: every component of the Attached unit gets the rng (its FNP rolls). Test `engine/test/godot-defect-z1-d3.test.ts` (a spill-over onto a Warboss with FNP 2+).

#### Z1-L1 (local ID) — on_phase_end applies `_finish_ug` diffs twice (latent)
- **Rule**: n/a. **Class**: `already fixed / not copied` (idempotent; port returns them once).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Z1. **Risk**: L. **Wave**: 4.

#### Z1-FW1 (local ID) — window_offers concatenation order
- **Rule**: n/a — framework. **Class**: `already fixed / not copied` (`CodexHooks.concatOf` in Godot's prepend/append order, `scripts/gen-codex-hooks.ts:534`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Z1-FW2 (local ID) — stratagems/use.ts did not apply codex use diffs
- **Rule**: n/a — framework. **Class**: `already fixed / not copied` (applied as a `mid_action` batch).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Z1-FW3 (local ID) — session X hook-registry findings resolved (anti_threshold, apply_hit/wound_bits, magna_pick_index, apply_list_build)
- **Rule**: n/a — framework. **Class**: `already fixed / not copied` (`scripts/gen-codex-hooks.ts:474-510` OVERRIDES, `CodexHooks.foldOf`).
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Command phase / setup (session Y2)

#### Y2-1 — battle-shock re-roll pause does not block END_COMMAND (free re-roll)
- **Rule**: 08.03 "The active player must now make one battle-shock roll (01.07) for each unit" (txt:1243); 15.02 Command Re-roll (txt:2651-2672).
- **Class**: `rules bug` (free re-roll; pause flags left on a dead phase).
- **Fix (web)**: `src/phases/command/phase.ts` `validateCommand` (:591): behind `!godotDefect(ctx,'Y2-1')` refuse every action but USE/DECLINE_COMMAND_REROLL while `_awaiting_reroll_decision`.
- **Re-baseline**: `test/command-phase.test.ts:358` ("Godot does not block other actions") stays in faithful mode; add fixed-mode test. No recording reaches it. **Owner**: Y2. **Risk**: L. **Wave**: 1.

#### Y2-2 — Insane Bravery: no duplicate check, raw Leadership in log/result
- **Rule**: 15.04 INSANE BRAVERY "That battle-shock roll is automatically successful" (txt:2694-2708) — effect correct; display only.
- **Class**: `UI-only`.
- **Fix (web)**: `src/phases/command/battle-shock.ts` `applyInsaneBravery` (:275): behind `!godotDefect(ctx,'Y2-2')` dedupe `_units_tested` / `_units_auto_passed` and report the effective Leadership.
- **Re-baseline**: phase-log content in command goldens / replays (faithful unchanged); fixed-mode test. **Owner**: Y2. **Risk**: L. **Wave**: 4.
- **Done (Y2 893c91750, wave 13)**: fixed mode lists the unit once in `_units_tested` / `_units_auto_passed` and reports `effectiveLeadership` in the phase-log entry and the result. Tests: `engine/test/command-phase.test.ts` "fixed: Y2-2" (red without the fix). No faithful baseline moved.

#### Y2-3 — USE_NEW_ORDERS dispatched at 11e though NEW ORDERS is retired
- **Rule**: 15.02-15.11 core stratagem list has no NEW ORDERS (txt:2651-2760).
- **Class**: `port note (no action)` — refused the same way; the port already does not offer it at 11e (`test/command-phase.test.ts:407-411`; `phases/command/actions.ts:66` gated by `canUseStratagem`). Dead branches (`phase.ts:595`, `ai/src/phases/command.ts:334-368`) can go when Godot retires.
- **Fix (web)**: none. **Re-baseline**: none. **Owner**: Y2. **Risk**: L. **Wave**: 4.

#### Y2-4 — BEGIN_REDEPLOY offered for Razgit's Magik Map units, then refused
- **Rule**: codex rulings .llm/codex_11e_wahapedia/RULINGS.md:83,158 (Razgit's Magik Map redeploy; not found in orks/wahapedia/Enhancements.csv).
- **Class**: `UI-only` (dead offer; Razgit slot-marking unreachable).
- **Fix (web)**: `src/phases/setup/redeployment.ts` `redeploymentAvailableActions` (:275): behind `!godotDefect(ctx,'Y2-4')` either drop the offer or let validation accept the Razgit unit (decide which matches the enhancement).
- **Re-baseline**: `test/setup-available-actions.test.ts:316` faithful unchanged; fixed-mode test. **Owner**: Y2. **Risk**: L. **Wave**: 4.
- **Done (Y2 ab31fceb)**, per the user's revised decision (§4): in fixed mode `redeploymentAvailableActions` offers no BEGIN_REDEPLOY for a Razgit-marked unit (SEND_TO_STRATEGIC_RESERVES / SKIP_REDEPLOY remain).
- **Done (Z1 999a45052)**, the Army Builder half: importing a roster with Razgit's Magik Map warns and drops the enhancement (screenshots in Z1's evidence).

#### Y2-5 — DESIGNATE_WARLORD offered for every CHARACTER despite a Supreme Commander
- **Rule**: SUPREME COMMANDER "If this model is in your army, it must be your WARLORD" (.llm/codex_11e_wahapedia/space-marines/SPACE_MARINES_GENERIC.md:411); not in the core txt.
- **Class**: `UI-only` (offers actions validation refuses).
- **Fix (web)**: `src/phases/setup/formations.ts` `formationsAvailableActions` (:681): behind `!godotDefect(ctx,'Y2-5')` offer only the Supreme Commander when one exists.
- **Re-baseline**: `test/setup-available-actions.test.ts:367` faithful unchanged; fixed-mode test. **Owner**: Y2. **Risk**: L. **Wave**: 4.
- **Done (Y2 893c91750, wave 13)**: fixed mode offers DESIGNATE_WARLORD only to the Supreme Commander when the army has one (none once it is Warlord). Tests: `engine/test/setup-available-actions.test.ts` "fixed: Y2-5" (red without the fix). No faithful baseline moved. The web formations form builds its own Warlord list (ui-kit forms.ts), so no on-screen change.

#### Branch-only entries

#### Y3-4 — Movement actions validate while an Advance re-roll decision is pending
- **Rule**: 15.02 COMMAND RE-ROLL "just after you make ... Advance roll ... You re-roll that roll" (txt:2651-2670).
- **Class**: `rules bug` (free Advance re-roll via a second BEGIN_ADVANCE; AI loop Z4-4).
- **Fix (web)**: origin/claude/w40k-y3-movement `src/phases/movement/advance.ts` (~:265) / movement `validate`: behind `!godotDefect(ctx,'Y3-4')` refuse BEGIN_* / REMAIN_STATIONARY / END_MOVEMENT while `_awaiting_reroll_decision`.
- **Re-baseline**: `test/movement-reroll-pause.test.ts` (Godot oracle `export_movement_reroll_pause_goldens.gd`, 12 seeds) stays faithful; add fixed-mode refusal test. **Owner**: Y3. **Risk**: L. **Wave**: 1.

#### Y3-5 — Rapid Ingress: refused set-up after USE leaves no exit (softlock, CP spent)
- **Rule**: 15.07 RAPID INGRESS "Your unit makes an ingress move (20.04)" (txt:2714-2731); 20.04 set-up constraints (txt:3255-3270); 15.01 CP paid on use (txt:2506).
- **Class**: `crash / stall`.
- **Fix (web)**: y3 branch `src/phases/movement/end.ts` `validateDeclineRapidIngress` (~:607) + its process: behind `!godotDefect(ctx,'Y3-5')` accept DECLINE (or a cancel) with a selected unplaced `_rapid_ingress_unit_id`, clear it and refund the CP. AI side (AI3-RI1) already declines up front.
- **Re-baseline**: `test/movement-rapid-ingress-stuck.test.ts` (oracle `export_rapid_ingress_stuck_goldens.gd`) faithful; add fixed-mode exit test. **Owner**: Y3 (AI3 for the AI evaluator). **Risk**: L. **Wave**: 1.
- **Done (Z3, coordinator request 2026-12-24, Y1 cf_g01 seq 253 deadlock)**: `engine/src/phases/movement/end.ts` `validateDeclineRapidIngress` accepts DECLINE for a picked, unplaced unit behind `!godotDefect(ctx,'Y3-5')`. `processDeclineRapidIngress` then takes the use back (`takeBackRapidIngressUse`): the CP is refunded (the use's STRATAGEM_USED `cp_cost`), the usage record and the ingress effect are removed, the unit stays in reserves and the phase ends as after a plain decline. ui-kit `rapidIngressPlacementRequest` offers "Cancel Rapid Ingress (keep in reserves, CP refunded)" whenever the engine accepts that DECLINE. In FIXED_DEFECT_IDS. Tests: `engine/test/movement-rapid-ingress-backout.test.ts` (both modes, on the dump); `ui-kit/test/rapid-ingress-backout.test.ts`; game app `apps/game/e2e/z3-arrival-clicks.ts` `CASES=ri-backout-fixed,ri-backout-faithful` (real clicks, D+P). The AI side (do not use RI without a legal set-up) is AI4-RI-PLACE.

#### Z1-M1 — synchronous movement_phase_end stratagem flag outlives its clear
- **Rule**: 14.03 secured objective persists (txt:2427-2431); codex DUBIOUS RESTRAINT (orks Stratagems.csv), IMPENETRABLE BASTION (custodes Stratagems.csv). The flag is bookkeeping: no reader found in engine src besides the codex `clear` (`codex/orks/stratagems/movement.ts:937`, `codex/custodes/stratagems/movement.ts:234`).
- **Class**: `rules bug` (stale hashed state; no gameplay effect found).
- **Fix (web)**: origin/claude/w40k-z1-orks `src/phases/movement/end.ts` `completeMovementPhase` (~:200): behind `!godotDefect(ctx,'Z1-M1')` do not re-push `consumeWindowDiffs` already applied (or apply them before `completePhase` and leave them out of the result).
- **Re-baseline**: `test/movement-end-sync-flag-z1m1.test.ts` faithful; replays g110 (action 173) and g118 (action 102) need fixed-mode re-record; fixed-mode test that the flag is gone after the transition.
- **Owner**: Y3 (movement end; Z1/Z4 for the flags). **Risk**: L. **Wave**: 3.
- **Done (wave 13, Y3)**: `end.ts completeMovementPhase` leaves the synchronous uses' window diffs (already applied through the tx) out of the END_MOVEMENT result behind `!godotDefect(ctx,'Z1-M1')`, so the phase exit's codex clear holds. Fixed-mode cases added to `test/movement-end-sync-flag-z1m1.test.ts` (g110 actions 173 and 394: flag gone after the transition, the same CP spent as faithful; fail without the fix). Faithful cases and every Godot recording unchanged. No fixed corpus exists yet (§2), so no fixed baseline moved; the flag has no reader, so AI-vs-AI play is unchanged.

#### Summary

### §D: Z3 Custodes, Z5 Astartes / SM, Z3b, Z4, C1-1, N17, Y6-1..11, Y5b


Core rules source: https://wahapedia.ru/wh40k11ed/the-rules/core-rules/ (local copy docs/rules/40k_11th_edition_core_rules.txt, "txt:" = line).
Codex text: .llm/codex_11e_wahapedia/custodes/RULES.md, .llm/codex_11e_wahapedia/space-marines/{SPACE_MARINES_GENERIC,SPACE_WOLVES}.md.
Searched on the current branch (claude/w40k-c1-cleanup). Y6-7..Y6-11 searched with `git grep` on origin/claude/w40k-y6-fight (they are not on this branch).
Duplicates: the Z5 block (lines 267-273 and 368-374), the Z3b block (lines 276, 305 and 378) and C1-1 / N17 (lines 288-289 and 323-324) are triaged once each.

---

#### Z3-1 — Creeping Dread flags written straight into GameState
- **Rule**: Custodes RULES.md, Silent Sisterhood / Creeping Dread (Aura): "each enemy unit within 12" ... makes a battle-shock roll, with -1". Not a rule error: the defect is where the state gets written.
- **Class**: `rules bug` (diff-pipeline: the flags are outside the action result, so undo and the net peer miss them; the -1 itself is correct).
- **Fix (web)**: `codex/custodes/index.ts creepingDreadUnitsNow`: when `!godotDefect(ctx,'Z3-1')`, skip `applyChanges(env.state, …)`. The battle-shock caller (`phases/command/battle-shock.ts`) folds `D.creepingDread(...).diffs` into its tx before it reads `battle_shock_roll_modifier`.
- **Re-baseline**: none expected (the post-action state and hash are the same). `custodes-army-rules.test.ts` / `custodes-family-goldens.test.ts` stay in faithful mode. Add fixed-mode test `creeping-dread-in-result` (undo of the Command action removes the flags).
- **Owner**: Z3 (with Y2 at the battle-shock site). **Risk**: L, same final state. **Wave**: 2.

#### Z3-2 — Magna Imperator / Auriferous Orb ledgers written mid-resolution
- **Rule**: Custodes RULES.md, Magna Imperator ("Re-roll one hit roll. Re-roll one wound roll.") and Enh Auriferous Orb. The rules effect is right; the ledger is written outside the result.
- **Class**: `rules bug` (diff-pipeline: the ledger is outside the result, so undo and the net peer miss it).
- **Fix (web)**: `codex/custodes/index.ts ledgerWriteNow` (`magna_imperator_consume`, `note_ranged_hits`): when the switch is off, return the diffs without applying them. The attack sites (`attack/ranged*.ts`, `attack/melee.ts`, which call with `each`) apply the returned diffs through the tx.
- **Re-baseline**: `codex-framework.test.ts`, `custodes-enhancement-goldens.test.ts` (faithful mode, unchanged). Add a fixed-mode test that an undone attack restores `phase_state.codex.magna_used` / `orb_hits`.
- **Owner**: Y4 (attack pipeline; the entry names it), with Z3. **Risk**: M, it touches every attack site. **Wave**: 2.

#### Z3-3 — enh_key / det_key NBSP normalisation is a no-op
- **Rule**: n/a (data-key normalisation).
- **Class**: `data defect` (latent). No NBSP byte (C2 A0) was found under `web/packages/engine/src/data` or `web/packages/data/src`.
- **Fix (web)**: `data/army/godot.ts detKey`: add `.replaceAll('\u00a0',' ')`. This memoised data-layer function takes no ctx, so it cannot be gated per ID. Gate it at load or leave it as is (no NBSP in the data today).
- **Re-baseline**: none (`codex-json-equal.test.ts` / `ork-detachments-11e.test.ts` use detKey, but none of their data has NBSP).
- **Owner**: Z3 (data owner AI2 if loader-side). **Risk**: L. **Wave**: 4.

#### Z3-SITE — Custodes hook-site findings (window_offers order, defence_mods firstOf, codex use diffs applied once)
- **Rule**: n/a (TS hook plumbing matched to Godot sites).
- **Class**: `already fixed / not copied` (fixed at the TS sites with the Godot evidence; Godot's behaviour is kept).
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: Z3. **Risk**: L. **Wave**: 4.

#### Z5-A1 — SM mortal wounds: no FNP for attached characters, wrong spill amount
- **Rule**: 24.12 Feel No Pain: "Each time a model with this ability would lose a wound, roll one D6" (txt:3731). 06.02 Mortal Wounds: "resolve ... for each of those mortal wounds, until ... inflicted or that unit is destroyed" (txt:1037-1042).
- **Class**: `rules bug`.
- **Fix (web)**: `codex/space_marines/abilities-a-cards.ts mortalWounds`: when the switch is off, draw `env.ctx.seeds.make()` for every component (not just the first), and compute the spill from the wounds the allocation actually left over (`remaining - wounds actually lost`), not `applied - pool`. `codex/space_marines/codex-b-action.ts:250` has the same `wounds_applied - pool` shape; check it in the same pass.
- **Re-baseline**: `sm11e-abilities-a.test.ts` (faithful). The fixed mode draws extra seeds, so SM sim/what-if hashes (ironhands-vs-wolves bench) change if the path fires. Add fixed-mode test `mw-spill-fnp-attached`.
- **Owner**: Z5. **Risk**: M, the RNG counter shifts. **Wave**: 2.

#### Z5-A2 — Psychic "already used this phase" keyed by slug vs power key
- **Rule**: SPACE_MARINES_GENERIC.md, Librarius (psyker-level budget) and each power's "In your Shooting phase ... you can make a psychic roll" (for example Thunderous Force, line 256). No core-rule text (core 22.03, txt:3430, only defines psychic abilities).
- **Class**: `rules bug` (codex; SW + SM psyker cross-module only).
- **Fix (web)**: `codex/space_marines/abilities-a-core.ts psychicBudgetCheck`: when the switch is off, normalise both keys (slug ⇄ power key, `replace('_',' ')`) before the `F_PSY_PHASE_NAMES` includes-check. Do the same on the SWCommon Librarius side (`codex/space_wolves`, the `librarius_use_diffs` port).
- **Re-baseline**: `sm11e-abilities-a.test.ts` (faithful). Add a fixed-mode test where a power used via SWCommon blocks the SMAbilitiesA re-use.
- **Owner**: Z5. **Risk**: L. **Wave**: 2.

#### Z5-B1 — Telepathic Assault psychic-roll diffs (not copyable)
- **Rule**: n/a (Godot internal diff plumbing; the final state is the same).
- **Class**: `already fixed / not copied`.
- **Fix (web)**: none (`abilities-b-cards.ts:588`; `use()` returns both diff sets).
- **Re-baseline**: none.
- **Owner**: Z5. **Risk**: L. **Wave**: 4.

#### Z5-B2 — SPECIAL-ISSUE OPTICS cover flag survives "until this unit has shot"
- **Rule**: SPACE_MARINES_GENERIC.md:554, Special-issue Optics and Ammunition: "... +6" detection range until this unit has shot" (the cover option is the same kind of window).
- **Class**: `rules bug`.
- **Fix (web)**: `phases/shooting/phase.ts ork11eRunPostShotWindows` (+ `codex/orks/phases/shooting.ts postShotStep`): when `!godotDefect(ctx,'Z5-B2')`, also append the `SMAbilitiesB on_unit_has_shot` erase diffs to `merged` after the window diffs, so the re-applied USE diffs cannot set the flag again.
- **Re-baseline**: `sm-optics-shot-touchable.test.ts`, `sm11e-abilities-b.test.ts` (faithful). Recorded g27 action 230 replays in faithful mode, unchanged. Add fixed-mode test `optics-flag-cleared-after-shot`. Bench hashes may change if the SM bench uses optics.
- **Owner**: Y4 (the site; the patch was handed to Y4), with Z5. **Risk**: M, shooting post-shot ordering. **Wave**: 2.

#### Z5-C1 — Aquilon Optics writes flags in place inside the ab_mods query
- **Rule**: SPACE_MARINES_GENERIC.md:697, Aquilon Optics: "Re-roll one hit roll. Re-roll one wound roll. Re-roll one damage roll." The spent marks are outside the diff pipeline.
- **Class**: `rules bug` (diff-pipeline: undo misses the spend, and a spend made on a board copy is lost).
- **Fix (web)**: `codex/space_marines/abilities-c.ts _aquilon_project` port (~:663): when the switch is off, return the spend as diffs that the attack pipeline applies. Same approach as Z4-1; fix both together.
- **Re-baseline**: `work-board-cow.test.ts` (faithful). Add a fixed-mode test that the once-only re-roll is spent across board copies.
- **Owner**: Z5, with Y4. **Risk**: M. **Wave**: 2.

#### Z5-C2 — Seeker of the Unfound ignores terrain-hosted objectives
- **Rule**: 14.02: "A model is within range of a terrain objective while it is within that terrain area." (txt:2405-2406). SPACE_MARINES_GENERIC.md:788, Seeker of the Unfound.
- **Class**: `rules bug`.
- **Fix (web)**: `codex/space_marines/abilities-c.ts seekerActive` (~:815): when the switch is off, pass the state's terrain host areas (as `missions/util.ts` / `modelInObjectiveRange` callers do) instead of `[]`.
- **Re-baseline**: `sm11e-abilities-c.test.ts` (faithful). Add a fixed-mode test with a terrain objective. No recordings checked.
- **Owner**: Z5. **Risk**: L. **Wave**: 2.

#### Z5-HOOKREG — Hook-registry corrections (apply `first`, neutrals, SPLITS, INTERNAL_SITES)
- **Rule**: n/a (TS codegen `scripts/gen-codex-hooks.ts`).
- **Class**: `port note (no action)`.
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: C1. **Risk**: L. **Wave**: 4.

#### Z3b-1 — record_cp_discount / record_stratagem_override write GameState inside use_stratagem
- **Rule**: n/a (diff plumbing; nothing reads the flags in between).
- **Class**: `port note (no action)` (TS `stratagems/use.ts:103-120` folds the diffs into the use's diffs; same state).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: Z3b. **Risk**: L. **Wave**: 4.

#### Z3b-2 — advance_roll_bonus summed under one dice-log entry (TS site finding)
- **Rule**: n/a (dice-log labels).
- **Class**: `already fixed / not copied` (`phases/movement/advance.ts:197-201` walks `codex.results` in Godot order).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: Y3. **Risk**: L. **Wave**: 4.

#### Z3b-3 — SW hook-golden exporter must load terrain / mission state
- **Rule**: n/a (Godot parity tooling, `40k/tools/parity/export_sw11e_hook_goldens.gd`).
- **Class**: `port note (no action)` (exporter finding, already handled in `_setup`).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: R1. **Risk**: L. **Wave**: 4.

#### Z4-1 — PRIME TARGET auto re-roll spent in place (no diff)
- **Rule**: Custodes RULES.md:158, PRIME TARGET: "Re-roll one hit roll. Re-roll one wound roll. Re-roll one damage roll." The spend is lost on a board copy, so the once-only limit can fail.
- **Class**: `rules bug` (diff-pipeline: undo and the net peer miss the spend, and it is lost after a board-copy resolution).
- **Fix (web)**: `codex/custodes/stratagems/shooting.ts takeSingleReroll`: when the switch is off, don't mutate. Return the existing `spendDiffs` (the function just above it, ~:480-490) for the attack pipeline to apply via the tx (`phases/shooting/phase.ts:2302` damage site, hit / wound sites). Pair it with Z5-C1 and Y4-17.
- **Re-baseline**: `work-board-cow.test.ts:65` (faithful). Add a fixed-mode test that the spend survives a board-copy SHOOT and is undone with the action.
- **Owner**: Z4, with Y4. **Risk**: M. **Wave**: 2.

#### Z4-2 — UNLEASH THE LIONS: codex split in place + legacy 10e split over the leftover
- **Rule**: Custodes RULES.md:119, UNLEASH THE LIONS: "Your unit is split into separate units, each containing one model. These new units each have a starting strength of 1."
- **Class**: `rules bug` (the split is not in the recorded result, so undo and the net peer miss it; the leftover's "(Lion 1)" name is cosmetic; starting_strength = 1 matches the rule).
- **Fix (web)**: `codex/custodes/stratagems/phases/command.ts`: when the switch is off, return the codex apply's split diffs as the action's changes and skip the legacy 10e pass. Keep `starting_strength = 1` on the original and leave `meta.name` alone (or name it "Lion 1" consistently with the `_L<n>` units).
- **Re-baseline**: `custodes-unleash-command.test.ts`, `custodes-family-goldens.test.ts` (faithful). Recorded g11 action 212 replays in faithful mode, unchanged. Add fixed-mode test `unleash-split-in-result` (undo restores one unit).
- **Owner**: Z4, with Y2 (Command phase). **Risk**: M. **Wave**: 2.

#### Z4-HOOKREG — apply_wound_bits optional params / apply_hit_bits board / codex apply return shape
- **Rule**: n/a (hook signatures).
- **Class**: `port note (no action)`.
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: C1. **Risk**: L. **Wave**: 4.

#### C1-1 — Assault Shooting ignores [ASSAULT] granted by Wind Walker / For the Khan! / Spear of Chogoris / Ork detachment
- **Rule**: 10.05 Assault Shooting, ELIGIBLE IF: "Unengaged and made an advance move this turn. Has one or more [ASSAULT] weapons." (txt:1506-1510). SPACE_WOLVES.md:92 Wind Walker; SPACE_MARINES_GENERIC.md:722, :843.
- **Class**: `rules bug`.
- **Fix (web)**: `rules/shootingtypes/assault.ts sw11eAssault`: when `!godotDefect(ctx,'C1-1')`, use `CodexHooks.anyOf('ranged_attacks_have_assault', ['OrkDetachments11e','SWArmyRules11e','SWAbilities11e','SMAbilitiesC'], …)`, the same list as EffectPrimitives.gd:855-859.
- **Re-baseline**: `codex-framework.test.ts:363` (faithful). Add a fixed-mode test where a Wind Walker unit is eligible for 10.05. Bench hashes (ironhands-vs-wolves) may change if those units advance and shoot.
- **Owner**: Y4. **Risk**: L-M, a shooting-eligibility change in AI play. **Wave**: 2.

#### N17 — Lazy loadout stamping into hashed state (port-inventory §6)
- **Rule**: n/a (recording / hash artefact; no rules effect).
- **Class**: `port note (no action)` for the engine. The Godot fix plus re-record is left for the freeze.
- **Fix (web)**: none now. At the freeze (plan §10 decision 9), Godot normalises loadouts at load and every oracle is re-exported. Then delete `src/replay/godot-ui-effects.ts` and `replay/token-stamping.ts`, and drop the N17 emulation in `game-test/src/scenario.ts:107`, `test/support/scenarios/harness.ts:235` and `net/test/support/cf-opening.ts:42`.
- **Re-baseline**: at the freeze, every bundle (initial hash 2827520552 → 2461094287 on cf_g01). None before that.
- **Owner**: R1. **Risk**: H if done early (every hash). **Wave**: 4 (freeze task).

#### Y6-1 — FEARSOME ASSAULT draws make_rng() before the faction check
- **Rule**: SPACE_MARINES_GENERIC.md:750, Fearsome Assault (start of Fight phase, 12.01 txt:1723). No rules effect for non-SM armies apart from the seed stream.
- **Class**: `port note (no action)` (a dice-stream artefact; the outcomes are still fair).
- **Fix (web)**: optional. In `phases/fight/flow.ts:98 onPhaseEnter`, skip the seed draw when the switch is off. Bundle it with Y4-1 (same shape in shooting).
- **Re-baseline**: if done, every fixed-mode sim/what-if hash past the first Fight phase changes (re-record the bench). Faithful replays are unchanged.
- **Owner**: Y6. **Risk**: L (rules), H (hash churn). **Wave**: 3.

#### Y6-2 — _validate_select_fighter advances the sequencer (validation mutates)
- **Rule**: n/a (Godot implementation; 12.04 alternation is honoured).
- **Class**: `port note (no action)`. TS mirrors the advance in `processSelectFighter` (`flow.ts:325`), so a TS validator cannot double-advance and TS behaviour is already correct.
- **Fix (web)**: none.
- **Re-baseline**: none.
- **Owner**: Y6. **Risk**: L. **Wave**: 4.

#### Y6-3 — Kill credits / secondary kill reports / Deadly Demise land after action_taken
- **Rule**: n/a (when the writes land relative to the recorded action; the rules result is the same).
- **Class**: `port note (no action)`. In TS, `PhaseHandler.afterAction` runs inside the tx (`core/pipeline.ts:135`), so undo is safe; only the per-step hash timing differs.
- **Fix (web)**: none needed. If wanted, fold them into the action result when the switch is off (`phases/fight/index.ts:367`; ShootingPhase has the same shape).
- **Re-baseline**: if folded, the step hashes shift (re-record the fixed-mode bench). Otherwise none.
- **Owner**: Y6 (C1 for the pipeline). **Risk**: L. **Wave**: 4.

#### Y6-4 — The completing FIGHT action is never recorded (oracle gap)
- **Rule**: n/a (recording artefact).
- **Class**: `port note (no action)` (replay-only `unrecordedCompletion`, `phases/fight/index.ts:282`).
- **Fix (web)**: none in the engine. At the freeze, R1 records the completing action, then the hook can go.
- **Re-baseline**: none now.
- **Owner**: R1. **Risk**: L. **Wave**: 4.

#### Y6-5 — END_FIGHT offered while Engaging Consolidation forced fights are pending
- **Rule**: 12.08 Engaging Consolidation, AFTER MOVING: "your opponent must select each of those units ... it becomes eligible to fight and is selected to fight" (txt:1982-1986).
- **Class**: `UI-only` (the action list offers an action that validation refuses; the AI and UI read the list).
- **Fix (web)**: `phases/fight/actions.ts:96`: when the switch is off, gate END_FIGHT on `!forcedFightsPending(rt)`. Ship with Y6-7, which changes `forcedFightsPending`.
- **Re-baseline**: `replay-fight-segments.test.ts:120` availableActions count (cf_g01 step 918) runs in faithful mode, unchanged. Add a fixed-mode list test.
- **Owner**: Y6. **Risk**: L. **Wave**: 4 (do it in Y6-7's wave if it is paired).

#### Y6-6 — Fight rules layer accepts out-of-order and other-seat actions
- **Rule**: 12.04: "players alternate selecting one friendly ... unit" (txt:1828-1838). 15.12 COUNTER-OFFENSIVE / Epic Challenge offers must resolve first. Only the owner acts for its unit.
- **Class**: `rules bug` (validation / net trust; the client gate `fightSeatGate` covers seated hosts).
- **Fix (web)**: `phases/fight/validate.ts` (SELECT_FIGHTER while CO is open, ASSIGN while Epic is open, owner checks on ASSIGN/CONFIRM/ROLL_DICE/staged steps) when the switch is off. The AI driver must act for the fighter's owner, not `current_selecting_player` (`ai/src/driver/loop.ts:354`, `gates.ts:235`).
- **Re-baseline**: `fight-seat-gate.test.ts` (faithful). In fixed mode, AI-vs-AI sim / what-if needs the driver change, and the 30 other-seat attack steps of the codex-free recordings would diverge, so the bench needs a re-record.
- **Owner**: Y6, with AI4 (driver). **Risk**: M. **Wave**: 3.

#### Y6-NOTE-HI — AI Heroic Intervention completes CHARGE inside its own processing
- **Rule**: n/a (recording / ordering artefact at FIGHT entry).
- **Class**: `port note (no action)` (replayed by Y5c's CHARGE `unrecordedCompletion` laterChanges).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: Y5 (R1 at the freeze). **Risk**: L. **Wave**: 4.

#### Y6-NOTE-X6 — swing-back flags without diffs reproduced via resolveMeleeAttacks
- **Rule**: n/a here (triaged under X6).
- **Class**: `port note (no action)` (no separate fight copy).
- **Fix (web)**: see X6. **Re-baseline**: none here.
- **Owner**: Y4 (attack pipeline). **Risk**: L. **Wave**: 4.

#### Y5b-1 — SW codex stratagems: no Godot defect copied
- **Rule**: n/a.
- **Class**: `port note (no action)` (`sw11e-stratagem-goldens.test.ts` matches).
- **Fix (web)**: none. **Re-baseline**: none.
- **Owner**: Y5 (Y5b). **Risk**: L. **Wave**: 4.

#### Y5b-TSPORT — _mobile_helps read the stripped mission terrain (FENRISIAN FEROCITY / UNSTOPPABLE ADVANCE AI)
- **Rule**: n/a (TS-port bug in AI scoring, not a Godot defect).
- **Class**: `already fixed / not copied`. SW is fixed; the SM copy `codex/space_marines/codex-b-action.ts:307 mobileHelps` now also uses `terrainFeatures(state)`.
- **Fix (web)**: none. (`objectiveGapInches` at :257 still uses `stateTerrainPieces`. That is correct there: it is an objective-range read, not traversal.)
- **Re-baseline**: none.
- **Owner**: Y5 / Z5. **Risk**: L. **Wave**: 4.

#### Y6-7 — Engaging Consolidation forced fight hides its own activation (forced fight skipped)
- **Rule**: 12.08 AFTER MOVING: "your opponent must select each of those units ... it becomes eligible to fight and is selected to fight (12.04)." (txt:1982-1986).
- **Class**: `rules bug` (the forced fight never happens; a human seat waiting for the fighter's actions stalls).
- **Fix (web)**: branch `phases/fight/flow.ts:1162 forcedFightsPending`: after the STEP_ACTIVE check, `if (!godotDefect(rt.ctx,'Y6-7') && rt.L.active_fighter_id !== '') return true;`. PILE_IN / ASSIGN become offered, and END_CONSOLIDATION / END_FIGHT are refused until the activation ends.
- **Re-baseline**: faithful mode is unchanged for all 13 named tests: cf_g01/g02/g06/g08 FIGHT segments (`replay-fight-segments.test.ts`), `replay-fight-codex-segments.test.ts`, the chained CHARGE→FIGHT replay, the cf SCORING entries, and the `fight-seat-gate.test.ts` count. Also `net/test/room-decisions.test.ts:246` (g68) and the `net/src/room.ts:205-214` rule. Fixed mode: add a forced-fight test (repro `.llm/repros/y1-g68-fight-stall-seq239.json.gz`) and re-record the sim bench.
- **Owner**: Y6. **Risk**: H (13 replays, net room rule). **Wave**: 3.

#### Y6-8 — VIGIL UNENDING / IN AURAMITE CLAD (Fight) outlive "until that enemy unit has attacked"
- **Rule**: Custodes RULES.md:120 VIGIL UNENDING "-1 D until that enemy unit has attacked"; :157 IN AURAMITE CLAD "-1 AP until that enemy unit has attacked".
- **Class**: `rules bug`.
- **Fix (web)**: branch `phases/fight/flow.ts:961`: when the switch is off, push the `on_unit_has_attacked` erase diffs into `changes` (after the window USE diffs) as well as applying them, so BasePhase's re-apply of the USE head cannot set the flags again. This is the same shape as Z5-B2; share the helper with Y4.
- **Re-baseline**: `fight-custodes-godot-goldens.test.ts` (`vigil_unending`, `in_auramite_clad_gott`, `in_auramite_clad_ec`) in faithful mode, unchanged. Add a fixed-mode test that a second attacker in the same phase gets no -1 D / -1 AP.
- **Owner**: Z4 (with Y6 for the site). **Risk**: M. **Wave**: 2.

#### Y6-9 — ASSIGN_ATTACKS accepted after ROLL_DICE; stale pending_attacks (Z4-10)
- **Rule**: n/a for a rule text (an action-order / state-hygiene bug). Attacks are assigned before they are rolled (Making Attacks 04, 04.01 txt:610).
- **Class**: `rules bug` (validation; the stale list misleads the UI and AI in the next activation).
- **Fix (web)**: branch `phases/fight/validate.ts:98 validateAssignAttacks`: when the switch is off, refuse once the staged activation has rolled. Also clear `pending_attacks` when the activation ends (`flow.ts`, next to `confirmed_attacks = []`).
- **Re-baseline**: branch `fight-godot-goldens.test.ts:242` case `late_assign_after_roll_dice` (faithful). `apps/game/e2e/fight.ts:1038-1056` (the UI side stays). Add a fixed-mode test.
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

#### Y6-10 — COUNTER-OFFENSIVE offer lists units already targeted by a stratagem this phase
- **Rule**: 15.01: "Unless otherwise stated, each player cannot target the same unit with more than one stratagem in the same phase." (txt:2499-2500).
- **Class**: `rules bug` (an offered option is refused at USE).
- **Fix (web)**: `stratagems/core/charge-fight.ts:183 counterOffensiveEligibleUnits`: when the switch is off, filter units that fail the 15.01 same-unit check that `canUseStratagem` applies. `flow.ts counterOffensiveOfferUnits` then drops the offer when the list is empty.
- **Re-baseline**: `fight-counter-offensive-offer.test.ts` is unaffected (its unit is not pre-targeted). The g25 replay runs in faithful mode, unchanged. Add a fixed-mode test (VIGIL on the Allarus, no CO offer, fixture `ork11e_o34_hunt`).
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

#### Y6-11 — Deadly Demise roll never surfaced to the player
- **Rule**: 24.08 Deadly Demise: "roll one D6. On a 6, that model suffers a deadly demise" (txt:3676-3681). The rule itself is resolved correctly.
- **Class**: `UI-only`.
- **Fix (web)**: branch `phases/fight/kill.ts:134 resolveDeadlyDemiseIfApplicable` + `damage/destruction.ts`: emit a display-only `deadly_demise_roll` event {unit_id, roll, triggered} on the tx for the board / ui-kit. No state or hash change, so no switch is needed (gate it only if the event stream is hashed).
- **Re-baseline**: none (events only). Add an `apps/game/e2e/fight.ts` row.
- **Owner**: Y6 (with the apps/game UI). **Risk**: L. **Wave**: 4.

---

#### Summary

#### AI2-C1 — the AI plans charge formations its own Charge phase refuses (the charge is lost)
- **Rule**: 03.03 UNIT COHERENCY (2" to another model, and within a 9" span for a unit of 7+ models) over the attached unit; the 11.0x charge move must end in coherency.
- **Class**: AI decision quality that changes AI-vs-AI play. `AIDecisionMaker._cm_unit_coherent` (:20288) only checks for a mate within 2" among the unit's own models. `ChargePhase._validate_unit_coherency_for_charge` (:2458) checks the 2" mate and the 9" span over the attached group, whose CHARACTERs ride the first model's delta. The driver then sends SKIP_CHARGE.
- Measured by AI2 on `audit_372_charge_modifier` with the characters moved beside their unit: 4 of 5 seeds refused (2–4 models out of coherency). The fixture itself has the Warbosses about 11" from their Boyz.
- **Fix (web)**: `ai/src/move/charge-move.ts cmUnitCoherent`. With `!godotDefect(c.engine,'AI2-C1')`, check the formation with the engine's `checkUnitCoherency` over the attached group (characters included), then repair or fall back. The marker is on `claude/w40k-ai2-charge-fight` (df5897557).
- **Re-baseline**: faithful unchanged (bit-exact on all 209 recorded charge moves). Fixed mode changes AI charges, so it needs the fixed corpus and second baselines (wave 3).
- **Owner**: AI2. **Risk**: M. **Wave**: 3
- **Done (AI2 9f05aa1de, `claude/w40k-ai2-charge-fight`)**, behind the switch in `computeChargeMove`: the attached CHARACTERs are placed too (after the bodyguard; their start spots stay obstacles until they move), each endpoint keeps the 9" span to every placed model, and the formation is judged by the engine's `checkUnitCoherency`. Measured faithful cost (refused AI formations, then SKIP_CHARGE, as a share of declared charges): ironhands-vs-wolves 7/90 (7.8%), orks-vs-custodes 10/88 (11.4%), g20 8/383 (2.1%); 23 of 25 were coherency. Fixed: no coherency refusals left (2 terrain-blocked paths and 1 non-target engagement remain, separate issues); g20's 8 become AI-side skips. Faithful: the 209 recorded charge moves stay bit-exact. Test: `ai/test/charge-move-fixed-ai2-c1.test.ts`. Wave-3 follow-up (C1): a fixed-mode bench baseline (bench-game's roots carry no rules_profile, so it runs faithful).

#### AI4-AIRCRAFT-MOVE — AIRCRAFT units are offered BEGIN_NORMAL_MOVE / BEGIN_ADVANCE, which always fail
- **Rule**: Godot B7 / 23.02 (an AIRCRAFT can only make ingress moves). Godot's own `_validate_begin_normal_move` / `_validate_begin_advance` (MovementPhase.gd:628, :687) refuse it with "AIRCRAFT can only make ingress moves".
- **Class**: UI-only / legal-actions. The offer (`MovementPhase.get_available_actions`, MovementPhase.gd:7928) has no AIRCRAFT filter, so the player and the legal policy see a move that always fails (the Wazbom Blastajet, every Ork movement phase in the app-turn e2e).
- **Fix (web)**: `phases/movement/available.ts`. With `!godotDefect(ctx,'AI4-AIRCRAFT-MOVE')`, skip AIRCRAFT for the BEGIN_* offers; REMAIN_STATIONARY stays. The refusal is in `moves.ts validateBeginNormalMove / validateBeginAdvance`, unchanged. The marker is on `claude/w40k-ai4-driver` (b9cedd999).
- **Re-baseline**: faithful unchanged. Add a fixed-mode test: an AIRCRAFT unit gets only REMAIN_STATIONARY. SIM's legal-policy play-outs only change on profiled roots.
- **Owner**: Y3 (entry from AI4). **Risk**: L. **Wave**: 1
- **Done (Y3 5b3c720ab2266367e530ce8acc4e75678667daf3, `claude/w40k-y3-movement`)**, behind the switch.

#### Y6-13 — a second ROLL_DICE during a paused staged fight activation re-rolls its hits
- **Rule**: 04.03 / 05: each attack is resolved once. A full re-roll exists only as 15.02 COMMAND RE-ROLL (txt:2651-2673).
- **Class**: rules bug (dispatch-only exploit; not in the offered actions). `FightPhase._validate_roll_dice` (FightPhase.gd:1382) has no stage check, so a ROLL_DICE while `staged_fight_state` / `hits_pending` is set restarts resolution with fresh dice.
- **Fix (web)**: `phases/fight/validate.ts validateRollDice`. With `!godotDefect(ctx,'Y6-13')`, refuse while `staged_fight_state` is set. The marker is on `claude/w40k-y6-fight` (9373a7169).
- **Re-baseline**: faithful unchanged; add a fixed-mode refusal test.
- **Owner**: Y6. **Risk**: L. **Wave**: 2

#### Z1-KR1 — a human player's Kill Rig can never fight (its melee weapons are all [EXTRA ATTACKS])
- **Rule**: 24.11 [EXTRA ATTACKS]: "In the Select Weapons step (04.01), for each of those models, you must select: ▪ All of that model's [EXTRA ATTACKS] weapons. ▪ One of that model's other melee weapons, if possible." (txt:3705-3720). Data checked against https://wahapedia.ru/wh40k11ed/factions/orks/Kill-Rig (11e v1.2): Butcha Boyz, Savage Horns and Hooves and Saw Blades are all "Extra Attacks", with no wargear options. The data is right.
- **Class**: rules bug (human-only UI path). Godot `AttackAssignmentDialog` (:2782) refuses an activation with no regular weapon; Godot's AI goes around the dialog. The engine already accepts and resolves the three-weapon batch (Y6 `test/fight-extra-attacks-only.test.ts`, 9373a7169).
- **Fix (web)**: board `attack-dialog.ts` (Y4, tracked as Y4-20). With `!godotDefect(…,'Z1-KR1')`, accept the batch of all [EXTRA ATTACKS] weapons when the model has no other melee weapon.
- **Re-baseline**: faithful dialog tests unchanged; fixed-mode dialog test plus Y6's e2e.
- **Owner**: Y4 (site), with Y6 (tests) and Z1 (data). **Risk**: L. **Wave**: 2
- **Done (Y4 770720765 (board attack-dialog.ts))**: behind the switch, with a fixed-mode test.

#### Z1-GEL-1 — the monolith fight paths write the verbose melee log once per assignment, over all the dice
- **Rule**: n/a (log text).
- **Class**: UI-only. `FightPhase.gd:1490-1498, 1565-1584`. The marker is in `phases/fight/flow.ts` and `staged.ts` on `claude/w40k-z1-orks`.
- **Fix (web)**: with `!godotDefect(…,'Z1-GEL-1')`, write one log line per weapon over its own dice. **Re-baseline**: game-log tests stay faithful. **Owner**: Z1 (with Y6). **Risk**: L. **Wave**: 4
- **Done (Z1, wave 13)**: behind the switch, `phases/fight/combat-log.ts emitMeleeCombatLogPerWeapon` from `flow.ts` (auto) and `staged.ts` (interactive monolith): one block per weapon over its own dice (the melee contexts hit_roll_melee / wound_roll_melee / auto_hit_melee / save_roll_melee read too; the weapon and target named on the save line), then one Result line (none before the interactive path's saves). Tests `engine/test/godot-defect-z1-gel-1.test.ts`; e2e `apps/game/e2e/z1-melee-log.ts` (AI-vs-AI game's Game Log, both profiles, desktop + phone).

#### Z4-5 — the pile-in / consolidate path turns red past a hard-coded 3", not the unit's fight-move cap
- **Rule**: 12.04 / 12.08: the unit's move distance. Custodes Unstoppable Destroyer / Dacatarai allow 6".
- **Class**: UI-only. `PileInMovementVisual._draw_movement_path` (:91-110), while the arrow's verdict uses the cap. Copied at `board/src/engagement.ts pathSvg` (`claude/w40k-z4-custodes-stratagems`).
- **Fix (web)**: colour the path against the unit's cap when fixed. **Owner**: Z4. **Risk**: L. **Wave**: 4
- **Done (Z4, claude/w40k-z4-custodes-stratagems)**: behind the switch, in `FIXED_DEFECT_IDS`. `fightMoveAids` sets `overInches` = cap + 0.05" tolerance (the arrow's own verdict) when `!godotDefect(ctx,'Z4-5')`, else 3". Tests: board `engagement.test.ts` (Trajann + Unstoppable Destroyer, 3.5" pile-in), board e2e `z4-fix-5-*`.

#### Z4-6 — the 1" grid is drawn 60" × 44" on a 44" × 60" board
- **Rule**: n/a (display). The board is `state.board.size` 44 × 60.
- **Class**: UI-only. `Main._toggle_grid_overlay` (Main.gd:15531-15583). Copied at `board/src/toggles.ts gridSvg` (Z4 d3238ce3f).
- **Fix (web)**: read `state.board.size` when fixed. **Owner**: Z4. **Risk**: L. **Wave**: 4
- **Done (Z4, claude/w40k-z4-custodes-stratagems)**: behind the switch, in `FIXED_DEFECT_IDS`. `gridSvg(ctx, state)` uses `boardRectPx(state)` when `!godotDefect(ctx,'Z4-6')`. Tests: board `toggles.test.ts`, board e2e `z4-fix-6-*`.

#### Z4-7 — the LoS probe draws sight lines from destroyed models
- **Rule**: 01 / 13: destroyed models are removed and cannot see.
- **Class**: UI-only. `LineOfSightManager._get_all_deployed_models` (:300-322) skips only undeployed units and unpositioned models. Copied at `board/src/toggles.ts losProbe` (Z4 d3238ce3f).
- **Fix (web)**: skip dead models when fixed. **Owner**: Z4. **Risk**: L. **Wave**: 4
- **Done (Z4, claude/w40k-z4-custodes-stratagems)**: behind the switch, in `FIXED_DEFECT_IDS`. `losProbe(ctx, state, target)` skips `alive === false` when `!godotDefect(ctx,'Z4-7')`; probe models carry `data-dead`. Tests: board `toggles.test.ts` (ork11e_ab_command), board e2e `z4-fix-7-*`.

#### Z3-5 — the Infiltrators exclusion line is labelled "9\" exclusion" while it is drawn at 8" (11e)
- **Rule**: 24.20 INFILTRATORS: "it can be set up anywhere on the battlefield that is more than 8\" horizontally from your opponent's deployment zone and all enemy units" (txt:3759-3764). Godot draws the line from `GameConstants.infiltrators_min_enemy_distance_inches()`, which is 8 at 11e.
- **Class**: UI-only. Godot `InfiltratorExclusionVisual._draw_exclusion_label` (:214) draws a literal "9\" exclusion" in every edition.
- **Fix (web)**: `board/src/infiltrator-line.ts`. With `!godotDefectOn(state,'Z3-5')`, label the line with the edition's distance (8" at 11e). The marker is on `claude/w40k-z3b-space-wolves` (48e082259).
- **Re-baseline**: `board/test/infiltrator-line.test.ts` and the board e2e (`scripts/e2e.ts:3948`) stay faithful. Add a fixed-mode label test.
- **Owner**: Z3. **Risk**: L. **Wave**: 4 (trivial; can ride any wave).

#### Z3-6 — an 11e reserves arrival is never checked for unit coherency
- **Rule**: 03.03 UNIT COHERENCY; a unit set up on the battlefield (here, arriving from Reserves) must be set up in coherency.
- **Class**: rules validation (copied). `MovementPhase._validate_place_reinforcement`'s 11e branch hands the set-up to `IngressMove.validate_setup` (IngressMove.gd:44-110: 6" edge band, 8" stand-off, Arae, opponent's zone), which has no coherency test; the 10e branch's `_check_models_coherency` (MovementPhase.gd:4419-4436, 2" + 9" envelope) is never reached. Only the UI's Confirm (`DeploymentController.confirm` -> `_is_unit_coherent`) stops an incoherent arrival, so an AI / network / scripted PLACE_REINFORCEMENT that breaks the 9" envelope (e.g. 6 Deffkoptas in one 13.8" column) is accepted.
- **Copied**: `phases/movement/reserves.ts validatePlaceReinforcement` (same 11e branch); the board refuses it at Confirm like Godot's UI (`board/src/deploy-draft.ts draftCoherent`). Recorded by Z3 in `.llm/godot-defects-copied.md` (`claude/w40k-z3b-space-wolves` 8258b7fe6+), which carries the marker.
- **Fix (web)**: with `!godotDefect(ctx,'Z3-6')`, run the coherency check (bodyguard + characters) over the arriving models in the 11e branch too.
- **Re-baseline**: faithful unchanged. Fixed-mode test: an incoherent 11e arrival is refused, a coherent one accepted. The AI's own arrivals must stay coherent (check the reserves placer before turning it on).
- **Owner**: Z3. **Risk**: L. **Wave**: 4

#### Z3-4 — online games never offer the Custodes "start / end of any phase" windows
- **Rule**: Custodes codex: Sword of the Throne, Neutronium Cascade Mine, SUPERHUMAN FOCUS, IMPENETRABLE BASTION, … trigger at the start or end of a phase, with no exception for online play (`.llm/codex_11e_wahapedia/custodes/`).
- **Class**: rules bug (online-only path).
  - Godot `CustodesAbilities.phase_start_entries` (:897-899) and `PhaseManager._on_phase_completed` (:446-448) return nothing when `NetworkManager.is_networked()`, because "a window opened outside an action result cannot be mirrored".
  - Hot seat and games against the AI offer the windows.
- **Fix (web)**: `codex/custodes/abilities.ts phaseStartEntries` and `engine/windows/phase-end.ts cus11eOpenPhaseEndWindow`. Copied, guarded by `ctx.seats.networked`, markers on `claude/w40k-z3b-space-wolves` dab8cb01f.
  - With `!godotDefect(ctx,'Z3-4')`, open the window from the phase's entry or completion action result, so the room mirrors it like any other result.
- **Re-baseline**: the online e2e `z3-cmc-online.ts` asserts the windows are absent (cases cus_sword_of_the_throne / cus_neutronium_cascade_mine). It stays faithful; add fixed-mode online cases. `z3-full-online` keeps its NETWORKED=1 hot-seat baseline in faithful mode.
- **Owner**: Z3 (+ C1 for the window framework). **Risk**: M (network mirroring of a phase-entry window). **Wave**: 2.

#### Y6-12 — Fight-phase USE_STRATAGEM drops an AI's context
- **Rule**: n/a (an AI-path engine bug). The AI's chosen stratagem context (`AIDecisionMaker.gd:26404-26405`) is lost, so the stratagem resolves without the AI's choice.
- **Class**: rules bug (AI-only path). Godot `FightPhase._process_use_stratagem` (FightPhase.gd:6329) calls `use_stratagem(player, id, target)` without the context. A human's Stratagem-panel use passes it, because Main calls `use_stratagem` directly.
- **Fix (web)**: `phases/fight/index.ts processUseStratagem`. With `!godotDefect(ctx,'Y6-12')`, forward the context for every seat (drop the `!rt.ctx.seats.isAi(player)` condition). Marker on `claude/w40k-y6-fight`.
- **Re-baseline**: `test/fight-use-stratagem-context.test.ts` case 2 stays faithful; add a fixed-mode case. Any AI-vs-AI recording where the AI used a fight stratagem with a context changes, so it needs the fixed corpus.
- **Owner**: Y6. **Risk**: M. **Wave**: 3.

#### Y6-16 — the fight still treats a dead bodyguard's CHARACTER as attached
- **Rule**: 19.05 — when a bodyguard unit has no models left, its attached CHARACTERs are units of their own again.
- **Class**: rules bug. `FightPhase._fight_is_attached_character` (FightPhase.gd:3989) checks the `attached_to` back-pointer and the bodyguards' `attached_characters` lists, but not whether the bodyguard still has a model. `RulesEngine.is_attached_character` / `attached_unit_target_id` (RulesEngine.gd:4267-4286) and the FightSequencer do check it, so the character is listed as a fighter of its own while the fight's validators refuse its PILE_IN / CONSOLIDATE / USE_COUNTER_OFFENSIVE ("is an attached character — select its bodyguard") and the 12.02 / 12.07 steps skip it. Found by AI2's AI-vs-AI refusal sweep (fixed profile, 50 games per seat order): about 31/28 USE_COUNTER_OFFENSIVE and 21/27 PILE_IN refusals, the largest refusal kind (dumps `.llm/evidence/ai2-sweep/y6-*-dead-bodyguard.json.gz` on `claude/w40k-ai2-charge-fight` dd6e576d1).
- **Fix (web)**: `phases/fight/helpers.ts fightIsAttachedCharacter`: with `!godotDefect(ctx,'Y6-16')` it returns `rules/attached.ts isAttachedCharacter` (the 19.05 guard). In FIXED_DEFECT_IDS.
- **Re-baseline**: `engine/test/fight-dead-bodyguard-y6-16.test.ts` pins both profiles (AI2's two states). Faithful replays and goldens are unchanged; a fixed-profile game where a bodyguard is wiped out before its character fights changes (the character piles in / consolidates / can be Counter-Offensived on its own).
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

#### Y6-17 — the Deadly Demise roll goes only to the debug log
- **Rule**: n/a (presentation). A Deadly Demise roll is a game roll the players see.
- **Class**: UI-only. `FightPhase._resolve_deadly_demise_if_applicable` (FightPhase.gd:519-557) reports "Deadly Demise X triggered for <unit>!", "... roll of N — did not trigger (needed 6)" and "... N mortal wound(s) dealt to M unit(s)" through `log_phase_message`, which is `DebugLogger.info` only (BasePhase.gd:468): no dice log entry, no GameEventLog line, so the player never sees the roll. Reported by Y4 / Z1 from the fight e2e's Deadly Demise case.
- **Fix (web)**: with `!godotDefect(ctx,'Y6-17')` each roll also puts ONE line in the Game Log (`core/game-log.ts gameLog`, Godot's GameEventLog.add_player_entry), in a player's wording, credited to the destroyed unit's owner: "<unit> destroyed — Deadly Demise D6: rolled 2, needed 6, no effect" / "…: rolled 6 — 4 mortal wounds to 2 units within 6″" / "…: rolled 6, no effect" (`kill.ts deadlyDemiseGameLogText`). The debug-log lines keep Godot's text in both profiles. Both paths: `resolveDeadlyDemiseIfApplicable` (the held window) and the kill scan, the usual path (`checkKillDiffs` reads `damage/destruction.ts killScan`'s `res.log` lines: a "triggered for <unit>!" line opens a roll, its "roll of N" / "N mortal wound(s)" line closes it; the owner is found by name in `res.destroyed`). No state change. In FIXED_DEFECT_IDS.
- **Re-baseline**: none (game_log events are not state). `engine/test/fight-deadly-demise-log-y6-17.test.ts` pins both profiles on both paths (held window; kill scan); the fight e2e's Deadly Demise case plays it fixed (All to Target on the 1-wound Battlewagon) and shows the Game Log row on desktop and phone.
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

#### Y6-18 — a fighter can be selected while the COUNTER-OFFENSIVE offer is open
- **Rule**: 15.12 COUNTER-OFFENSIVE is used "just after an enemy unit has fought"; the next selection follows the answer.
- **Class**: rules-validation. `FightPhase._validate_select_fighter` (FightPhase.gd:707-745) checks the Pile In step and the sequencer's picker, never `awaiting_counter_offensive`; only the modal CounterOffensiveDialog stops a selection. A SELECT_FIGHTER sent while the offer is open is accepted, the unit fights, and the offer stays open (`awaiting_counter_offensive` true) with its unit list from before that fight. Seen in Y1's net human-game g70 seq 370-375 (AI4): after the Big Mek's Counter-Offensive was refused (Y6-16), Stormboyz were selected and fought under the open offer, which still listed them.
- **Fix (web)**: `phases/fight/validate.ts validateSelectFighter`: with `!godotDefect(ctx,'Y6-18')`, refused while `awaiting_counter_offensive` ("Waiting for Player N's COUNTER-OFFENSIVE decision — use or decline it first (15.12)"). In FIXED_DEFECT_IDS.
- **Re-baseline**: none (the engine's own available actions already list only USE / DECLINE while the offer is open; the AI driver's seat gate matches). `engine/test/fight-select-during-co-y6-18.test.ts` pins both profiles on AI2's y6-co-dead-bodyguard state.
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

#### Y6-19 — a unit's own consolidation into engagement reopens its fight
- **Rule**: 12.08 AFTER MOVING (Engaging Consolidation): "If one or more enemy units engaged with your unit have not been selected to fight this phase, your opponent must select each of those units" — only ENEMY units become eligible; the moving unit's fight step is over.
- **Class**: rules. `_forced_fights_pending_11e` (FightPhase.gd:4360) is `sequencer_11e.has_eligible(...)`: any unit engaged and not fought. A unit that was eligible earlier in the phase (stamped `was_eligible_to_fight`) but never fought and was not engaged when the Consolidate step began (so `_begin_consolidation_step_11e` did not mark it) consolidates into engagement: the sequencer now finds it eligible, so the opponent's consolidation half is refused (12.08 "forced fights first") and its owner is offered SELECT_FIGHTER for the mover; a real forced enemy is even offered after it (the sequencer picks the mover's side first). Seen in Y1's net human-game cf_g01 seq 604 (P2's Stormboyz Beta; the room's consolidate decision for P1 stayed open).
- **Fix (web)**: `phases/fight/flow.ts processConsolidate`: with `!godotDefect(ctx,'Y6-19')`, the moving unit (with its attached characters) is marked done in the sequencer (`markFought`; `units_that_fought` and the fight-done flags unchanged). The 12.08 scan and its forced selection are unchanged. In FIXED_DEFECT_IDS.
- **Re-baseline**: none for faithful games. `engine/test/fight-consolidate-mover-y6-19.test.ts`: Y1's seq-604 state with the move replayed (faithful: SELECT_FIGHTER Stormboyz Beta + END_FIGHT; fixed: P1's CONSOLIDATE / END_CONSOLIDATION), and a harness board where the mover tags an unfought enemy (faithful: the mover is offered a fight; fixed: only the enemy, then the step resumes).
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

#### Y6-20 — the 12.08 scan skips enemy units that were eligible but never selected
- **Rule**: 12.08 AFTER MOVING (Engaging Consolidation): "If one or more enemy units engaged with your unit have not been selected to fight this phase, your opponent must select each of those units, one at a time; when each is selected, it becomes eligible to fight and is selected to fight (12.04)."
- **Class**: rules. `_scan_newly_eligible_units_after_consolidation` (FightPhase.gd:4778) leaves out every unit stamped `was_eligible_to_fight`. An enemy unit that was eligible this phase but never selected is therefore not forced when the move engages it: (A) one whose foe died before it was selected, not engaged when the step began, gets no forced prompt (the sequencer still sees it, so the fight falls to the picker while the next consolidation half is offered); (B) one whose player passed (p.74), closed by `_begin_consolidation_step_11e` (marked fought, `fight_done_turn`), never fights.
- **Fix (web)**: `phases/fight/flow.ts`: with `!godotDefect(ctx,'Y6-20')`, the scan counts a stamped ENEMY unit when this move engages it (the static "engaged with anything" check stays unstamped-only), and `processConsolidate` reopens each forced unit the step's start closed (sequencer `fought` entry removed, `fight_done_turn` cleared) so its owner can select it. In FIXED_DEFECT_IDS.
- **Re-baseline**: none for faithful games. `engine/test/fight-consolidate-scan-y6-20.test.ts` (fight harness): A and B, faithful vs fixed.
- **Owner**: Y6. **Risk**: L. **Wave**: 2.

### §E: R1-1..6 recordings, SIM-1


Scope note: C1-1 / N17 (lines 323-324) and the Z5-* section (367-376) belong to another slice and are not triaged here.
The Z3b section (378-383, a duplicate of the earlier copy) carries no IDs; its three notes are triaged as Z3b-n1..n3.
Web code read on `claude/w40k-c1-cleanup` (3da2b3702); branch-only entries read with `git grep` on
`origin/claude/w40k-r1-recordings` and `origin/claude/w40k-sim`. The `godotDefect` switch (wave 0) does not exist in the
tree yet (grep: 0 hits), so every "Fix (web)" below assumes it.

#### R1-1 — phase-completing actions are never routed (no phase_log / listener) and their diffs land after the transition
- **Rule**: n/a. This covers the recording and listener plumbing only (PhaseManager.gd "Sever signals BEFORE queue_free"). No core rule reads `phase_log` (engine grep: only history.ts and CALL_WAAAGH's log entry).
- **Class**: `port note (no action)`. The engine mirrors it on purpose: `web/packages/engine/src/core/pipeline.ts` dispatchRun (`leftPhase` → `tx.observer.unroutedActionTaken`, result applied after the in-process transition). Exporter 2.1.0 records these actions (`records_phase_completions`).
- **Fix (web)**: none for R1-1 itself. Its rules consequences (a completing action's diffs re-applied after the phase-exit cleanup re-arm expired flags) are triaged per ID: Z1-M1, and the recording gap Y5/Y6-4 (`unrecordedCompletion`). Changing the order in pipeline.ts so the result is applied before the transition is not recommended. It would move the hash point of every phase-completing action (~50 per game) in every bundle, so it would be wave 3 for no rules gain beyond Z1-M1.
- **Re-baseline**: none. Pinned in faithful mode by `engine/test/replay-phase-completions.test.ts`, `replay-unrecorded-completion.test.ts`, `charge-completion-2-1-0.test.ts`, `ai/src/driver/replay-oracle.ts` (unroutedActionTaken). These stay unchanged.
- **Owner**: R1 (recordings), with C1 for pipeline.ts. **Risk**: L (no change proposed). **Wave**: 4.

#### R1-2 — AI reactive move removes move_cap_inches / movement_active keys that do not exist
- **Rule**: n/a. These are no-op state writes (`GameState._remove_property` ignores a missing key), with no rules effect.
- **Class**: `port note (no action)`. TS copy: `engine/src/phases/movement/reactive-normal.ts` autoReactiveMove → processConfirmUnitMove emits the same removes. `engine/src/replay/warm-entry.ts` applyRecorded counts a plain `remove` of a missing key as a Godot-silent no-op.
- **Fix (web)**: none needed. An optional cleanup after Godot retires would skip the two removes when `flags.move_cap_inches` / `flags.movement_active` are absent. That changes recorded diff lists, not state or hashes.
- **Re-baseline**: none. `engine/test/replay-batch.test.ts:179` (`dropped === 0` with silent removes accepted, SM/SW g29 step 604, g32 step 149) stays as is.
- **Owner**: Y3 (MovementPhase code), with R1 for the applier rule. **Risk**: L. **Wave**: 4.

#### R1-3 — ScoutPhase writes meta.active_player itself (recording rule)
- **Rule**: n/a. This is a recording rule, not a rules defect.
- **Class**: `Godot-intended (not a bug)`. Recorded mode keeps SCOUT-step active-player writes: `engine/src/replay/recorded.ts` `PHASE_OWNED_ACTIVE_PLAYER` (Set [Phase.SCOUT], :66-72), re-exported by `src/replay/index.ts`.
- **Fix (web)**: none.
- **Re-baseline**: none. The SM/SW batch replays (`engine/test/replay-batch.test.ts`, comment :37) keep it.
- **Owner**: R1. **Risk**: L. **Wave**: 4.

#### R1-4 — secondary_missions.rng only in 2.1.0 snapshots (Godot never saves the deck RNG)
- **Rule**: n/a. This is recording and save format. Godot's own save/load drops `SecondaryMissionManager._rng`, so the deck reshuffles differently after a load. That is a Godot save defect the web engine does not copy.
- **Class**: `port note (no action)`. `engine/src/replay/source.ts` keeps the rng out of `initialState` (`withoutSecondaryRng`, `initialSecondaryRng` :109/:165/:271). The engine stores the rng in state as a TS-only, unhashed key (`missions/secondary/state.ts` SMM_TS_ONLY_KEYS) and recovers Godot's stream for rng-less states (`missions/secondary/recover.ts`).
- **Fix (web)**: none.
- **Re-baseline**: none. `engine/test/replay-phase-completions.test.ts` stays as is.
- **Owner**: R1, with Y1 for the secondary deck. **Risk**: L. **Wave**: 4.

#### R1-5 — Scorched Earth: BURN_OBJECTIVE is never offered (MissionManager lost get_burnable_objectives_for_unit)
- **Rule**: 16.01 "Some rules allow units to perform actions… STARTS / UNITS / USE LIMIT / COMPLETES / EFFECT" (txt:2794). The Scorched Earth card itself is not in the core text (10e mission pack; MissionData `scorched_earth`, `MissionManager.is_scorched_earth_mission` :3403).
- **Class**: `rules bug`. It is the same defect as **Y4-10** (another slice), confirmed by running it: 620 SCRIPT ERRORs per game at ShootingPhase.gd:2338.
- **Fix (web)**: port the MissionManager half of Godot commit 5085ea6ed (`get_burnable_objectives_for_unit`, `register_burn_action`, `_pending_burns` / `_burned_objectives`, end-of-game burn bonus; `_score_hold_and_burn` is still in MissionManager.gd:1503) into `engine/src/missions/`. Wire it into `engine/src/phases/shooting/actions-11e.ts` `missionActions` (:114-115, now `unported(MM_10E_DEFECT…)`) behind `!godotDefect(ctx,'Y4-10')`. Use one switch ID for both entries and alias R1-5 to Y4-10. `board/src/flows.ts:275` (the burn button) and the AI (`ai/src/phases/shooting-actions.ts:70`, `shooting.ts:127`) then see real options.
- **Re-baseline**: no recording uses scorched_earth (grep of every replay fixture: 0; only `missions-cards.json` and `godot-data-missions.json.gz`). In faithful mode, `board/test/shoot-all.test.ts:56` ("unported burn query… offers no button") and `engine/test/shooting-actions-11e.test.ts` (stubbed mm) stay unchanged. Add fixed-mode tests: burnable list, register and score, board burn button, AI BURN pick. There is no Godot oracle (none is possible until Godot has the functions back).
- **Owner**: Y1 (missions), with Y4 for the shooting site and AI1 for the AI pick. **Risk**: M (a new mission mechanic with no oracle; AI starts burning). **Wave**: 2.

#### R1-6 — AI defender never gets the "enemy targets your unit" shooting reactive window on the atomic SHOOT
- **Rule**: codex WHEN "Your opponent's Shooting phase, when an enemy unit targets a friendly … unit": orks/RULES.md HULKING BRUTES :154, SPEEDIEST FREEKS :121, GROT SHIELDS :222; custodes/RULES.md VIGIL UNENDING :120, IN AURAMITE CLAD :157/:190 (.llm/codex_11e_wahapedia). Under 11e, Smokescreen is "Start of your opponent's Shooting phase" (15.10, txt:2720) and Go to Ground is not an 11e core stratagem. So the core entries in this window are 10e leftovers, and the 11e loss is the codex reactives. SM/SW stratagems of the same shape (e.g. ARMOUR OF CONTEMPT space-marines/RULES.md:261, HURTLING TARGETS :285) also use `enemy_targets_unit_shooting` (engine `codex/space_marines/codex-a-combat.ts`, `codex-b-combat.ts`), so they are probably hit too. Not checked per stratagem.
- **Class**: `rules bug`. It is not AI-only. The gate is `isPlayerHuman(defender)` on the atomic SHOOT, which the board's human "Shoot All Remaining" also sends (`board/src/interact.ts` confirmShootAll :689). So in a human-vs-AI product game the AI defender also loses its window. The human CONFIRM_TARGETS path (`interactive.ts` confirmTargetsTail :238) has no such gate.
- **Fix (web)**: `engine/src/phases/shooting/phase.ts` processShoot :1236 (ShootingPhase.gd:3018-3019): open the window when `has_opportunities && (godotDefect(ctx,'R1-6') ? isPlayerHuman(def) : true)`. Add the missing `GODOT DEFECT R1-6` marker (no TS marker today). The `ai_atomic` resume already exists (:1636 USE, :1659 DECLINE → resolveAiShoot). The AI already answers for an AI defender (`ai/src/driver/reactive.ts` :23/:63 evaluateReactiveStratagem). Not checked: whether the AI-vs-AI driver loop hands control to the defender seat mid-SHOOT.
- **Re-baseline**: faithful mode is the default set and keeps every Godot-recording gate unchanged. That covers the engine corpora (`test/fixtures/replay` 18, `replay-ai-parity` 16, `replay-astartes` 12, `replay-coverage` 15, `replay-extra` 11, `replay-legacy-2.0`, `replay-movement`, `replay-bundle-asym-1001`), `ai/test/ai-replay.test.ts`, `ai/test/parity-games.test.ts`, and `sim/test/godot-turn.test.ts`. godot-turn must pass the full set explicitly, because sim/what-if default to the empty set. In fixed mode, every TS AI-vs-AI play-out with a shooting attack on a unit that has an offer changes: `whatif/scripts/bench-game.ts` and `sim/scripts/bench.ts` hash baselines, `sim/test/fixtures/scenarios-ai-expected.json`, and possibly `whatif/test/fixtures/exit-ratchet.json`. New tests: an engine test where an AI SHOOT targets an AI-owned Bully Boyz Nobz unit, the window opens, and DECLINE gives the old casualties; an AI-vs-AI TS game that logs an `enemy_targets_unit_shooting` decision. Re-record plan: at the post-Phase-4 freeze (plan §10 decision 9, one clean Godot commit), drop `_is_player_human` at ShootingPhase.gd:3019 and re-export every AI-vs-AI bundle (in practice the whole corpus: 114 bundles, 4800 SHOOT). Each new bundle or MANIFEST records the defect set of the Godot that made it, and the replayer builds `godotDefects` from that. Old bundles keep the full set until retired, then the faithful R1-6 branch is deleted. Before re-recording, a TS A/B on the bench seeds (faithful vs `{all} − R1-6`) must show the first divergence only at a SHOOT with a defender offer.
- **Owner**: Y4 (shooting site), with AI4 (driver hand-off), AI1 (reactive evaluator) and R1 (re-record). **Risk**: H. It flips the whole AI-vs-AI corpus, and it newly exposes "until attacked" flag-lifetime bugs in shooting (cf. Y6-8 for fight, Z5-B2), which are not checked for the shooting window. **Wave**: R (the "re-records corpus" step: outside waves 1–3, per R1).

#### R1-8 — a unit destroyed without damage comes back to life on save -> load
- **Found**: coordinator / Z2 (`board/test/fixtures/z2_dead_reserves_seq439.w40ksave`, a room game at seq 439, round 4): three Ork units destroyed in strategic reserves had every model `alive=false` with `current_wounds` 4 left.
- **Rule**: 11e 20.04: strategic reserves units not set up by the end of the third battle round are destroyed. A destroyed model is gone for the rest of the battle; nothing in the rules revives it on a save / load.
- **Cause**: two Godot behaviours together. `ScoringPhase._destroy_remaining_reserves` (ScoringPhase.gd:961-1006) writes only `models.N.alive = false`, leaving `current_wounds`. `StateSerializer._validate_unit_data` (StateSerializer.gd:814-823), run by `deserialize_game_state` on every load, "repairs" `alive=false` with `current_wounds > 0` to `alive=true`. Godot revives these units on every load as the port did.
- **Other kill paths checked (2026-12-24)**: coherency removal, desperate-escape hazards, overwatch and the codex mortal-wound helpers write `current_wounds = 0` with `alive=false`. Combat-disembark hazard casualties: `applyMortalWounds11e` returns destroyed models in `remaining` at 0, so the disembark writes wounds 0 too (engine repro: 3 MW on 3 W2 models -> model 0 destroyed, remaining [0, 0]). Ork Fight On Death removal: Godot's recorded states show the removed models dead with 0 wounds (g101 #840 Warboss, g124 #372 Kommandos, g59 #936 Chaplain). UNLEASH THE LIONS: the codex step removes the split-off models from the source unit (g11 / g13 / g03), nothing is left dead. So the reserves cull is the one live dead-with-wounds case found; R1-8 covers any other on load.
- **Related, opposite direction (not R1-8)**: while a Fight On Death roll keeps models on the battlefield (`flags.ork11e_fod_pending`), they are `alive=true` with `current_wounds = 0` (g124 #367: 8 Kommandos; g101 #827, g59 #928), and the loader's other repair ("alive=true with 0 wounds -> alive=false", same function, Godot too) kills them on a save / load during that window: engine repro on g124 #367, 8 -> 0 alive, both profiles. Fixed as **R1-9** (below).
- **Class**: `rules bug` (save/load). TS copy: `engine/src/state/serializer.ts` validateUnitData (the repair), `phases/scoring/turn-end.ts` destroyRemainingReserves.
- **Fix (web)**: FIXED behind the switch. validateUnitData keeps such a model dead (alive and wounds as saved, a warning instead of the repair) when `!godotDefectOn(data, 'R1-8')`, whatever rule killed it. The other repair (alive with 0 wounds -> dead) is unchanged in both profiles.
- **Re-baseline**: none. Faithful output unchanged (save goldens, Godot saves: no rules_profile). Pinned by `engine/test/save-dead-reserves-r1-8.test.ts` (the real round-3 cull through END_SCORING, then save -> load: faithful revives; R1-8 alone keeps the unit dead with its wounds over two round trips; a new game of this build stays dead with its wounds).
- **Owner**: R1 (save/load). **Risk**: L. **Wave**: 3.

#### R1-9 — a model a fight-on-death roll keeps on the battlefield dies on save -> load
- **Found**: R1, checking R1-8's kill paths (2026-12-24) on Godot's recordings: g124 #367 (8 Ork Kommandos), g101 #827 (Warboss), g59 #928 (Space Marines Chaplain).
- **Rule**: Codex: Orks Fight On Death / 'Ard as Nails (and the SW / SM / Custodes fight-on-death rules): a model that passes its roll is not removed; it stays on the battlefield until its unit has fought or the phase ends. A save / load in that window must not remove it.
- **Cause**: `FightPhase._ork11e_fod_intercept` (FightPhase.gd:3068-3175) rewrites the kill's `alive=false` to `alive=true` for a kept model while the damage write (`current_wounds = 0`) stands, and lists its index in the unit's `flags.ork11e_fod_pending` (the list every fight-on-death rule shares) until `_ork11e_fod_remove`. `StateSerializer._validate_unit_data` (StateSerializer.gd:814-818, every `deserialize_game_state`) "repairs" alive with 0 wounds to `alive=false`, so every kept model dies on load (engine repro on g124 #367: 8 -> 0). Godot does the same.
- **Class**: `rules bug` (save/load). TS copy: `engine/src/state/serializer.ts` validateUnitData, `codex/orks/phases/fight.ts` fodIntercept / fodRemove.
- **Fix (web)**: FIXED behind the switch. validateUnitData keeps such a model alive (a warning instead of the repair) when `!godotDefectOn(data, 'R1-9')` and its index is in its unit's `ork11e_fod_pending`. Any other alive model at 0 wounds is still repaired to dead.
- **Re-baseline**: none. Faithful output unchanged. Pinned by `engine/test/save-fod-pending-r1-9.test.ts` on Godot's own states: g124 #367 faithful 8 -> 0, fixed 8 stay, `fodRemove` still removes them, and Godot's results #368-#372 applied on the loaded state reach Godot's units at #372; the SM Chaplain (g59 #928) both profiles; a non-pending 0-wounds model still repaired.
- **Owner**: R1 (save/load). **Risk**: L. **Wave**: 3.

#### SIM-1 — UNLEASH THE LIONS split units each keep the whole unit's meta.points
- **Rule**: custodes/RULES.md:119 UNLEASH THE LIONS "Your unit is split into separate units, each containing one model. These new units each have a starting strength of 1." Points are not stated. No core rule reads points during play.
- **Class**: `data defect` (runtime unit data, not the dataset). Consumers are the UI/metrics totals and AI target scores that read `meta.points`: `codex/custodes/stratagems/common.ts` groupPoints :311, `custodes/detachments.ts` aiDreadfulFoePick :750, `custodes/enhancements.ts` :817, `space_wolves/detachments.ts` Howlmaw aiDecide :539, `space_marines/codex-a-movement.ts` :318, `detachments-a.ts` :1012.
- **Fix (web)**: `engine/src/codex/custodes/stratagems/other.ts` unleashApply (:495, CustodesCodexOther.gd:524 `src.duplicate(true)`): behind `!godotDefect(ctx,'SIM-1')`, set each split unit's `meta.points` and the source's to an integer share of the source's points over the alive models, with the remainder kept on the source so the sum is preserved. This follows the precedent in `space_wolves/abilities-core.ts` :906-909. Then use `sim/src/metrics.ts` forceCount (sim branch, marker :28) only in faithful mode.
- **Re-baseline**: `stateHash` covers `units` in full, so the hash changes at every UNLEASH use. Recordings with `cus11e_unleashed_from`: `replay/` g03 g09 g11 g13 g14 g15 g16 g19 g21; `replay-legacy-2.0` (11); `replay-extra` g06 g08 g70-g77 (8); `replay-astartes` g28 g32 g36 g44; `replay-ai-parity` g57 g61 g65; `replay-coverage` g125; `replay-movement` g71 g72; `replay-bundle-asym-1001`; `godot-custodes-stratagem-goldens.json.gz`. All stay faithful. In fixed mode the downstream AI picks also change, so a fixed-mode re-record is needed with R1-6's freeze re-export. Sim and what-if hashes with a Custodes UNLEASH change too. New fixed-mode tests: unleashApply points sum = source points; forceCount without the workaround.
- **Owner**: Z4 (Custodes stratagems), with SIM to remove the workaround. **Risk**: M (hash and AI-pick flip, but a local change). **Wave**: 3.

#### Summary


## 7. Fix status at the wave-13 close

Every switch id with its status, marker sites and tests. §5 rows of the fixed ids say FIXED; ids that have no §5 row of their own (later switch ids: AI2 / AI3 refusal-sweep ids, the C1 wave-1 / wave-13 ids, the X / I items) are listed here only.

Generated from `web/packages/engine/src/engine/defects.ts` at the wave-13 close (train 92a90383f): 169 switch ids, 168 fixed for new games (`FIXED_DEFECT_IDS`), 1 opt-in (`OPT_IN_DEFECT_IDS`), 0 still faithful only. Added after it: AI3-MOVE-STAGE-ROT (Y3, seed 11-20 sweep follow-up), now 170 switch ids, 169 fixed.
Marker sites: the `src` files with a `GODOT DEFECT <id>` line (×n: several lines in one file). Tests: test files naming the id next to a profile / switch call (first two). A new game plays every `fixed` row; a saved game plays only the ids in its `meta.rules_profile.fixed`.

| id | status | marker sites | tests |
|---|---|---|---|
| AI1-1 | fixed (FIXED_DEFECT_IDS) | `ai/eval/stratagems.ts`; `ai/ports/engine-ports.ts`; `board/flows.ts ×2` | `ai/test/ai1-defects-fixed.test.ts`; `board/test/grenade-targets-fixed.test.ts` |
| AI1-2 | fixed (FIXED_DEFECT_IDS) | `ai/eval/melee.ts`; `ai/eval/threat.ts ×2`; `ai/phases/charge.ts` (+3) | `ai/test/ai1-defects-fixed.test.ts` |
| AI1-3 | fixed (FIXED_DEFECT_IDS) | `ai/phases/shooting-actions.ts ×6` | `ai/test/ai1-defects-fixed.test.ts` |
| AI1-4 | fixed (FIXED_DEFECT_IDS) | `ai/eval/stratagems.ts ×2` | `ai/test/ai1-defects-fixed.test.ts` |
| AI1-7 | fixed (FIXED_DEFECT_IDS) | `ai/eval/stratagems.ts`; `engine/codex/custodes/stratagems/other.ts` | `ai/test/ai1-defects-fixed.test.ts` |
| AI1-8 | fixed (FIXED_DEFECT_IDS) | `engine/codex/custodes/stratagems/fight.ts ×2` | `ai/test/ai1-defects-fixed.test.ts` |
| AI1-ADVANCED-ASSAULT | fixed (FIXED_DEFECT_IDS) | `ai/context.ts`; `ai/eval/shooting.ts`; `ai/ports/engine-ports.ts` | `ai/test/ai1-advanced-assault-fixed.test.ts` |
| AI2-1 | fixed (FIXED_DEFECT_IDS) | `ai/reactive/charge-fight.ts` | `ai/test/epic-challenge-fixed-ai2-1.test.ts` |
| AI2-C1 | fixed (FIXED_DEFECT_IDS) | `ai/move/charge-move.ts ×5` | `ai/test/charge-move-fixed-ai2-c1.test.ts`; `ai/test/fight-move-fixed-ai2-coherency.test.ts` |
| AI2-CHARGE-FAIL-LISTED | fixed (FIXED_DEFECT_IDS) | `engine/phases/charge/phase.ts` | `ai/test/charge-fail-listed-ai2.test.ts` |
| AI2-CHARGE-SOLID-TERRAIN | fixed (FIXED_DEFECT_IDS) | `ai/move/charge-move.ts ×3` | `ai/test/charge-fixed-ai2-hi-mode-solid-terrain.test.ts` |
| AI2-CHARGE-VALIDATE | fixed (FIXED_DEFECT_IDS) | `ai/move/charge-move.ts`; `ai/phases/charge.ts` | `ai/test/charge-fixed-ai2-validate.test.ts` |
| AI2-F1 | fixed (FIXED_DEFECT_IDS) | `ai/phases/fight.ts` | `ai/test/fight-unit.test.ts` |
| AI2-F2 | fixed (FIXED_DEFECT_IDS) | `ai/move/consolidate.ts ×2` | `ai/test/fight-unit.test.ts` |
| AI2-F3 | fixed (FIXED_DEFECT_IDS) | `ai/driver/loop.ts`; `ai/phases/fight.ts` | `ai/test/fight-fixed-ai2-f3.test.ts`; `ai/test/fight-unit.test.ts` |
| AI2-F4 | fixed (FIXED_DEFECT_IDS) | `ai/phases/fight.ts ×5` | `ai/test/fight-unit.test.ts` |
| AI2-FIGHT-ER | fixed (FIXED_DEFECT_IDS) | `ai/phases/fight.ts ×2` | `ai/test/fight-er-fixed-ai2.test.ts` |
| AI2-FIGHT-MOVE-COHERENCY | fixed (FIXED_DEFECT_IDS) | `ai/move/consolidate.ts`; `ai/move/pile-in.ts` | `ai/test/fight-move-fixed-ai2-coherency.test.ts`; `ai/test/human-game-w12-fixed.test.ts` |
| AI2-HI-COHERENCY | fixed (FIXED_DEFECT_IDS) | `ai/move/charge-move.ts`; `ai/phases/charge.ts` | `ai/test/fight-move-fixed-ai2-coherency.test.ts` |
| AI2-HI-MODE | fixed (FIXED_DEFECT_IDS) | `ai/reactive/charge-fight.ts` | `ai/test/charge-fixed-ai2-hi-mode-solid-terrain.test.ts` |
| AI2-HI-VEHICLE | fixed (FIXED_DEFECT_IDS) | `engine/stratagems/core/charge-fight.ts` | `ai/test/hi-vehicle-ai2.test.ts`; `engine/test/hi-vehicle-ai2.test.ts` |
| AI2-OVAL-CONSOLIDATE | fixed (FIXED_DEFECT_IDS) | `ai/move/consolidate.ts ×2`; `ai/move/pile-in.ts` | `ai/test/fight-move-fixed-ai2-oval.test.ts`; `ai/test/human-game-w12-fixed.test.ts` |
| AI2-PILEIN-TARGETS | fixed (FIXED_DEFECT_IDS) | `ai/move/pile-in.ts` | `ai/test/pile-in-fixed-ai2-targets.test.ts` |
| AI3-1 | fixed (FIXED_DEFECT_IDS) | `ai/phases/movement-reactive.ts`; `ai/reactive/evaluators.ts` | `ai/test/rapid-ingress-fixed-ai3-1.test.ts` |
| AI3-2 | fixed (FIXED_DEFECT_IDS) | `ai/phases/movement-reactive.ts`; `ai/phases/reserves.ts`; `ai/reactive/evaluators.ts` | `ai/test/zones-reserves-fixed-ai3.test.ts` |
| AI3-3 | fixed (FIXED_DEFECT_IDS) | `ai/phases/reserves.ts`; `ai/reactive/evaluators.ts` | `ai/test/zones-reserves-fixed-ai3.test.ts` |
| AI3-ADV-CAP | fixed (FIXED_DEFECT_IDS) | `ai/driver/movement.ts` | `ai/test/movement-refusals-fixed-ai3.test.ts` |
| AI3-DOGLEG-WAYPOINT | fixed (FIXED_DEFECT_IDS) | `ai/move/compute.ts` | `ai/test/movement-planner-fixed-ai3.test.ts` |
| AI3-EDGE-MARGIN | fixed (FIXED_DEFECT_IDS) | `ai/move/collision.ts` | `ai/test/movement-planner-fixed-ai3.test.ts` |
| AI3-FALLBACK-GATES | fixed (FIXED_DEFECT_IDS) | `ai/phases/engaged.ts` | `ai/test/fallback-mv-path-fixed-y3.test.ts`; `ai/test/movement-planner-fixed-ai3.test.ts` |
| AI3-MOVE-CAP | fixed (FIXED_DEFECT_IDS) | `ai/move/collision.ts ×2`; `ai/move/compute.ts` | `ai/test/move-cap-fixed-ai3.test.ts` |
| AI3-MOVE-DEAD | fixed (FIXED_DEFECT_IDS) | `ai/driver/movement.ts` | `ai/test/movement-refusals-fixed-ai3.test.ts` |
| AI3-MOVE-OVAL-COHERENCY | fixed (FIXED_DEFECT_IDS) | `ai/move/collision.ts ×4` | `ai/test/oval-coherency-fixed-y3.test.ts` |
| AI3-MOVE-STAGE-ROT | fixed (FIXED_DEFECT_IDS) | `ai/move/collision.ts ×2` | `ai/test/stage-rotation-fixed-y3.test.ts` |
| AI3-MOVE-TERRAIN | fixed (FIXED_DEFECT_IDS) | `ai/move/compute.ts` | `ai/test/movement-path-enemy-fixed-ai3.test.ts`; `ai/test/movement-planner-fixed-ai3.test.ts` (+1) |
| AI3-PATH-ENEMY | fixed (FIXED_DEFECT_IDS) | `ai/move/collision.ts ×8`; `ai/move/compute.ts ×4` | `ai/test/movement-path-enemy-fixed-ai3.test.ts` |
| AI3-REPLAN-WAYPOINTS | fixed (FIXED_DEFECT_IDS) | `ai/driver/movement.ts ×2` | `ai/test/movement-path-enemy-fixed-ai3.test.ts`; `ai/test/replan-waypoints-fixed-ai3.test.ts` |
| AI3-RI1 | fixed (FIXED_DEFECT_IDS) | `ai/driver/reactive.ts ×2` | `ai/test/rapid-ingress-no-stall.test.ts` |
| AI3-SM-BOOT | fixed (FIXED_DEFECT_IDS) | `engine/stratagems/boot.ts`; `whatif/load.ts` | `engine/test/boot-managers.test.ts`; `engine/test/support/scenarios/harness.ts` |
| AI4-1 | fixed (FIXED_DEFECT_IDS) | `ai/eval/missions.ts` | `ai/test/missions-achievability-ai4-1.test.ts` |
| AI4-AIRCRAFT-MOVE | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/available.ts ×2` | `engine/test/movement-defects-fixed.test.ts` |
| AI4-CO-ATTACHED | fixed (FIXED_DEFECT_IDS) | `ai/driver/reactive.ts ×2` | `ai/test/counter-offensive-attached.test.ts` |
| AI4-DISEMBARK-WHOLLY | fixed (FIXED_DEFECT_IDS) | `ai/phases/disembark.ts ×2` | `ai/test/disembark-wholly-ai4.test.ts` |
| AI4-REROLL-DOUBLE | fixed (FIXED_DEFECT_IDS) | `ai/driver/loop.ts`; `ai/driver/movement.ts` | `ai/test/reroll-double.test.ts` |
| AI4-RI-NULLPOS | fixed (FIXED_DEFECT_IDS) | `ai/phases/movement-reactive.ts`; `ai/phases/reserves.ts`; `ai/reactive/evaluators.ts` (+3) | `ai/test/rapid-ingress-nullpos.test.ts`; `ai/test/reinforcement-nullpos.test.ts` (+2) |
| AI4-RI-PLACE | fixed (FIXED_DEFECT_IDS) | `ai/driver/reactive.ts ×2` | `ai/test/rapid-ingress-no-legal-setup.test.ts`; `ai/test/rapid-ingress-no-stall.test.ts` |
| AI4-SUGGEST-ALTS | fixed (FIXED_DEFECT_IDS) | `ai/suggest.ts ×2` | `ai/test/suggest-fixed-ai4.test.ts` |
| AI4-SUGGEST-DISEMBARK | fixed (FIXED_DEFECT_IDS) | `ai/suggest.ts ×3` | `ai/test/suggest-fixed-ai4.test.ts` |
| AI4-SUPREME | fixed (FIXED_DEFECT_IDS) | `ai/phases/formations.ts` | `ai/test/formations-supreme-commander.test.ts` |
| AI5-CHARGE-REACH | fixed (FIXED_DEFECT_IDS) | `ai/phases/charge.ts` | `ai/test/reserve-charge-fixed-ai5.test.ts` |
| AI5-ORK-AGGRESSION | opt-in (OPT_IN_DEFECT_IDS) | `ai/eval/threat.ts` | `ai/test/reserve-charge-fixed-ai5.test.ts` |
| AI5-RESERVE-PLACE | fixed (FIXED_DEFECT_IDS) | `ai/phases/reserves.ts`; `ai/reactive/evaluators.ts` | `ai/test/reserve-charge-fixed-ai5.test.ts`; `ai/test/zones-reserves-fixed-ai3.test.ts` |
| B-8 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts ×3`; `engine/damage/allocation-11e.ts` | `engine/test/effects-consumed-11e-fixed.test.ts` |
| C1-1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/hook-sites.generated.ts`; `engine/rules/shootingtypes/assault.ts ×3` | `engine/test/codex-framework.test.ts`; `engine/test/w13-z5-defects.test.ts` |
| D-CAT-1 | fixed (FIXED_DEFECT_IDS) | `engine/weapons/catalog.ts ×2` | `engine/test/catalog-fixed.test.ts` |
| D-CAT-2 | fixed (FIXED_DEFECT_IDS) | `engine/attack/melee.ts`; `engine/attack/overwatch.ts`; `engine/attack/preview.ts` (+5) | `engine/test/catalog-fixed-w13.test.ts` |
| D-CAT-3 | fixed (FIXED_DEFECT_IDS) | `engine/weapons/catalog.ts ×2` | `engine/test/catalog-fixed.test.ts` |
| D-CAT-4 | fixed (FIXED_DEFECT_IDS) | `engine/weapons/catalog.ts ×4` | `engine/test/catalog-fixed-w13.test.ts` |
| D-CAT-5 | fixed (FIXED_DEFECT_IDS) | `engine/weapons/catalog.ts ×3` | `engine/test/catalog-fixed-w13.test.ts` |
| D-DICE-1 | fixed (FIXED_DEFECT_IDS) | `engine/rules/dice.ts` | `engine/test/dice-fixed-mode.test.ts` |
| D-DICE-2 | fixed (FIXED_DEFECT_IDS) | `engine/rules/dice.ts` | `engine/test/dice-fixed-mode.test.ts` |
| D-DMG-1 | fixed (FIXED_DEFECT_IDS) | `engine/damage/mortal-wounds.ts ×3` | `engine/test/damage-fixed-w13.test.ts` |
| D-DMG-2 | fixed (FIXED_DEFECT_IDS) | `engine/damage/allocation-11e.ts` | `engine/test/damage-fixed-w13.test.ts` |
| D-DMG-4 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/kill.ts ×2` | `engine/test/w13-y6-fight-defects.test.ts` |
| D-KW-1 | fixed (FIXED_DEFECT_IDS) | `engine/rules/attack-keywords.ts`; `engine/weapons/keywords.ts ×2` | `engine/test/keyword-token-fixed.test.ts` |
| D-STRAT-2 | fixed (FIXED_DEFECT_IDS) | `engine/stratagems/core/charge-fight.ts ×2` | `board/test/tank-shock-targets.test.ts`; `engine/test/charge-phase.test.ts` (+1) |
| D-STRAT-3 | fixed (FIXED_DEFECT_IDS) | `engine/damage/mortal-wounds.ts`; `engine/stratagems/apply.ts ×4`; `engine/stratagems/deps.ts` | `engine/test/crushing-impact-goldens.test.ts` |
| D-STRAT-4 | fixed (FIXED_DEFECT_IDS) | `engine/stratagems/core/shooting-command.ts ×2` | `engine/test/explosives-cost-fixed.test.ts` |
| D-TGT-1 | fixed (FIXED_DEFECT_IDS) | `engine/rules/targeting.ts ×2` | `engine/test/targeting-fixed-w13.test.ts` |
| D-TGT-2 | fixed (FIXED_DEFECT_IDS) | `engine/rules/targeting.ts ×3`; `engine/validate/shoot.ts ×2` | `engine/test/targeting-fixed-w13.test.ts` |
| D-TGT-3 | fixed (FIXED_DEFECT_IDS) | `engine/rules/targeting.ts ×2`; `engine/validate/shoot.ts ×2` | `engine/test/targeting-fixed-w13.test.ts` |
| D-VS-1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/phase.ts`; `engine/validate/shoot.ts` | `engine/test/shooting-defects-wave2.test.ts`; `engine/test/shooting-fixed-w13-dvs1.test.ts` |
| I-1 | fixed (FIXED_DEFECT_IDS) | `engine/attack/melee.ts`; `engine/attack/preview.ts`; `engine/attack/ranged.ts` (+2) | `engine/test/wound-reroll-failed-fixed.test.ts` |
| I-2 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts` | `engine/test/blast-minimum-fixed.test.ts` |
| I-6 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts`; `engine/rules/thresholds.ts` | `engine/test/conversion-per-attack-fixed.test.ts` |
| PM1 | fixed (FIXED_DEFECT_IDS) | `engine/missions/primary/actions.ts ×3` | `engine/test/actions-iss057-11e.test.ts` |
| PM3 | fixed (FIXED_DEFECT_IDS) | `engine/missions/primary/queries.ts ×3` | `engine/test/objective-summary-pm3-fixed.test.ts` |
| R1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/validate.ts ×3`; `engine/rules/movement.ts ×4` | `ai/test/ork-custodes-full-replay-coverage.test.ts`; `board/test/rotate-move.test.ts` (+6) |
| R1-5 | fixed (FIXED_DEFECT_IDS) | `engine/missions/primary/burn.ts`; `engine/phases/scoring/scoring.ts`; `engine/phases/shooting/actions-11e.ts ×3` | `board/test/burn-objective-r1-5-fixed.test.ts`; `engine/test/godot-defects-lint.test.ts` (+1) |
| R1-6 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/phase.ts` | `engine/test/shooting-reactive-ai-defender-r1-6.test.ts`; `net/test/room-waiting-on-ai-reactive.test.ts` |
| R1-8 | fixed (FIXED_DEFECT_IDS) | `engine/state/serializer.ts` | `engine/test/save-dead-reserves-r1-8.test.ts` |
| R1-9 | fixed (FIXED_DEFECT_IDS) | `engine/state/serializer.ts` | `engine/test/save-fod-pending-r1-9.test.ts` |
| R2 | fixed (FIXED_DEFECT_IDS) | `engine/preview/charge.ts`; `engine/rules/charge.ts ×6` | `engine/test/charge-distance-array-paths.test.ts`; `engine/test/godot-defects.test.ts` (+2) |
| R5 | fixed (FIXED_DEFECT_IDS) | `engine/codex/hook-sites.generated.ts`; `engine/codex/hooks.ts`; `engine/rules/movetypes/charge-move.ts ×3` | `engine/test/codex-framework.test.ts`; `engine/test/godot-defects.test.ts` (+2) |
| SIM-1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/custodes/stratagems/other.ts ×2`; `sim/metrics.ts ×2` | `engine/test/custodes-unleash-command.test.ts`; `sim/test/metrics.test.ts` (+1) |
| SNAP-CRIT | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts ×2` | `engine/test/snap-no-crit.test.ts` |
| U2 | fixed (FIXED_DEFECT_IDS) | `engine/codex/common.ts ×2` | `engine/test/catalog-fixed-w13.test.ts`; `engine/test/godot-defect-u2.test.ts` (+1) |
| U3 | fixed (FIXED_DEFECT_IDS) | `engine/codex/common.ts`; `engine/codex/custodes/abilities.ts`; `engine/codex/orks/abilities.ts` | `engine/test/catalog-fixed-w13.test.ts`; `engine/test/godot-defect-u3.test.ts` |
| X1 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts ×2` | `engine/test/xenos-hunter-auto-fixed.test.ts` |
| X2 | fixed (FIXED_DEFECT_IDS) | `engine/attack/overwatch.ts ×2` | `engine/test/overwatch-fallback-11e-fixed.test.ts` |
| X3 | fixed (FIXED_DEFECT_IDS) | `engine/attack/overwatch.ts ×2` | `engine/test/overwatch-fallback-11e-fixed.test.ts` |
| X4 | fixed (FIXED_DEFECT_IDS) | `engine/attack/melee.ts ×2` | `engine/test/w13-y6-fight-defects.test.ts` |
| X5 | fixed (FIXED_DEFECT_IDS) | `engine/attack/save-data.ts ×2` | `engine/test/save-data-cover-x5.test.ts` |
| X6 | fixed (FIXED_DEFECT_IDS) | `engine/attack/melee.ts ×3` | `engine/test/w13-y6-fight-defects.test.ts` |
| X7 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts` | `engine/test/ranged-melta-log-x7.test.ts` |
| Y1-1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/scoring/turn-end.ts ×2` | `engine/test/scoring-reserves-y1-1-fixed.test.ts` |
| Y1-2 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts` | `engine/test/godot-defects.test.ts`; `engine/test/secondary-owner-filter-fixed.test.ts` (+1) |
| Y1-3 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts` | `engine/test/godot-defects.test.ts`; `engine/test/secondary-owner-filter-fixed.test.ts` |
| Y1-4 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts` | `engine/test/godot-defects.test.ts`; `engine/test/secondary-owner-filter-fixed.test.ts` |
| Y1-5 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts` | `engine/test/secondary-owner-filter-fixed.test.ts` |
| Y1-6 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts ×3` | `engine/test/secondary-bases-y1-6-7-8-fixed.test.ts` |
| Y1-7 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts ×2` | `engine/test/secondary-bases-y1-6-7-8-fixed.test.ts` |
| Y1-8 | fixed (FIXED_DEFECT_IDS) | `engine/missions/secondary/conditions.ts ×2` | `engine/test/secondary-bases-y1-6-7-8-fixed.test.ts` |
| Y2-1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/command/phase.ts ×2` | `engine/test/command-phase.test.ts` |
| Y2-2 | fixed (FIXED_DEFECT_IDS) | `engine/phases/command/battle-shock.ts` | `engine/test/command-phase.test.ts` |
| Y2-4 | fixed (FIXED_DEFECT_IDS) | `engine/phases/setup/redeployment.ts` | `engine/test/setup-available-actions.test.ts` |
| Y2-5 | fixed (FIXED_DEFECT_IDS) | `engine/phases/setup/formations.ts` | `engine/test/setup-available-actions.test.ts` |
| Y3-1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/geometry.ts ×4` | `engine/test/movement-defects-fixed.test.ts` |
| Y3-2 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/moves.ts` | `engine/test/movement-undo-rotation-y3-2.test.ts` |
| Y3-3 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/available.ts` | `engine/test/movement-defects-fixed.test.ts` |
| Y3-4 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/advance.ts`; `engine/phases/movement/available.ts`; `engine/phases/movement/index.ts` | `engine/test/movement-defects-fixed.test.ts` |
| Y3-5 | fixed (FIXED_DEFECT_IDS) | `board/interact.ts`; `engine/phases/movement/end.ts ×3`; `ui-kit/forms.ts ×2` | `engine/test/movement-defects-fixed.test.ts`; `engine/test/movement-rapid-ingress-backout.test.ts` (+2) |
| Y3-STAGE-ROT | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/geometry.ts`; `engine/phases/movement/moves.ts` | `board/test/rotate-move.test.ts`; `engine/test/movement-stage-rotation-y3.test.ts` |
| Y4-10 | fixed (FIXED_DEFECT_IDS) | `engine/missions/primary/burn.ts`; `engine/phases/shooting/actions-11e.ts ×2` | `engine/test/godot-defects-lint.test.ts`; `engine/test/godot-defects.test.ts` (+2) |
| Y4-12 | fixed (FIXED_DEFECT_IDS) | `engine/preview/shooting.ts ×2` | `engine/test/preview-shooting.test.ts` |
| Y4-13 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/phase.ts`; `engine/phases/shooting/queries.ts`; `whatif/w40k-scenario.ts ×2` | `engine/test/godot-defects.test.ts`; `engine/test/shooting-defects-wave1.test.ts` |
| Y4-15 | fixed (FIXED_DEFECT_IDS) | `board/flows.ts`; `engine/phases/shooting/interactive.ts`; `ui-kit/shooting.ts` | `engine/test/shooting-offer-name-y4-9-15.test.ts` |
| Y4-16 | fixed (FIXED_DEFECT_IDS) | `board/flows.ts`; `engine/phases/shooting/phase.ts`; `engine/phases/shooting/queries.ts` | `engine/test/shooting-staged-resolve-defect.test.ts` |
| Y4-17 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts`; `engine/phases/shooting/interactive.ts`; `engine/phases/shooting/phase.ts` | `engine/test/shooting-prime-target-atomic-y4-17.test.ts` |
| Y4-18 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts` | `engine/test/shooting-staged-resolve-defect.test.ts` |
| Y4-19 | fixed (FIXED_DEFECT_IDS) | `ai/context.ts`; `ai/eval/shooting.ts`; `engine/validate/shoot.ts` | `ai/test/shoot-bearer-reach-fixed-y4-19.test.ts`; `engine/test/shooting-bearer-reach-y4-19.test.ts` |
| Y4-2 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/interactive.ts ×2` | `engine/test/shooting-sequential-defects-y4-2-3.test.ts` |
| Y4-20 | fixed (FIXED_DEFECT_IDS) | `board/attack-dialog.ts`; `board/flows.ts`; `board/interact.ts` (+2) | `board/test/attack-dialog-extra-attacks-only.test.ts`; `board/test/grenade-targets-fixed.test.ts` (+3) |
| Y4-3 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/interactive.ts` | `engine/test/shooting-sequential-defects-y4-2-3.test.ts` |
| Y4-4 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/index.ts` | `engine/test/shooting-kill-scan-order-y4-4.test.ts` |
| Y4-5 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/phase.ts` | `engine/test/shooting-ai-saves-bodyguard-y4-5.test.ts` |
| Y4-6 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/firing-deck.ts ×2` | `engine/test/shooting-firing-deck.test.ts` |
| Y4-7 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/firing-deck.ts` | `engine/test/shooting-defects-wave2.test.ts` |
| Y4-9 | fixed (FIXED_DEFECT_IDS) | `engine/phases/shooting/queries.ts ×2` | `engine/test/shooting-offer-name-y4-9-15.test.ts` |
| Y5-2 | fixed (FIXED_DEFECT_IDS) | `engine/phases/charge/phase.ts` | `engine/test/charge-phase.test.ts` |
| Y5-5 | fixed (FIXED_DEFECT_IDS) | `engine/phases/charge/phase.ts ×2` | `engine/test/heroic-intervention-before-fight.test.ts` |
| RES-UNIT-CAP | fixed (FIXED_DEFECT_IDS) | `engine/phases/setup/deployment.ts`; `engine/phases/setup/formations.ts ×2`; `ai/plans/consume.ts`; `ai/plans/match.ts`; `ai/plans/validate.ts` | `engine/test/reserves-unit-cap.test.ts`; `ai/test/reserves-unit-cap.test.ts` |
| Y5-REDEPLOY-ZONE | fixed (FIXED_DEFECT_IDS) | `engine/phases/setup/redeployment.ts ×3` | `engine/test/redeploy-zone.test.ts`; `ui-kit/test/redeploy-placement.test.ts` |
| Y5-UI-1 | fixed (FIXED_DEFECT_IDS) | `ui-kit/unit-card.ts ×2` | `ui-kit/test/unit-card-effects.test.ts` |
| Y5-UI-V | fixed (FIXED_DEFECT_IDS) | `apps/game/src/core/applied-settings.ts`; `apps/game/src/ui/mount.ts ×2`; `board/interact.ts` (+1) | `ui-kit/test/game-bindings.test.ts`; `ui-kit/test/vp-timeline.test.ts` |
| Y6-10 | fixed (FIXED_DEFECT_IDS) | `engine/stratagems/core/charge-fight.ts ×3` | `engine/test/w13-y6-fight-defects.test.ts` |
| Y6-12 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/index.ts ×3` | `engine/test/fight-use-stratagem-context.test.ts` |
| Y6-13 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/validate.ts ×3` | `engine/test/w13-y6-fight-defects.test.ts` |
| Y6-16 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/helpers.ts ×2` | `engine/test/fight-dead-bodyguard-y6-16.test.ts` |
| Y6-17 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/kill.ts ×4` | `engine/test/fight-deadly-demise-log-y6-17.test.ts` |
| Y6-18 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/validate.ts ×2` | `ai/test/counter-offensive-attached.test.ts`; `engine/test/fight-select-during-co-y6-18.test.ts` |
| Y6-19 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/flow.ts ×2` | `engine/test/fight-consolidate-mover-y6-19.test.ts` |
| Y6-20 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/flow.ts ×4` | `engine/test/fight-consolidate-scan-y6-20.test.ts` |
| Y6-5 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/actions.ts ×2` | `engine/test/w13-y6-fight-defects.test.ts` |
| Y6-6 | fixed (FIXED_DEFECT_IDS) | `ai/driver/gates.ts`; `ai/driver/loop.ts ×3`; `engine/phases/fight/index.ts ×2` (+1) | `engine/test/w13-y6-fight-defects.test.ts` |
| Y6-7 | fixed (FIXED_DEFECT_IDS) | `ai/driver/gates.ts`; `board/flows.ts`; `engine/phases/fight/flow.ts ×2` (+2) | `ai/test/forced-fight-gate-y6-7.test.ts`; `board/test/fight-forced-dialog-y6-7.test.ts` (+3) |
| Y6-8 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/flow.ts ×2` | `engine/test/custodes-until-attacked-fixed.test.ts` |
| Y6-9 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/flow.ts ×2`; `engine/phases/fight/validate.ts ×3` | `engine/test/w13-y6-fight-defects.test.ts` |
| Z1-BG1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/setup/deployment.ts`; `engine/phases/setup/formations.ts ×2` | `engine/test/ork-bodyguard-z1-bg1.test.ts`; `engine/test/ork-row-bodyguard.test.ts` |
| Z1-D3 | fixed (FIXED_DEFECT_IDS) | `engine/codex/orks/detachments.ts ×2` | `engine/test/godot-defect-z1-d3.test.ts` |
| Z1-E1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/orks/enhancements.ts ×3` | `engine/test/ork-enhancements-11e.test.ts` |
| Z1-GEL-1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/fight/combat-log.ts`; `engine/phases/fight/flow.ts ×2`; `engine/phases/fight/staged.ts` | `engine/test/godot-defect-z1-gel-1.test.ts` |
| Z1-KR1 | fixed (FIXED_DEFECT_IDS) | `board/attack-dialog.ts` | `board/test/attack-dialog-extra-attacks-only.test.ts`; `engine/test/fight-extra-attacks-only.test.ts` |
| Z1-M1 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/end.ts ×2` | `engine/test/movement-end-sync-flag-z1m1.test.ts` |
| Z1-P1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/orks/phases/shooting.ts ×3` | `engine/test/ork-phase-code.test.ts` |
| Z3-1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/custodes/index.ts ×2` | `engine/test/custodes-ledger-in-result.test.ts` |
| Z3-2 | fixed (FIXED_DEFECT_IDS) | `engine/attack/env.ts`; `engine/attack/faction.ts ×2`; `engine/attack/ranged.ts` (+1) | `engine/test/custodes-ledger-in-result.test.ts` |
| Z3-4 | fixed (FIXED_DEFECT_IDS) | `engine/codex/custodes/abilities.ts`; `engine/engine/windows/phase-end.ts` | `net/test/room-cus11e-phase-windows-z3-4.test.ts` |
| Z3-5 | fixed (FIXED_DEFECT_IDS) | `board/infiltrator-line.ts ×3` | `board/test/infiltrator-line.test.ts` |
| Z3-6 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/reserves.ts ×2` | `engine/test/movement-reinforcement-coherency.test.ts` |
| Z3-7 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/index.ts` | `engine/test/movement-rapid-ingress-load.test.ts` |
| Z3-8 | fixed (FIXED_DEFECT_IDS) | `engine/phases/movement/reserves.ts` | `engine/test/movement-reinforcement-offboard.test.ts` |
| Z4-1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/custodes/stratagems/shooting.ts ×3`; `engine/phases/shooting/phase.ts` | `engine/test/custodes-prime-target-spend-fixed.test.ts` |
| Z4-2 | fixed (FIXED_DEFECT_IDS) | `engine/codex/custodes/stratagems/phases/command.ts ×2` | `engine/test/custodes-unleash-split-in-result.test.ts` |
| Z4-5 | fixed (FIXED_DEFECT_IDS) | `board/engagement.ts ×3` | `ai/test/rapid-ingress-no-stall.test.ts`; `board/test/engagement.test.ts` |
| Z4-6 | fixed (FIXED_DEFECT_IDS) | `board/toggles.ts ×2` | `board/test/toggles.test.ts` |
| Z4-7 | fixed (FIXED_DEFECT_IDS) | `board/toggles.ts ×3` | `board/test/toggles.test.ts` |
| Z5-A1 | fixed (FIXED_DEFECT_IDS) | `engine/codex/space_marines/abilities-a-cards.ts ×2`; `engine/codex/space_marines/codex-b-action.ts`; `engine/damage/mortal-wounds.ts` | `engine/test/w13-z5-defects.test.ts` |
| Z5-A2 | fixed (FIXED_DEFECT_IDS) | `engine/codex/space_marines/abilities-a-core.ts ×2`; `engine/codex/space_marines/abilities-b-core.ts`; `engine/codex/space_wolves/abilities-core.ts` | `engine/test/w13-z5-defects.test.ts` |
| Z5-B2 | fixed (FIXED_DEFECT_IDS) | `engine/codex/orks/phases/shooting.ts`; `engine/phases/shooting/phase.ts ×2` | `engine/test/w13-z5-defects.test.ts` |
| Z5-C1 | fixed (FIXED_DEFECT_IDS) | `engine/attack/ranged.ts`; `engine/attack/spend-queue.ts`; `engine/codex/custodes/stratagems/shooting.ts ×2` (+2) | `engine/test/custodes-prime-target-spend-fixed.test.ts`; `engine/test/sm11e-abilities-c.test.ts` (+1) |
| Z5-C2 | fixed (FIXED_DEFECT_IDS) | `engine/codex/space_marines/abilities-c.ts ×2` | `engine/test/w13-z5-defects.test.ts` |

#### IMMOBILE-MOVE — a unit with Move "-" advances and declares charges
- **Rule**: 02.02 Profiles, Move: "If a model has an M characteristic of '-', it can be set up on the battlefield but otherwise cannot be moved." (The same text gives OC '-' "unable to control objectives at all"; those datasheets have OC 0 already. 20.01 keeps FORTIFICATIONS out of strategic reserves, refused already. A Drop Pod arriving from reserves is a set-up.)
- **Found**: a Hammerfall Bunker declaring a charge in the charge lessons. In a game "-" is Move 0.
- **Datasheets with Move 0**: Aegis Defence Line, Drop Pod, Hammerfall Bunker, Feculent Gnarlmaw, Skull Altar, Noctilith Crown, Miasmic Malignifier, Convergence of Dominion, Big'ed Bossbunka, Sporocyst. Drop Pod, Bunker and Bossbunka are in the armies the web game plays. The Tidewalls are FORTIFICATIONS with Move 4 and move as before.
- **Godot**: offers Advance (D6"), a charge (2D6"), pile-in and consolidation (3"). Unchanged.
- **Fix (web)**: `engine/src/rules/immobile.ts cannotBeMoved`, behind `!godotDefect(ctx,'IMMOBILE-MOVE')`: the movement types (normal, advance, fall back, charge, surge, pile in, consolidation), `canUnitCharge` / `eligibleToCharge`, Heroic Intervention, consolidation and overrun pile-in, reactive moves, Scout moves (also with Scouts on board). Only Remain Stationary is offered. `new-ai/src/facts` reads its Move as 0 and no longer counts it as a charge threat. Test `engine/test/immobile-units.test.ts`. In FIXED_DEFECT_IDS.
- **Not changed**: the declaration is not offered at all, though 11.02 lists no such bar; its charge move could never be made.

#### SNAP-CRIT — snap-shooting hits count as critical hits
- **Rule**: 15.09 Snap Shooting: "Each attack only hits on an unmodified hit roll of 6 (irrespective of the attacking weapon's BS characteristic or any modifiers). Those hits are not critical hits." 10.07 (indirect shooting) has no such sentence.
- **Found**: review of the new AI's Fire Overwatch moves (2027-01-01).
- **Godot**: clamps the critical hit threshold to 6+, so every Overwatch hit is critical: [LETHAL HITS] auto-wounds and [SUSTAINED HITS] adds hits on all of them. Unchanged.
- **Fix (web)**: `engine/src/attack/ranged.ts`, behind `!godotDefect(ctx,'SNAP-CRIT')`: an attack of a snap shot is never a critical hit (Dakkastorm does not make one either). This includes hits on a lower number a rule allows (Sentinel Protocols). The roll is still a hit. `new-ai/src/facts/attack.ts damageOf` with `sixes` counts no critical hits. Test `engine/test/snap-no-crit.test.ts`. In FIXED_DEFECT_IDS.
