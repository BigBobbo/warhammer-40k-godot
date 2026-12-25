// Checklist 1.4: engine/context, codex/hooks, engine/events (phases/state: phase-state.test.ts).
//   * "no hooks registered" smoke test: every one of the generated codex hooks
//     answers its neutral value, and the core pipeline behaves exactly as with
//     no hooks at all;
//   * the generated hook manifest matches the Godot sources (every cited
//     file:line really calls / defines that name) and is up to date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { CodexHooks, HOOK_NAMES, HOOK_SPECS } from '../src/codex/index.ts';
import type { HookEnv, HookName } from '../src/codex/index.ts';
import { createContext, DEFAULT_SETTINGS, SILENT_LOGGER } from '../src/engine/index.ts';
import { dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, PhaseHandler, State } from '../src/core/index.ts';
import { Phase } from '../src/state/schema.ts';

const ROOT = new URL('../../../../40k/', import.meta.url).pathname;
const ENGINE = new URL('../', import.meta.url).pathname;
const fileCache = new Map<string, string[]>();
function godotLine(rel: string, line: number): string {
  if (!fileCache.has(rel)) fileCache.set(rel, readFileSync(ROOT + rel, 'utf8').split('\n'));
  return fileCache.get(rel)![line - 1] ?? '';
}

function baseState(phase: number): State {
  return {
    meta: { phase, active_player: 1, battle_round: 1, turn_number: 1, first_turn_player: 1, defender: 1, game_config: {} },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    units: {},
    board: {},
    phase_log: [],
    history: [],
  };
}

function plain(phase: number): PhaseHandler {
  return {
    phase,
    actionTypes: new Set(['ACT', 'END']),
    validate: () => ({ valid: true }),
    process: (_c, _s, a: Action) => ({ success: true, changes: [], end: a.type === 'END' }),
    shouldComplete: (_c, s) => s.meta._end === true,
  };
}

const registry = (): PhaseRegistry => new PhaseRegistry(Object.values(Phase).map(plain));

// ---------------------------------------------------------------- hook manifest

test('hook manifest: every codex hook, every call site cites a Godot line that calls it', () => {
  assert.ok(HOOK_NAMES.length >= 250, `${HOOK_NAMES.length} hooks`);
  let sites = 0;
  for (const name of HOOK_NAMES) {
    const spec = HOOK_SPECS[name];
    assert.ok(spec.sites.length > 0, `${name} has no call site`);
    assert.ok(spec.impls.length > 0, `${name} has no implementation`);
    for (const site of spec.sites) {
      const m = /^(\S+):(\d+) (\w*) -> (\S+)$/.exec(site);
      assert.ok(m, `bad site "${site}"`);
      const line = godotLine(m[1], Number(m[2]));
      const godot = spec.godotName ?? name; // a SPLITS hook keeps its Godot function name
      assert.ok(new RegExp(`\\b${godot}\\b`).test(line), `${name}: ${m[1]}:${m[2]} does not mention ${godot}: ${line.trim()}`);
      sites++;
    }
    for (const impl of spec.impls) {
      const m = /^(\S+):(\d+)$/.exec(impl)!;
      assert.match(godotLine(m[1], Number(m[2])), new RegExp(`func\\s+${spec.godotName ?? name}\\s*\\(`), `${name} impl ${impl}`);
    }
  }
  assert.ok(sites >= 650, `${sites} sites`);
});

test('generated files are up to date with the Godot sources', () => {
  for (const script of ['scripts/gen-codex-hooks.ts']) {
    const out = execFileSync(process.execPath, [script, '--check'], { cwd: ENGINE, encoding: 'utf8' });
    assert.match(out, /up to date/, script);
  }
});

// ---------------------------------------------------------------- no hooks registered

