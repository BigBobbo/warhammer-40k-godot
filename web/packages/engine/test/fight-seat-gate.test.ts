// GODOT DEFECT Y6-6: FightPhase.validate_action (and NetworkManager's exempt list: every fight
// action skips the turn check; authority = claimed player is the sending peer) accepts
// SELECT_FIGHTER while a COUNTER-OFFENSIVE offer is open, ASSIGN_ATTACKS while an EPIC CHALLENGE
// offer is open, and an activation's attack steps from either seat; Godot's client keeps them
// from being sent (modal dialogs, the attack panel only for the fighter's owner). The engine
// copies the rules layer; fightSeatGate is the client-side gate for hosts that take actions
// from seats. Pinned: validate accepts as Godot does, the gate refuses, every recorded FIGHT
// action of the codex-free games passes the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dispatch } from '../src/core/index.ts';
import type { Action, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { fightSeatGate } from '../src/phases/fight/index.ts';
import { Phase } from '../src/state/schema.ts';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { replaySegments, segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { counterOffensiveOfferState } from './support/fight-offers.ts';
import { fightGame, infantry } from './support/fight-harness.ts';

type Dict = { [k: string]: unknown };
const validate = (ctx: EngineContext, state: State, a: Dict): boolean => ctx.registry.get(Phase.FIGHT)!.validate(ctx, state, a as Action).valid;

test('Y6-6: SELECT_FIGHTER during an open COUNTER-OFFENSIVE offer — accepted by the rules layer (Godot), refused by the seat gate', () => {
  const { ctx, state } = counterOffensiveOfferState();
  const sel = { type: 'SELECT_FIGHTER', unit_id: 'U_CUSTODIAN_GUARD_B', player: 1 };
  assert.equal(validate(ctx, state, sel), true, 'Godot: _validate_select_fighter checks only the sequencer\'s next picker');
  assert.match(String(fightSeatGate(ctx, state, sel)), /Waiting for Player 1's COUNTER-OFFENSIVE decision/);
  assert.equal(fightSeatGate(ctx, state, { type: 'USE_COUNTER_OFFENSIVE', unit_id: 'U_CUSTODIAN_GUARD_B', player: 1 }), null);
  assert.equal(fightSeatGate(ctx, state, { type: 'DECLINE_COUNTER_OFFENSIVE', player: 1 }), null);
  assert.match(String(fightSeatGate(ctx, state, { type: 'DECLINE_COUNTER_OFFENSIVE', player: 2 })), /decision is Player 1's/);
});

test('Y6-6: attack steps from the other seat — accepted by the rules layer (Godot), refused by the seat gate', () => {
  const { ctx, state } = counterOffensiveOfferState();
  assert.ok(dispatch(ctx, state, { type: 'USE_COUNTER_OFFENSIVE', unit_id: 'U_CUSTODIAN_GUARD_B', player: 1 } as Action).success);
  const assign = { type: 'ASSIGN_ATTACKS', unit_id: 'U_CUSTODIAN_GUARD_B', target_id: 'U_WARBOSS_B', weapon_id: 'guardian_spear_melee', player: 2 };
  assert.equal(validate(ctx, state, assign), true, 'Godot: _validate_assign_attacks checks no owner');
  assert.match(String(fightSeatGate(ctx, state, assign)), /active fighter U_CUSTODIAN_GUARD_B is Player 1's/);
  assert.equal(fightSeatGate(ctx, state, { ...assign, player: 1 }), null);
  assert.equal(fightSeatGate(ctx, state, { ...assign, player: undefined }), null, 'no seat: attributed by the host');
  assert.match(String(fightSeatGate(ctx, state, { type: 'SELECT_FIGHTER', unit_id: 'U_CUSTODIAN_GUARD_B', player: 2 })), /is Player 1's/);
});

test('Y6-6: ASSIGN_ATTACKS during an open EPIC CHALLENGE offer — accepted by the rules layer (Godot), refused by the seat gate', () => {
  const POWER_SWORD = { name: 'Power Sword', type: 'Melee', range: 'Melee', attacks: '5', weapon_skill: '2', strength: '5', ap: '-3', damage: '2', special_rules: '' };
  const g = fightGame({ U_CH: infantry('U_CH', 1, 400, 400, {}, { keywords: ['INFANTRY', 'CHARACTER'], weapons: [POWER_SWORD] }), U_EN: infantry('U_EN', 2, 440, 400) }, { activePlayer: 1, battleRound: 2, cp: [5, 5] });
  for (let i = 0; i < 4 && !g.available().some((a) => a.type === 'SELECT_FIGHTER'); i++) {
    const end = g.available().find((a) => a.type === 'END_PILE_IN');
    if (!end) break;
    assert.ok(g.exec({ ...end, type: 'END_PILE_IN', player: Number(end.player ?? 1) } as Action).success);
  }
  assert.ok(g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_CH', player: 1 } as Action).trigger_epic_challenge);
  const assign = { type: 'ASSIGN_ATTACKS', unit_id: 'U_CH', target_id: 'U_EN', weapon_id: 'power_sword_melee', player: 1 };
  assert.equal(validate(g.ctx, g.state, assign), true, 'Godot: no gate on the open offer');
  assert.match(String(fightSeatGate(g.ctx, g.state, assign)), /Waiting for Player 1's EPIC CHALLENGE decision/);
  assert.equal(fightSeatGate(g.ctx, g.state, { type: 'DECLINE_EPIC_CHALLENGE', unit_id: 'U_CH', player: 1 }), null);
});

test('Y6-6: the recorded FIGHT actions of the codex-free games against the seat gate', () => {
  // Godot's AI-vs-AI recordings never answer around an open COUNTER-OFFENSIVE / EPIC CHALLENGE offer
  // and never select another seat's unit. They DO send an activation's attack steps from the
  // other seat: AIPlayer acts for the phase's decider, current_selecting_player, which after
  // SELECT_FIGHTER is already the next picker — Godot accepts that (no owner check), a host with a
  // human seat must not (the human's activation). Pinned: every refusal is exactly that case.
  const DIR = new URL('./fixtures/replay/', import.meta.url);
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();
  let checked = 0;
  let otherSeatSteps = 0;
  const unexpected: string[] = [];
  for (const f of files) {
    const src = toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL(f, DIR))).toString('utf8')) as never, f);
    replaySegments(src, Phase.FIGHT, {
      beforeAction: (s) => applyTokenLoadoutStamping(s),
      ctxFor: (source, entry) => {
        const ctx = segmentContext(source, entry);
        const handlers = ctx.registry.phases().map((p) => ctx.registry.get(p)!);
        const wrapped = handlers.map((h): PhaseHandler => (h.phase !== Phase.FIGHT ? h : {
          ...h,
          validate(c, st, a) {
            checked++;
            const why = fightSeatGate(c, st, a as Dict);
            if (why !== null) {
              const csp = Number(((st.phase_state as Dict).fight as Dict).current_selecting_player);
              if (/the active fighter .* is Player \d's$/.test(why) && Number(a.player) === csp) otherSeatSteps++;
              else unexpected.push(`${f}: ${a.type} — ${why}`);
            }
            return h.validate(c, st, a);
          },
        }));
        (ctx as { registry: PhaseRegistry }).registry = new PhaseRegistry(wrapped);
        return ctx;
      },
    });
  }
  assert.ok(checked > 2000, `${checked} FIGHT validations`);
  assert.deepEqual(unexpected, []);
  assert.equal(otherSeatSteps, 30, 'ASSIGN_ATTACKS / CONFIRM_AND_RESOLVE_ATTACKS / ROLL_DICE of 10 activations sent by current_selecting_player');
});
