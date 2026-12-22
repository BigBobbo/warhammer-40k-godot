// Checklist 3.2 coverage: every engine -> codex call site whose Godot
// implementation is in scripts/codex/orks/*.gd (OrkEnhancements11e,
// OrkArmyRules11e, OrkAbilities11e, OrkDetachments11e) has that
// implementation registered (src/codex/hook-sites.generated.ts impls vs
// registerCodexModules sources), and in Godot's per-hook order.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_SPECS, registerCodexModules } from '../src/codex/index.ts';
import type { HookName } from '../src/codex/index.ts';

const script = (impl: string): string => impl.split(':')[0].split('/').pop()!.replace(/\.gd$/, '');

test('every scripts/codex/orks hook implementation is registered', () => {
  const codex = registerCodexModules();
  const missing: string[] = [];
  for (const name of Object.keys(HOOK_SPECS) as HookName[]) {
    const orks = (HOOK_SPECS[name].impls as readonly string[]).filter((i) => i.startsWith('scripts/codex/orks/'));
    const sources = codex.sources(name).map((s) => s.split('.')[0]);
    for (const impl of orks) if (!sources.includes(script(impl))) missing.push(`${name} <- ${impl}`);
  }
  assert.deepEqual(missing, []);
});

test('registered implementations follow Godot call order per hook', () => {
  const codex = registerCodexModules();
  const wrong: string[] = [];
  for (const name of Object.keys(HOOK_SPECS) as HookName[]) {
    const order = (HOOK_SPECS[name].impls as readonly string[]).map(script);
    const idx = codex.sources(name).map((s) => order.indexOf(s.split('.')[0]));
    for (let i = 1; i < idx.length; i++) if (idx[i] >= 0 && idx[i - 1] > idx[i]) wrong.push(`${name}: ${codex.sources(name).join(', ')}`);
  }
  assert.deepEqual(wrong, []);
});
