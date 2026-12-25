// The Command-phase mission prompts (src/missions.ts) on real recorded states, human seats:
// Burden of Trust guards (cf_g01), Punishment's Condemn (g03), the Disruption relic markers
// (cf_g02) and a Beacon drawn by replacing a card (cf_g02, engine segment-replay state). Each
// prompt is mounted and answered through its buttons; the engine accepts what it sends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch, endOfFrame, startPhase } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { mountPrompt, pendingRequests, requestFromResult } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const fx = (p: string): string => fileURLToPath(new URL(`../../engine/test/fixtures/${p}`, import.meta.url));
const CF_G02 = fx('replay/cf_g02_ovo_disruption_vs_priority_assets_3_4002.json.gz');
const G03 = fx('replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz');

const humanCtx = (source: ReplaySource): EngineContext => engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });

/** The first recorded state (Godot's own, step by step) whose pending prompts include `dialog`. */
function firstRecorded(source: ReplaySource, ctx: EngineContext, dialog: string): { state: State; req: DecisionRequest } {
  const state = cloneValue(source.initialState) as State;
  for (const s of source.steps) {
    for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
    if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
    const req = pendingRequests(ctx, state).find((r) => r.dialog === dialog);
    if (req !== undefined) return { state: cloneValue(state) as State, req };
  }
  throw new Error(`no recorded state raises ${dialog}`);
}

function mount(ctx: EngineContext, state: State, req: DecisionRequest): { el: HTMLElement; sent: () => Action[] } {
  const w = new Window();
  const host = w.document.createElement('div') as unknown as HTMLElement;
  w.document.body.appendChild(host as never);
  const sent: Action[] = [];
  const p = mountPrompt(host, { ctx, state, viewer: req.player }, { onAction: (a) => sent.push(a) }, req);
  return { el: p.el, sent: () => sent };
}
const click = (el: Element | null): void => (el as unknown as HTMLElement).click();
const accepted = (ctx: EngineContext, state: State, a: Action): State => {
  const s = cloneValue(state) as State;
  const r = dispatch(ctx, s, a);
  assert.equal(r.success, true, `${String(a.type)}: ${r.error ?? (r.errors ?? []).join('; ')}`);
  return s;
};

test('GuardDialog (Burden of Trust) on cf_g01: one picker per objective pre-set to the auto guard; a unit on two objectives is refused in place; Confirm Guards and Keep Auto Picks are accepted', () => {
  const source = loadSource();
  const ctx = humanCtx(source);
  const { state, req } = firstRecorded(source, ctx, 'GuardDialog');
  assert.equal(req.title, 'Burden of Trust — Assign Guards');
  assert.equal(req.player, Number(state.meta.active_player));
  assert.match(req.body!, /^SELECT ONE FRIENDLY UNIT PER OBJECTIVE TO GUARD IT/);
  const a = req.assign!;
  assert.ok(a.rows.length >= 2, a.rows.map((r) => r.id).join());
  assert.ok(a.rows.every((r) => /^Objective /.test(r.label)), a.rows.map((r) => r.label).join());
  assert.ok(a.rows.every((r) => a.rowTargets![r.id][0].label === '— No guard —'));
  const guards = state.secondary_missions.player_state[String(req.player)].active.find((m: State) => m.id === 'burden_of_trust').mission_data.guards as State;
  for (const r of a.rows) assert.equal(a.selected![r.id], String(guards[r.id] ?? ''), `${r.id} starts on the auto guard`);
  const { el, sent: got } = mount(ctx, state, req);
  const selects = [...el.querySelectorAll('select[data-uk-assign]')] as unknown as HTMLSelectElement[];
  assert.equal(selects.length, a.rows.length);
  // The same unit on the first two objectives: Godot's status line, nothing sent.
  const unit = a.rowTargets![a.rows[0].id].find((t) => t.id !== '' && a.rowTargets![a.rows[1].id].some((u) => u.id === t.id))!.id;
  selects[0].value = unit;
  selects[1].value = unit;
  click(el.querySelector('[data-uk-submit="assign"]'));
  assert.deepEqual(got(), []);
  assert.equal(el.querySelector('[data-uk-problem]')!.textContent, 'Each unit can guard only one objective.');
  // Back to the pre-filled picks: Confirm Guards sends RESOLVE_GUARDS, accepted.
  for (const [i, r] of a.rows.entries()) selects[i].value = a.selected![r.id];
  click(el.querySelector('[data-uk-submit="assign"]'));
  assert.equal(got().length, 1);
  assert.equal(got()[0].type, 'RESOLVE_GUARDS');
  assert.match(el.querySelector('[data-uk-submit="assign"]')!.textContent ?? '', /Confirm Guards/);
  accepted(ctx, state, got()[0]);
  assert.equal(req.decline!.label, 'Keep Auto Picks');
  accepted(ctx, state, req.decline!.action);
});

