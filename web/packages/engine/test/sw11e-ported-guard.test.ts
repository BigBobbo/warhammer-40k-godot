// Y5b x Z5 unported-offer guard: every SW stratagem group declares `ported`, and
// it covers every row Godot implements (so no SW window can open without the
// offer Godot builds, and none raises UnportedRuleError either).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { swCodexCombat } from '../src/codex/space_wolves/codex-combat.ts';
import { swCodexMovement } from '../src/codex/space_wolves/codex-movement.ts';
import { swCodexCommand } from '../src/codex/space_wolves/codex-command.ts';

for (const g of [swCodexCombat, swCodexMovement, swCodexCommand]) {
  test(`${g.name} declares every Godot-implemented row as ported`, () => {
    assert.ok(g.ported !== undefined, 'ported declared');
    const implemented = Object.entries(g.implemented).filter(([, v]) => v).map(([k]) => k).sort();
    assert.deepEqual([...g.ported!].sort(), implemented);
    assert.ok(implemented.length > 0);
  });
}
