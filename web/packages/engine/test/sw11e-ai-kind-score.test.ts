// Every registered Space Wolves codex stratagem row (SWCodex11e: Godot's own rows,
// from the SW stratagem goldens) has its AI kind and AI score — what
// AIDecisionMaker asks every codex row for (SWCodex11e.ai_kind / ai_score ->
// the group's AI_KIND table / ai_score). The kind tables equal Godot's AI_KIND
// constants, re-read from SWCodexCombat / SWCodexMovement / SWCodexCommand.gd;
// the scores themselves are pinned against Godot per state in
// sw11e-stratagem-goldens.test.ts. The AI package reaches them through
// @w40k/engine/codex SW_DISPATCHER.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SW_DISPATCHER } from '../src/codex/index.ts';
import { SW_GROUPS } from '../src/codex/space_wolves/codex.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

const GD = ['SWCodexCombat', 'SWCodexMovement', 'SWCodexCommand'] as const;

/** csv_id -> kind, from a group script's `const CSV_X := "…"` and `const AI_KIND: Dictionary = { CSV_X: "kind", … }`. */
function godotAiKind(script: string): Map<string, string> {
  const src = readFileSync(new URL(`scripts/codex/space_wolves/${script}.gd`, REPO_40K), 'utf8');
  const csv = new Map([...src.matchAll(/^const (CSV_[A-Z_0-9]+)\s*:?=\s*"([^"]+)"/gm)].map((m) => [m[1], m[2]]));
  const block = /const AI_KIND: Dictionary = \{([\s\S]*?)\n\}/.exec(src);
  assert.ok(block, `${script}: AI_KIND`);
  const out = new Map<string, string>();
  for (const m of block[1].matchAll(/(CSV_[A-Z_0-9]+)\s*:\s*"([^"]+)"/g)) out.set(csv.get(m[1])!, m[2]);
  return out;
}

test("every registered SW codex stratagem row has Godot's ai_kind and an ai_score (SWCodex11e.ai_kind / ai_score)", () => {
  const strats = (readFixture(new URL('./fixtures/godot-sw-stratagem-goldens.json.gz', import.meta.url)) as Obj).strats as Obj[];
  assert.deepEqual(strats.map((s) => String(s.csv_id)).sort(), SW_DISPATCHER.allRegisteredIds().sort(), "Godot's rows are the registered ones");
  assert.equal(strats.length, 12);
  const kinds = new Map<string, string>();
  GD.forEach((script, i) => {
    const gk = godotAiKind(script);
    assert.deepEqual(Object.entries(SW_GROUPS[i].aiKind ?? {}).sort(), [...gk].sort(), `${script}.AI_KIND`);
    for (const [k, v] of gk) kinds.set(k, v);
  });
  for (const s of strats) {
    const csv = String(s.csv_id);
    assert.ok(SW_DISPATCHER.handles(s), `${csv}: an SW row`);
    const g = SW_DISPATCHER.groupFor(s);
    assert.ok(g !== null && typeof g.aiScore === 'function', `${csv}: its group has ai_score`);
    assert.ok(SW_DISPATCHER.isImplemented(s), `${csv}: implemented (ai_score is 0 otherwise)`);
    assert.equal(SW_DISPATCHER.aiKind(s), kinds.get(csv) ?? 'utility', `${csv}: ai_kind`);
  }
});
