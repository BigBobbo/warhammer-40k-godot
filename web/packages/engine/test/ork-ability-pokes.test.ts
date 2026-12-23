// The Codex: Orks (11e) datasheet abilities no other golden reaches with an
// effect (.llm/orks-parity-audit.md, the 7 test-less rows), poked onto the
// three codex rosters' board in Godot (tools/parity/export_ork_ability_pokes.gd,
// pattern of Z5's sm-sw-ability-pokes): Paired Krumpas (attack_mods),
// Speednob Support (conditional_lone_operative), Turbo Engine / Pulse Jet
// (Full Throttle's offer and use, and Pulse Jet after Turbo Engine), Mobbed
// (on_charge_move_ended, 10 and 13 models, seeds 1-4), Waaagh! Energy /
// Wurrboy (psyker levels, the Unstable Energies budget before and after a
// use). The port answers the same on Godot's own states. Godot's use() and
// on_charge_move_ended() apply their diffs; the replay applies them too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as C from '../src/codex/orks/abilities-combat.ts';
import * as A from '../src/codex/orks/abilities-activated.ts';
import * as AR from '../src/codex/orks/army-rules.ts';
import { enhPsykerLevel } from '../src/codex/orks/abilities-bridge.ts';
import { SeedSource } from '../src/rng/index.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-ork-ability-pokes.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}

test('poked Ork abilities (Paired Krumpas, Speednob Support, Turbo Engine / Pulse Jet, Mobbed, Waaagh! Energy / Wurrboy) answer as Godot', { skip: golden === null ? 'golden not exported' : false }, () => {
  const codex = registerCodexModules();
  const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() } });
  const effects = new Set<string>();
  let calls = 0;
  for (const c of (golden as Obj).cases as Obj[]) {
    const env: { -readonly [K in keyof HookEnv]: HookEnv[K] } = { ctx, state: cloneValue(c.state) }; // (state is swapped below)
    const S = (): Obj => env.state as Obj;
    const lvl = (u: Obj): number => enhPsykerLevel(env, u);
    for (const k of c.calls as Obj[]) {
      if (k.seed >= 0) ctx.seeds = new SeedSource({ testModeSeed: k.seed });
      const a = k.args as unknown[];
      let got: unknown;
      switch (k.fn) {
        case 'attack_mods': {
          const actor = S().units[a[0] as string];
          const w = (actor.meta.weapons as Obj[]).find((x) => String(x.name) === a[2]);
          got = C.attackMods(env, actor, S().units[a[1] as string], w as Obj, a[3] as boolean, {}, []);
          for (const s of ((got as Obj).sources ?? []) as Obj[]) effects.add(`${c.name}:${s.name}`);
          break;
        }
        case 'conditional_lone_operative':
          got = C.conditionalLoneOperative(env, S().units[a[0] as string]);
          if (got === true) effects.add(`${c.name}:lone_operative:${String(a[0])}`);
          break;
        case 'window_offers':
          got = A.windowOffers(env, a[0] as number, a[1] as string, cloneValue(a[2] as Obj));
          break;
        case 'use':
        case 'use_after_turbo': {
          if (k.fn === 'use') env.state = cloneValue(c.state);
          else env.state = cloneValue(c.state_after_turbo);
          got = A.use(env, a[0] as number, a[1] as string, a[2] as string, cloneValue(a[3] as Obj));
          if ((got as Obj).success) applyChanges(S(), (got as Obj).diffs as Change[]);
          effects.add(`${c.name}:${k.fn}:${String((a[3] as Obj).variant_id)}`);
          break;
        }
        case 'engine_of':
          got = C.engineOf(S(), a[0] as string);
          break;
        case 'on_charge_move_ended':
          got = A.onChargeMoveEnded(env, a[0] as string);
          applyChanges(S(), got as Change[]);
          if ((got as Change[]).length > 0) effects.add(`${c.name}:battle_shocked`);
          break;
        case 'psyker_level':
          got = AR.psykerLevel(S().units[a[0] as string], lvl);
          break;
        case 'is_budgeted_psyker':
          got = AR.isBudgetedPsyker(S().units[a[0] as string]);
          break;
        case 'can_use_psychic':
        case 'can_use_psychic_after':
          got = AR.canUsePsychic(S(), a[0] as string, a[1] as string, lvl);
          break;
        case 'record_psychic_use':
          got = AR.recordPsychicUse(env, S(), a[0] as string, a[1] as string, lvl);
          applyChanges(S(), got as Change[]);
          break;
        default:
          assert.fail(`unknown call ${String(k.fn)}`);
      }
      assert.deepEqual(norm(got), norm(k.result), `${c.name}: ${k.fn}(${JSON.stringify(a)}) seed ${k.seed}`);
      calls += 1;
    }
  }
  assert.equal(calls, 59);
  // The effects the golden actually exercises (a silent fixture change would drop them).
  for (const e of ['paired_krumpas:Paired Krumpas', 'speednob_near:lone_operative:U_WARTRAKKS_A', 'full_throttle:use:turbo', 'full_throttle:use:pulse',
    'full_throttle:use_after_turbo:pulse', 'mobbed_10:battle_shocked', 'mobbed_13:battle_shocked']) assert.ok(effects.has(e), e);
  assert.ok(!effects.has('paired_krumpas_off:Paired Krumpas') && !effects.has('speednob_far:lone_operative:U_WARTRAKKS_A'), 'and not without the ability / out of range');
});