test('CondemnChoiceDialog (Punishment) on g03: the auto picks start ticked, at most 3; Confirm Condemned Units and Keep Current Picks are accepted', () => {
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const { state, req } = firstRecorded(source, ctx, 'CondemnChoiceDialog');
  assert.match(req.title, /— Condemn$/);
  assert.match(req.body!, /^CONDEMN UP TO 3 ENEMY UNITS/);
  assert.equal(req.pick!.max, 3);
  const { el, sent: got } = mount(ctx, state, req);
  const boxes = [...el.querySelectorAll('input[data-uk-pick]')] as unknown as HTMLInputElement[];
  assert.equal(boxes.length, req.options.length);
  assert.deepEqual(boxes.filter((b) => b.checked).map((b) => b.value), [...req.pick!.selected!].filter((id) => req.options.some((o) => o.id === id)));
  // Four ticked: past the cap, nothing sent.
  if (boxes.length >= 4) {
    for (const b of boxes.slice(0, 4)) b.checked = true;
    click(el.querySelector('[data-uk-submit="pick"]'));
    assert.deepEqual(got(), []);
    for (const b of boxes) b.checked = false;
  }
  boxes[0].checked = true;
  click(el.querySelector('[data-uk-submit="pick"]'));
  assert.deepEqual(got(), [{ type: 'RESOLVE_CONDEMN', player: req.player, unit_ids: [boxes[0].value] }]);
  accepted(ctx, state, got()[0]);
  assert.equal(req.decline!.label, 'Keep Current Picks');
  accepted(ctx, state, req.decline!.action);
});

test('RelicSetupDialog (Disruption) on cf_g02: exactly N terrain areas — fewer shows Godot\'s count line; Place Markers and Keep Current Locations are accepted', () => {
  const source = loadSource(CF_G02);
  const ctx = humanCtx(source);
  const { state, req } = firstRecorded(source, ctx, 'RelicSetupDialog');
  assert.equal(req.title, 'Operation Markers — Disruption Setup');
  const n = req.pick!.min;
  assert.equal(req.pick!.max, n);
  assert.match(req.body!, new RegExp(`^MARK ${n} TERRAIN AREAS`));
  const { el, sent: got } = mount(ctx, state, req);
  const boxes = [...el.querySelectorAll('input[data-uk-pick]')] as unknown as HTMLInputElement[];
  assert.equal(boxes.filter((b) => b.checked).length, n, 'the current markers start ticked');
  for (const b of boxes) b.checked = false;
  boxes[0].checked = true;
  click(el.querySelector('[data-uk-submit="pick"]'));
  assert.deepEqual(got(), []);
  assert.equal(el.querySelector('[data-uk-problem]')!.textContent, `Select exactly ${n} terrain areas (1 selected)`);
  for (const b of boxes.slice(0, n)) b.checked = true;
  click(el.querySelector('[data-uk-submit="pick"]'));
  assert.equal(got().length, 1);
  assert.equal(got()[0].type, 'RESOLVE_RELIC_SETUP');
  assert.equal((got()[0].feature_ids as string[]).length, n);
  accepted(ctx, state, got()[0]);
  assert.equal(req.decline!.label, 'Keep Current Locations');
  accepted(ctx, state, req.decline!.action);
});

