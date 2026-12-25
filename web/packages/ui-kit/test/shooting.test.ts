// The shooting resolution dock end to end on cf_g01, human seats: from the
// engine state before a recorded SHOOT, a player's shooting is driven ONLY by
// ui-kit (shooter pick, prompts from results / state) plus the target
// assignments the board would send (Godot's recorded ones). Every step is
// dispatched; the shooter must end up having shot.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import type { Action } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { pendingRequests, requestFromResult } from '../src/prompt.ts';
import { logEntryFromDispatch } from '../src/log.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import { selectShooterAction, shootingAutoAction, shootingRequests } from '../src/shooting.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const source = loadSource();
const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
const caps = new Map<number, State>();
replaySegments(source, Phase.SHOOTING, { atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });

const shoots = (pred: (weapons: number) => boolean): number =>
  source.steps.findIndex((st, i) => st.action?.type === 'SHOOT' && caps.has(i - 1) && pred(new Set(((st.action.payload as State)?.assignments ?? []).map((a: State) => a.weapon_id)).size));

interface Run {
  dialogs: string[];
  rerolled: boolean;
  state: State;
}

/** Drive one shooter through the prompts; `pick` chooses the option per prompt. */
function drive(k: number, pick: (req: DecisionRequest) => Action): Run {
  const s = cloneValue(caps.get(k - 1)!) as State;
  const shoot = source.steps[k].action as Action & { payload: { assignments: State[] } };
  const shooter = String(shoot.actor_unit_id);
  const send = (a: Action): State => {
    const r = dispatch(human, s, a);
    assert.equal(r.success, true, `${a.type}: ${r.error ?? (r.errors ?? []).join('; ')}`);
    return (r.result ?? {}) as State;
  };
  const sel = selectShooterAction(human, s, shooter)!;
  assert.ok(sel, 'SELECT_SHOOTER accepted');
  send(sel);
  for (const a of shoot.payload.assignments) send({ type: 'ASSIGN_TARGET', player: shoot.player, actor_unit_id: shooter, payload: a }); // the board
  let last: { action: Action; result: State } = { action: { type: 'CONFIRM_TARGETS', player: shoot.player, actor_unit_id: shooter }, result: {} };
  last.result = send(last.action);
  const run: Run = { dialogs: [], rerolled: false, state: s };
  for (let guard = 0; guard < 60; guard++) {
    const auto = shootingAutoAction(human, s, last);
    let a: Action | null = auto;
    if (a === null) {
      const req = requestFromResult(s, last.action, last.result, human) ?? shootingRequests(human, s)[0] ?? pendingRequests(human, s).find((r) => r.dialog !== 'StratagemDialog') ?? null;
      if (req === null) break;
      run.dialogs.push(req.dialog);
      a = pick(req);
      if (a.type === 'USE_SHOOTING_REROLL') run.rerolled = true;
    } else run.dialogs.push(`auto:${a.type}`);
    last = { action: a, result: send(a) };
    if ((s.phase_state?.shooting?.units_that_shot ?? []).includes(shooter) && shootingRequests(human, s).length === 0) break;
  }
  assert.ok((s.phase_state?.shooting?.units_that_shot ?? []).includes(shooter), `${shooter} has shot (${run.dialogs.join(' → ')})`);
  if (process.env.UK_SHOW) process.stdout.write(`# ${shooter}: ${run.dialogs.join(' → ')}\n`);
  return run;
}

test('two weapon types: weapon order → staged hits (Command Re-roll when offered) → wounds → saves → next weapon → complete, all through ui-kit prompts', () => {
  const k = shoots((n) => n >= 2);
  assert.ok(k > 0);
  let rerollOffered = false;
  const run = drive(k, (req) => {
    if (req.options.some((o) => o.action.type === 'USE_SHOOTING_REROLL')) rerollOffered = true;
    const rr = req.options.find((o) => o.action.type === 'USE_SHOOTING_REROLL');
    if (rr && !run0.used) {
      run0.used = true;
      return rr.action;
    }
    const step = req.options.find((o) => o.id === 'step');
    return (step ?? req.options[0]).action;
  });
  assert.equal(run.dialogs[0], 'WeaponOrderDialog');
  assert.ok(run.dialogs.includes('ShootingResolutionDock'), run.dialogs.join(' → '));
  assert.ok(run.dialogs.includes('NextWeaponDialog') || run.dialogs.includes('WoundAllocation'), run.dialogs.join(' → '));
  // P2 has CP: the engine's staged pause offers the Command Re-roll; one die is re-rolled through the dock.
  assert.equal(rerollOffered, true);
  assert.equal(run.rerolled, true);
});
const run0 = { used: false };

test('one weapon type: Godot\'s auto RESOLVE_WEAPON_SEQUENCE (no order to choose), then the dock', () => {
  const k = shoots((n) => n === 1);
  assert.ok(k > 0);
  const run = drive(k, (req) => req.options[0].action);
  assert.equal(run.dialogs[0], 'auto:RESOLVE_WEAPON_SEQUENCE');
  assert.ok(!run.dialogs.includes('WeaponOrderDialog'));
});

