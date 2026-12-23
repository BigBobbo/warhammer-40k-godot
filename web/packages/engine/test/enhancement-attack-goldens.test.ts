// Every Orks + Adeptus Custodes enhancement through the REAL attack pipeline against Godot (session
// AI2): goldens fixtures/godot-{ork,custodes}-enhancement-attack-goldens.json.gz from
// 40k/tools/parity/export_{ork,custodes}_enhancement_attack_goldens.gd (boards and bearers of the
// enhancement goldens; cases from tools/parity/enh_attack_cases.gd: own shooting per ranged weapon,
// own fight per component and melee weapon with and without a charge, the group shot and fought by a
// P2 unit). Each case pokes the built board, then runs the engine's own attack path
// (createAttackEnv with the game's loadout, resolveShoot / resolveMeleeAttacks, the engine context's
// codex hooks) with the same seeded RNG, and must reproduce Godot's RulesEngine result exactly:
// every RNG draw, success, dice, diffs, log_text and every other result key. A bonus the hook
// functions compute but the attack path never applies (Z1 9323921be) fails here.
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
import { loadoutOf } from '../src/phases/fight/runtime.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { recording } from './support/attack-goldens.ts';

type Dict = { [k: string]: any };

const load = (f: string): Dict => parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))))) as Dict;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));

for (const [file, label, minCases] of [['godot-ork-enhancement-attack-goldens.json.gz', 'Orks', 400], ['godot-custodes-enhancement-attack-goldens.json.gz', 'Custodes', 350]] as const) {
  test(`${label} enhancements through the real attack pipeline match Godot`, () => {
    const golden = load(file);
    const fails: string[] = [];
    let cases = 0;
    let draws = 0;
    for (const e of golden.enhancements as Dict[]) {
      for (const c of e.cases as Dict[]) {
        cases++;
        const w = `${e.name} (${e.key}) ${c.name}`;
        const s = cloneValue(e.state) as Dict;
        applyChanges(s as never, c.pokes as Change[]);
        const ctx = engineContextFor({ initialState: s } as never, { seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) });
        const env = createAttackEnv(ctx, s, loadoutOf(ctx));
        const rec = recording(new GodotRng(BigInt(c.seed)));
        let res: Dict;
        try {
          res = (c.action.type === 'SHOOT' ? resolveShoot(env, cloneValue(c.action) as Dict, s, rec.rng) : resolveMeleeAttacks(env, cloneValue(c.action) as Dict, s, rec.rng)) as Dict;
        } catch (err) {
          fails.push(`${w}: threw ${String((err as Error).message).slice(0, 200)}`);
          continue;
        }
        draws += rec.calls.length;
        if (canon(rec.calls) !== canon(c.rng)) fails.push(`${w}: draws ts ${canon(rec.calls).slice(0, 200)} vs godot ${canon(c.rng).slice(0, 200)}`);
        for (const k of new Set([...Object.keys(c.result), ...Object.keys(res)])) {
          if (canon(res[k]) !== canon(c.result[k])) fails.push(`${w}: ${k} ts ${canon(res[k]).slice(0, 300)} vs godot ${canon(c.result[k]).slice(0, 300)}`);
        }
      }
    }
    assert.ok(cases >= minCases, `only ${cases} cases`);
    assert.deepEqual(fails, [], `${fails.length} mismatches over ${cases} cases (${draws} draws):\n${fails.slice(0, 30).join('\n')}`);
  });
}
