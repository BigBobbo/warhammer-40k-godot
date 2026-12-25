// The AI-vs-AI refusal sweep as a regression net (AI2; scripts/ai-sweep-core.ts): orks-vs-custodes, fixed profile,
// seeds 1-10, both seat orders. Every game must reach game end (0 stalls), and no kind of engine refusal of an AI
// action, or of accepted-but-unlisted AI decision (off-list), may rise above the ceilings in
// fixtures/ai-sweep-ceilings.json. A kind that drops is good news: lower its ceiling with
//   node scripts/ai-refusal-sweep.ts --profile fixed [--swap] --seeds 1-10 --ceilings-out test/fixtures/ai-sweep-ceilings.json
// The full 50-seed table is .llm/ai-refusal-sweep.md. The goal is fixed-profile refusals -> 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countKinds, runAiSweep } from '../scripts/ai-sweep-core.ts';

type Ceil = { seeds: string; stalls: number; refused: Record<string, number>; offList: Record<string, number> };
const CEIL = JSON.parse(readFileSync(new URL('fixtures/ai-sweep-ceilings.json', import.meta.url), 'utf8')) as Record<string, Ceil>;

function over(got: Record<string, number>, ceil: Record<string, number>): string[] {
  return Object.entries(got).filter(([k, n]) => n > (ceil[k] ?? 0)).map(([k, n]) => `${n} > ${ceil[k] ?? 0}: ${k}`);
}

for (const swap of [false, true]) {
  const key = `fixed${swap ? '-swap' : ''}`;
  test(`AI-vs-AI sweep, ${key}, seeds 1-10: 0 stalls, no refusal / off-list kind above its ceiling`, async () => {
    const ceil = CEIL[key];
    assert.ok(ceil !== undefined, `no ceilings for ${key}`);
    assert.equal(ceil.seeds, '1-10');
    const res = await runAiSweep({ root: 'orks-vs-custodes', seeds: Array.from({ length: 10 }, (_, i) => i + 1), profile: 'fixed', swap });
    const stalls = res.games.filter((g) => g.stop !== 'game_end');
    assert.deepEqual(stalls, [], 'every game reaches game end');
    assert.deepEqual(over(countKinds(res.refusals), ceil.refused), [], 'refusal kinds above their ceiling');
    assert.deepEqual(over(countKinds(res.offList), ceil.offList), [], 'off-list kinds above their ceiling');
  });
}
