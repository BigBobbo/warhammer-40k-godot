// secondaryInteractionChoices / humanPrompts: a when-drawn card is answered only in the drawer's Command phase
// (Godot: CommandController's dialogs; RESOLVE_* is a CommandPhase action). A Beacon left pending at END_COMMAND
// (CommandPhase._auto_resolve_pending_interaction has no Beacon branch) must not be offered in a later phase.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { humanPrompts, secondaryInteractionChoices } from '../src/seat/index.ts';
import { readBundle } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [key: string]: any };

test('a pending Beacon is offered to its drawer in their Command phase only (not in Movement, not in the opponent\'s Command phase)', () => {
  const source = fromBundle(readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'), 'cf_g01');
  const base = cloneValue(source.initialState) as Dict;
  const ctx = engineContextFor({ ...source, initialState: base } as unknown as ReplaySource);
  const ps = ((base.secondary_missions ??= {}).player_state ??= {});
  const p1 = (ps['1'] ??= {});
  p1.initialized = true;
  p1.active = [{ id: 'beacon', name: 'Beacon', pending_interaction: true, interaction_type: 'drawer_selects_unit', interaction_details: {}, mission_data: {} }];
  // deployed P1 units (the eligible Beacon units: alive and on the battlefield)
  for (const u of Object.values(base.units as Dict)) if (Number(u.owner) === 1) u.status = 2;
  const at = (phase: number, active: number): State => ({ ...base, meta: { ...base.meta, phase, active_player: active } }) as State;
  const cmd = secondaryInteractionChoices(ctx, at(Phase.COMMAND, 1), 1);
  assert.ok(cmd.length > 0 && cmd.every((c) => c.action.type === 'RESOLVE_BEACON_UNIT' && c.action.player === 1), JSON.stringify(cmd.slice(0, 2)));
  assert.deepEqual(humanPrompts(ctx, at(Phase.COMMAND, 1), 1).map((c) => c.action.type), cmd.map((c) => c.action.type));
  for (const [phase, active] of [[Phase.MOVEMENT, 1], [Phase.SHOOTING, 1], [Phase.SCORING, 1], [Phase.COMMAND, 2]] as const) {
    assert.deepEqual(secondaryInteractionChoices(ctx, at(phase, active), 1), [], `phase ${phase} (P${active} active): no Beacon prompt`);
    assert.deepEqual(humanPrompts(ctx, at(phase, active), 1), [], `phase ${phase} (P${active} active): no human prompt`);
  }
});
