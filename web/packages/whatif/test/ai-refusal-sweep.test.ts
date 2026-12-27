// The AI-vs-AI refusal sweep as a regression net (AI2; scripts/ai-sweep-core.ts): every root / seat order with an entry in
// fixtures/ai-sweep-ceilings.json (orks-vs-custodes: keys `fixed` / `fixed-swap`; another root: `<root>/fixed[-swap]`),
// fixed profile, seeds 1-10. Every game must reach game end (0 stalls), and no kind of engine refusal of an AI action,
// or of accepted-but-unlisted AI decision (off-list), may rise above its ceiling. A kind that drops is good news:
// lower its ceiling with
//   node scripts/ai-refusal-sweep.ts [--root <root>] --profile fixed [--swap] --seeds 1-10 --ceilings-out test/fixtures/ai-sweep-ceilings.json
// The full 50-seed table is .llm/ai-refusal-sweep.md. The goal is fixed-profile refusals -> 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countKinds, runAiSweep } from '../scripts/ai-sweep-core.ts';

type Ceil = { root: string; seeds: string; stalls: number; refused: Record<string, number>; offList: Record<string, number> };
const CEIL = JSON.parse(readFileSync(new URL('fixtures/ai-sweep-ceilings.json', import.meta.url), 'utf8')) as Record<string, Ceil>;

function over(got: Record<string, number>, ceil: Record<string, number>): string[] {
  return Object.entries(got).filter(([k, n]) => n > (ceil[k] ?? 0)).map(([k, n]) => `${n} > ${ceil[k] ?? 0}: ${k}`);
}

for (const [key, ceil] of Object.entries(CEIL)) {
  const swap = key.endsWith('-swap');
  test(`AI-vs-AI sweep, ${ceil.root} ${key}, seeds 1-10: 0 stalls, no refusal / off-list kind above its ceiling`, async () => {
    assert.equal(ceil.seeds, '1-10');
    assert.match(key, /^(?:[a-z-]+\/)?fixed(?:-swap)?$/);
    const res = await runAiSweep({ root: ceil.root, seeds: Array.from({ length: 10 }, (_, i) => i + 1), profile: 'fixed', swap });
    const stalls = res.games.filter((g) => g.stop !== 'game_end');
    assert.deepEqual(stalls, [], 'every game reaches game end');
    assert.deepEqual(over(countKinds(res.refusals), ceil.refused), [], 'refusal kinds above their ceiling');
    assert.deepEqual(over(countKinds(res.offList), ceil.offList), [], 'off-list kinds above their ceiling');
  });
}
for (const k of ['fixed', 'fixed-swap']) test(`ceilings: the orks-vs-custodes ${k} entry is kept`, () => assert.equal(CEIL[k]?.root, 'orks-vs-custodes'));
