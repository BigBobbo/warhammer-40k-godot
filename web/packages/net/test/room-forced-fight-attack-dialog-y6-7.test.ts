// The wave-12 seq-505 stall (cf_g01 --human 2 --active, desktop and phone, faithful; .llm/evidence/w12-integrator-stall-seq505):
// P1 (AI) consolidating, Custodian Guard D consolidates into Wazdakka Gutsmek, Wazdakka (P2, human) becomes the active
// fighter (a forced fight, 12.08) and the room opens P2's attack_assignment (modal: it holds the turn). FightPhase lists
// only P1's CONSOLIDATE / END_CONSOLIDATION (GODOT DEFECT Y6-7), so the board drew no attack dialog: the stall. Godot's
// FightController opens the AttackAssignmentDialog on attack_assignment_required; the board now does too
// (board/src/flows.ts fightAttackTargets). Here: the room takes that dialog's answer (its one BATCH_FIGHT_ACTIONS),
// closes the decision, and P1 consolidates on. Fixed profile (Y6-7 fixed): the engine offers P2's attacks itself.
// Real Room + engine on the stall state (engine/test/fixtures/ai2-fight-stall-seq505.json.gz).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { InProcessLink, Room } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state), as in @w40k/ai
type Dict = { [key: string]: any };

const fx = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/ai2-fight-stall-seq505.json.gz', import.meta.url))).toString()) as Dict;
const tables = nodeEngineData();
const WAZ = 'U_WAZDAKKA_GUTSMEK_A';
const DIALOG = {
  type: 'BATCH_FIGHT_ACTIONS',
  player: 2,
  sub_actions: [
    { type: 'ASSIGN_ATTACKS', unit_id: WAZ, target_id: 'U_CUSTODIAN_GUARD_D', weapon_id: 'fixits_wrench_melee', player: 2 },
    { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 2 },
    { type: 'ROLL_DICE', player: 2 },
  ],
};

function at(fixedY67: boolean): { room: Room; a: InProcessLink; b: InProcessLink; offers: () => Dict[] } {
  const state = structuredClone(fx.state);
  state.meta.rules_profile = { fixed: fixedY67 ? ['Y6-7'] : [] };
  const ctx = createEngineContext(tables, { initialState: state }, { seats: { isAi: (p: number) => p === 1, networked: true }, seeds: new SeedSource({ testModeSeed: 4001n, counter: 900 }) } as never);
  const decision = { id: 'd505.1', kind: 'attack_assignment', player: 2, actingPlayer: 2, phase: 10, data: { unit_id: WAZ, targets: { U_CUSTODIAN_GUARD_D: { name: 'Custodian Guard', owner: 1 } } }, responses: [], openedSeq: 505 };
  const room = Room.create({ room: 'w12-505', ctx, state, seq: 505, roomState: { decisions: [decision] }, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect: (s: unknown) => void stampTokenLoadouts(s as never, tables.loadout) } as never);
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  const offers = (): Dict[] => (ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions(c: unknown, s: unknown): Dict[] }).availableActions(ctx, structuredClone(room.state));
  return { room, a, b, offers };
}

test('faithful: P2\'s modal attack_assignment holds the turn; the attack dialog\'s answer closes it and P1 consolidates on', () => {
  const { room, a, b, offers } = at(false);
  assert.deepEqual(offers().map((x) => x.type), ['CONSOLIDATE', 'CONSOLIDATE', 'END_CONSOLIDATION'], 'GODOT DEFECT Y6-7: only P1\'s step is listed');
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['attack_assignment', 2]]);
  assert.equal(room.waitingOn(), 2, 'the human\'s modal dialog holds the turn (Y1 f5cacdebd: attack_assignment is modal)');
  b.client.submit(DIALOG);
  assert.equal(room.currentSeq, 506, JSON.stringify(b.client.rejections.at(-1)));
  assert.equal(String((room.state.phase_state as Dict).fight.active_fighter_id), '', 'Wazdakka fought');
  assert.deepEqual(room.openDecisions().map((d) => d.kind).filter((k) => k === 'attack_assignment'), [], 'the decision closed');
  assert.equal(room.waitingOn(), 1, 'P1 consolidates on');
  a.client.submit({ type: 'END_CONSOLIDATION', player: 1 });
  assert.equal(room.currentSeq, 507, JSON.stringify(a.client.rejections.at(-1)));
});