/** Arguments of the right shape for a hook: neutral-ish values per declared type. */
function dummyArgs(name: HookName): unknown[] {
  const spec = HOOK_SPECS[name];
  const params = /\[(.*)\]/.exec(readFileSync(new URL('../src/codex/hook-sites.generated.ts', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith(`  ${name}: [`)) ?? '')?.[1] ?? '';
  const types = params === '' ? [] : params.split(/,\s*(?=\w+\??:)/).map((p) => p.split(':').slice(1).join(':').trim());
  return types.map((t, i) => ((spec.kind === 'fold' || spec.kind === 'pipe') && i === spec.foldArg ? { folded: name } : t === 'number' ? 7 : t === 'string' ? 'U_X' : t === 'boolean' ? false : t.endsWith('[]') ? [] : {}));
}

test('no hooks registered: every codex hook is a no-op returning its neutral value', () => {
  const codex = new CodexHooks();
  const ctx = createContext({ registry: registry(), codex });
  const env: HookEnv = { ctx, state: baseState(Phase.COMMAND) };
  const kinds = new Map<string, number>();
  for (const name of HOOK_NAMES) {
    const spec = HOOK_SPECS[name];
    kinds.set(spec.kind, (kinds.get(spec.kind) ?? 0) + 1);
    const args = dummyArgs(name);
    const got = codex.call(name, env, ...(args as []));
    switch (spec.kind as string) {
      case 'each':
      case 'concat':
      case 'accumulate':
        assert.deepEqual(got, [], name);
        break;
      case 'fold':
        assert.deepEqual(got, { folded: name }, `${name} returns its argument ${spec.foldArg}`);
        break;
      case 'pipe':
        assert.deepEqual(got, { value: { folded: name }, results: [] }, `${name} returns its argument ${spec.foldArg}`);
        break;
      case 'min_positive':
        assert.equal(got, 0, name);
        break;
      case 'any':
      case 'all':
      case 'sum':
      case 'first':
        assert.deepEqual(got, spec.neutral, name);
        break;
      default:
        assert.fail(`kind ${spec.kind}`);
    }
  }
  assert.equal(codex.registeredCount, 0);
  for (const k of ['each', 'any', 'fold', 'sum', 'concat', 'first', 'min_positive', 'pipe', 'accumulate']) assert.ok((kinds.get(k) ?? 0) > 0, `no ${k} hooks`);
});

test('accumulate: each implementation sees the caller list plus the earlier items (BasePhase.gd:83-100)', () => {
  const codex = new CodexHooks();
  const ctx = createContext({ registry: registry(), codex });
  const env: HookEnv = { ctx, state: baseState(Phase.COMMAND) };
  const seen: unknown[][] = [];
  const queue = (src: string) => (_e: HookEnv, _phase: number, existing?: unknown[]) => {
    seen.push([...(existing ?? [])]);
    return (existing ?? []).some((x) => (x as { player: number }).player === 1) ? [] : [{ player: 1, src }];
  };
  codex.register('phase_start_entries', queue('A'), 'A').register('phase_start_entries', queue('B'), 'B');
  const pre = [{ player: 2, src: 'pre' }];
  assert.deepEqual(codex.accumulate('phase_start_entries', env, Phase.COMMAND, pre), [{ player: 1, src: 'A' }], 'B skips the player A queued');
  assert.deepEqual(seen, [pre, [...pre, { player: 1, src: 'A' }]]);
});

test('codex hooks combine in registration order (fold, any, sum, concat, first, each)', () => {
  const codex = new CodexHooks();
  const ctx = createContext({ registry: registry(), codex });
  const env: HookEnv = { ctx, state: baseState(Phase.SHOOTING) };
  codex.register('modify_ap', (_e, ap) => ap + 1, 'A').register('modify_ap', (_e, ap) => ap * 10, 'B');
  assert.equal(codex.fold('modify_ap', env, 2, {}, {}), 30);
  assert.deepEqual(codex.sources('modify_ap'), ['A', 'B']);
  let calls = 0;
  codex.register('salvus_active', () => (calls++, true)).register('salvus_active', () => (calls++, false));
  assert.equal(codex.any('salvus_active', env, {}), true);
  assert.equal(calls, 1, 'any short-circuits like GDScript or');
  codex.register('oc_bonus', () => 1).register('oc_bonus', () => 2);
  assert.equal(codex.sum('oc_bonus', env, {}), 3);
  codex.register('window_offers', () => [{ id: 'a' }]).register('window_offers', () => [{ id: 'b' }]);
  assert.deepEqual(
    (codex.concat as (n: HookName, e: HookEnv, ...a: unknown[]) => unknown)('window_offers', env, 1, 'x', {}),
    [{ id: 'a' }, { id: 'b' }],
  );
  const neutralFirst = HOOK_NAMES.find((n) => HOOK_SPECS[n].kind === 'first' && HOOK_SPECS[n].neutral === '')!;
  const first = codex as unknown as { register(n: string, f: () => unknown): CodexHooks; first(n: string, e: HookEnv): unknown };
  first.register(neutralFirst, () => '').register(neutralFirst, () => 'second');
  assert.equal(first.first(neutralFirst, env), 'second', 'neutral answers do not win');
  codex.register('on_phase_transition', () => [{ op: 'set', path: 'meta.x', value: 1 }]).register('on_phase_transition', () => undefined);
  assert.deepEqual(codex.each('on_phase_transition', env, 1, 2), [{ op: 'set', path: 'meta.x', value: 1 }]);
  assert.throws(() => codex.register('no_such_hook' as HookName, () => undefined), /unknown codex hook/);
  assert.throws(() => (codex.sum as (n: HookName, e: HookEnv) => number)('modify_ap', env), /combines as "fold"/);
});

// ---------------------------------------------------------------- context + core wiring

test('createContext: injected parts with neutral defaults, no globals', () => {
  const ctx = createContext({ registry: registry() });
  assert.equal(ctx.edition, 11);
  assert.deepEqual(ctx.settings, DEFAULT_SETTINGS);
  assert.equal(ctx.logger, SILENT_LOGGER);
  assert.equal(ctx.decider, null);
  assert.equal(ctx.codex.registeredCount, 0);
  assert.equal(ctx.options.maxHistoryEntries, 200);
  assert.deepEqual(ctx.data, {});
  assert.throws(() => ctx.seeds.make(), /no seed available/, 'no fresh seed without an injected source');
  const b = createContext({ registry: registry(), settings: { autoAllocateWounds: true }, options: { maxHistoryEntries: 40 } });
  assert.equal(b.settings.autoAllocateWounds, true);
  assert.equal(b.settings.disableVehicleCollision, false);
  assert.equal(b.options.maxHistoryEntries, 40);
  assert.notEqual(createContext({ registry: registry() }).memo, ctx.memo, 'one memo per context');
});

function runGame(ctxHooks: Parameters<typeof createContext>[0]): { state: State; sources: string[]; json: string } {
  const ctx = createContext(ctxHooks);
  const s = baseState(Phase.COMMAND);
  const out: string[] = [];
  out.push(...startPhase(ctx, s).batches.map((b) => b.source));
  for (const type of ['ACT', 'END']) {
    if (type === 'END') s.meta._end = true;
    out.push(...dispatch(ctx, s, { type }).batches.map((b) => b.source));
  }
  return { state: s, sources: out, json: JSON.stringify(s) };
}

test('core pipeline with an empty codex registry behaves exactly as with no hooks', () => {
  const withCodex = runGame({ registry: registry() });
  const noHooks = runGame({ registry: registry(), hooks: { onPhaseExit: undefined, onPhaseTransition: undefined, onActionApplied: undefined } });
  assert.equal(withCodex.json, noHooks.json);
  assert.deepEqual(withCodex.sources, noHooks.sources);
  assert.equal(withCodex.state.meta.phase, Phase.MOVEMENT);
});

test('core hooks are backed by the codex registry: on_phase_transition / on_action_applied diffs land in their batches', () => {
  const codex = new CodexHooks();
  const seen: Array<[number, number]> = [];
  codex.register('on_phase_transition', (_e, from, to) => {
    seen.push([from, to]);
    return [{ op: 'set', path: 'meta.codex_transition', value: `${from}->${to}` }];
  });
  codex.register('on_action_applied', (_e, phaseName) => [{ op: 'set', path: 'meta.codex_action_phase', value: phaseName }]);
  const r = runGame({ registry: registry(), codex });
  // startPhase enters COMMAND through the transition path (Godot: transition_to_phase(current) at game start), then END moves on.
  assert.deepEqual(seen.at(-1), [Phase.COMMAND, Phase.MOVEMENT]);
  assert.equal(r.state.meta.codex_transition, `${Phase.COMMAND}->${Phase.MOVEMENT}`);
  assert.equal(r.state.meta.codex_action_phase, 'Command', "Godot's str(Phase.find_key(p)).capitalize()");
  assert.ok(r.sources.includes('action_hook'));
  // An explicit core hook still overrides the codex-backed one.
  const o = runGame({ registry: registry(), codex, hooks: { onPhaseTransition: () => [] } });
  assert.equal(o.state.meta.codex_transition, undefined);
});
