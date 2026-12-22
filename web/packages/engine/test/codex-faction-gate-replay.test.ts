// factionGated (codex/common.ts, registerCodexModules): every hook of the Orks,
// Adeptus Custodes and Space Marines / Space Wolves modules is skipped when its
// faction cannot be in the game. Exactness over the recorded corpus
// (test/fixtures/replay, replay-extra, replay-astartes), each game replayed once:
//  - a faction NOT in the game: every skipped call is also run UNGATED on the
//    same env, and its answer must be what the skip returns under the hook's
//    kind (skippedValue: no items / false / true / the folded argument / 0 /
//    undefined) — and, at the CodexHooks.results sites and the call-site
//    fallbacks, what the site reads — without drawing from the shared seed
//    counter or writing through env.tx; the replay itself must end exactly as
//    without the probe;
//  - a faction in the game: none of its calls is ever skipped.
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
import { FACTION_GATED_MODULES, FACTION_GATE_ALLOW, registerCodexModules } from '../src/codex/register.ts';
import { ADEPTUS_ASTARTES, ADEPTUS_CUSTODES, GATED_FACTION, ORKS, UNGATED, factionInGame, jsonEqual } from '../src/codex/common.ts';
import type { FactionId } from '../src/codex/common.ts';

type Impl = (env: any, ...a: any[]) => unknown;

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

/** The `first` hooks above: the script whose implementation is the hook's last (the fallback is exact only for it). */
const SITE_FALLBACK_LAST: Partial<Record<string, string>> = {
  fervour_bonus: 'SWAbilities11e',
  attack_grants: 'SMCodex11e',
  melee_lance_source: 'SWDetachments11e',
  reroll_damage: 'SMAbilitiesC',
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
  /** Per faction keyword: calls skipped (checked ungated) and calls run. */
  skipped: Map<string, number>;
  ran: Map<string, number>;
  byHook: Map<string, number>;
  bad: string[];
}
const newProbe = (): Probe => ({ skipped: new Map(), ran: new Map(), byHook: new Map(), bad: [] });
const bump = (m: Map<string, number>, k: string): void => void m.set(k, (m.get(k) ?? 0) + 1);
/** One entry per (implementation, failure kind), with its first example. */
const note = (probe: Probe, what: string, example: string): void => {
  if (!probe.bad.some((b) => b.startsWith(`${what} `))) probe.bad.push(`${what} ${example}`);
};

/** registerCodexModules on a registry whose factionGated impls also run ungated (and check) whenever they skip. */
function probedCodex(probe: Probe): CodexHooks {
  const codex = new CodexHooks();
  const register = codex.register.bind(codex);
  (codex as any).register = (name: HookName, impl: Impl, source: string) => {
    const ungated = UNGATED.get(impl) as Impl | undefined;
    const faction = GATED_FACTION.get(impl);
    // forFaction-gated hooks (on_phase_transition, …) are proved by codex-faction-gate.test.ts.
    if (ungated === undefined || faction === undefined) return register(name as never, impl as never, source);
    const probed: Impl = (env, ...a) => {
      const out = impl(env, ...a);
      if (factionInGame(env.state, faction)) {
        bump(probe.ran, faction.keyword);
        return out;
      }
      bump(probe.skipped, faction.keyword);
      bump(probe.byHook, `${faction.keyword}:${name}`);
      let raw: unknown;
      // A skipped call must not have drawn from the shared seed counter either (Godot's make_rng):
      // the ungated run's draws are undone so the probed replay stays the gated one.
      const seeds = env.ctx.seeds;
      const counter = seeds.counter;
      // Nor written through the dispatch's transaction (a hook writing state as a side effect).
      const tx = env.tx as { batches: unknown[]; events: unknown[] } | undefined;
      const txMark = tx ? tx.batches.length + tx.events.length : 0;
      try {
        raw = ungated(env, ...a);
        if (tx && tx.batches.length + tx.events.length !== txMark) note(probe, `${source} ${name}: skipped, ungated writes through env.tx`, String(tx.batches.length + tx.events.length - txMark));
      } catch (e) {
        note(probe, `${source} ${name}: ungated throws`, String(e).slice(0, 200));
        return out;
      } finally {
        if (seeds.counter !== counter) note(probe, `${source} ${name}: skipped, ungated draws RNG`, String(seeds.counter - counter));
        seeds.counter = counter;
      }
      if (!sameAsSkipped(name, raw, a)) note(probe, `${source} ${name}: skipped, ungated says`, JSON.stringify(raw)?.slice(0, 200) ?? 'undefined');
      return out;
    };
    return register(name as never, probed as never, source);
  };
  registerCodexModules(codex);
  // A call-site fallback is exact only for the hook's LAST implementation (first / pipe: a skipped answer
  // must not let a later implementation's answer through instead).
  for (const name of Object.keys(SITE_FALLBACK_LAST) as HookName[]) {
    const impls = (codex as any).sources(name) as string[];
    assert.ok(impls.length > 0 && SITE_FALLBACK_LAST[name] !== undefined && impls.at(-1)!.startsWith(SITE_FALLBACK_LAST[name]!), `${name}: the fallback's implementation is not the last (${impls.join(', ')})`);
  }
  return codex;
}

