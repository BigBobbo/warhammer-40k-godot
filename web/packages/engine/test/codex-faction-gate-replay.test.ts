// factionGated (codex/common.ts, registerCodexModules): every hook of the
// Space Marines / Space Wolves modules is skipped when no Adeptus Astartes
// army or unit can be in the game. Exactness over the recorded corpus:
//  - games WITHOUT the faction (test/fixtures/replay, replay-extra: Orks,
//    Custodes, codex-free): every skipped call is also run UNGATED on the same
//    env, and its answer must be what the skip returns under the hook's kind
//    (skippedValue: no items / false / true / the folded argument / 0 /
//    undefined) — and, at the CodexHooks.results sites, what the site reads —
//    without drawing from the shared seed counter;
//    the replay itself must end exactly as with the gate probe-free;
//  - games WITH the faction (replay-astartes): no call is ever skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readReplayFile } from '../src/replay/cli.ts';
import { engineContextFor, replay, toReplaySource } from '../src/replay/index.ts';
import type { ReplayReport } from '../src/replay/index.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { CodexHooks, HOOK_SPECS } from '../src/codex/hooks.ts';
import type { HookName, HookSpec } from '../src/codex/hooks.ts';
import { FACTION_GATED_MODULES, registerCodexModules } from '../src/codex/register.ts';
import { ADEPTUS_ASTARTES, UNGATED, factionInGame, jsonEqual } from '../src/codex/common.ts';

type Impl = (env: any, ...a: any[]) => unknown;
/** The other faction gates (forFaction: Orks, Custodes) are proved by codex-faction-gate.test.ts. */
const OTHER_FACTIONS = /^(Ork|Custodes)/;

/** Hooks read raw through CodexHooks.results (effects/query.ts, movement/advance.ts): what the site makes of an answer. */
const RESULTS_SITES: Partial<Record<string, (v: unknown) => boolean>> = {
  defence_mods_now: (v) => v === null || v === undefined || typeof v !== 'object' || Object.keys(v as object).length === 0,
  ap_worsen: (v) => Math.trunc(Number(v ?? 0)) === 0,
  damage_minus: (v) => Math.trunc(Number(v ?? 0)) === 0,
  advance_roll_bonus: (v) => Math.trunc(Number(v ?? 0)) === 0,
};

/**
 * `first` hooks whose neutral Godot did not give (the call site supplies the
 * codex-free value when every implementation answers undefined) and the `pipe`
 * hook: the answers the sites treat exactly like a skipped (undefined) one.
 * Each gated implementation here is the hook's LAST (checked below), so a
 * skipped answer cannot let a later implementation's answer through instead.
 */
const SITE_FALLBACKS: Partial<Record<string, (v: unknown, args: readonly unknown[]) => boolean>> = {
  // charge/phase.ts:625 `?? { bonus: 0, source: '' }`, movement/advance.ts:208 `?? { bonus: 0 }` (reads .bonus only)
  fervour_bonus: (v) => jsonEqual(v, { bonus: 0, source: '' }),
  // attack/ranged.ts:754 `?? { lethal: '', sustained: 0, strength: 0, sources: [] }`
  attack_grants: (v) => jsonEqual(v, { lethal: '', sustained: 0, strength: 0, sources: [] }),
  // attack/melee.ts:602 `str(… ?? '')`
  melee_lance_source: (v) => v === '',
  // damage/allocation-11e.ts:96 `?? r` (the roll handed in)
  reroll_damage: (v, a) => jsonEqual(v, a[0]),
  // pipe when = note: an empty note leaves the damage alone, and both sites (allocation-11e.ts:189, overwatch.ts:253) skip it
  allocated_damage: (v) => v === undefined || v === null || ((v as Record<string, unknown>).note ?? '') === '',
};

/** True when `raw` (the ungated answer) combines exactly like the skipped one under hook `name`'s kind. */
function sameAsSkipped(name: HookName, raw: unknown, args: readonly unknown[]): boolean {
  const spec = HOOK_SPECS[name] as HookSpec;
  const site = RESULTS_SITES[name];
  if (site !== undefined && !site(raw)) return false;
  const fallback = SITE_FALLBACKS[name];
  if (fallback !== undefined && (raw === undefined || fallback(raw, args))) return true;
  switch (spec.kind) {
    case 'each':
    case 'concat':
    case 'accumulate':
      return !Array.isArray(raw) || raw.length === 0;
    case 'any':
      return !raw;
    case 'all':
      return !!raw;
    case 'fold':
      return jsonEqual(raw, args[spec.foldArg ?? 0]);
    case 'sum':
      return Number(raw) === 0;
    case 'min_positive':
      return Math.trunc(Number(raw ?? 0)) === 0;
    case 'pipe':
      return raw === undefined || raw === null;
    default: // first
      return raw === undefined || jsonEqual(raw, spec.neutral);
  }
}

