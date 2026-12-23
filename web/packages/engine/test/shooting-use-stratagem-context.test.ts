// USE_STRATAGEM in the Shooting phase: the action's context reaches StratagemManager.use_stratagem for a human seat
// (Godot: the Stratagem panel's Main._on_stratagem_panel_use_requested -> _prompt_stratagem_targets, Main.gd:16262,
// calls use_stratagem(player, id, unit, {"enemy_unit_id": eid}) itself) and is dropped for an AI seat (Godot:
// ShootingPhase._process_use_stratagem, ShootingPhase.gd:8171, never passes it; the same defect as FightPhase's,
// ledger Y6-12). The use is EXPLOSIVES (core, 15.05): the Prosecutors at the Tankbustas (ork11e_orks_reactive, the
// Custodes' Shooting phase). Its effect needs context.enemy_unit_id (without it Godot's use no-ops the effect,
// Main.gd:15988 "Audit #11"): the Tankbustas' wound changes show whether it reached the use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../src/core/index.ts';
import type { Action } from '../src/core/index.ts';
import { ScenarioRun } from './support/scenarios/harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state and results
type Obj = { [k: string]: any };

function useExplosives(ai: boolean, context?: Obj): { ok: boolean; error: unknown; result: Obj; tankbustasTouched: boolean } {
  const run = new ScenarioRun({ id: 'use-ctx', fixture: 'ork11e_orks_reactive', rng_seed: 3, transition_to_phase: 8, steps: [] } as never) as unknown as { ctx: Obj; state: Obj };
  const ctx = run.ctx;
  const st = run.state;
  assert.equal(Number(st.meta.phase), 8);
  assert.equal(Number(st.meta.active_player), 1);
  ctx.seats = { ...ctx.seats, isAi: (p: number) => ai && p === 1 };
  const a: Obj = { type: 'USE_STRATAGEM', player: 1, stratagem_id: 'explosives', target_unit_id: 'U_PROSECUTORS_A' };
  if (context !== undefined) a.context = context;
  const r = dispatch(ctx as never, st as never, a as Action) as Obj;
  return { ok: !!r.success, error: r.error, result: r, tankbustasTouched: ((r.changes ?? []) as Obj[]).some((c) => String(c.path).startsWith('units.U_TANKBUSTAS_A.')) };
}

test('human seat: EXPLOSIVES with context.enemy_unit_id resolves against that enemy (the context is forwarded)', () => {
  const u = useExplosives(false, { enemy_unit_id: 'U_TANKBUSTAS_A' });
  assert.ok(u.ok, JSON.stringify(u.error));
  assert.ok(u.tankbustasTouched, `the Tankbustas take the EXPLOSIVES mortal wounds: ${JSON.stringify(u.result.changes).slice(0, 600)}`);
});

test('AI seat: the context is dropped, as ShootingPhase._process_use_stratagem (the effect has no enemy target)', () => {
  const u = useExplosives(true, { enemy_unit_id: 'U_TANKBUSTAS_A' });
  assert.ok(u.ok, JSON.stringify(u.error));
  assert.equal(u.tankbustasTouched, false, JSON.stringify(u.result).slice(0, 600));
});

test('no context: the same as before (nothing reaches the Tankbustas)', () => {
  const u = useExplosives(false);
  assert.ok(u.ok, JSON.stringify(u.error));
  assert.equal(u.tankbustasTouched, false);
});
