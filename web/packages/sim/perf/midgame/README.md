# Mid-game exactness gate: "600/600"

`session-default-horizon.json` is a what-if session saved by `scripts/e2e-midgame.ts --n 200
--workers 4` in Chromium on tree 9.4 (claude/w40k-sim; its outcomes are identical to cp13 and cp14).
- Start: the g20 Orks vs Custodes recording at R2 · P1 · Movement.
- Options: Let the AI play, End movement now, Push Stormboyz 4".
- 200 play-outs per option at the default horizon (end of R2), seed 4020.
- The session holds the options, the seeds and the browser's 600 results.

The gate: replay the same 600 play-outs in Node on your tree and compare them with the browser's. Run
from `web/packages/whatif`:

    node scripts/midgame-node.ts --session ../sim/perf/midgame/session-default-horizon.json --workers 4

It must print `node vs browser play-outs: 600 identical, 0 differ`. A play-out matches when its seed,
stop, round, phase, VP, actions and winner are all equal. It takes about 2 min at W=4.

If a change is meant to alter the games, write a new baseline from the browser on the base tree:
run `node scripts/e2e-midgame.ts --n 200 --workers 4`, which writes
`web/test-results/whatif/whatif-midgame-session.json`, then pass that file to `--session` on your tree.
