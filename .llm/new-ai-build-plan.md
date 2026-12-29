# New AI build plan (steps 1 and 2 of `new-ai-design.md`)

**Status:** building. Web game only. No learning in this step.

## Parts

All in a new package, `web/packages/new-ai` (`@w40k/new-ai`). It imports nothing from the current AI.

| Part | File | Job |
|---|---|---|
| Position | `src/position.ts` | What one seat may know: a copy of the game with hidden information removed |
| Shared calculator | `src/facts/` | Range, line of sight, expected damage, kill chance, threat |
| Placement tool | `src/placement/` | Unit + move limits + goals → best few legal layouts |
| Experts | `src/experts/` | One each for deployment, movement, shooting, charge, fight and command. Position in, N legal options out |
| Judge | `src/judge/` | Position in, chance of winning out. A simple hand-written one for now |
| Brain | `src/brain.ts` | Finds the decision this seat owes, asks its expert, asks the judge, commits **one** step |
| Seat | `web/apps/game` | Runs the brain in a worker, as a player of the real game room |

## How they connect

```
room / headless game → position (redacted) → expert → options → imagine each → judge → one action → room
```

- `createBrain({ experts, placement, judge })` takes every part as an argument, so each can be swapped alone.
- Experts never import each other (checked by a test).
- The engine sees the new AI as a **human** player: every choice is a normal action that the rules check.

## Proof

| Claim | Check |
|---|---|
| Complete games | Full games: 3 boards × both armies in both seats, several seeds, each to the end of round 5 |
| Legal games | A separate referee in the tests, written from the published rules, re-checks every move, shot, charge, fight and reserve arrival |
| No hidden information | Changing hidden cards, dice and secret choices must not change the AI's action |
| Parts swap | A game with each part replaced |
| Works for a player | Browser run of the real web game, with screenshots |
| Nothing else broke | Web tests, typecheck, lint, build |

## Decisions to review

| # | Decision | Why |
|---|---|---|
| D1 | New-AI seats count as human to the engine | Otherwise the engine makes some choices itself, using current-AI logic |
| D2 | The current AI stays the default opponent; the new one is a menu choice | Design A7 |
| D3 | Boards left as they are | You asked. See `new-ai-boards-check.md`: the centre objectives differ from the official layouts |
