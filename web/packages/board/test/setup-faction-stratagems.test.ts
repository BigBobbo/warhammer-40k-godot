// The web new game registers each army's faction / detachment stratagems as Godot's MainMenu does
// (ArmyListManager.apply_army_to_game_state -> StratagemManager.load_faction_stratagems_for_player,
// ArmyListManager.gd:404-407). Godot golden: engine/test/fixtures/godot-new-game-faction-stratagems.json.gz
// (tools/parity/export_new_game_faction_stratagems.gd). Before this, both stratagem panels listed only
// Core and every codex card answered "not a stratagem of either army".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { canUseStratagem, getStratagemOwner } from '@w40k/engine/stratagems';
import { stratagemListView } from '@w40k/ui-kit/stratagems';
import * as S from '../src/setup.ts';
import { armyText, setupTables } from './support/tables.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [key: string]: any };
const golden = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/godot-new-game-faction-stratagems.json.gz', import.meta.url))).toString('utf8')) as Dict;
const godotIds = (id: string): string[] => (golden.cases as Dict[]).find((c) => c.id === id)!.ids;

test('new game (Taktikal Orks vs Custodes): both armies’ codex stratagems registered as Godot, shown and usable as their own', () => {
  const T = setupTables();
  const lay = S.setupOptions(T).layoutsFor('take_and_hold', 'disruption')[0];
  const { session, problems } = S.newGameSession(T, {
    armies: { 1: { name: 'orks_taktikal', text: armyText('orks_taktikal') }, 2: { name: 'adeptus_custodes', text: armyText('adeptus_custodes') } },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: lay.deployments[0],
    terrain: lay.id,
    seed: 4242,
  });
  assert.deepEqual(problems, []);
  const st = session.state as Dict;
  assert.deepEqual(st.stratagem_manager.player_faction_stratagems['1'], godotIds('orks_taktikal/P1'));
  assert.deepEqual(st.stratagem_manager.player_faction_stratagems['2'], godotIds('adeptus_custodes/P2'));
  for (const [p, id] of [[1, godotIds('orks_taktikal/P1')[0]], [2, godotIds('adeptus_custodes/P2')[0]]] as const) {
    assert.equal(getStratagemOwner(st as never, id), p, id);
    assert.doesNotMatch(String(canUseStratagem(session.ctx, st as never, p, id, '').reason ?? ''), /not a stratagem of either army/, id);
  }
  // The stratagem panel (ui-kit) now lists the codex cards next to Core, each player only their own.
  for (const p of [1, 2]) {
    const v = stratagemListView({ ctx: session.ctx, state: st, viewer: p } as never, { player: p });
    const names = v.groups.map((g) => g.name);
    assert.ok(names.includes('Core') && names.some((n) => n !== 'Core'), `P${p} groups ${names.join(',')}`);
    const codexIds = v.groups.filter((g) => g.name !== 'Core').flatMap((g) => g.rows.map((r) => r.id));
    assert.deepEqual([...codexIds].sort(), [...st.stratagem_manager.player_faction_stratagems[String(p)]].sort(), `P${p} panel rows`);
  }
});
