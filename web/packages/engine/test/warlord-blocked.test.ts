// WARLORD-BLOCKED (.llm/defect-fix-plan.md). A list that names a CHARACTER who "cannot be your WARLORD" has to be able to name the
// one who can.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formationsAvailableActions } from '../src/phases/setup/formations.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { createContext } from '../src/core/registry.ts';

type Obj = { [k: string]: any };
const hero = (id: string, warlord: boolean): Obj => ({ id, owner: 1, status: 0, attached_to: null, embarked_in: null, flags: {}, meta: { name: id, keywords: ['INFANTRY', 'CHARACTER'], stats: {}, abilities: [], is_warlord: warlord }, models: [{ id: 'm1', alive: true, position: null }] });
const offered = (fixed: boolean, units: Obj): string[] => {
  const ctx = createContext({} as never) as any;
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('WARLORD-BLOCKED') };
  // the codex rule that forbids it (Anathema Psykana, Force of Untamed Destruction)
  const [has, first] = [ctx.codex.has.bind(ctx.codex), ctx.codex.first.bind(ctx.codex)];
  ctx.codex.has = (h: string) => h === 'warlord_block_reason' || has(h);
  ctx.codex.first = (h: string, e: unknown, ...a: Obj[]) => (h === 'warlord_block_reason' ? (a[0].id === 'SISTER' ? 'cannot be your WARLORD' : '') : first(h, e, ...a));
  const state = { meta: { phase: 0, active_player: 1, battle_round: 1 }, phase_state: { formations: {} }, factions: {}, board: {}, units } as any;
  return formationsAvailableActions(ctx, state).filter((a) => a.type === 'DESIGNATE_WARLORD').map((a) => String(a.unit_id));
};

test('GODOT DEFECT WARLORD-BLOCKED (faithful): no way out when one CHARACTER is left', () => {
  assert.deepEqual(offered(false, { SISTER: hero('SISTER', true), CAPTAIN: hero('CAPTAIN', false) }), []);
});
test('WARLORD-BLOCKED fixed (new games): the CHARACTER who may is offered', () => {
  assert.deepEqual(offered(true, { SISTER: hero('SISTER', true), CAPTAIN: hero('CAPTAIN', false) }), ['CAPTAIN']);
  assert.deepEqual(offered(true, { CAPTAIN: hero('CAPTAIN', true) }), []);
});