test('fixed (Y6-7): the engine offers P2\'s attacks and refuses P1\'s consolidation until the fight is over', () => {
  const { room, a, b, offers } = at(true);
  assert.deepEqual(offers().map((x) => x.type), ['ASSIGN_ATTACKS_UI', 'CANCEL_FIGHTER_SELECTION']);
  assert.equal(room.waitingOn(), 2);
  a.client.submit({ type: 'END_CONSOLIDATION', player: 1 });
  assert.equal(room.currentSeq, 505, 'P1\'s END_CONSOLIDATION refused mid forced fight');
  b.client.submit(DIALOG);
  assert.equal(room.currentSeq, 506, JSON.stringify(b.client.rejections.at(-1)));
  assert.equal(room.waitingOn(), 1);
  a.client.submit({ type: 'END_CONSOLIDATION', player: 1 });
  assert.equal(room.currentSeq, 507, JSON.stringify(a.client.rejections.at(-1)));
});

// AI4's seq 853 (claude/w40k-ai4-driver c8ad43641, test/fixtures/waiting-on-human-pile-in-unoffered-seq853.json.gz; a
// fixed-profile game from before Y6-7 was fixed): P1 consolidating, P2's Deffkoptas A selected as a forced fighter, its
// Overrun pile_in open for P2 while FightPhase offered only P1's END_CONSOLIDATION. With Y6-7 fixed the activation is
// offered: P2 piles in / fights, P1's END_CONSOLIDATION waits.
const f853 = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/waiting-on-human-pile-in-unoffered-seq853.json.gz', import.meta.url))).toString()) as Dict;

function at853(withY67: boolean): { room: Room; a: InProcessLink; offers: () => Dict[] } {
  const state = structuredClone(f853.state);
  const fixed = (state.meta.rules_profile.fixed as string[]).filter((x) => x !== 'Y6-7');
  state.meta.rules_profile = { fixed: withY67 ? [...fixed, 'Y6-7'].sort() : fixed };
  const ctx = createEngineContext(tables, { initialState: state }, { seats: { isAi: (p: number) => p === 1, networked: true }, seeds: new SeedSource({ testModeSeed: 4001n, counter: 900 }) } as never);
  const room = Room.create({ room: 'ai4-853', ctx, state, seq: Number(f853.seq), roomState: { decisions: f853.decisions }, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect: (s: unknown) => void stampTokenLoadouts(s as never, tables.loadout) } as never);
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  const offers = (): Dict[] => (ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions(c: unknown, s: unknown): Dict[] }).availableActions(ctx, structuredClone(room.state));
  return { room, a, offers };
}

test('AI4 seq 853, Y6-7 as Godot: only P1\'s END_CONSOLIDATION is offered and the turn is P1\'s (Y1 f5cacdebd)', () => {
  const { room, offers } = at853(false);
  assert.deepEqual(offers().map((x) => [x.type, x.player ?? null]), [['END_CONSOLIDATION', 1]]);
  assert.equal(room.waitingOn(), 1);
});

test('AI4 seq 853, Y6-7 fixed: P2\'s forced Deffkoptas A is offered its Overrun pile-in and attacks; P1 waits', () => {
  const { room, a, offers } = at853(true);
  const o = offers().map((x) => `${x.type}${x.unit_id ? ` ${x.unit_id}` : ''}`);
  assert.ok(o.includes('PILE_IN U_DEFFKOPTAS_A') && o.includes('ASSIGN_ATTACKS_UI U_DEFFKOPTAS_A') && !o.includes('END_CONSOLIDATION'), o.join(', '));
  assert.equal(room.waitingOn(), 2, 'the forced fighter\'s owner acts');
  const seq = room.currentSeq;
  a.client.submit({ type: 'END_CONSOLIDATION', player: 1 });
  assert.equal(room.currentSeq, seq, 'refused until the forced fight is resolved (12.08)');
});