function run(dir: URL, file: string, codex?: CodexHooks): ReplayReport {
  const source = toReplaySource(readReplayFile(fileURLToPath(new URL(file, dir))) as { [k: string]: unknown }, file);
  return replay(source, { mode: 'engine', ctx: engineContextFor(source, codex ? { codex } : {}), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
}

const summary = (r: ReplayReport) => ({ status: r.status, actions: r.actionsReplayed, phases: r.phaseChangesMatched, stop: r.stop ? `${r.stop.reason}@${r.stop.index}` : null });

const FACTIONS: readonly FactionId[] = [ORKS, ADEPTUS_CUSTODES, ADEPTUS_ASTARTES];

test('every Orks / Adeptus Custodes / Space Marines / Space Wolves module is faction-gated', () => {
  assert.deepEqual([...new Set(FACTION_GATED_MODULES.values())].map((f) => f.keyword).sort(), FACTIONS.map((f) => f.keyword).sort());
  assert.ok(FACTION_GATED_MODULES.size >= 8);
});

const DIRS = ['replay', 'replay-extra', 'replay-astartes'].map((d) => new URL(`./fixtures/${d}/`, import.meta.url));
const total = newProbe();
for (const dir of DIRS) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort()) {
    test(`faction gates exact: ${file}`, () => {
      const source = toReplaySource(readReplayFile(fileURLToPath(new URL(file, dir))) as { [k: string]: unknown }, file);
      const absent = FACTIONS.filter((f) => !factionInGame(source.initialState as never, f)).map((f) => f.keyword);
      const probe = newProbe();
      const r = run(dir, file, probedCodex(probe));
      for (const [k, v] of probe.skipped) total.skipped.set(k, (total.skipped.get(k) ?? 0) + v);
      for (const [k, v] of probe.byHook) total.byHook.set(k, (total.byHook.get(k) ?? 0) + v);
      assert.deepEqual(probe.bad, []);
      for (const f of FACTIONS) {
        if (absent.includes(f.keyword)) assert.equal(probe.ran.get(f.keyword) ?? 0, 0, `${file}: ${f.keyword} is not in the game, yet its gated hooks ran`);
        else assert.equal(probe.skipped.get(f.keyword) ?? 0, 0, `${file}: ${f.keyword} is in the game, yet its gated hooks skipped`);
      }
      assert.deepEqual(summary(r), summary(run(dir, file)));
    });
  }
}

test('faction gates: the corpus exercised the skips of every faction', () => {
  console.log(`skipped calls: ${JSON.stringify(Object.fromEntries(total.skipped))} over ${total.byHook.size} hooks: ${[...total.byHook].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  for (const f of FACTIONS) assert.ok((total.skipped.get(f.keyword) ?? 0) > 1000, `${f.keyword}: ${total.skipped.get(f.keyword) ?? 0}`);
  // Every allow-listed Orks / Custodes hook is proven on at least 100 skipped calls.
  for (const [kw, names] of FACTION_GATE_ALLOW) for (const n of names) assert.ok((total.byHook.get(`${kw}:${n}`) ?? 0) >= 100, `${kw}:${n} skipped only ${total.byHook.get(`${kw}:${n}`) ?? 0} times in the corpus`);
});