interface Probe {
  skipped: number;
  ran: number;
  byHook: Map<string, number>;
  bad: string[];
}

/** registerCodexModules on a registry whose faction-gated impls also run ungated (and check) whenever they skip. */
function probedCodex(probe: Probe): CodexHooks {
  const codex = new CodexHooks();
  const register = codex.register.bind(codex);
  (codex as any).register = (name: HookName, impl: Impl, source: string) => {
    const ungated = UNGATED.get(impl) as Impl | undefined;
    if (ungated === undefined || OTHER_FACTIONS.test(source)) return register(name as never, impl as never, source);
    const probed: Impl = (env, ...a) => {
      const out = impl(env, ...a);
      if (factionInGame(env.state, ADEPTUS_ASTARTES)) {
        probe.ran += 1;
        return out;
      }
      probe.skipped += 1;
      probe.byHook.set(name, (probe.byHook.get(name) ?? 0) + 1);
      let raw: unknown;
      // A skipped call must not have drawn from the shared seed counter either (Godot's make_rng):
      // the ungated run's draws are undone so the probed replay stays the gated one.
      const seeds = env.ctx.seeds;
      const counter = seeds.counter;
      try {
        raw = ungated(env, ...a);
      } catch (e) {
        if (probe.bad.length < 20) probe.bad.push(`${source} ${name}: ungated throws ${String(e).slice(0, 200)}`);
        return out;
      } finally {
        if (seeds.counter !== counter && probe.bad.length < 20) probe.bad.push(`${source} ${name}: skipped, ungated draws ${seeds.counter - counter} RNG`);
        seeds.counter = counter;
      }
      if (!sameAsSkipped(name, raw, a) && probe.bad.length < 20) probe.bad.push(`${source} ${name}: skipped, ungated says ${JSON.stringify(raw)?.slice(0, 200)}`);
      return out;
    };
    return register(name as never, probed as never, source);
  };
  registerCodexModules(codex);
  for (const name of Object.keys(SITE_FALLBACKS) as HookName[]) {
    const last = codex.sources(name).at(-1) ?? '';
    assert.ok(!OTHER_FACTIONS.test(last), `${name}: the gated implementation is not the last (${codex.sources(name).join(', ')})`);
  }
  return codex;
}

function run(dir: URL, file: string, codex?: CodexHooks): ReplayReport {
  const source = toReplaySource(readReplayFile(fileURLToPath(new URL(file, dir))) as { [k: string]: unknown }, file);
  return replay(source, { mode: 'engine', ctx: engineContextFor(source, codex ? { codex } : {}), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
}

const summary = (r: ReplayReport) => ({ status: r.status, actions: r.actionsReplayed, phases: r.phaseChangesMatched, stop: r.stop ? `${r.stop.reason}@${r.stop.index}` : null });

test('every Space Marines / Space Wolves module is faction-gated', () => {
  assert.equal(FACTION_GATED_MODULES.size, 4);
  for (const f of FACTION_GATED_MODULES.values()) assert.equal(f, ADEPTUS_ASTARTES);
});

const DIRS = [new URL('./fixtures/replay/', import.meta.url), new URL('./fixtures/replay-extra/', import.meta.url)];
const total: Probe = { skipped: 0, ran: 0, byHook: new Map(), bad: [] };
for (const dir of DIRS) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort()) {
    test(`faction gate exact without Adeptus Astartes: ${file}`, () => {
      const probe: Probe = { skipped: 0, ran: 0, byHook: new Map(), bad: [] };
      const r = run(dir, file, probedCodex(probe));
      total.skipped += probe.skipped;
      for (const [k, v] of probe.byHook) total.byHook.set(k, (total.byHook.get(k) ?? 0) + v);
      assert.deepEqual(probe.bad, []);
      assert.equal(probe.ran, 0, `${file}: an Adeptus Astartes game? (gated hooks ran)`);
      assert.deepEqual(summary(r), summary(run(dir, file)));
    });
  }
}

test('faction gate: the corpus exercised the skips', () => {
  console.log(`skipped calls: ${total.skipped} over ${total.byHook.size} hooks: ${[...total.byHook].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  assert.ok(total.skipped > 1000 && total.byHook.size >= 20, `${total.skipped} / ${total.byHook.size}`);
});

const ASTARTES = new URL('./fixtures/replay-astartes/', import.meta.url);
for (const file of readdirSync(ASTARTES).filter((f) => f.endsWith('.json.gz')).sort()) {
  test(`faction gate never skips in an Adeptus Astartes game: ${file}`, () => {
    const probe: Probe = { skipped: 0, ran: 0, byHook: new Map(), bad: [] };
    run(ASTARTES, file, probedCodex(probe));
    assert.equal(probe.skipped, 0, `${file}: skipped ${[...probe.byHook.keys()].join(', ')}`);
    assert.ok(probe.ran > 0);
  });
}
