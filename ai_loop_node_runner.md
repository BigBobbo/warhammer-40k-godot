# RUNNER: Node (Phase 7) — read this first, it overrides the launch / log steps below

This loop now plays its AI-vs-AI matches on the **Node benchmark runner** (the web engine
`web/packages/engine` + the TS AI port `web/packages/ai`), not by booting Godot. Godot is frozen
(migration Phase 4); AI changes are made in the TS port. Wherever the instructions below say to
launch `godot ... --test-mode --ai-vs-ai`, watch a `debug_*.log` grow, grep it, or kill godot
processes, do this instead:

## Play one match (seconds, not minutes)

```bash
node tools/ai_lab/loop_match.ts --bench-fixture=<fixture> --bench-seed=<N> --log=/tmp/ai_match_<N>.log
```

- `<fixture>`: a save in `40k/tests/saves/` (e.g. `mirror_custodes_2000_postdeploy`,
  `asym_2000_postdeploy`), or `bundle:<file>` for a recorded Godot 11e kick-off in
  `web/packages/engine/test/fixtures/replay/` (e.g.
  `bundle:cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz`, Custodes P1 vs Orks P2, 11e missions).
  Legacy save fixtures score no primary VP on Node yet (Godot's 10e `hold_objectives` is not
  ported): use `bundle:` starts when VP matter.
- Add `--bench-rules-profile=fixed` to play what a NEW game in the app plays (every fix in
  `FIXED_DEFECT_IDS`). Without it the runner is Godot-faithful and AI fixes behind the defect switch
  do nothing. `fixed,-<ID>` leaves one fix out (A/B on the same seed).
- Search and Destroy starts: `bundle:cf_g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz` (Orks P1
  vs Custodes P2), or `asym_2000_predeploy` with `--bench-11e --bench-dispositions=take_and_hold,purge_the_foe
  --bench-layout=take_and_hold_vs_purge_the_foe_2` (Custodes P1 vs Orks P2, the AI deploys).
- In a git worktree check that `web/node_modules/@w40k/*` resolves into THIS tree: a symlinked
  `web/node_modules` makes every match run the other checkout's code.
- Same seed = the same game, every time (dice, decks and AI noise are seeded): a stall reproduces
  from its seed; a fix is checked by replaying the same seed.
- Output: the last stdout line is the structured result, already in the status-file format:
  `GAME: winner=<P1|P2|DRAW> p1_vp=<n> p2_vp=<n> kills=<n> p1_secondaries=<n> p2_secondaries=<n>`
  (computed from the final state: kills = units with no model alive). Copy it into
  `ai_loop_status.txt` as-is. Status `stalled` / `error` / `timeout` (exit code 2 / 3) = the game
  did not complete: report `STALL:` with the `note`.
- The engine + AIPlayer debug log (every `AIPlayer:` / `AIDecisionMaker:` thinking line, phase
  prints, dice) is in the `--log` file; the result JSON and the game record (every decision with its
  candidates and scores) are under the AI-lab user-data dir, paths printed as `[loop_match] result`
  / `[loop_match] record`.

## Where the code is

| Godot (frozen) | Node (change this) |
|---|---|
| `40k/autoloads/AIPlayer.gd` | `web/packages/ai/src/driver/` (loop, reactive handlers, gates) |
| `40k/scripts/AIDecisionMaker.gd` | `web/packages/ai/src/` (`decide.ts`, `phases/*`, `eval/*`, `reactive/*`) |
| `40k/phases/*.gd` | `web/packages/engine/src/phases/*` |

After a change: `cd web && npx tsc -b && npm test -w packages/ai` (the AI's Godot-parity suites
must stay green; a deliberate behaviour change updates the goldens it moves, with a reason), then
replay the same seed with `loop_match.ts`.

Several seeds or a paired A/B: `AI_LAB_RUNNER=node python3 tools/ai_lab/run_lanes.py ...` /
`run_paired.py` (see `tools/ai_lab/README.md`).

---
