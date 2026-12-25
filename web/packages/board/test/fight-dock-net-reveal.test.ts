// seq-206 (net human-game, cf_g01, human P2): an AI attacker's staged melee waits on the HUMAN defender's reveal (the
// room's @w40k/net stagedRevealDefender; Godot AIPlayer._staged_melee_reveal_defender + FightResolutionDock
// spectating), but the defender's board showed no button: flows.fightStagePause read `spectating` from the session's
// context, and a NetBoardSession's context knows no AI seat (isAi false), so the dock was the attacker's only.
// The room's waitingOn (sent with every result) names the defender in exactly that case: fightStagePause takes it.
// State: the g03 #427 fight (as fight-dock.test.ts), played to its first staged pause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { liveSessionFromBundle } from '../src/index.ts';
import { availableActionsFor } from '../src/actions.ts';
import { NetBoardSession } from '../src/net-session.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const g03 = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url))))) as never;

function playUntil(stage: string) {
  const s = liveSessionFromBundle(g03, engineTables(), 427, { seats: 'human' });
  for (let i = 0; i < 40; i++) {
    if (String(s.state.phase_state.fight.staged_fight_state?.stage ?? '') === stage) return s;
    const av = availableActionsFor(s.ctx, s.state).actions as Dict[];
    const a = ['PILE_IN', 'END_PILE_IN', 'SELECT_FIGHTER', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ASSIGN_ATTACKS_UI', 'CONTINUE_TO_WOUNDS'].map((t) => av.find((x) => x.type === t)).find(Boolean);
    assert.ok(a, `step ${i}: ${av.map((x) => x.type).join(',')}`);
    if (a!.type === 'ASSIGN_ATTACKS_UI') {
      const f = F.fightAttackTargets(s.ctx, s.state, av)!;
      const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
      assert.ok(f.targets.some((t) => ws.some((x) => s.dispatch({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id }).success)));
      continue;
    }
    assert.ok(s.dispatch(a!.type === 'ROLL_DICE' ? a! : (F.asDispatchable(a!) ?? a!)).success, String(a!.type));
  }
  throw new Error(`never reached ${stage}`);
}

function seats(s: ReturnType<typeof playUntil>): { owner: number; defender: number } {
  const L = s.state.phase_state.fight;
  const st = L.staged_fight_state as Dict;
  const cur = (st.assignments as Dict[])[Number(st.current_index ?? 0)];
  return { owner: Number(s.state.units[String(L.active_fighter_id)].owner), defender: Number(s.state.units[String(cur.target)].owner) };
}

test('seq-206: the room waiting on the defender of the paused hits makes the dock the defender\'s reveal ("Show Wound Roll ▶")', () => {
  const s = playUntil('hits_pending');
  const { owner, defender } = seats(s);
  assert.notEqual(owner, defender);
  // no AI seat in the session's context, no waitingOn: the attacker's own dock (as before)
  const own = F.fightStagePause(s.ctx, s.state)!;
  assert.equal(own.spectating, false);
  assert.equal(own.primary?.label, 'Roll to Wound ▶');
  // the room waits on the attacker: still the attacker's
  assert.equal(F.fightStagePause(s.ctx, s.state, { waitingOn: owner })!.spectating, false);
  // the room waits on the defender (an AI attacker's reveal): the defender reveals, no re-roll chips for them
  const rev = F.fightStagePause(s.ctx, s.state, { waitingOn: defender })!;
  assert.equal(rev.spectating, true);
  assert.equal(rev.player, owner, 'the fighter is still the attacker\'s');
  assert.deepEqual(rev.primary, { action: { type: 'CONTINUE_TO_WOUNDS' }, label: 'Show Wound Roll ▶' });
  assert.match(rev.header, /^ENEMY MELEE — /);
  assert.deepEqual(rev.chips, [], 'the re-roll is the attacker\'s, not the defender\'s');
  // the defender's seat is offered the continue (flows.seatActions), so the dock's button is a real action for them
  assert.ok(F.seatActions(s.state, availableActionsFor(s.ctx, s.state).actions as Dict[], defender).some((a) => a.type === 'CONTINUE_TO_WOUNDS'));
});

test('seq-206: the wound pause too ("Show Saving Throws ▶")', () => {
  const s = playUntil('wounds_pending');
  const { owner, defender } = seats(s);
  assert.equal(F.fightStagePause(s.ctx, s.state)!.primary?.label, 'Continue to Saving Throws ▶');
  assert.equal(F.fightStagePause(s.ctx, s.state, { waitingOn: owner })!.spectating, false);
  const rev = F.fightStagePause(s.ctx, s.state, { waitingOn: defender })!;
  assert.equal(rev.spectating, true);
  assert.deepEqual(rev.primary, { action: { type: 'CONTINUE_TO_SAVES' }, label: 'Show Saving Throws ▶' });
});

test('seq-206: NetBoardSession.waitingOn is the client\'s (the room\'s, from each result)', () => {
  const client = { state: null, decisions: new Map(), waitingOn: 2, submit: (): void => undefined, decide: (): void => undefined };
  const ns = new NetBoardSession(client as never, engineTables() as never, 2);
  assert.equal(ns.waitingOn, 2);
  client.waitingOn = 1;
  assert.equal(ns.waitingOn, 1);
});
