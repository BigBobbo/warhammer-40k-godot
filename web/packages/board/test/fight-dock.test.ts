// Godot's FightController right-panel sections, as the board shows them (tutorial-parity gaps #2 / #3, AI2):
//  - the fighter-selection panel (FightController._populate_fight_selection_panel): flows.fightSelectionView over the
//    phase's fight_selection data (FightPhase._pending_fight_selection_data), shown while SELECT_FIGHTER is offered;
//  - the fight resolution dock (FightResolutionDock.gd / ResolutionDockBase): flows.fightStagePause over the staged
//    melee (FightPhase.staged_fight_state): the hit / wound pauses' status line, primary button, chips, queue rows.
// On a recorded Orks vs Custodes game (g03 #427, human seats: the fight stages, as Godot's _should_stage_fight).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { liveSessionFromBundle, NetBoardSession } from '../src/index.ts';
import { availableActionsFor } from '../src/actions.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const g03 = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url))))) as never;

/** Play the fight from g03 #427 until `stop` says so (pile-ins ended, the first offered fighter, attacks assigned). */
function playUntil(stop: (s: ReturnType<typeof liveSessionFromBundle>, av: Dict[]) => boolean) {
  const s = liveSessionFromBundle(g03, engineTables(), 427, { seats: 'human' });
  for (let i = 0; i < 40; i++) {
    const av = availableActionsFor(s.ctx, s.state).actions as Dict[];
    if (stop(s, av)) return s;
    const a = ['PILE_IN', 'END_PILE_IN', 'SELECT_FIGHTER', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ASSIGN_ATTACKS_UI'].map((t) => av.find((x) => x.type === t)).find(Boolean);
    assert.ok(a, `step ${i}: ${av.map((x) => x.type).join(',')}`);
    if (a!.type === 'ASSIGN_ATTACKS_UI') {
      const f = F.fightAttackTargets(s.ctx, s.state, av)!;
      const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
      assert.ok(f.targets.some((t) => ws.some((x) => s.dispatch({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id }).success)));
      continue;
    }
    assert.ok(s.dispatch(a!.type === 'ROLL_DICE' ? a! : (F.asDispatchable(a!) ?? a!)).success, String(a!.type));
  }
  throw new Error('never stopped');
}

test('fightSelectionView: FightController\'s fighter-selection panel — banner, subphase sections, Fight_ rows, instructions', () => {
  const s = playUntil((_s, av) => av.some((a) => a.type === 'SELECT_FIGHTER'));
  const av = availableActionsFor(s.ctx, s.state).actions as Dict[];
  const v = F.fightSelectionView(s.state, av)!;
  assert.ok(v !== null, 'shown while SELECT_FIGHTER is offered');
  const data = s.state.phase_state.fight._pending_fight_selection_data as Dict;
  assert.equal(v.selectingPlayer, Number(data.selecting_player));
  assert.equal(v.turnText, `PLAYER ${v.selectingPlayer}'S TURN TO SELECT`);
  assert.equal(v.subphaseText, `Now: ${F.subphaseName(String(data.current_subphase))}`);
  assert.deepEqual(v.sections.map((x) => x.name).slice(0, 2), ['FIGHTS_FIRST', 'REMAINING_COMBATS'], "Godot's section order");
  assert.equal(v.sections.filter((x) => x.current).length, 1, 'one current subphase');
  const pickable = v.sections.flatMap((x) => x.players.flatMap((g) => g.units)).filter((u) => u.action !== null);
  const offered = av.filter((a) => a.type === 'SELECT_FIGHTER').map((a) => String(a.unit_id));
  assert.deepEqual(pickable.map((u) => u.id).sort(), [...new Set(offered)].sort(), 'a Fight_ button for every offered fighter, enabled');
  assert.match(v.instructions, /^(Select a unit to activate\. After this unit fights, Player \d will select\.|Player \d has no .*)$/);
  // the pick goes through the panel's action; then the panel is gone (the activation runs)
  assert.ok(s.dispatch(pickable[0].action!).success);
  assert.equal(F.fightSelectionView(s.state, availableActionsFor(s.ctx, s.state).actions as Dict[]), null, 'hidden once a fighter is active');
});

test('fightStagePause: the FightResolutionDock pauses — hits ("Roll to Wound ▶"), wounds ("Continue to Saving Throws ▶"), queue and chips', () => {
  const s = playUntil((st) => String(st.state.phase_state.fight.staged_fight_state?.stage ?? '') === 'hits_pending');
  const p = F.fightStagePause(s.ctx, s.state)!;
  assert.equal(p.stage, 'hits');
  const st = s.state.phase_state.fight.staged_fight_state as Dict;
  const fighter = String(s.state.phase_state.fight.active_fighter_id);
  assert.equal(p.fighterId, fighter);
  assert.equal(p.player, Number(s.state.units[fighter].owner));
  assert.equal(p.spectating, false, 'a human attacker rolls its own dice');
  assert.match(p.header, /^MELEE RESOLUTION — .+ vs .+$/);
  assert.equal(p.rows.length, (st.assignments as unknown[]).length);
  assert.equal(p.rows[0].glyph, '▶');
  assert.equal(p.progress, `Weapon 1 of ${p.rows.length}`);
  const hc = st.hit_context as Dict;
  assert.equal(p.status.startsWith(`${p.rows[0].label.replace(/^\d+× /, '').split(' → ')[0]} — hit roll ${String(hc.bs)}+: ${Number(hc.hits)} hit(s).`), true, p.status);
  assert.deepEqual(p.primary, { action: { type: 'CONTINUE_TO_WOUNDS' }, label: 'Roll to Wound ▶' });
  if (p.chips.length) {
    assert.equal(p.chips.length, (hc.hit_rolls as unknown[]).length, 'a chip per hit die');
    assert.ok(s.validate(p.chips.find((c) => c.action)!.action!).valid, 'a chip is a valid USE_FIGHT_REROLL');
  }
  assert.ok(s.dispatch(p.primary!.action).success);
  const w = F.fightStagePause(s.ctx, s.state);
  if (w === null) return; // no wounds: the weapon is done (the next pause is the next weapon's hits, or the activation ended)
  if (w.stage === 'wounds') {
    assert.deepEqual(w.primary, { action: { type: 'CONTINUE_TO_SAVES' }, label: 'Continue to Saving Throws ▶' });
    assert.match(w.status, /^Wound roll \d\+ — \d+ wound\(s\) caused; .+ will make saves\./);
    assert.ok(s.dispatch(w.primary!.action).success);
  }
});

test('fightStagePause: a Command Re-roll chip re-rolls that hit die (1 CP); the pause then offers no more chips (once per phase)', () => {
  const s = playUntil((st) => String(st.state.phase_state.fight.staged_fight_state?.stage ?? '') === 'hits_pending');
  const p = F.fightStagePause(s.ctx, s.state)!;
  assert.ok(p.chips.length > 0, 'g03 #427: the human attacker may Command Re-roll a hit die');
  assert.equal(p.rerollLabel, 'Command Re-roll (1 CP) — click a hit die to re-roll it:');
  const chip = p.chips.find((c) => c.pass === false) ?? p.chips[0];
  const cp0 = Number(s.state.players[String(p.player)].cp);
  const r = s.dispatch(chip.action!);
  assert.ok(r.success, r.error);
  assert.equal(Number(s.state.players[String(p.player)].cp), cp0 - 1, 'the Command Re-roll costs 1 CP');
  const q = F.fightStagePause(s.ctx, s.state)!;
  assert.equal(q.stage, 'hits', 'still the hits pause (the player continues when ready)');
  assert.deepEqual(q.chips, [], 'no second Command Re-roll this phase');
  assert.match(q.status, / Re-rolled: \d→\d\.$/, `the status line names the re-roll (${q.status})`);
});

test('FIGHT_DOCK_HIDES: the staged steps the dock owns', () => {
  assert.deepEqual([...F.FIGHT_DOCK_HIDES].sort(), ['CONTINUE_TO_SAVES', 'CONTINUE_TO_WOUNDS', 'USE_FIGHT_REROLL']);
});

test('fightStagePause: an AI fighter in a networked client\'s context (NetBoardSession isAi) is an ENEMY swing the human defender steps', () => {
  const s = playUntil((st) => String(st.state.phase_state.fight.staged_fight_state?.stage ?? '') === 'hits_pending');
  const p = F.fightStagePause(s.ctx, s.state)!;
  assert.equal(p.spectating, false, 'all-human seats: the fighter\'s owner steps it');
  // the tutorial / vs-AI client: the human defender's NetBoardSession, told the room's AI seat (Y1's opts.isAi)
  const defender = p.player === 1 ? 2 : 1;
  const client = { state: s.state, decisions: new Map<string, never>(), submit() {}, decide() {} };
  const net = new NetBoardSession(client, engineTables(), defender, { isAi: (pl) => pl === p.player });
  const q = F.fightStagePause(net.ctx, client.state)!;
  assert.equal(q.fighterId, p.fighterId);
  assert.equal(q.spectating, true);
  assert.match(q.header, /^ENEMY MELEE/);
  assert.match(q.primary!.label, /^Show (Wound Roll|Saving Throws) ▶$/);
  assert.ok(net.validate(q.primary!.action).valid, `the defender's reveal step is a legal action (${JSON.stringify(q.primary!.action)})`);
  assert.deepEqual(q.chips, [], 'no Command Re-roll chips on the enemy\'s dice');
});