test('BeaconDialog on cf_g02: replacing a card in the Command-phase review draws Beacon (human seat, no decider); one button per eligible unit; each is accepted', () => {
  const source = loadSource(CF_G02);
  const ctx = humanCtx(source);
  const caps = new Map<number, State>();
  replaySegments(source, Phase.COMMAND, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  let reached: { state: State; req: DecisionRequest } | null = null;
  for (const [, s0] of [...caps].sort((x, y) => x[0] - y[0])) {
    for (const o of pendingRequests(ctx, s0).find((r) => r.dialog === 'SecondaryMissionReviewDialog')?.options ?? []) {
      const st = cloneValue(s0) as State;
      if (!dispatch(ctx, st, o.action).success) continue;
      const req = pendingRequests(ctx, st).find((r) => r.dialog === 'BeaconDialog');
      if (req !== undefined) reached = { state: st, req };
      if (reached) break;
    }
    if (reached) break;
  }
  assert.ok(reached, 'some replacement draws Beacon');
  const { state, req } = reached;
  assert.equal(req.title, 'Beacon — Designate Your Beacon Unit');
  assert.match(req.body!, /^BEACON\nDesignate one friendly unit as your beacon unit\./);
  assert.equal(req.decline, undefined, 'Beacon must be answered');
  assert.ok(req.options.length >= 2);
  assert.ok(req.options.every((o) => Number(state.units[String(o.action.unit_id)].owner) === req.player), 'friendly units only');
  const { el, sent: got } = mount(ctx, state, req);
  click(el.querySelector('[data-uk-action]'));
  assert.deepEqual(got(), [req.options[0].action]);
  const after = accepted(ctx, state, got()[0]);
  assert.equal(after.units[String(got()[0].unit_id)].flags.beacon, true);
  assert.equal(pendingRequests(ctx, after).find((r) => r.dialog === 'BeaconDialog'), undefined, 'answered');
});

// ── The 11e primary card action at the end of the turn (CardActionDialog) ──
// Godot holds it open only for a HUMAN seat (ScoringPhase: game_config.player<N>_type). The recorded
// games are AI vs AI, so the active seat's type is set to HUMAN on the engine state before the turn
// ends (a labelled edit; everything else is the engine's own SCORING segment-replay state).
function cardActionAt(path: string, cardId: string): { ctx: EngineContext; state: State; req: DecisionRequest } {
  const source = loadSource(path);
  const ctx = humanCtx(source);
  const caps = new Map<number, State>();
  replaySegments(source, Phase.SCORING, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  for (const [k, s0] of [...caps].sort((x, y) => x[0] - y[0])) {
    const end = source.steps[k + 1]?.action;
    if (end === undefined || !['END_SCORING', 'END_TURN'].includes(String(end.type))) continue;
    const st = cloneValue(s0) as State;
    const p = Number(st.meta.active_player);
    st.meta.game_config = { ...(st.meta.game_config ?? {}), [`player${p}_type`]: 'HUMAN' }; // labelled edit: a human seat
    const r = dispatch(ctx, st, end);
    const res = r.result as State | undefined;
    if (!r.success || res?.trigger_card_action_prompt !== true || res.card_action_pending.card_id !== cardId) continue;
    const req = requestFromResult(st, r.action ?? end, res, ctx);
    assert.ok(req, 'the result raises the card action');
    assert.deepEqual(pendingRequests(ctx, st).find((q) => q.dialog === 'CardActionDialog')?.key, req.key, 'the pending state raises it too');
    return { ctx, state: st, req };
  }
  throw new Error(`${path}: no ${cardId} card action`);
}

test('CardActionDialog, single target (cf_g02 Extract Relic): one button per target sends RESOLVE_CARD_ACTION with it; Skip (no action this turn) is accepted; END_TURN waits for the answer', () => {
  const { ctx, state, req } = cardActionAt(CF_G02, 'extract_relic');
  const pending = state.phase_state.scoring._card_action_pending as State;
  assert.equal(req.title, `${String(pending.card_name)} — ${String(pending.action_name)}`);
  assert.equal(req.variant, 'choose');
  assert.ok(req.body!.startsWith(String(pending.action_name).toUpperCase()));
  assert.deepEqual(req.options.map((o) => o.label), (pending.targets as State[]).map((t) => String(t.label)));
  assert.equal(dispatch(ctx, cloneValue(state) as State, { type: 'END_SCORING', player: req.player } as Action).success, false, 'the turn cannot end before the answer');
  const { el, sent: got } = mount(ctx, state, req);
  click(el.querySelector('[data-uk-action]'));
  assert.deepEqual(got(), [{ type: 'RESOLVE_CARD_ACTION', targets: [req.options[0].id], player: req.player }]);
  const after = accepted(ctx, state, got()[0]);
  assert.equal(after.phase_state.scoring._awaiting_card_action, false);
  assert.equal(req.decline!.label, 'Skip (no action this turn)');
  accepted(ctx, state, req.decline!.action);
});

test('CardActionDialog, multi (g12 Booby Trap): the engine\'s default picks start ticked; ticking past max_picks shows Godot\'s notice and sends nothing; Confirm Selection is accepted', () => {
  const { ctx, state, req } = cardActionAt(fx('replay/g12_ovo_take_and_hold_vs_disruption_1_4012.json.gz'), 'death_trap');
  const pending = state.phase_state.scoring._card_action_pending as State;
  assert.equal(req.variant, 'multi');
  assert.match(req.body!, /Every area you can trap is outlined in orange on the board/);
  const cap = Number(pending.max_picks);
  const { el, sent: got } = mount(ctx, state, req);
  const boxes = [...el.querySelectorAll('input[data-uk-pick]')] as unknown as HTMLInputElement[];
  assert.deepEqual(boxes.filter((b) => b.checked).map((b) => b.value), (pending.default_selected as string[]).map(String));
  assert.ok(boxes.length > cap, `${boxes.length} areas, ${cap} units`);
  for (const b of boxes) b.checked = true;
  click(el.querySelector('[data-uk-submit="pick"]'));
  assert.deepEqual(got(), []);
  assert.equal(el.querySelector('[data-uk-problem]')!.textContent, `You have ${cap} unit(s) able to do this — untick ${boxes.length - cap} area(s).`);
  for (const b of boxes) b.checked = (pending.default_selected as string[]).includes(b.value);
  click(el.querySelector('[data-uk-submit="pick"]'));
  assert.equal(got().length, 1);
  assert.equal(got()[0].type, 'RESOLVE_CARD_ACTION');
  assert.match(el.querySelector('[data-uk-submit="pick"]')!.textContent ?? '', /Confirm Selection/);
  accepted(ctx, state, got()[0]);
});

test('FixedMissionSelectionDialog (MainMenu "Select Missions..."): the 11e fixed-eligible cards by category, exactly two, judged by the engine on the new-game state; Confirm folds into the config initializeSecondariesForGame reads', async () => {
  const { fixedMissionsRequest, fixedMissionsButtonText, fixedMissionsStatus, withFixedMissions } = await import('../src/missions.ts');
  const { initializeSecondariesForGame } = await import('@w40k/engine/missions');
  const { Tx } = await import('@w40k/engine/core');
  const { secondaryState } = await import('@w40k/engine/missions/secondary');
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const state = cloneValue(source.initialState) as State;
  const req = fixedMissionsRequest(ctx, 2, state);
  assert.equal(req.title, 'Select Fixed Secondary Missions - Player 2');
  assert.equal(req.dialog, 'FixedMissionSelectionDialog');
  // _build_ui: categories sorted, cards by number within one.
  assert.deepEqual(req.options.map((o) => `${o.group}/${o.id}`), ['Battlefield Supremacy/engage_on_all_fronts', 'Purge the Enemy/assassination', 'Purge the Enemy/bring_it_down', 'Purge the Enemy/a_grievous_blow']);
  // _add_mission_row: fixed-mode awards only (the tactical condition is skipped), timing, description.
  assert.equal(req.options.find((o) => o.id === 'assassination')!.detail, '3VP each, +1VP each  |  End of either turn  |  Destroy enemy CHARACTER models.');
  assert.equal(fixedMissionsButtonText(ctx, []), 'Select Missions...');
  assert.equal(fixedMissionsStatus(ctx, ['assassination']), 'Select 2 missions (1/2 selected)');
  // The engine judges: two distinct fixed-eligible cards only.
  assert.equal(req.pick!.valid!(['assassination', 'bring_it_down']), true);
  assert.equal(req.pick!.valid!(['assassination', 'assassination']), false, 'the same card twice');
  assert.equal(req.pick!.valid!(['assassination', 'behind_enemy_lines']), false, 'a card that is not fixed-eligible in 11e');

  const { el, sent } = mount(ctx, state, req);
  assert.deepEqual([...el.querySelectorAll('.uk-pick-group')].map((h) => h.textContent), ['Battlefield Supremacy', 'Purge the Enemy']);
  const box = (id: string): HTMLInputElement => el.querySelector(`input[value="${id}"]`) as HTMLInputElement;
  const confirm = el.querySelector('[data-uk-submit="pick"]')!;
  assert.equal(confirm.textContent, 'Confirm Selection');
  box('assassination').checked = true;
  click(confirm);
  assert.equal(el.querySelector('[data-uk-problem]')!.textContent, 'Select 2 missions (1/2 selected)');
  assert.equal(sent().length, 0, 'one pick: nothing sent');
  box('bring_it_down').checked = true;
  click(confirm);
  assert.deepEqual(sent(), [{ type: 'SELECT_FIXED_MISSIONS', player: 2, mission_ids: ['assassination', 'bring_it_down'] }]);
  const ids = (sent()[0] as unknown as { mission_ids: string[] }).mission_ids;
  assert.equal(fixedMissionsButtonText(ctx, ids), 'Assassination + Bring it Down');
  assert.equal(fixedMissionsStatus(ctx, ids), 'Ready: Assassination + Bring it Down');

  // MainMenu -> initializeSecondariesForGame: player 2 starts in Fixed mode on the two cards.
  const s = cloneValue(state) as State;
  s.meta.game_config = withFixedMissions((s.meta.game_config ?? {}) as never, 2, ids);
  const r = initializeSecondariesForGame(ctx, s, new Tx(s));
  assert.deepEqual(r['2'], { success: true });
  const sm = secondaryState(s).player_state['2'] as unknown as { mode: string; active: Array<{ id: string }> };
  assert.equal(sm.mode, 'fixed');
  assert.deepEqual(sm.active.map((m) => m.id), ['assassination', 'bring_it_down']);
  // Cancel closes without a choice.
  click([...el.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') ?? null);
  assert.equal(sent().at(-1)!.type, '__UI_CANCEL__');
});

/**
 * The Scoring states a human seat sees: each Scoring phase's state before its first recorded action, turn still
 * open (Godot's own, through the engine's segment replay). With `setup`, the state is re-entered as a loaded save (startPhase: ScoringPhase.onEnter)
 * with the active player's game_config type HUMAN, so the met Tactical cards are offered as Score-or-Hold instead
 * of Godot's AI auto-scoring (isHumanPlayer11e); `setup` says what else it changes at its call.
 */
function scoringStates(source: ReplaySource, ctx: EngineContext, setup?: (s: State) => boolean): State[] {
  // The state right before each recorded Scoring action, while the turn is still open (END_SCORING not yet in).
  const firsts = new Map<string, State>();
  replaySegments(source, Phase.SCORING, {
    assistUnportedEntry: true,
    beforeAction: (st) => {
      if (Number(st.meta.phase) !== Phase.SCORING || st.phase_state?.scoring?._turn_ended === true) return;
      const key = `${st.meta.battle_round}:${st.meta.active_player}`;
      if (!firsts.has(key)) firsts.set(key, cloneValue(st) as State);
    },
  });
  const out: State[] = [];
  for (const s0 of firsts.values()) {
    const s = cloneValue(s0) as State;
    // The state a host waits on: its frame has ended (deferred completions run); a Scoring phase that completes
    // on its own (nothing to ask) is not one.
    endOfFrame(ctx, s);
    if (Number(s.meta.phase) !== Phase.SCORING) continue;
    if (setup !== undefined) {
      const p = Number(s.meta.active_player);
      s.meta.game_config = { ...(s.meta.game_config ?? {}), [`player${p}_type`]: 'HUMAN' };
      if (!setup(s)) continue;
      startPhase(ctx, s);
    }
    out.push(s);
  }
  return out;
}

test('MissionDiscardDialog (end of turn, human seat): Godot\'s Score / Hold toggles sent at once, Discard (+1 CP) sends DISCARD_SECONDARY then END_SCORING, End Turn sends END_SCORING; every answer is accepted', async () => {
  const { missionDiscardRequest } = await import('../src/missions.ts');
  let held = 0;
  let discards = 0;
  let plain = 0;
  // The recordings never end a turn with a met Tactical card (the cards pile up), so the score-or-hold pass adds
  // TEST SETUP: one enemy unit (a real one, its owner) recorded as destroyed this turn when the active player holds
  // No Prisoners (enemy_units_destroyed_this_turn) — ScoringPhase.onEnter (startPhase) then offers it.
  const killed = (s: State): boolean => {
    const p = Number(s.meta.active_player);
    const ps = s.secondary_missions?.player_state?.[String(p)];
    if (!(ps?.active ?? []).some((m: State) => m.id === 'no_prisoners')) return false;
    const enemy = Object.values(s.units as State).find((u) => Number((u as State).owner) !== p) as State;
    s.secondary_missions.units_destroyed_this_turn = [...(s.secondary_missions.units_destroyed_this_turn ?? []), { unit_id: enemy.id, owner: Number(enemy.owner) }];
    return true;
  };
  const sets: Array<{ path: string; setup?: (s: State) => boolean }> = [{ path: G03 }, { path: CF_G02 }, { path: G03, setup: killed }];
  for (const { path, setup } of sets) {
    const source = loadSource(path);
    const ctx = humanCtx(source);
    for (const s of scoringStates(source, ctx, setup)) {
      const req = missionDiscardRequest(ctx, s);
      if (req === null) continue;
      const player = Number(s.meta.active_player);
      assert.equal(req.player, player);
      assert.equal(pendingRequests(ctx, s).find((r) => r.dialog === 'MissionDiscardDialog')?.title, req.title, 'pendingRequests raises this request');
      const pend = req.options.filter((o) => o.id.startsWith('score:'));
      if (pend.length > 0) {
        assert.equal(req.title, 'Score or Hold Secondary Missions');
        assert.match(req.body!, /^SCORE, HOLD OR DISCARD\?\nMissions you achieved can be scored now \(then discarded\) or HELD to score later\.\n/);
        assert.equal(req.decline!.label, 'End Turn');
        // Score is on (pressed) by default; Hold is the clickable side: it is accepted and flips the card.
        const score = pend[0];
        const id = score.id.slice('score:'.length);
        const hold = req.options.find((o) => o.id === `hold:${id}`)!;
        assert.deepEqual([score.label.startsWith('Score '), score.disabled, hold.label, hold.disabled], [true, true, 'Hold', false]);
        const h = accepted(ctx, s, hold.action);
        const again = missionDiscardRequest(ctx, h)!;
        assert.deepEqual([again.options.find((o) => o.id === `score:${id}`)!.disabled, again.options.find((o) => o.id === `hold:${id}`)!.disabled], [false, true], 'after Hold: Score is the clickable side');
        // Ending the turn with the card held keeps it active and unscored.
        const vp0 = Number(h.players[String(player)].vp ?? 0);
        const e = accepted(ctx, h, again.decline!.action);
        assert.ok(Number(e.players[String(player)].vp ?? 0) >= vp0);
        held++;
      } else {
        assert.equal(req.title, 'Discard a Secondary Mission?');
        assert.match(req.body!, /^DISCARD FOR CP\?\nYou may discard one Secondary Mission/);
        assert.equal(req.decline!.label, 'End Turn Without Discarding');
        plain++;
      }
      // Each unlocked Discard: DISCARD_SECONDARY then END_SCORING, both accepted; +1 CP unless capped.
      for (const d of req.options.filter((o) => o.id.startsWith('discard:') && !o.disabled)) {
        assert.deepEqual(d.then!.map((x) => x.type), ['END_SCORING']);
        const cp0 = Number(s.players[String(player)].cp);
        const after = accepted(ctx, s, d.action);
        assert.equal(Number(after.players[String(player)].cp) - cp0, d.label === 'Discard (+1 CP)' ? 1 : 0, `${d.label} (${setup ? 'score-or-hold setup' : 'recorded'}, round ${s.meta.battle_round}, P${player})`);
        accepted(ctx, after, d.then![0]);
        discards++;
      }
      accepted(ctx, s, req.decline!.action);
    }
  }
  assert.ok(held > 0 && plain > 0 && discards > 0, `score-or-hold ${held}, discard-only ${plain}, discards ${discards}`);
});

test('MissionDiscardDialog in the page: Discard sends DISCARD_SECONDARY then END_SCORING in one click; a locked card keeps its Discard disabled with the reason', async () => {
  const { missionDiscardRequest } = await import('../src/missions.ts');
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const s = scoringStates(source, ctx).find((x) => missionDiscardRequest(ctx, x)?.options.some((o) => o.id.startsWith('discard:') && !o.disabled))!;
  const req = missionDiscardRequest(ctx, s)!;
  const { el, sent } = mount(ctx, s, req);
  const btn = [...el.querySelectorAll('[data-uk-action]')].find((b) => /^Discard \(/.test(b.textContent ?? '') && !b.hasAttribute('disabled'))!;
  click(btn);
  assert.deepEqual(sent().map((a) => a.type), ['DISCARD_SECONDARY', 'END_SCORING']);
  // TEST SETUP (not a recorded state): the first card marked as scored this turn, which
  // SecondaryMissionManager.can_voluntarily_discard refuses; the dialog shows it locked with that reason.
  const locked = cloneValue(s) as State;
  locked.secondary_missions.player_state[String(locked.meta.active_player)].active[0].vp_scored_this_turn = 2;
  const lr = missionDiscardRequest(ctx, locked)!;
  const d0 = lr.options.find((o) => o.id === 'discard:0')!;
  assert.equal(d0.disabled, true);
  assert.equal(d0.detail, 'Already scored 2 VP this turn — an achieved card cannot be discarded for CP');
  const m2 = mount(ctx, locked, lr);
  const b0 = [...m2.el.querySelectorAll('[data-uk-action]')].find((b) => b.getAttribute('title') === d0.detail)!;
  assert.ok(b0.hasAttribute('disabled'));
  click(b0);
  assert.equal(m2.sent().length, 0, 'a locked Discard sends nothing');
});

test('SecondaryMissionReviewDialog (cf_g01 Command draws, human seat): Godot\'s title/texts, "Replace this mission (1 CP)" per drawn card (accepted, 1 CP), a free Continue; no CP: the info line and Continue only; after a replacement: "Mission replaced!" with Continue', async () => {
  const { secondaryReviewRequest } = await import('../src/missions.ts');
  const { mountHud } = await import('../src/hud.ts');
  const source = loadSource();
  const ctx = humanCtx(source);
  const states: State[] = [];
  replaySegments(source, Phase.COMMAND, { assistUnportedEntry: true, atHashPoint: (st) => void states.push(cloneValue(st) as State) });
  let paid = 0;
  let broke = 0;
  let after = 0;
  for (const s of states) {
    const req = secondaryReviewRequest(ctx, s);
    if (req === null) continue;
    const p = Number(s.meta.active_player);
    assert.equal(req.title, `Secondary Missions Drawn - Player ${p} (${String(s.factions[String(p)].name)})`);
    assert.match(req.body!, /^NEW SECONDARY MISSIONS\nYour secondary objectives for this turn\n.+ — Scored: /);
    assert.deepEqual([req.decline!.label, req.decline!.action.type], ['Continue', '__UI_CANCEL__'], 'keeping the cards is free');
    const cp = Number(s.players[String(p)].cp);
    if (cp < 1) {
      assert.match(req.body!, new RegExp(`\\nNot enough CP to replace a mission \\(need 1 CP, have ${cp}\\)$`));
      assert.equal(req.options.length, 0);
      broke++;
      continue;
    }
    assert.match(req.body!, /\nYou may spend 1 CP to replace one mission \(it returns to your deck\)\.\nYou have \d+ CP \| Deck: \d+ cards remaining$/);
    assert.ok(req.options.length >= 1 && req.options.every((o) => o.label === 'Replace this mission (1 CP)' && o.action.type === 'REPLACE_SECONDARY_MISSION'));
    for (const o of req.options) {
      const st = accepted(ctx, s, o.action);
      assert.equal(Number(st.players[String(p)].cp), cp - 1, '1 CP');
      // The review stays open on the new cards, unless the new card asks something first (its own prompt then).
      const view = requestFromResult(st, o.action, { success: true }, ctx);
      if (view === null) assert.notEqual(pendingRequests(ctx, st)[0]?.dialog, 'SecondaryMissionReviewDialog');
      else {
        assert.match(view.body!, /\nMission replaced! Review your new mission above\.$/);
        assert.deepEqual([view.options.length, view.decline!.label], [0, 'Continue']);
        after++;
      }
      paid++;
    }
  }
  assert.ok(paid > 0 && broke > 0 && after > 0, `replace ${paid}, no-CP ${broke}, after-replace ${after}`);

  // In the HUD: the review is the first prompt; Continue sends nothing and it stays closed (Godot clears the drawn list).
  const s = states.find((x) => (secondaryReviewRequest(ctx, x)?.options.length ?? 0) > 0)!;
  const w = new Window();
  const host = w.document.createElement('div') as unknown as HTMLElement;
  w.document.body.appendChild(host as never);
  const sent: Action[] = [];
  const hud = mountHud(host, { ctx, state: s, viewer: Number(s.meta.active_player) }, { onAction: (a) => sent.push(a) });
  assert.equal(hud.panels.prompt.request()?.dialog, 'SecondaryMissionReviewDialog');
  click([...hud.panels.prompt.el.querySelectorAll('.uk-prompt-foot [data-uk-action]')].find((b) => b.textContent === 'Continue') ?? null);
  assert.equal(sent.length, 0);
  assert.notEqual(hud.panels.prompt.request()?.dialog, 'SecondaryMissionReviewDialog');
  hud.update({ ctx, state: s, viewer: Number(s.meta.active_player) });
  assert.notEqual(hud.panels.prompt.request()?.dialog, 'SecondaryMissionReviewDialog', 'still dismissed after an update');
  hud.destroy();
});

test('SecondaryMissionReviewDialog is seat-local (Z3 online rejoin): the other seat\'s fresh HUD never raises it — it shows the decision the game waits on, or nothing; a "theirs" prompt shows no body', async () => {
  const { secondaryReviewRequest } = await import('../src/missions.ts');
  const { mountHud } = await import('../src/hud.ts');
  const { promptHtml, shownTo } = await import('../src/prompt.ts');
  const source = loadSource();
  const ctx = humanCtx(source);
  const states: State[] = [];
  replaySegments(source, Phase.COMMAND, { assistUnportedEntry: true, atHashPoint: (st) => void states.push(cloneValue(st) as State) });
  const s = states.find((x) => secondaryReviewRequest(ctx, x) !== null)!;
  const req = secondaryReviewRequest(ctx, s)!;
  const drawer = req.player;
  const other = 3 - drawer;
  assert.equal(req.local, true);
  assert.deepEqual([shownTo(req, drawer), shownTo(req, other)], [true, false]);
  // A rejoined client: the state alone, a fresh HUD.
  const rejoined = JSON.parse(JSON.stringify(s)) as State;
  const w = new Window();
  const mk = (viewer: number) => {
    const host = w.document.createElement('div') as unknown as HTMLElement;
    w.document.body.appendChild(host as never);
    return mountHud(host, { ctx, state: rejoined, viewer }, {});
  };
  const mine = mk(drawer);
  assert.equal(mine.panels.prompt.request()?.dialog, 'SecondaryMissionReviewDialog', 'the drawing player still reviews');
  mine.destroy();
  const theirs = mk(other);
  const shown = theirs.panels.prompt.request();
  assert.notEqual(shown?.dialog, 'SecondaryMissionReviewDialog', 'not on the other seat');
  // What it shows instead is the first request that is not the local review.
  const next = pendingRequests(ctx, rejoined).find((r) => shownTo(r, other)) ?? null;
  assert.equal(shown?.key ?? null, next?.key ?? null);
  theirs.destroy();
  // Any request rendered for the other seat: title + waiting line, no body (P1's mission text stayed on P2's screen).
  const html = promptHtml(req, other).html;
  assert.match(html, new RegExp(`Waiting for Player ${drawer}…`));
  assert.doesNotMatch(html, /NEW SECONDARY MISSIONS|uk-prompt-body/);
});

test('New-game "Secondary Missions:" (MainMenu P2-85): Tactical / Fixed per player; Fixed shows "Select Missions...", the dialog\'s two picks become "<A> + <B>"; Start is held for a Fixed player short of two; the config is what initializeSecondariesForGame reads', async () => {
  const { mountSecondaryModePicker, secondaryChoicesConfig, secondaryChoicesMissing, DEFAULT_SECONDARY_CHOICES } = await import('../src/new-game.ts');
  const { initializeSecondariesForGame } = await import('@w40k/engine/missions');
  const { Tx } = await import('@w40k/engine/core');
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const state = cloneValue(source.initialState) as State;
  const win = new Window({ width: 1200, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const changes: unknown[] = [];
  const picker = mountSecondaryModePicker(host, ctx, { state }, { onChange: (c) => changes.push(c) });
  const el = picker.el;
  assert.equal(el.querySelector('.uk-set-head')!.textContent, 'Secondary Missions:');
  assert.deepEqual(picker.choices(), DEFAULT_SECONDARY_CHOICES, 'both on Tactical');
  const btn = (p: number): HTMLElement => el.querySelector(`[data-uk-sm-select="${p}"]`) as unknown as HTMLElement;
  assert.equal(btn(1).hidden, true, 'the button shows only in Fixed mode');
  assert.equal(secondaryChoicesMissing(picker.choices()), null);
  // P1 -> Fixed: "Select Missions..." and Start held for P1.
  const mode = (p: number, v: string): void => {
    const s = el.querySelector(`[data-uk-sm-mode="${p}"]`) as unknown as HTMLSelectElement;
    s.value = v;
    s.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  };
  mode(1, 'fixed');
  assert.deepEqual([btn(1).hidden, btn(1).textContent], [false, 'Select Missions...']);
  assert.equal(secondaryChoicesMissing(picker.choices()), 1);
  // The dialog: FixedMissionSelectionDialog for P1; Cancel keeps the choice; two picks + Confirm set them.
  click(btn(1));
  const dlg = (): Element | null => el.querySelector('[data-uk-dialog="FixedMissionSelectionDialog"]');
  assert.ok(dlg(), 'the dialog opened');
  assert.match(String(el.querySelector('.uk-prompt-head h3')?.textContent), /Player 1$/);
  click(el.querySelector('.uk-prompt-foot [data-uk-action]'));
  assert.equal(dlg(), null, 'Cancel closes');
  assert.deepEqual(picker.choices()[1], { mode: 'fixed', missions: [] });
  picker.open(1);
  (el.querySelector('input[value="assassination"]') as unknown as HTMLInputElement).checked = true;
  (el.querySelector('input[value="bring_it_down"]') as unknown as HTMLInputElement).checked = true;
  click(el.querySelector('[data-uk-submit="pick"]'));
  assert.equal(dlg(), null, 'Confirm closes');
  assert.deepEqual(picker.choices()[1], { mode: 'fixed', missions: ['assassination', 'bring_it_down'] });
  assert.equal(btn(1).textContent, 'Assassination + Bring it Down');
  assert.equal(secondaryChoicesMissing(picker.choices()), null);
  // The config: P1 fixed on the two, P2 tactical; the engine sets P1's fixed missions from it.
  const config = secondaryChoicesConfig({ seed: 1 }, picker.choices());
  assert.deepEqual(config, { seed: 1, player1_secondary_mode: 'fixed', player1_fixed_missions: ['assassination', 'bring_it_down'], player2_secondary_mode: 'tactical', player2_fixed_missions: [] });
  const s = cloneValue(state) as State;
  s.meta.game_config = config;
  const r = initializeSecondariesForGame(ctx, s, new Tx(s));
  assert.equal(r['1']?.success, true, `P1 fixed set up: ${JSON.stringify(r['1'])}`);
  // Back to Tactical clears the picks (_on_p1_secondary_mode_changed).
  mode(1, 'tactical');
  assert.deepEqual(picker.choices()[1], { mode: 'tactical', missions: [] });
  assert.equal(btn(1).hidden, true);
  assert.ok(changes.length >= 3, 'the host hears each change');
  picker.destroy();
});
