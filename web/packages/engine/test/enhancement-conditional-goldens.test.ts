// Orks / Custodes enhancements whose attack effect needs a specific board, through the REAL attack
// pipeline against Godot (session AI2): goldens fixtures/godot-{ork,custodes}-enhancement-conditional-
// goldens.json.gz from 40k/tools/parity/export_{ork,custodes}_enhancement_conditional_goldens.gd.
// Targetin' Gizmos (Big Mek embarked in the bearer wagon), Blitzboss (transport 5+ InSv vs AP -4),
// Dreadherder (walker within 3", offer used), Temperamental Shokka (selection-time D6 via the offer),
// Warphead (bearer killed, then the destruction step's Deadly Demise), Eagle's Eye (offer answered:
// 3+ InSv), Shroud of the Hidden Blade (bearer alone: Stealth), Boss Boomer (kept for exactness: its
// granted Warboss abilities are movement-window ones, no attack effect). Each case runs on the built
// board and on the baseline (bearer before the list build, no enhancement): the engine must
// reproduce Godot exactly on both (use calls, RNG draws, every result key, the Deadly Demise value
// and resolution), and for every enhancement but Boss Boomer at least one case must differ between
// the two boards: the strip check that proves the effect is exercised.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { GodotRng } from '../src/rng/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveDeadlyDemise } from '../src/damage/deadly-demise.ts';
import { getDeadlyDemiseValue } from '../src/abilities/unit.ts';
import { loadoutOf } from '../src/phases/fight/runtime.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import * as OE from '../src/codex/orks/enhancements.ts';
import * as CE from '../src/codex/custodes/enhancements.ts';
import { windowOffers as abWindowOffers } from '../src/codex/orks/abilities-activated.ts';
import { recording } from './support/attack-goldens.ts';

type Dict = { [k: string]: any };

const load = (f: string): Dict => parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))))) as Dict;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));
const NO_ATTACK_EFFECT = new Set(['boss_boomer']);

function run(board: Dict, c: Dict, ork: boolean): Dict {
  const s = cloneValue(board) as Dict;
  applyChanges(s as never, c.pokes as Change[]);
  const ctx = engineContextFor({ initialState: s } as never, { seeds: new SeedSource({ testModeSeed: c.use_seed, counter: 0 }) });
  const env = { ctx, state: s };
  const calls: Dict[] = [];
  for (const u of c.uses as Dict[]) {
    const offers = ork ? OE.windowOffers(env, u.player, u.window, cloneValue(u.ctx) as Dict) : CE.windowOffers(env, u.player, u.window, cloneValue(u.ctx) as Dict);
    if (offers.length === 0) { calls.push({ fn: 'window_offers', args: [u.player, u.window, u.ctx], result: [] }); continue; }
    const o = offers[0];
    const t = o.targets[0];
    const uctx = cloneValue(u.ctx) as Dict;
    if (t.secondary) uctx.secondary_id = String(t.secondary.options[0].id);
    if (t.variants) uctx.variant_id = String(t.variants[0].id);
    const r = ork ? OE.use(env, u.player, String(o.stratagem_id), String(t.unit_id), cloneValue(uctx) as Dict, (e2, p2, w2, x2) => abWindowOffers(e2, p2, w2, x2))
      : CE.useRuleOffer(env, u.player, String(o.stratagem_id), String(t.unit_id), cloneValue(uctx) as Dict);
    calls.push({ fn: 'use', args: [u.player, String(o.stratagem_id), String(t.unit_id), uctx], result: r });
    applyChanges(s as never, (r.diffs ?? []) as Change[]); // Godot's use applies its diffs in place
  }
  const aenv = createAttackEnv(ctx, s, loadoutOf(ctx));
  const rec = recording(new GodotRng(BigInt(c.seed)));
  const res = (c.action.type === 'SHOOT' ? resolveShoot(aenv, cloneValue(c.action) as Dict, s, rec.rng) : resolveMeleeAttacks(aenv, cloneValue(c.action) as Dict, s, rec.rng)) as Dict;
  const out: Dict = { calls, result: res };
  if (c.after_kill && res.success === true) {
    applyChanges(s as never, (res.diffs ?? []) as Change[]);
    const dd = getDeadlyDemiseValue(s as never, c.after_kill);
    out.dd_value = dd;
    if (dd !== '') out.deadly_demise = resolveDeadlyDemise(env, c.after_kill, dd, s, rec.rng);
  }
  out.rng = rec.calls;
  return out;
}

for (const [file, label, ork] of [['godot-ork-enhancement-conditional-goldens.json.gz', 'Orks', true], ['godot-custodes-enhancement-conditional-goldens.json.gz', 'Custodes', false]] as const) {
  test(`${label} conditional enhancement boards through the real attack pipeline match Godot, and each effect shows`, () => {
    const golden = load(file);
    const fails: string[] = [];
    let cases = 0;
    for (const e of golden.enhancements as Dict[]) {
      if (e.bearer === '') { fails.push(`${e.name}: no bearer`); continue; }
      let shown = 0;
      for (const c of e.cases as Dict[]) {
        cases++;
        for (const [side, board] of [['with', e.state], ['base', e.baseline]] as const) {
          const w = `${e.name} ${c.name} seed ${c.seed} [${side}]`;
          let mine: Dict;
          try { mine = run(board, c, ork); } catch (err) { fails.push(`${w}: threw ${String((err as Error).message).slice(0, 200)}`); continue; }
          const g = c[side];
          for (const k of new Set([...Object.keys(g), ...Object.keys(mine)])) {
            if (k === 'result') {
              for (const rk of new Set([...Object.keys(g.result), ...Object.keys(mine.result)])) if (canon(mine.result[rk]) !== canon(g.result[rk])) fails.push(`${w}: result.${rk} ts ${canon(mine.result[rk]).slice(0, 250)} vs godot ${canon(g.result[rk]).slice(0, 250)}`);
            } else if (canon(mine[k]) !== canon(g[k])) fails.push(`${w}: ${k} ts ${canon(mine[k]).slice(0, 250)} vs godot ${canon(g[k]).slice(0, 250)}`);
          }
        }
        const view = (x: Dict) => canon([x.calls, x.result?.dice, x.result?.diffs, x.dd_value ?? null, x.deadly_demise ?? null]);
        if (view(c.with) !== view(c.base)) shown++;
      }
      if (!NO_ATTACK_EFFECT.has(e.key) && shown === 0) fails.push(`${e.name}: no case differs from the baseline (effect not exercised)`);
    }
    assert.ok(cases > 20, `only ${cases} cases`);
    assert.deepEqual(fails, [], `${fails.length} problems over ${cases} cases:\n${fails.slice(0, 30).join('\n')}`);
  });
}