test('the defender\'s saves prompt belongs to the target\'s owner and the engine allocates', () => {
  const k = shoots((n) => n >= 1);
  let savesFor: number | null = null;
  let target: string | null = null;
  drive(k, (req) => {
    if (req.dialog === 'WoundAllocation') {
      savesFor = req.player;
      target = String(req.options[0].highlight?.[0] ?? '');
    }
    return (req.options.find((o) => o.id === 'fast') ?? req.options[0]).action;
  });
  if (savesFor !== null) assert.equal(savesFor, source.initialState.units[target!].owner);
});

test('auto shooter pick: with no shooter selected, the first unit the phase offers (payload.auto_selected)', () => {
  const k = shoots((n) => n >= 1);
  const s = cloneValue(caps.get(k - 1)!) as State;
  const a = shootingAutoAction(human, s)!;
  assert.equal(a.type, 'SELECT_SHOOTER');
  assert.deepEqual(a.payload, { auto_selected: true });
  assert.equal(dispatch(human, s, a).success, true);
  assert.equal(shootingAutoAction(human, s), null, 'a shooter is selected: nothing automatic');
});

test('no decline-only prompt: in Shooting, the phase\'s SKIP_UNIT never raises the fight AttackAssignmentDialog', () => {
  for (const s of caps.values()) {
    if (Number(s.meta?.phase) !== Phase.SHOOTING) continue;
    for (const r of pendingRequests(human, s)) {
      assert.notEqual(r.dialog, 'AttackAssignmentDialog');
      assert.ok(r.options.length > 0 || r.pick || r.assign, `${r.dialog} has something to choose`);
    }
  }
});

test('defender reactive stratagem: the AI\'s SHOOT at Wazdakka (SMOKE) with P2 human offers SMOKESCREEN on it (Y4\'s recipe, Godot ShootingPhase.gd:3018-3020)', () => {
  const k = source.steps.findIndex((s) => s.action?.type === 'SHOOT' && s.action.actor_unit_id === 'U_CUSTODIAN_GUARD_A' && JSON.stringify(s.action.payload).includes('U_WAZDAKKA_GUTSMEK_A'));
  assert.ok(k > 0);
  const g = cloneValue(source.initialState) as State;
  for (let i = 0; i < k; i++) {
    for (const b of source.steps[i].batches ?? []) applyStateChanges(g as never, b.changes);
    if (source.steps[i].residual?.length) applyStrictOps(g as never, source.steps[i].residual!);
  }
  const ctx = engineContextFor(source, { seats: { isAi: (p: number) => p !== 2, networked: false }, seeds: new SeedSource({ testModeSeed: source.rng?.testModeSeed, counter: source.steps[k - 1].rngCounterAfter ?? 0 }) });
  const a = source.steps[k].action!;
  const r = dispatch(ctx, g, a);
  assert.equal(r.success, true);
  const req = requestFromResult(g, a, r.result as State, ctx)!;
  assert.equal(req.dialog, 'StratagemDialog');
  assert.equal(req.player, 2);
  // StratagemDialog's reactive mode: "Use on <unit>" per eligible unit, "Decline All Stratagems", "Decline — don't offer again this phase".
  assert.equal(req.title, 'Reactive Stratagems - Player 2');
  assert.match(req.body!, /^Your units are being targeted by .+!\nCP Available: \d+\nYour opponent is waiting on your decision\.$/);
  assert.deepEqual(req.options.map((o) => [o.label, o.action]), [
    [`Use on ${String(g.units.U_WAZDAKKA_GUTSMEK_A.meta.name)}`, { type: 'USE_REACTIVE_STRATAGEM', player: 2, stratagem_id: 'smokescreen_11e', target_unit_id: 'U_WAZDAKKA_GUTSMEK_A' }],
    ["Decline — don't offer again this phase", { type: 'DECLINE_REACTIVE_STRATAGEM', player: 2, dont_offer_again: true }],
  ]);
  assert.deepEqual([req.decline?.label, req.decline?.action], ['Decline All Stratagems', { type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 }]);
  assert.match(req.options[0].group ?? '', /SMOKESCREEN · 1 CP/);
  // A hot-seat handoff / reload has only the state: the same prompt comes from the pending decision (Z4-2).
  const handed = JSON.parse(JSON.stringify(g)) as State;
  assert.deepEqual(pendingRequests(ctx, handed)[0], req, 'rebuilt from the state alone');
  // Every answer is accepted; "don't offer again" suppresses the window for the rest of the phase.
  for (const o of [...req.options, req.decline!]) {
    const t = cloneValue(handed) as State;
    const rr = dispatch(ctx, t, o.action);
    assert.equal(rr.success, true, `${o.label}: ${rr.error ?? ''}`);
    if ((o.action as State).dont_offer_again === true) assert.equal(t.phase_state.base._window_suppressed['2:enemy_targets_unit_shooting'], true);
    // The Game Log names the card (StratagemManager.use_stratagem's line), not the action type.
    if (o.action.type === 'USE_REACTIVE_STRATAGEM') {
      const e = logEntryFromDispatch(1, t, rr, o.action, { ctx, before: handed })!;
      assert.equal(e.text, `Used SMOKESCREEN (1 CP) on ${String(handed.units.U_WAZDAKKA_GUTSMEK_A.meta.display_name ?? handed.units.U_WAZDAKKA_GUTSMEK_A.meta.name)}`);
      // The engine also writing StratagemManager's own line as a game_log event (Z1, Godot's use_stratagem): named once.
      const withLine = { ...rr, events: [...((rr.events ?? []) as unknown[]), { type: 'game_log', player: 2, text: e.text }] };
      assert.equal(logEntryFromDispatch(1, t, withLine as never, o.action, { ctx, before: handed })!.text, e.text);
    }
    assert.equal(pendingRequests(ctx, t).some((q) => q.key === req.key), false, `${o.label}: answered`);
  }
});

