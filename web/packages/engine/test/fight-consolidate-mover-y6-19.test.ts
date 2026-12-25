// GODOT DEFECT Y6-19: a unit that consolidates without having fought (it was eligible earlier in the phase but not
// engaged when the Consolidate step began) and ends its move engaged stays eligible in the FightSequencer, so
// _forced_fights_pending_11e (sequencer.has_eligible) reads it as a 12.08 forced fight: the opponent's consolidation
// half is refused and the mover's owner is offered SELECT_FIGHTER for it. 12.08 forces only ENEMY units engaged by an
// Engaging Consolidation ("your opponent must select each of those units"). Fixed: the mover is marked done.
// State: Y1's net human-game cf_g01 seq 604 (faithful, P1 AI / P2 human; test/fixtures/y1-consolidate-seq604.json.gz,
// from net/test/fixtures/waiting-on-unseated-end-fight-seq604.json.gz), with Stormboyz Beta's consolidation undone:
// its models backed 2.5" off the nearest enemy model, the move replayed to the recorded positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dispatch } from '../src/core/index.ts';
import type { Action, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { markFought } from '../src/rules/fight-sequencer.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import type { FightGame, Obj } from './support/fight-harness.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON
const SB = 'U_STORMBOYZ_B';
const IN = 40 / 1.0; // px per inch (40 px = 1")

function setup(fixed: boolean): { st: State; ctx: ReturnType<typeof engineContextFor>; move: Action } {
  const d = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y1-consolidate-seq604.json.gz', import.meta.url))).toString('utf8')) as O;
  const st = structuredClone(d.state) as O;
  st.meta.rules_profile = { fixed: fixed ? ['Y6-19'] : [] };
  const f = st.phase_state.fight;
  // before Stormboyz Beta's consolidation: P2 (the active player) is consolidating, its other two moves made
  delete f.units_that_consolidated_11e[SB];
  f.consolidation_done_players_11e = {};
  f.consolidating_player_11e = 2;
  f.current_selecting_player = 2;
  const enemies = Object.values(st.units as O).filter((u) => (u as O).owner === 1).flatMap((u) => ((u as O).models as O[]).filter((m) => m.alive !== false && m.position));
  const movements: O = {};
  for (const m of st.units[SB].models as O[]) {
    if (m.alive === false || !m.position) continue;
    const p = { x: Number(m.position.x), y: Number(m.position.y) };
    let best: O | null = null;
    for (const e of enemies) { const dd = Math.hypot(e.position.x - p.x, e.position.y - p.y); if (!best || dd < best.d) best = { d: dd, x: e.position.x, y: e.position.y }; }
    const ux = (best!.x - p.x) / best!.d;
    const uy = (best!.y - p.y) / best!.d;
    movements[String(m.id)] = { x: p.x, y: p.y };
    m.position = { x: p.x - ux * 2.5 * IN, y: p.y - uy * 2.5 * IN };
  }
  return { st: st as State, ctx: engineContextFor({ initialState: st as State }), move: { type: 'CONSOLIDATE', unit_id: SB, player: 2, movements } as Action };
}

const offers = (ctx: ReturnType<typeof engineContextFor>, st: State): string[] => (ctx.registry.get(Number(st.meta.phase))! as unknown as { availableActions(c: unknown, s: State): O[] }).availableActions(ctx, st).map((a) => `${a.type}${a.unit_id ? `:${a.unit_id}` : ''}`);

test('Y6-19: Stormboyz Beta (P2, not fought) consolidates into engagement: faithful offers P2 its fight; fixed hands the step to P1', () => {
  for (const fixed of [false, true]) {
    const { st, ctx, move } = setup(fixed);
    assert.equal(st.units[SB].flags?.was_eligible_to_fight, true, 'eligible earlier this phase');
    assert.ok(!(st.phase_state.fight.units_that_fought as string[]).includes(SB), 'never fought');
    const before = offers(ctx, st);
    assert.ok(before.includes(`CONSOLIDATE:${SB}`), `${fixed}: P2 may consolidate it (${before.join(', ')})`);
    const r = dispatch(ctx, st, structuredClone(move));
    assert.ok(r.success, JSON.stringify(r.errors ?? r.error));
    const after = offers(ctx, st);
    const f = st.phase_state.fight;
    assert.deepEqual(f.consolidation_done_players_11e, { 2: true }, 'P2 has nothing left to consolidate');
    assert.equal(f.consolidating_player_11e, 1, 'the step moves to Player 1');
    if (!fixed) {
      // Godot: the sequencer still has Stormboyz Beta eligible, so P1's half waits on a "forced" fight of P2's own unit
      assert.deepEqual(after, [`SELECT_FIGHTER:${SB}`, 'END_FIGHT'], after.join(', '));
    } else {
      assert.deepEqual(after.filter((a) => a.startsWith('SELECT_FIGHTER')), [], after.join(', '));
      assert.ok(after.includes('CONSOLIDATE:U_CUSTODIAN_GUARD_B') && after.includes('END_CONSOLIDATION'), after.join(', '));
      assert.equal(f.sequencer_11e.fought[SB], true, 'the mover is done in the sequencer');
      assert.ok(!(f.units_that_fought as string[]).includes(SB), 'but it did not fight (units_that_fought unchanged)');
    }
  }
});


// A synthetic board (the gut port test_global_consolidation_11e's layout): U_A / U_B fight; U_M (P1) was eligible
// earlier this phase but never fought and is not engaged when the step begins; it consolidates 1.5" into U_X (P2,
// never eligible, not fought), which 12.08 forces to fight. The faithful sequencer offers U_M (the mover) a fight instead.
function moverBoard(fixed: boolean): FightGame {
  const g = fightGame({
    U_A: infantry('U_A', 1, 500, 500, {}, { name: 'Fighters', modelId: 'a0' }),
    U_B: infantry('U_B', 2, 560, 500, {}, { name: 'Enemy', modelId: 'b0' }),
    U_M: infantry('U_M', 1, 800, 800, {}, { name: 'Mover', modelId: 'm0' }),
    U_X: infantry('U_X', 2, 939, 800, {}, { name: 'Tagged', modelId: 'x0' }),
  });
  if (fixed) withGodotDefectsFixed(g.ctx, 'Y6-19');
  // eligible earlier this phase (its enemy since destroyed): the cumulative stamp, set after the phase entry clears it
  (g.state.units as Obj).U_M.flags.was_eligible_to_fight = true;
  g.exec({ type: 'END_PILE_IN', player: 1 } as Action);
  g.exec({ type: 'END_PILE_IN', player: 2 } as Action);
  g.setFp((L) => {
    let q = L.sequencer_11e!;
    for (const id of ['U_A', 'U_B']) q = markFought(q, id);
    L.sequencer_11e = q;
  });
  assert.ok(g.exec({ type: 'END_FIGHT', player: 1 } as Action).success);
  assert.equal(g.fp().consolidating_player_11e, 1);
  const r = g.exec({ type: 'CONSOLIDATE', unit_id: 'U_M', movements: { '0': { x: 860, y: 800 } }, player: 1 } as Action);
  assert.ok(r.success && r.forced_by_consolidation, JSON.stringify(r).slice(0, 300));
  return g;
}

test('Y6-19: the mover consolidates into an unfought enemy: faithful offers the MOVER a fight; fixed forces only the enemy (12.08), then the step resumes', () => {
  for (const fixed of [false, true]) {
    const g = moverBoard(fixed);
    const sel = (): string[] => g.available().filter((a) => a.type === 'SELECT_FIGHTER').map((a) => String(a.unit_id));
    if (!fixed) {
      // Godot: the sequencer hands the selection to the mover's side, so the moving unit fights (12.08 forces the enemy)
      assert.deepEqual(sel(), ['U_M'], 'faithful: the mover itself is offered a fight');
      continue;
    }
    assert.deepEqual(sel(), ['U_X'], 'fixed: only the tagged enemy, selected by its owner (12.08)');
    assert.equal(g.fp().current_selecting_player, 2);
    assert.ok(!g.available().some((a) => a.type === 'END_CONSOLIDATION'), 'the consolidation waits for the forced fight');
    assert.ok(g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_X', player: 2 } as Action).success);
    assert.ok(g.exec({ type: 'SKIP_UNIT', unit_id: 'U_X', player: 2 } as Action).success, 'its fight resolves (skipped)');
    assert.deepEqual(sel(), [], 'no fight for the mover afterwards');
    const types = g.available().map((a) => String(a.type));
    assert.ok(types.includes('END_CONSOLIDATION'), `the Consolidate step resumes (${types.join(', ')})`);
  }
});

