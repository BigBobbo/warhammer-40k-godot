// Sneaky Surprise (Kommandos): the unit cannot be targeted by Fire Overwatch.
// Godot RulesEngine.snap_shooting_targets_11e (RulesEngine.gd:1526) skips a
// candidate whose UnitAbilityManager.has_sneaky_surprise is true; the web copy
// is src/attack/overwatch.ts snapShootingTargets11e (hasSneakySurprise).
// Driven through the real end-of-Movement FIRE OVERWATCH window: the
// cus11e_c5_reactive board, where the reacting Custodes' Caladius may snap-shoot
// the active player's Gretchin. The Gretchin carry the ability in the B case
// (no shipped army file has a Kommandos unit with it; the check reads only the
// ability name, as Godot's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { createContext } from '../src/engine/context.ts';
import type { WindowDecider } from '../src/engine/context.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { snapShootingTargets11e } from '../src/attack/overwatch.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

type Obj = { [k: string]: any };

function run(sneaky: boolean): { snap: string[]; offered: string[]; asked: number; s: Obj; cpBefore: number } {
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_c5_reactive.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok);
  const s: Obj = cloneValue(r.state);
  const active = Number(s.meta.active_player);
  const reactor = 3 - active;
  s.meta.phase = Phase.MOVEMENT;
  if (sneaky) s.units.U_GRETCHIN_C.meta.abilities.push({ name: 'Sneaky Surprise', type: 'Datasheet', description: 'This unit cannot be targeted by the Fire Overwatch Stratagem.' });
  let asked = 0;
  const offered: string[] = [];
  // The reacting player always asks for the Caladius to snap-shoot the Gretchin.
  const windowDecider: WindowDecider = {
    decide(win, offers) {
      const fo = (offers as Obj[]).find((o) => o.stratagem_id === 'fire_overwatch_11e');
      if (win.window_id !== 'movement_phase_end' || fo === undefined || asked > 0) return { use: false };
      for (const t of fo.targets as Obj[]) for (const o of (t.secondary?.options ?? []) as Obj[]) offered.push(`${t.unit_id}->${o.id}`);
      asked++;
      return { use: true, stratagem_id: 'fire_overwatch_11e', target_unit_id: 'U_CALADIUS_A', context: { secondary_id: 'U_GRETCHIN_C' } };
    },
  };
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: 515 }), settings: { autoAllocateWounds: false }, seats: { isAi: (p: number) => p === reactor, networked: false }, windowDecider });
  ctx.stratagemRules = liveStratagemRules(ctx);
  const snap = snapShootingTargets11e(createAttackEnv(ctx, cloneValue(s), loadoutCtx()), 'U_CALADIUS_A', cloneValue(s)).map((t) => String(t.unit_id));
  const cpBefore = Number(s.players[String(reactor)].cp);
  assert.ok(startPhase(ctx, s).success);
  const end = dispatch(ctx, s, { type: 'END_MOVEMENT', player: active });
  assert.ok(end.success, end.error);
  return { snap, offered, asked, s, cpBefore };
}

const aliveGretchin = (s: Obj): number => (s.units.U_GRETCHIN_C.models as Obj[]).filter((m) => m.alive !== false).length;

test('control: without Sneaky Surprise the Caladius may FIRE OVERWATCH the Gretchin (CP spent, the defender allocates)', () => {
  const { snap, offered, asked, s, cpBefore } = run(false);
  assert.deepEqual(snap, ['U_GRETCHIN_C'], 'the Gretchin are the Caladius\'s snap-shooting target');
  assert.ok(offered.includes('U_CALADIUS_A->U_GRETCHIN_C'), `the window offers Caladius -> Gretchin ${JSON.stringify(offered)}`);
  assert.equal(asked, 1);
  assert.ok(Number(s.players['2'].cp) < cpBefore, 'FIRE OVERWATCH paid');
  assert.equal(Number(s.meta.phase), Phase.MOVEMENT, 'the phase waits for the Gretchin player to allocate the snap-shot wounds');
});

test('Sneaky Surprise: the unit is never a FIRE OVERWATCH snap-shooting target', () => {
  const { snap, offered, asked, s, cpBefore } = run(true);
  assert.deepEqual(snap, [], 'RulesEngine.snap_shooting_targets_11e skips the Sneaky Surprise unit');
  assert.ok(!offered.some((o) => o.endsWith('->U_GRETCHIN_C')), `no FIRE OVERWATCH offer names the Gretchin ${JSON.stringify(offered)}`);
  assert.equal(asked, 1, 'the window still opened (other targets exist)');
  assert.equal(Number(s.players['2'].cp), cpBefore, 'the request to snap-shoot them is refused: no CP spent');
  assert.equal(aliveGretchin(s), 10, 'the Gretchin are untouched');
  assert.equal(Number(s.meta.phase), Phase.SHOOTING, 'nothing to allocate: the game moves on to the Shooting phase');
});
