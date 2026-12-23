// The K card's breakdown text (src/ai-breakdown.ts) against Godot's own AISuggestionBreakdownPanel.build_breakdown on
// the same crafted cases (test/fixtures/breakdown-cases.json -> test/fixtures/godot-breakdown-goldens.json, exported by
// 40k/tools/parity/export_breakdown_goldens.gd): equal-score ties in sort_custom's own order (godotSortCustom), ledger vs
// factor records, the runner-up "Why not", flags, details and sub-breakdowns, rule-based / window-rule records,
// several records, the UNIT-ORDER note, notes closed, developer details, full text, empty / record-less decisions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBreakdown } from '../src/ai-breakdown.ts';
import type { Dict } from '../src/flows.ts';

const CASES = JSON.parse(readFileSync(new URL('./fixtures/breakdown-cases.json', import.meta.url), 'utf8')).cases as Dict[];
const GOLD = JSON.parse(readFileSync(new URL('./fixtures/godot-breakdown-goldens.json', import.meta.url), 'utf8')) as Dict;

test('the golden covers every case', () => {
  assert.equal(GOLD.format, 'w40k-breakdown-goldens');
  assert.deepEqual(GOLD.cases.map((c: Dict) => c.name), CASES.map((c) => c.name));
});

for (const c of CASES) {
  test(`build_breakdown ${c.name}: text, counts and subtitle equal Godot's`, () => {
    const g = (GOLD.cases as Dict[]).find((x) => x.name === c.name)!;
    const b = buildBreakdown(c.decision, c.meta, new Set(c.expanded as string[]), c.everything === true);
    assert.equal(b.text, g.text);
    assert.equal(b.records, g.records);
    assert.equal(b.candidates, g.candidates);
    assert.equal(b.subtitle, g.subtitle);
  });
}
