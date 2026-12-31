# Turn planner prototype: code, results and audit notes (December 2026)

A prototype that replaces how the web AI decides: it invents whole turns, tries each in the simulator, and plays the best one. **Research only.** Nothing here is wired into the game, and no game code was changed. The decision to build it into the web game is still open.

## Results

Gain is VP over the current AI's own play, ± one standard error. Budget is processor time per turn; 40 core-seconds is about 10 s on four cores. Pass marks were written before each contest (`head/PREREG.md`).

| Test | Budget | Gain | Games won | Data, analysis (in `head/`) |
|---|---|---|---|---|
| Headroom: best of 18 plans, per turn | n/a | +5.9 ± 1.5 | | `h?.jsonl`, `python3 ana.py 'h?.jsonl'` |
| 1. Five planners, per turn, two test lists | 40 | +2.2 to +3.1, none separable | | `c?.jsonl`, `cana.py 'c?.jsonl'` |
| 2. Four times the thinking, per turn | 160 | +2.9 ± 0.9 more than contest 1 | | `b?.jsonl`, `cana.py 'b?.jsonl'` |
| 3. Other armies, per turn | 40 | +1.6 ± 0.7 | | `a?.jsonl`, `cana.py 'a?.jsonl'` |
| 4. Full games, two test lists (24) | 40 | **+15.1 ± 3.2** | 50% to 62% | `g40_?.jsonl`, `gana.py` |
| 4. Same games, longer thinking | 160 | **+17.2 ± 2.5** | 50% to 75% | `g160_?.jsonl`, `gana.py` |
| 5. Full games, other armies (32) | 40 | **+9.0 ± 2.0** | 51% to 62% | `galt_?.jsonl`, `galt.py` |
| 6. Opponent also plans (48) | 40 | **+13.7 ± 3.5** | 28% to 46% | `gpp_?.jsonl`, `gpp.py` |

Simulator speed in desktop Chromium matched Node, with identical results: about 0.9 s a full game on one worker, 2.4 games/s on four. With the main thread throttled 4x and 6x to imitate a phone, a game took 4.0 s and 6.2 s. These are single runs of `web1/run.ts`; no output file was kept.

## What this does not show

- That it beats people. Every opponent is the current AI, a reweighted version of it, or this planner built on it.
- That more thinking helps over a full game: 160 against 40 was +2.1 ± 4.4.
- Fresh starts for contest 4: it reuses the 16 set-ups on which `rand_short` was picked from the five planners.
- Where the extra VP comes from. The game files hold no primary/secondary/kills split.
- Real phone speed.

## Known faults

- The planner overrates its plans: on other armies it expected about +18 VP a game and got +9. `scorer.json` was fitted on one pair of lists.
- Battle-shock rolls use a generator saved in the state, so they repeat across simulations. Not fixed.
- `head/patch.mjs` adds a target point to the AI's move override in memory only.
- `contest.ts` ties start position, seat and round together; `contest3.ts` fixes that. Kept as run.
- Contest 6's last 12 games were rerun after a time limit stopped the job. No scores had been read.
- **Bug in the game engine:** `moveAttachedCharacters` (`web/packages/engine/src/phases/movement/moves.ts:845`) moves attached characters without a legality check. They can end in engagement range or off the board. Not fixed.

## Folders

| Folder | Contents |
|---|---|
| `head/` | The planner (`choose` in `contest3.ts`, `game4.ts`, `game5.ts`), contests, start positions (`root_*.bin`), data |
| `probe/` | Earlier tests: lookahead (`probe2.ts`), reward signals (`value.ts`, `fit.py`), transport loading (`forms.ts`), and the two test armies |
| `audit/` | Audit of the planner contests: [`REPORT.md`](audit/REPORT.md), scripts, data |
| `critic/` | Check of the first lookahead gain: [`REPORT.md`](critic/REPORT.md), scripts, data |
| `redteam/` | Case against a rewrite: [`REPORT.md`](redteam/REPORT.md), scripts |
| `web1/` | Browser speed test |

The reports were written at different times. Where they disagree with the table above, the table is later.

## Running it

From this folder, after `npm ci` in `web/`:

```bash
ln -sfn ../../../web/node_modules node_modules
```

```bash
cd head && node --import ./patch.mjs game4.ts --budget 40 --m 12 --arms rand_short --pos 0 --out smoke.jsonl
```

Use a new `--out` name: scripts append, so reusing a name mixes runs. `run*.sh` holds the exact commands for each contest. The scripts were changed after the runs only to replace absolute paths. For `web1/`, copy `web/packages/engine/src/data/generated/*.json` to `web1/src/public/d/` and `web/packages/ai/src/data/generated/ai-data.json` to `web1/src/public/`, then run `node prep.ts` and `node run.ts`.
