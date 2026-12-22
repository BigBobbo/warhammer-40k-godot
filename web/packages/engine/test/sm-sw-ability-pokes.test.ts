// Space Marines / Space Wolves datasheet abilities no fixture carries (session Z5,
// .llm/sm-sw-parity-audit.md): Angel's Wrath, Close-quarters Firestorm, Full-throttle Assault,
// Calgar's Champion, Grav-chutes, Battle Lust, Murder-maker. Oracle:
// test/fixtures/godot-sm-sw-ability-pokes.json.gz (40k/tools/parity/export_sm_sw_ability_pokes.gd):
// each ability poked onto real fixture units (the recorded state diffs, applied here as they
// are), with and without it, the target as placed and moved next to the actor, and the answers
// of the Godot functions that read it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { loadSave, sanitizeForJson } from '../src/state/index.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as A from '../src/codex/space_marines/abilities-a-core.ts';
import * as B from '../src/codex/space_marines/abilities-b.ts';
import * as C from '../src/codex/space_marines/abilities-c.ts';
import * as W from '../src/codex/space_wolves/abilities-core.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { phaseCtx } from './support/sm11e.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

const GOLDEN = new URL('./fixtures/godot-sm-sw-ability-pokes.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

/** JSON-normalised (Godot 3.0 == JS 3; key order ignored). */
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const out: Obj = {};
    for (const k of Object.keys(v as Obj).sort()) out[k] = norm((v as Obj)[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}

function answers(env: HookEnv, slug: string, aid: string, tid: string): Obj {
  const s = env.state;
  const a = s.units[aid];
  const t = s.units[tid];
  switch (slug) {
    case 'angels_wrath':
      return { 'A.roll_bonus': A.rollBonus(s, aid) };
    case 'close_quarters_firestorm':
      return { 'B.attack_mods.melee': B.attackMods(env, a, t, {}, true), 'B.attack_mods.ranged': B.attackMods(env, a, t, {}, false) };
    case 'full_throttle_assault':
    case 'calgars_champion':
      return { 'C.attack_mods.melee': C.attackMods(env, a, t, {}, true), 'C.attack_mods.ranged': C.attackMods(env, a, t, {}, false) };
    case 'grav_chutes':
      return { 'C.grants_deep_strike': C.grantsDeepStrike(env, a) };
    case 'battle_lust':
      return { 'W.attack_mods.melee': W.attackMods(env, a, t, {}, true), 'W.attack_mods.ranged': W.attackMods(env, a, t, {}, false) };
    case 'murder_maker':
      return { 'W.fod_rule.actor': W.fodRule(s, aid, 0), 'W.fod_rule.target': W.fodRule(s, tid, 0) };
  }
  throw new Error(`unknown slug ${slug}`);
}

const bySlug = new Map<string, Obj[]>();
for (const c of (golden?.cases ?? []) as Obj[]) bySlug.set(c.slug, [...(bySlug.get(c.slug) ?? []), c]);
const saves = new Map<string, Obj>();
function save(file: string): Obj {
  let s = saves.get(file);
  if (s === undefined) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${file}`, REPO_40K)), { codec: nodeGzipCodec });
    assert.ok(r.ok, file);
    s = sanitizeForJson((r as Obj).state) as Obj;
    saves.set(file, s);
  }
  return s;
}

for (const [slug, cases] of bySlug) {
  test(`SM / SW ability pokes: ${slug} (${cases.length} cases) answers like Godot`, () => {
    const ctx = phaseCtx();
    const bad: string[] = [];
    let live = 0;
    for (const c of cases) {
      const state = cloneValue(save(c.fixture));
      applyStateChanges(state, cloneValue(c.pokes));
      const got = answers({ ctx, state }, slug, c.actor, c.target);
      for (const k of Object.keys(c.answers)) {
        if (JSON.stringify(norm(got[k])) !== JSON.stringify(norm(c.answers[k]))) bad.push(`${c.fixture} ${c.actor} -> ${c.target} ${c.variant} ability=${c.with_ability} ${k}: TS ${JSON.stringify(got[k]).slice(0, 200)} != Godot ${JSON.stringify(c.answers[k]).slice(0, 200)}`);
      }
      if (c.with_ability && JSON.stringify(c.answers) !== JSON.stringify(cases.find((x) => x.fixture === c.fixture && x.actor === c.actor && x.variant === c.variant && !x.with_ability)?.answers)) live++;
    }
    assert.deepEqual(bad.slice(0, 8), [], `${bad.length} of ${cases.length} cases differ`);
    assert.ok(live > 0, `${slug}: the ability changes some answer`);
    console.log(`${slug}: ${cases.length} cases, ${live} where the ability changes the answer`);
  });
}

test('SM / SW ability pokes: every spec has cases', { skip: golden === null ? 'golden not exported' : false }, () => {
  assert.deepEqual([...bySlug.keys()].sort(), (golden!.specs as unknown[][]).map((s) => String(s[0])).sort());
});
