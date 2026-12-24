// StratagemManager.load_faction_stratagems_for_player, which ArmyListManager.apply_army_to_game_state runs
// after each army (ArmyListManager.gd:404-407), as loadAllFactionStratagemsDiffs (what the web new game,
// board setup.buildNewGame, applies). Godot golden: tools/parity/export_new_game_faction_stratagems.gd —
// every army list under 40k/armies as P1 and P2, and an Orks / Custodes list on each of its detachments;
// the faction block as applied and Godot's _player_faction_stratagems[p].
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStateChanges } from '../src/core/diff.ts';
import { canUseStratagem, getStratagemOwner, loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';

type Obj = { [k: string]: any };
const golden = readFixture(new URL('./fixtures/godot-new-game-faction-stratagems.json.gz', import.meta.url)) as Obj;

test('new game: the faction / detachment stratagems each army registers equal Godot (every list, every Ork and Custodes detachment)', () => {
  const ctx = makeCtx({ codex: registerCodexModules(), data: DATA });
  const wrong: string[] = [];
  const seen = { cases: 0, orkDets: new Set<string>(), custodesDets: new Set<string>(), nonEmpty: 0 };
  for (const c of golden.cases as Obj[]) {
    const p = String(c.player);
    const state: Obj = { meta: {}, units: {}, factions: { [p]: structuredClone(c.faction) } };
    applyStateChanges(state, loadAllFactionStratagemsDiffs(ctx, state as never));
    const mine: string[] = state.stratagem_manager?.player_faction_stratagems?.[p] ?? [];
    if (JSON.stringify(mine) !== JSON.stringify(c.ids)) wrong.push(`${c.id}: TS [${mine.join(',')}] vs Godot [${(c.ids as string[]).join(',')}]`);
    for (const id of mine) if (getStratagemOwner(state as never, id) !== Number(p)) wrong.push(`${c.id}: owner of ${id}`);
    seen.cases++;
    if (mine.length > 0) seen.nonEmpty++;
    if (c.faction.name === 'Orks') seen.orkDets.add(String(c.faction.detachment));
    if (c.faction.name === 'Adeptus Custodes') seen.custodesDets.add(String(c.faction.detachment));
  }
  assert.deepEqual(wrong, []);
  assert.ok(seen.cases >= 50 && seen.nonEmpty >= 50 && seen.orkDets.size >= 13 && seen.custodesDets.size >= 13, JSON.stringify({ ...seen, orkDets: [...seen.orkDets], custodesDets: [...seen.custodesDets] }));
});

test('registered: a Taktikal Brigade card is now P1-owned and no longer "not a stratagem of either army"', () => {
  const ctx = makeCtx({ codex: registerCodexModules(), data: DATA });
  const c = (golden.cases as Obj[]).find((x) => x.id === 'orks_taktikal/P1')!;
  const state: Obj = { meta: { phase: 6, active_player: 1, battle_round: 1 }, units: {}, players: { '1': { cp: 5 }, '2': { cp: 5 } }, factions: { '1': structuredClone(c.faction) } };
  const id = String(c.ids[0]);
  assert.match(String(canUseStratagem(ctx, state as never, 1, id, '').reason ?? ''), /not a stratagem of either army/, 'before: unregistered');
  applyStateChanges(state, loadAllFactionStratagemsDiffs(ctx, state as never));
  assert.equal(getStratagemOwner(state as never, id), 1);
  assert.doesNotMatch(String(canUseStratagem(ctx, state as never, 1, id, '').reason ?? ''), /not a stratagem of either army/, 'after: a P1 stratagem');
});
