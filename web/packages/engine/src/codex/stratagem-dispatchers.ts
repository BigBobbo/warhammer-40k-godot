// The four codex stratagem dispatchers, in StratagemManager's order
// (_mark_custom_implemented_stratagems: Orks, Custodes, Space Wolves, Space
// Marines). Orks, Custodes and Space Marines carry their real group tables (transcribed
// from the group scripts; SM: space_marines/codex.ts SM_DISPATCHER); Space
// Wolves (checklist 3.7) is registry-only until its port: one pseudo-group holding Godot's dumped
// registry (stratagems-core.json `codex_registries`, src/data), so handles /
// is_registered / is_implemented already answer as Godot does.

import type { CodexRegistry, CoreStratagemData } from '../data/stratagems/loader.ts';
import { CodexDispatcher } from './dispatcher.ts';
import type { CodexStratagemGroup } from './dispatcher.ts';
import { GROUPS as CUSTODES_GROUPS } from './custodes/stratagem-groups.ts';
import { GROUPS as ORK_GROUPS } from './orks/stratagem-groups.ts';
import { SM_DISPATCHER } from './space_marines/codex.ts';

/** OrkCodex11e.gd. */
export const ORK_DISPATCHER = new CodexDispatcher({
  key: 'ork',
  label: 'Ork codex',
  script: 'OrkCodex11e',
  marker: 'custom:ork11e',
  groups: ORK_GROUPS,
  item: '3.2 Ork stratagems',
});

/** CustodesCodex11e.gd. */
export const CUSTODES_DISPATCHER = new CodexDispatcher({
  key: 'custodes',
  label: 'Adeptus Custodes codex',
  script: 'CustodesCodex11e',
  marker: 'custom:custodes11e',
  groups: CUSTODES_GROUPS,
  item: '3.3 Custodes stratagems',
});

/** A dispatcher holding only Godot's dumped registry (one pseudo-group). */
export function registryDispatcher(key: string, label: string, script: string, registry: CodexRegistry, item: string): CodexDispatcher {
  const group: CodexStratagemGroup = { name: `${script} (registry only)`, ids: Object.keys(registry.ids), implemented: { ...registry.ids } };
  return new CodexDispatcher({ key, label, script, marker: registry.marker, groups: [group], item });
}

/**
 * Every codex dispatcher in StratagemManager's order. Without the core data
 * only Orks and Custodes are known (the Space Wolves registry comes from the dump;
 * Space Marines follows it, in Godot's order).
 */
export function codexDispatchers(core?: Pick<CoreStratagemData, 'codex_registries'>): CodexDispatcher[] {
  const out = [ORK_DISPATCHER, CUSTODES_DISPATCHER];
  if (core !== undefined) {
    out.push(registryDispatcher('space_wolves', 'Space Wolves codex', 'SWCodex11e', core.codex_registries.space_wolves, '3.5 Space Wolves stratagems'));
    out.push(SM_DISPATCHER);
  }
  return out;
}