test('auto shooter pick follows Godot\'s list rule: never a unit that has shot; nothing while a stratagem window is pending', () => {
  let checked = 0;
  for (const s of caps.values()) {
    if (Number(s.meta?.phase) !== Phase.SHOOTING) continue;
    const shot = (s.phase_state?.shooting?.units_that_shot ?? []) as string[];
    if (shot.length === 0 || s.phase_state?.shooting?.active_shooter_id) continue;
    const a = shootingAutoAction(human, s);
    if (a === null) continue;
    checked++;
    assert.ok(!shot.includes(String(a.actor_unit_id)), `${a.actor_unit_id} has not shot`);
    assert.equal(s.units[String(a.actor_unit_id)].owner, s.meta.active_player);
    assert.equal(dispatch(human, cloneValue(s) as State, a).success, true);
    const withWindow = cloneValue(s) as State;
    withWindow.phase_state.base = { ...(withWindow.phase_state.base ?? {}), _window_pending: { player: s.meta.active_player, window_id: 'x', offers: [] } };
    assert.equal(shootingAutoAction(human, withWindow), null, 'a pending window: no auto pick');
  }
  assert.ok(checked > 0, 'some Shooting state after a unit shot');
});

test('defender reactive stratagem, Custodes (g68 step 167, Z4-2): the AI\'s SHOOT at a human Custodes defender folds IN AURAMITE CLAD in as a window offer; the prompt comes from the pending decision after a hot-seat handoff, its offer buttons dispatch USE_REACTIVE_STRATAGEM and the engine accepts each answer', async () => {
  const { fileURLToPath } = await import('node:url');
  const g68 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz', import.meta.url)));
  const k = 167;
  const a = g68.steps[k].action!;
  assert.equal(a.type, 'SHOOT');
  const def = Number(a.player) === 1 ? 2 : 1;
  const g = cloneValue(g68.initialState) as State;
  for (let i = 0; i < k; i++) {
    for (const b of g68.steps[i].batches ?? []) applyStateChanges(g as never, b.changes);
    if (g68.steps[i].residual?.length) applyStrictOps(g as never, g68.steps[i].residual!);
  }
  assert.match(String(g.factions[String(def)].name), /Custodes/);
  // Godot's AI shoots; the Custodes seat is human (hot seat).
  const ctx = engineContextFor(g68, { seats: { isAi: (p: number) => p !== def, networked: false }, seeds: new SeedSource({ testModeSeed: g68.rng?.testModeSeed, counter: g68.steps[k - 1].rngCounterAfter ?? 0 }) });
  const r = dispatch(ctx, g, a);
  assert.equal(r.success, true);
  assert.equal((r.result as State).reactive_stratagem_opportunity, true);
  // The handoff: only the state reaches the defender's seat; the request is the result's.
  const handed = JSON.parse(JSON.stringify(g)) as State;
  const req = pendingRequests(ctx, handed)[0];
  assert.deepEqual(req, requestFromResult(g, a, r.result as State, ctx), 'the same prompt from the pending decision');
  assert.deepEqual([req.dialog, req.player, req.title, req.decline!.label], ['StratagemDialog', def, `Reactive Stratagems - Player ${def}`, 'Decline All Stratagems']);
  const uses = req.options.filter((o) => o.action.type === 'USE_REACTIVE_STRATAGEM');
  assert.ok(uses.length >= 1 && uses.every((o) => /IN AURAMITE CLAD/i.test(o.group ?? '')), uses.map((o) => o.group).join());
  for (const o of [...req.options, req.decline!]) {
    const t = cloneValue(handed) as State;
    const rr = dispatch(ctx, t, o.action);
    assert.equal(rr.success, true, `${o.label}: ${rr.error ?? ''}`);
    if (o.action.type === 'USE_REACTIVE_STRATAGEM') assert.match(logEntryFromDispatch(1, t, rr, o.action, { ctx, before: handed })!.text, /^Used IN AURAMITE CLAD \(\d CP\) on /, 'the Game Log names the card');
  }
});
