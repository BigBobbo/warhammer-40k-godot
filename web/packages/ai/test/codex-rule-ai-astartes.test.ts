// The AI's free rule-card pick (decide_window_stratagem, AIDecisionMaker.gd:26951-26985:
// Ork, Custodes, Space Wolves, SM A, SM B .ai_decide, first non-empty wins) through
// defaultWindowCodexAi().ruleDeciders — the Space Wolves / Space Marines entries are the
// engine ports (RULE_AI, src/reactive/codex/astartes.ts), not NotPortedError guards.
// Oracle: the engine's godot-sm11e-ai-decide-goldens (40k/tools/parity/
// export_sm11e_ai_decide_goldens.gd): Godot's pick is the first non-empty of sw, a, b.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadSave, sanitizeForJson } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { CODEX_MODULES, CodexHooks, registerCodexModules } from '@w40k/engine/codex';
import { PhaseRegistry } from '@w40k/engine/core';
import { createContext } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { defaultWindowCodexAi, RULE_AI } from '../src/reactive/codex-ai.ts';
import type { AiContext } from '../src/context.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const GOLD = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL('../../engine/test/fixtures/godot-sm11e-ai-decide-goldens.json.gz', import.meta.url))))));

/** 40k/tests/saves/<name>.w40ksave (the Godot test fixture), in the engine's canonical (sanitized) form. */
function loadFixture(name: string): Obj {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`fixture ${name}: ${JSON.stringify(r)}`);
  return sanitizeForJson(r.state) as Obj;
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Obj).sort();
    const kb = Object.keys(b as Obj).sort();
    return same(ka, kb) && ka.every((k) => same((a as Obj)[k], (b as Obj)[k]));
  }
  return a === b;
}

test('RULE_AI: the Space Wolves and Space Marines rule choosers are ported (no guard)', () => {
  for (const name of ['SWDetachments11e', 'SMDetachmentsA', 'SMDetachmentsB']) assert.ok(RULE_AI.has(name), `${name} in RULE_AI`);
});

test('ruleDeciders: Godot pick on every SM / SW golden window case (SHADOW MASTERS included)', () => {
  const ai = defaultWindowCodexAi();
  const engine = createContext({ registry: new PhaseRegistry(), data: { loadout: nodeLoadoutContext() }, codex: registerCodexModules(new CodexHooks(), [...CODEX_MODULES]) });
  let cases = 0;
  let picks = 0;
  let shadow = 0;
  const bad: string[] = [];
  for (const fx of GOLD.fixtures as Obj[]) {
    if ((fx.cases as Obj[]).length === 0) continue;
    const base = loadFixture(fx.fixture);
    for (const p of Object.keys(fx.set_detachments ?? {})) {
      base.factions[p].detachments = [...fx.set_detachments[p]];
      base.factions[p].detachment = fx.set_detachments[p][0];
    }
    for (const c of fx.cases as Obj[]) {
      const state: Obj = structuredClone(base);
      state.meta.phase = c.phase;
      state.meta.active_player = c.active_player;
      if (c.move) for (const gid of c.move.unit_ids as string[]) for (const m of state.units[gid]?.models ?? []) if (m.alive !== false && m.position != null) m.position = { x: c.move.x, y: c.move.y };
      const ctxAi = { engine, gameState: { state } } as unknown as AiContext;
      let got: Obj = {};
      for (const decide of ai.ruleDeciders) {
        got = decide(ctxAi, c.player, c.window, c.offers, c.ctx);
        if (Object.keys(got).length > 0) break;
      }
      const want = [c.sw, c.a, c.b].find((d: Obj) => Object.keys(d).length > 0) ?? {};
      cases += 1;
      if (Object.keys(want).length > 0) picks += 1;
      if (want.stratagem_id === 'sm11e_rule_shadow_masters') shadow += 1;
      if (!same(got, want)) bad.push(`${fx.fixture}/${fx.variant} P${c.player} ${c.window} ${c.ctx.unit_id ?? ''}: TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
    }
  }
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} of ${cases} differ`);
  assert.ok(cases >= 50 && picks >= 25 && shadow >= 5, `${cases} cases, ${picks} picks, ${shadow} SHADOW MASTERS`);
});
