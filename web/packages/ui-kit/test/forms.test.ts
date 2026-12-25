// The non-reactive dialogs and fight-step prompts (src/forms.ts) on cf_g01.
// Where the engine has the phase (deployment, movement, shooting) the
// dialog's answer is DISPATCHED and must succeed, the way the player would
// send it. FIGHT has no engine handler yet: there the requests are built from
// Godot's recorded state before each recorded fight action, and must offer
// that action (same unit / weapon / target) — Godot's own choice is in it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import { fileURLToPath } from 'node:url';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { fightTargetsInEngagement } from '@w40k/engine/rules/fight';
import { Phase, UnitStatus } from '@w40k/engine/state';
import {
  attackAssignmentRequest,
  engineAccepts,
  characterAttachRequest,
  consolidateRequest,
  disembarkPlacementRequest,
  combatDisembarkCouldApply,
  disembarkRequest,
  firingDeckRequest,
  formationsRequest,
  gameOverRequest,
  mountSaveLoad,
  pileInRequest,
  transportEmbarkRequest,
} from '../src/forms.ts';
import { mountPrompt, pendingRequests, requestFromResult } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import { endPhaseRequest } from '../src/endphase.ts';
import { phaseActions } from '../src/phase-bar.ts';
import type { State } from '../src/model.ts';
import { loadSource, recordedPoints } from './fixture.ts';

const source = loadSource();
const ctx = engineContextFor(source);
const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
const initial = (): State => cloneValue(source.initialState) as State;
const ok = (c: typeof ctx, s: State, a: Action): State => {
  const r = dispatch(c, s, a);
  assert.equal(r.success, true, `${a.type}: ${r.error ?? (r.errors ?? []).join('; ')}`);
  return s;
};
const docHost = (): HTMLElement => {
  const w = new Window();
  const h = w.document.createElement('div');
  w.document.body.appendChild(h);
  return h as unknown as HTMLElement;
};

// ── deployment (engine deployment handler) ──────────────────────────────

test('CharacterAttachDialog: the Blade Champions the engine lets join Custodian Guard Alpha; the pick is dispatched', () => {
  const s = initial();
  assert.equal(s.meta.phase, Phase.DEPLOYMENT);
  const req = characterAttachRequest(ctx, s, 'U_CUSTODIAN_GUARD_A')!;
  assert.equal(req.dialog, 'CharacterAttachDialog');
  assert.deepEqual(req.options.map((o) => o.id), ['U_BLADE_CHAMPION_A', 'U_BLADE_CHAMPION_B', 'U_BLADE_CHAMPION_C']);
  assert.equal(characterAttachRequest(ctx, s, 'U_BLADE_CHAMPION_A'), null, 'a CHARACTER takes no bodyguard dialog');
  // Through the prompt: tick one, confirm -> the engine attaches it.
  const got: Action[] = [];
  const p = mountPrompt(docHost(), { ctx, state: s, viewer: 1 }, { onAction: (a) => got.push(a) }, req);
  (p.el.querySelector('input[value="U_BLADE_CHAMPION_B"]') as unknown as HTMLInputElement).checked = true;
  (p.el.querySelector('[data-uk-submit="pick"]') as unknown as HTMLElement).click();
  assert.deepEqual(got, [{ type: 'ATTACH_CHARACTER_DEPLOYMENT', player: 1, bodyguard_id: 'U_CUSTODIAN_GUARD_A', character_ids: ['U_BLADE_CHAMPION_B'] }]);
  ok(ctx, s, got[0]);
  assert.equal(s.units.U_BLADE_CHAMPION_B.attached_to, 'U_CUSTODIAN_GUARD_A');
});

test('TransportEmbarkDialog: the units the engine lets start in the Stompa; a combined pick over capacity is refused before dispatch', () => {
  const s = initial();
  s.meta.active_player = 2;
  const req = transportEmbarkRequest(ctx, s, 'U_STOMPA_A')!;
  assert.equal(req.dialog, 'TransportEmbarkDialog');
  assert.ok(req.options.length >= 3, req.options.map((o) => o.id).join());
  assert.ok(!req.options.some((o) => o.id.startsWith('U_CUSTODIAN')), 'only the owner\'s units');
  const pick = req.options.slice(0, 2).map((o) => o.id);
  assert.equal(req.pick!.valid!(pick), true);
  ok(ctx, s, req.pick!.submit(pick));
  for (const id of pick) assert.equal(s.units[id].embarked_in, 'U_STOMPA_A');
  // Every candidate at once exceeds the 22 capacity: the engine refuses it, and so does the prompt.
  const all = req.options.map((o) => o.id);
  assert.equal(req.pick!.valid!(all), false);
  const fresh = initial();
  fresh.meta.active_player = 2;
  const got: Action[] = [];
  const p = mountPrompt(docHost(), { ctx, state: fresh, viewer: 2 }, { onAction: (a) => got.push(a) }, transportEmbarkRequest(ctx, fresh, 'U_STOMPA_A'));
  for (const b of p.el.querySelectorAll('input[data-uk-pick]')) (b as unknown as HTMLInputElement).checked = true;
  (p.el.querySelector('[data-uk-submit="pick"]') as unknown as HTMLElement).click();
  assert.equal(got.length, 0);
  assert.equal(p.el.getAttribute('data-uk-invalid'), 'true');
});

// ── shooting (engine shooting handler, human seat) ──────────────────────

test('WeaponOrderDialog: the Wartrike\'s two weapons after CONFIRM_TARGETS; the chosen order resolves through the engine', () => {
  const caps = new Map<number, State>();
  replaySegments(source, Phase.SHOOTING, { atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  // The first recorded SHOOT with two weapon types (Godot's dialog asks for an order then).
  const k = source.steps.findIndex((st, i) => st.action?.type === 'SHOOT' && caps.has(i - 1) && new Set(((st.action.payload as State)?.assignments ?? []).map((a: State) => a.weapon_id)).size >= 2);
  assert.ok(k > 0, 'a two-weapon SHOOT');
  const s = caps.get(k - 1)!;
  const shoot = source.steps[k].action as Action & { payload: { assignments: State[] } };
  assert.equal(shoot.type, 'SHOOT');
  const who = { player: shoot.player, actor_unit_id: shoot.actor_unit_id };
  ok(human, s, { type: 'SELECT_SHOOTER', ...who });
  for (const a of shoot.payload.assignments) ok(human, s, { type: 'ASSIGN_TARGET', ...who, payload: a });
  const confirm: Action = { type: 'CONFIRM_TARGETS', ...who };
  const r = dispatch(human, s, confirm);
  assert.equal(r.success, true);
  const req = requestFromResult(s, r.action ?? confirm, r.result as State)!;
  assert.equal(req.dialog, 'WeaponOrderDialog');
  const order = [...new Set(shoot.payload.assignments.map((a) => String(a.weapon_id)))];
  assert.ok(order.every((w, i) => (req.body ?? '').includes(`${i + 1}. ${w}`)), `${req.body} lists ${order}`);
  for (const o of req.options) ok(human, cloneValue(s) as State, o.action);
  ok(human, cloneValue(s) as State, req.decline!.action);
  // The Stompa has no Firing Deck: the engine's firing-deck setup offers nothing, so no dialog.
  assert.equal(firingDeckRequest(human, s, 'U_STOMPA_A'), null);
});

// ── movement (engine movement handler) ──────────────────────────────────

test('DisembarkDialog on a real recording (g25, R1 SM/SW 2.1.0): the Captain leaves the Repulsor; the board move is judged by the engine', () => {
  // g25 (R1's 2.1.0 export, kept here under a ui-kit name so it never collides with the engine corpus copy):
  // the Captain is embarked (reactively, inside the opponent's charge) and Godot's AI disembarks it at
  // step 767 (CONFIRM_DISEMBARK). Godot's recorded state just before it; the engine's MovementPhase judges.
  const g25 = loadSource(fileURLToPath(new URL('./fixtures/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.v2.1.0.json.gz', import.meta.url)));
  const k = g25.steps.findIndex((st) => st.action?.type === 'CONFIRM_DISEMBARK');
  assert.ok(k > 0);
  const rec = g25.steps[k].action as Action & { payload: { positions: Array<{ x: number; y: number }> } };
  const s = cloneValue(g25.initialState) as State;
  for (let i = 0; i < k; i++) {
    for (const b of g25.steps[i].batches ?? []) applyStateChanges(s as never, b.changes);
    if (g25.steps[i].residual?.length) applyStrictOps(s as never, g25.steps[i].residual!);
  }
  const c = engineContextFor(g25);
  const unit = String(rec.actor_unit_id);
  assert.ok(s.units[unit].embarked_in);
  // The dialog: DISEMBARK_UNIT is accepted.
  const ask = disembarkRequest(c, s, unit)!;
  assert.equal(ask.dialog, 'DisembarkDialog');
  ok(c, cloneValue(s) as State, ask.options[0].action);
  // The placement, through the prompt as a host drives it: one board move, active at once.
  const placement = disembarkPlacementRequest(c, s, unit)!;
  const sent: Action[] = [];
  const moves: unknown[] = [];
  const p = mountPrompt(docHost(), { ctx: c, state: s, viewer: Number(rec.player) }, { onAction: (a) => sent.push(a), onBoardMove: (m) => moves.push(m) }, placement);
  assert.equal((moves[0] as { kind: string }).kind, 'disembark');
  const far = p.setDraft({ '0': { x: rec.payload.positions[0].x + 600, y: rec.payload.positions[0].y } })!;
  assert.equal(far.valid, false);
  assert.match(far.errors.join(), /wholly within 3"/);
  const draft = Object.fromEntries(rec.payload.positions.map((pos, i) => [String(i), pos]));
  assert.equal(p.setDraft(draft)?.valid, true);
  (p.el.querySelector('[data-uk-submit="board"]') as unknown as HTMLElement).click();
  assert.equal(sent.length, 1);
  assert.deepEqual({ type: sent[0].type, actor_unit_id: sent[0].actor_unit_id, payload: sent[0].payload }, { type: rec.type, actor_unit_id: rec.actor_unit_id, payload: rec.payload });
  const after = ok(c, cloneValue(s) as State, sent[0]);
  assert.equal(after.units[unit].embarked_in ?? null, null);
  assert.equal(disembarkRequest(c, after, unit), null, 'not embarked any more: no dialog');
});

test('DisembarkDialog "Use Combat Disembark (18.04)" (DisembarkDialog.gd:126-185, Z2 sweep row 7): offered only with a foe near the transport; 6" set-up sent as can_setup_tactical=false', () => {
  const g25 = loadSource(fileURLToPath(new URL('./fixtures/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.v2.1.0.json.gz', import.meta.url)));
  const k = g25.steps.findIndex((st) => st.action?.type === 'CONFIRM_DISEMBARK');
  const rec = g25.steps[k].action as Action & { payload: { positions: Array<{ x: number; y: number }> } };
  const s0 = cloneValue(g25.initialState) as State;
  for (let i = 0; i < k; i++) {
    for (const b of g25.steps[i].batches ?? []) applyStateChanges(s0 as never, b.changes);
    if (g25.steps[i].residual?.length) applyStrictOps(s0 as never, g25.steps[i].residual!);
  }
  const c = engineContextFor(g25);
  const unit = String(rec.actor_unit_id);
  const tid = String(s0.units[unit].embarked_in);
  const t = s0.units[tid];
  const player = Number(s0.units[unit].owner);
  // Godot's dialog shows the tick only for a transport that has not moved / advanced / fallen back
  const s = cloneValue(s0) as State;
  s.units[tid].flags = { ...(s.units[tid].flags ?? {}), moved: false, advanced: false, fell_back: false };
  // No foe near the transport: one answer (Disembark), as Godot shows no tick.
  for (const e of Object.values(s.units) as State[]) if (Number(e.owner) !== player && e.embarked_in == null) for (const m of e.models ?? []) if (m.position) m.position = { x: 40 * 60 + m.position.x % 40, y: m.position.y };
  assert.equal(combatDisembarkCouldApply(s, unit), false);
  assert.deepEqual(disembarkRequest(c, s, unit)!.options.map((o) => o.id), ['disembark']);
  // A foe beside the hull, on the side away from Godot's set-up: Combat Disembark is offered.
  const hull = (t.models as State[])[0].position as { x: number; y: number };
  const cx = rec.payload.positions.reduce((a, p) => a + p.x, 0) / rec.payload.positions.length;
  const cy = rec.payload.positions.reduce((a, p) => a + p.y, 0) / rec.payload.positions.length;
  const len = Math.hypot(hull.x - cx, hull.y - cy) || 1;
  const foeId = Object.keys(s.units).find((id) => Number(s.units[id].owner) !== player && s.units[id].embarked_in == null && (s.units[id].models ?? []).some((m: State) => m.alive !== false && m.position))!;
  const foe = (s.units[foeId].models as State[]).find((m) => m.alive !== false && m.position)!;
  foe.position = { x: hull.x + ((hull.x - cx) / len) * 40 * 5, y: hull.y + ((hull.y - cy) / len) * 40 * 5 };
  assert.equal(combatDisembarkCouldApply(s, unit), true);
  const ask = disembarkRequest(c, s, unit)!;
  assert.deepEqual(ask.options.map((o) => o.id), ['disembark', 'combat']);
  const combat = ask.options[1];
  assert.equal(combat.label, 'Use Combat Disembark (18.04)');
  assert.deepEqual(combat.action.payload, { can_setup_tactical: false });
  // The engine accepts it; the placement it leads to is the 6" Combat Disembark (the board's ring follows maxInches).
  const r1 = dispatch(c, cloneValue(s) as State, combat.action);
  assert.equal(r1.success, true, String(r1.error));
  const place = requestFromResult(s, combat.action, r1.result as State, c)!;
  const move = place.options[0].board!;
  assert.equal(move.kind, 'disembark');
  assert.equal(move.maxInches, 6);
  assert.match(move.notes.join(' '), /Combat Disembark \(18\.04\): set up wholly within 6"/);
  const tactical = requestFromResult(s, ask.options[0].action, dispatch(c, cloneValue(s) as State, ask.options[0].action).result as State, c)!;
  assert.equal(tactical.options[0].board!.maxInches, 3);
  // The engine judges the draft at 6": too far says 6" (3" for the plain disembark).
  const draft = Object.fromEntries(rec.payload.positions.map((pos, i) => [String(i), pos]));
  const far = { ...draft, '0': { x: rec.payload.positions[0].x + 600, y: rec.payload.positions[0].y } };
  assert.match(move.validate(far).errors.join(), /wholly within 6"/);
  assert.match(tactical.options[0].board!.validate(far).errors.join(), /wholly within 3"/);
  // Confirm sends CONFIRM_DISEMBARK with can_setup_tactical=false; the engine applies the combat mode (battle-shocked, no charge).
  assert.equal(move.validate(draft).valid, true, move.validate(draft).errors.join());
  const sent = move.action(draft);
  assert.equal((sent.payload as State).can_setup_tactical, false);
  const after = ok(c, cloneValue(s) as State, sent);
  assert.equal(after.units[unit].embarked_in ?? null, null);
  assert.equal(after.units[unit].flags?.battle_shocked, true);
  assert.equal(after.units[unit].flags?.cannot_charge, true);
});

// ── fight from Godot's recorded states (the request offers the recorded action) ──

const { points } = recordedPoints();
const before = (step: number): State => points[step - 1].state;

test('AttackAssignmentDialog: every recorded ASSIGN_ATTACKS in cf_g01 is one of the dialog\'s rows x targets', () => {
  let n = 0;
  source.steps.forEach((st, i) => {
    const a = st.action;
    if (a?.type !== 'ASSIGN_ATTACKS') return;
    const req = attackAssignmentRequest(ctx, before(i), String(a.unit_id));
    assert.ok(req, `step ${i}: dialog for ${a.unit_id}`);
    // RulesEngine.get_weapon_profile matches the id with and without the type suffix (the AI records either).
    const row = req.assign!.rows.find((r) => r.id === a.weapon_id || r.id === `${a.weapon_id}_melee`);
    assert.ok(row, `step ${i}: weapon ${a.weapon_id} in ${req.assign!.rows.map((r) => r.id)}`);
    assert.ok(req.assign!.targets.some((t) => t.id === a.target_id), `step ${i}: target ${a.target_id}`);
    // FightController._on_attacks_confirmed: one BATCH_FIGHT_ACTIONS {ASSIGN_ATTACKS…, CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE}.
    const out = req.assign!.submit({ [row.id]: String(a.target_id) }) as Action & { sub_actions: Action[] };
    assert.equal(out.type, 'BATCH_FIGHT_ACTIONS');
    assert.ok(out.sub_actions.some((x) => x.type === 'ASSIGN_ATTACKS' && x.weapon_id === row.id && x.target_id === a.target_id && x.unit_id === a.unit_id && x.player === a.player));
    assert.deepEqual(out.sub_actions.slice(-2).map((x) => x.type), ['CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE']);
    n++;
  });
  assert.equal(n, source.steps.filter((st) => st.action?.type === 'ASSIGN_ATTACKS').length);
  assert.ok(n > 0);
});

test('PileInDialog / ConsolidateDialog: offered before every recorded PILE_IN / CONSOLIDATE in cf_g01', () => {
  const seen = { PILE_IN: 0, CONSOLIDATE: 0 };
  source.steps.forEach((st, i) => {
    const a = st.action;
    if (a?.type !== 'PILE_IN' && a?.type !== 'CONSOLIDATE') return;
    const req = (a.type === 'PILE_IN' ? pileInRequest : consolidateRequest)(before(i), String(a.unit_id));
    assert.ok(req, `step ${i}: ${a.type} for ${a.unit_id}`);
    assert.equal(req.variant, 'board');
    assert.equal(req.options[0].action.type, a.type);
    assert.equal(req.options[0].action.unit_id, a.unit_id);
    seen[a.type as 'PILE_IN' | 'CONSOLIDATE']++;
  });
  const count = (t: string): number => source.steps.filter((st) => st.action?.type === t).length;
  assert.deepEqual(seen, { PILE_IN: count('PILE_IN'), CONSOLIDATE: count('CONSOLIDATE') });
  assert.ok(seen.PILE_IN > 0 && seen.CONSOLIDATE > 0);
});

test('PileInDialog board move (Y3, FightController pivots): a draft entry\'s `rotation` goes in `rotations`; a model only turned where it stands is no movement', () => {
  const i = source.steps.findIndex((st) => st.action?.type === 'PILE_IN');
  const a = source.steps[i].action!;
  const s = before(i);
  const req = pileInRequest(s, String(a.unit_id), ctx)!;
  const bm = req.options[0].board!;
  const models = (s.units[String(a.unit_id)].models as Array<{ position: { x: number; y: number } }>);
  const moved = { x: models[0].position.x, y: models[0].position.y - 20, rotation: 0.5 };
  const still = { x: models[1].position.x, y: models[1].position.y, rotation: -0.25 };
  const act = bm.action({ '0': moved, '1': still }) as Action & { movements: Record<string, unknown>; rotations?: Record<string, number> };
  assert.deepEqual(act.movements, { '0': { x: moved.x, y: moved.y } });
  assert.deepEqual(act.rotations, { '0': 0.5, '1': -0.25 });
  const plain = bm.action({ '0': { x: moved.x, y: moved.y } }) as Action & { movements: Record<string, unknown>; rotations?: unknown };
  assert.deepEqual(plain.movements, { '0': { x: moved.x, y: moved.y } });
  assert.equal(plain.rotations, undefined, 'no turn, no rotations key');
});

// ── formations / game over / save-load ──────────────────────────────────

test('GameOverDialog: from the final recorded state (meta.game_ended, winner); nothing mid-game', () => {
  const last = points[points.length - 1].state;
  assert.equal(last.meta.game_ended, true);
  // GameOverDialog.gd's banner for the viewer's seat, then its reason / final score / rounds lines (game-over.ts)
  const won = gameOverRequest(last, last.meta.winner);
  assert.equal(won?.title, 'VICTORY!');
  assert.equal(gameOverRequest(last, 3 - last.meta.winner)?.title, 'DEFEAT');
  assert.match(won?.body ?? '', /^.+ · .+: \d+ VP {2}\(Primary \d+ \+ Secondary \d+\) · .+: \d+ VP {2}\(Primary \d+ \+ Secondary \d+\) · Battle Rounds: \d \/ 5$/);
  assert.deepEqual(won?.options.map((o) => o.label), ['Return to Menu']);
  assert.equal(gameOverRequest(initial(), 1), null);
  assert.equal(formationsRequest(ctx, initial(), 1), null, 'formations only in the FORMATIONS phase');
});

test('SaveLoadDialog: host callbacks for save / load / delete; no engine action', () => {
  const calls: string[] = [];
  const s = initial();
  const p = mountSaveLoad(docHost(), { ctx, state: s, viewer: 1 }, { slots: [{ id: 'a', name: 'Before charge', when: '2026-12-22' }], onSave: (n) => calls.push(`save:${n}`), onLoad: (id) => calls.push(`load:${id}`), onDelete: (id) => calls.push(`delete:${id}`) });
  (p.el.querySelector('[data-uk-load="a"]') as unknown as HTMLElement).click();
  (p.el.querySelector('[data-uk-delete="a"]') as unknown as HTMLElement).click();
  const form = p.el.querySelector('form') as unknown as HTMLFormElement;
  form.dispatchEvent(new (form.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event('submit', { cancelable: true, bubbles: true }));
  assert.deepEqual(calls, ['load:a', 'delete:a', `save:Round ${s.meta.battle_round ?? ''}`.trim()]);
  assert.equal(UnitStatus.UNDEPLOYED, s.units.U_STOMPA_A.status, 'state untouched');
});

// ── fight, through the engine (FightPhase ported: Y6) ────────────────────

test('FIGHT through the engine: the pending prompt at each recorded pile-in / attack / consolidate offers Godot\'s choice, and it dispatches', () => {
  const caps = new Map<number, State>();
  const reps = replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  assert.ok(reps.every((r) => r.status === 'exact' || r.status === 'exact_to_exit'), 'cf_g01 FIGHT segments exact');
  const seen = { PILE_IN: 0, ASSIGN_ATTACKS: 0, CONSOLIDATE: 0 };
  source.steps.forEach((st, i) => {
    const a = st.action;
    if (a === undefined || !(a.type in seen)) return;
    // Exporter 2.1.0 phase-completing actions are recorded after the phase step they caused: the state
    // before them is not a Fight hash point (the recorded-state test above covers them).
    if (st.phaseCompleting === true) return;
    const s = caps.get(i - 1);
    if (s === undefined) return;
    const reqs = pendingRequests(ctx, s);
    if (a.type === 'ASSIGN_ATTACKS') {
      const req = reqs.find((r) => r.dialog === 'AttackAssignmentDialog');
      assert.ok(req, `step ${i}: attack prompt (${reqs.map((r) => r.dialog)})`);
      const row = req.assign!.rows.find((r) => r.id === a.weapon_id || r.id === `${a.weapon_id}_melee`)!;
      assert.ok(row, `step ${i}: ${a.weapon_id}`);
      // The one batch (assign, confirm, roll) is accepted: the fight resolves in the answer.
      const batch = req.assign!.submit({ [row.id]: String(a.target_id) }) as Action;
      ok(ctx, cloneValue(s) as State, batch);
    } else {
      const req = reqs.find((r) => r.dialog === (a.type === 'PILE_IN' ? 'PileInDialog' : 'ConsolidateDialog'));
      assert.ok(req, `step ${i}: ${a.type} prompt (${reqs.map((r) => r.dialog)})`);
      const mine = req.options.filter((o) => o.action.unit_id === a.unit_id);
      assert.ok(mine.length > 0, `step ${i}: ${a.unit_id} offered`);
      if (a.chosen_objective) assert.ok(mine.some((o) => o.action.chosen_objective === a.chosen_objective), `step ${i}: objective ${a.chosen_objective} offered`);
      // The board supplies the movements (Godot's recorded ones here); the option is the one Godot took
      // (its objective), else the first the engine accepts with those movements.
      const opt = mine.find((o) => o.action.chosen_objective === a.chosen_objective) ?? mine.find((o) => engineAccepts(ctx, s, { ...o.action, player: a.player, movements: a.movements })) ?? mine[0];
      ok(ctx, cloneValue(s) as State, { ...opt.action, player: a.player, movements: a.movements });
    }
    seen[a.type as keyof typeof seen]++;
  });
  // Every recorded fight move / attack the segment replay reached (all segments are exact: all of them).
  const count = (t: string): number => source.steps.filter((st, k) => st.action?.type === t && st.phaseCompleting !== true && caps.has(k - 1)).length;
  assert.deepEqual(seen, { PILE_IN: count('PILE_IN'), ASSIGN_ATTACKS: count('ASSIGN_ATTACKS'), CONSOLIDATE: count('CONSOLIDATE') });
  assert.ok(seen.PILE_IN > 0 && seen.ASSIGN_ATTACKS > 0 && seen.CONSOLIDATE > 0);
});

// ── the board-move contract (agreed with @w40k/board) ────────────────────

test('board moves: the pile-in prompt hands the board a BoardMove; drafts are judged by the engine; Confirm sends the move', () => {
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const i = source.steps.findIndex((st, k) => st.action?.type === 'PILE_IN' && caps.has(k - 1));
  const a = source.steps[i].action as Action & { movements: { [k: string]: { x: number; y: number } } };
  const s = caps.get(i - 1)!;
  const moves: unknown[] = [];
  const sent: Action[] = [];
  const req = pendingRequests(ctx, s).find((r) => r.dialog === 'PileInDialog')!;
  const only = { ...req, options: req.options.filter((o) => o.action.unit_id === a.unit_id) };
  const p = mountPrompt(docHost(), { ctx, state: s, viewer: Number(a.player) }, { onAction: (x) => sent.push(x), onBoardMove: (m) => moves.push(m) }, only);
  // One board move: active at once, handed to the board.
  assert.equal(moves.length, 1);
  const move = p.boardMove()!;
  assert.equal(move.kind, 'pile_in');
  assert.equal(move.unitId, a.unit_id);
  const confirm = p.el.querySelector('[data-uk-submit="board"]') as unknown as HTMLElement;
  // Before any drag: piling in without moving is a legal answer (the engine accepts empty movements), so
  // Confirm is on and says so (Y6 / Z4-14: an overrun pile-in with nothing in reach had no way out).
  assert.equal(move.validate({}).valid, true, 'the engine accepts a pile-in with no model moved');
  assert.ok(!confirm.hasAttribute('disabled'));
  assert.equal(p.el.querySelector('[data-uk-board-status]')?.textContent, 'Drag the models on the board, or Confirm to stay where they are.');
  // A model dragged 20" away: the engine refuses it; Confirm stays off and nothing is sent.
  const [idx, pos] = Object.entries(a.movements)[0];
  const far = p.setDraft({ [idx]: { x: pos.x + 800, y: pos.y } })!;
  assert.equal(far.valid, false);
  assert.ok(far.errors.length > 0);
  assert.equal(p.el.querySelector('[data-uk-board-status]')?.getAttribute('data-uk-valid'), 'false');
  assert.ok(confirm.hasAttribute('disabled'));
  confirm.click();
  assert.equal(sent.length, 0);
  // Godot's own movements: legal; Confirm sends the PILE_IN with them, and the engine applies it.
  assert.equal(p.setDraft(a.movements)?.valid, true);
  assert.ok(!confirm.hasAttribute('disabled'));
  confirm.click();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'PILE_IN');
  assert.deepEqual(sent[0].movements, a.movements);
  ok(ctx, cloneValue(s) as State, sent[0]);
  p.destroy();
  assert.equal(moves[moves.length - 1], null, 'destroy ends the board move');
  // No drag at all: Confirm sends the PILE_IN with no movements, and the engine applies it.
  const sent2: Action[] = [];
  const p2 = mountPrompt(docHost(), { ctx, state: s, viewer: Number(a.player) }, { onAction: (x) => sent2.push(x) }, only);
  (p2.el.querySelector('[data-uk-submit="board"]') as unknown as HTMLElement).click();
  assert.equal(sent2.length, 1);
  assert.deepEqual([sent2[0].type, sent2[0].unit_id, sent2[0].movements], ['PILE_IN', a.unit_id, {}]);
  ok(ctx, cloneValue(s) as State, sent2[0]);
  p2.destroy();
});

test("PileInDialog 'Skip (No Movement)' / ConsolidateDialog 'Confirm (No Models Move)': the picked unit's move with no movements, as Godot's skip buttons send it", () => {
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const cases = [
    { kind: 'PILE_IN', dialog: 'PileInDialog', label: 'Skip (No Movement)' },
    { kind: 'CONSOLIDATE', dialog: 'ConsolidateDialog', label: 'Confirm (No Models Move)' },
  ];
  for (const c of cases) {
    const i = source.steps.findIndex((st, k) => st.action?.type === c.kind && caps.has(k - 1));
    assert.ok(i > 0, `a recorded ${c.kind}`);
    const a = source.steps[i].action as Action & { movements: { [k: string]: { x: number; y: number } } };
    const s = caps.get(i - 1)!;
    const req = pendingRequests(ctx, s).find((r) => r.dialog === c.dialog)!;
    assert.ok(req, `${c.dialog} before step ${i}`);
    const sent: Action[] = [];
    // every offered unit (the step's prompt), nothing picked yet: no skip button shown
    const p = mountPrompt(docHost(), { ctx, state: s, viewer: Number(a.player) }, { onAction: (x) => sent.push(x) }, req);
    const skip = p.el.querySelector('[data-uk-submit="board-stay"]') as unknown as HTMLElement;
    assert.ok(skip, 'the skip button is in the board-move footer');
    if (req.options.filter((o) => o.board).length > 1) assert.equal(skip.style.display, 'none', 'hidden until a unit is picked');
    // pick the recorded unit: its skip button shows, labelled as Godot's dialog
    const idx = req.options.findIndex((o) => o.board && o.action.unit_id === a.unit_id);
    (p.el.querySelector(`[data-uk-board="${idx}"]`) as unknown as HTMLElement).click();
    assert.equal(skip.style.display, '');
    assert.equal(skip.textContent, c.label);
    // a draft on the board does not change it: Godot's skip sends movements {} (FightController._on_pile_in_skipped)
    if (a.movements && Object.keys(a.movements).length) p.setDraft(a.movements);
    skip.click();
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].type, sent[0].unit_id, sent[0].movements], [c.kind, a.unit_id, {}]);
    ok(ctx, cloneValue(s) as State, sent[0]);
    p.destroy();
  }
});


test('PileInDialog / ConsolidateDialog: Auto Pile In / Auto Consolidate load the host solver\'s draft for review, Reset Positions clears it (tutorial gap 1)', () => {
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const cases = [
    { kind: 'PILE_IN', dialog: 'PileInDialog', label: 'Auto Pile In', none: 'Auto pile-in: no legal move (models already in base contact or no enemy in reach)' },
    { kind: 'CONSOLIDATE', dialog: 'ConsolidateDialog', label: 'Auto Consolidate', none: 'Auto consolidate: no legal move (models already in base contact or no enemy in reach)' },
  ];
  for (const c of cases) {
    const i = source.steps.findIndex((st, k) => st.action?.type === c.kind && caps.has(k - 1) && Object.keys((st.action?.movements ?? {}) as object).length > 0);
    assert.ok(i > 0, `a recorded ${c.kind} with models moved`);
    const a = source.steps[i].action as Action & { movements: { [k: string]: { x: number; y: number } } };
    const s = caps.get(i - 1)!;
    const req = pendingRequests(ctx, s).find((r) => r.dialog === c.dialog)!;
    const only = { ...req, options: req.options.filter((o) => o.board && o.action.unit_id === a.unit_id).slice(0, 1) };
    // Without a solver: no Auto button (Godot's dialog always has one; the host decides here).
    const p0 = mountPrompt(docHost(), { ctx, state: s, viewer: Number(a.player) }, {}, only);
    assert.equal((p0.el.querySelector('[data-uk-submit="board-auto"]') as unknown as HTMLElement).style.display, 'none');
    p0.destroy();
    // The host's solver (here: the movements Godot recorded for this move) answers the Auto button.
    const asked: string[] = [];
    const shown: object[] = [];
    const sent: Action[] = [];
    let result: { [k: string]: { x: number; y: number } } | null = {};
    const p = mountPrompt(docHost(), { ctx, state: s, viewer: Number(a.player) }, { onAction: (x) => sent.push(x), autoMove: (m) => (asked.push(`${m.kind}:${m.unitId}`), result), onMoveDraft: (d) => shown.push(d) }, only);
    const auto = p.el.querySelector('[data-uk-submit="board-auto"]') as unknown as HTMLElement;
    const reset = p.el.querySelector('[data-uk-submit="board-reset"]') as unknown as HTMLElement;
    const confirm = p.el.querySelector('[data-uk-submit="board"]') as unknown as HTMLElement;
    assert.equal(auto.style.display, '');
    assert.equal(auto.textContent, c.label);
    assert.equal(reset.style.display, 'none', 'nothing to reset before a draft');
    // No legal move: Godot's status line; the draft and the board are untouched.
    auto.click();
    assert.deepEqual(asked, [`${c.kind === 'PILE_IN' ? 'pile_in' : 'consolidate'}:${a.unit_id}`]);
    assert.equal(p.el.querySelector('[data-uk-board-status]')?.textContent, c.none);
    assert.equal(shown.length, 0);
    // A solved move: the board shows it (onMoveDraft), the engine judges it, Reset appears, Confirm sends it.
    result = a.movements;
    auto.click();
    assert.deepEqual(shown, [a.movements]);
    assert.equal(p.el.querySelector('[data-uk-board-status]')?.getAttribute('data-uk-valid'), 'true');
    assert.equal(reset.style.display, '');
    // Reset Positions: the board's draft cleared ({}), Confirm back to the no-move answer.
    reset.click();
    assert.deepEqual(shown[shown.length - 1], {});
    assert.equal(reset.style.display, 'none');
    auto.click();
    assert.ok(!confirm.hasAttribute('disabled'));
    confirm.click();
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].type, sent[0].unit_id, sent[0].movements], [c.kind, a.unit_id, a.movements]);
    ok(ctx, cloneValue(s) as State, sent[0]);
    p.destroy();
  }
});

test('board moves: an Objective Consolidation option carries its objective into the move', () => {
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const i = source.steps.findIndex((st, k) => st.action?.type === 'CONSOLIDATE' && st.action.chosen_objective && caps.has(k - 1));
  assert.ok(i > 0, 'a recorded objective consolidation');
  const a = source.steps[i].action as Action & { movements: State; chosen_objective: string };
  const s = caps.get(i - 1)!;
  const req = pendingRequests(ctx, s).find((r) => r.dialog === 'ConsolidateDialog')!;
  const opt = req.options.find((o) => o.board?.objective === a.chosen_objective && o.action.unit_id === a.unit_id)!;
  assert.ok(opt, `objective ${a.chosen_objective} offered as a board move`);
  assert.equal(opt.board!.validate(a.movements).valid, true);
  const sent = opt.board!.action(a.movements);
  assert.equal(sent.chosen_objective, a.chosen_objective);
  ok(ctx, cloneValue(s) as State, { ...sent, player: a.player });
});

// ── scoring (end of turn): discard / end ────────────────────────────────

test('Scoring: the end-of-turn discard prompt offers each active card the engine lets go; every answer dispatches; END_SCORING goes out without a question while cards are held', () => {
  const caps = new Map<number, State>();
  replaySegments(source, Phase.SCORING, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  let seen = 0;
  for (const s of caps.values()) {
    if (Number(s.meta.phase) !== Phase.SCORING) continue;
    const req = pendingRequests(human, s).find((r) => r.dialog === 'MissionDiscardDialog');
    if (req === undefined) continue;
    seen++;
    assert.ok(req.options.length >= 1);
    for (const o of req.options) ok(human, cloneValue(s) as State, o.action);
    const end = { type: 'END_SCORING', player: s.meta.active_player };
    assert.equal(endPhaseRequest(human, s, end), null, 'active cards: the discard prompt is the question');
    ok(human, cloneValue(s) as State, end);
  }
  assert.ok(seen > 0, 'a Scoring state with cards to discard');
});

// ── Epic Challenge on a real SM/SW recording (g29, R1's corpus via Z3) ────

test('EpicChallengeDialog on g29 (human seats): selecting a CHARACTER to fight raises it from the result and from the phase\'s offers; use and decline dispatch', () => {
  const g29 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g29_mvm_disruption_vs_priority_assets_1_4029.json.gz', import.meta.url)));
  const hum = engineContextFor(g29, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(g29, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  let found = 0;
  for (const [k, s0] of caps) {
    const a = g29.steps[k + 1]?.action;
    if (a === undefined) continue;
    const s = cloneValue(s0) as State;
    const r = dispatch(hum, s, a);
    if (!r.success || (r.result as State | undefined)?.trigger_epic_challenge !== true) continue;
    found++;
    const fromResult = requestFromResult(s, r.action ?? a, r.result as State, hum)!;
    assert.equal(fromResult.dialog, 'EpicChallengeDialog');
    const pending = pendingRequests(hum, s).find((q) => q.dialog === 'EpicChallengeDialog');
    assert.ok(pending, 'the phase offers it too (USE/DECLINE_EPIC_CHALLENGE)');
    for (const x of [fromResult.options[0].action, fromResult.decline!.action, pending.options[0].action]) ok(hum, cloneValue(s) as State, x);
    break;
  }
  assert.ok(found > 0, 'g29 reaches an Epic Challenge');
});

// ── Tank Shock on a real recording (g39: the Stompa's charge; Godot's AI picks a target) ──

test('TankShockDialog on g39 (human seats): the engine\'s USE_TANK_SHOCK template becomes one option per enemy unit it accepts, Godot\'s target among them; use and decline dispatch', () => {
  const g39 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g39_ovw_priority_assets_vs_reconnaissance_3_4039.json.gz', import.meta.url)));
  const hum = engineContextFor(g39, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(g39, Phase.CHARGE, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const k = g39.steps.findIndex((st, i) => st.action?.type === 'USE_TANK_SHOCK' && caps.has(i - 1));
  assert.ok(k > 0, 'a recorded USE_TANK_SHOCK with the engine state before it');
  const rec = g39.steps[k].action as Action & { payload: { target_unit_id: string } };
  const s = caps.get(k - 1)!;
  const req = pendingRequests(hum, s).find((r) => r.dialog === 'TankShockDialog')!;
  assert.ok(req, 'Tank Shock prompt');
  const mine = req.options.find((o) => (o.action.payload as State)?.target_unit_id === rec.payload.target_unit_id);
  assert.ok(mine, `Godot's target ${rec.payload.target_unit_id} offered (${req.options.map((o) => (o.action.payload as State).target_unit_id)})`);
  ok(hum, cloneValue(s) as State, mine.action);
  ok(hum, cloneValue(s) as State, req.decline!.action);
});

test('TankShockResultDialog on g39 (Z2 sweep row 50): USE_TANK_SHOCK\'s tank_shock_result signal becomes Godot\'s result card (dice 5+, mortal wounds, Toughness); OK only closes it; none for an AI charger', () => {
  const g39 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g39_ovw_priority_assets_vs_reconnaissance_3_4039.json.gz', import.meta.url)));
  const hum = engineContextFor(g39, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(g39, Phase.CHARGE, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const k = g39.steps.findIndex((st, i) => st.action?.type === 'USE_TANK_SHOCK' && caps.has(i - 1));
  const rec = g39.steps[k].action as Action & { payload: { target_unit_id: string } };
  const s = cloneValue(caps.get(k - 1)!) as State;
  const req = pendingRequests(hum, s).find((r) => r.dialog === 'TankShockDialog')!;
  const use = req.options.find((o) => (o.action.payload as State)?.target_unit_id === rec.payload.target_unit_id)!;
  const before = cloneValue(s) as State;
  const r = dispatch(hum, s, use.action);
  assert.equal(r.success, true, String(r.error));
  const sig = (r.events as unknown as State[]).find((e) => e.type === 'phase_signal' && e.name === 'tank_shock_result')!;
  assert.ok(sig, 'the engine emits tank_shock_result');
  const res = sig.data.result as State;
  // Without the dispatch's events: nothing new (the old behaviour); with them: the result card.
  assert.notEqual(requestFromResult(before, use.action, r.result as State, hum)?.dialog, 'TankShockResultDialog');
  const card = requestFromResult(s, use.action, r.result as State, hum, r.events as unknown as State[])!;
  assert.equal(card.dialog, 'TankShockResultDialog');
  assert.equal(card.title, 'TANK SHOCK Result');
  assert.equal(card.player, Number(use.action.player ?? s.meta.active_player));
  assert.deepEqual(card.dice![0].rolls.map((d) => d.value), res.dice_rolls);
  assert.deepEqual(card.dice![0].rolls.map((d) => d.hit), (res.dice_rolls as number[]).map((v) => v >= 5));
  assert.match(card.body!, / rammed into /);
  assert.match(card.body!, new RegExp(`Roll ${res.dice_count}D6 \\(Toughness ${res.toughness}, 5\\+ = mortal wound\\):`));
  assert.match(card.body!, Number(res.mortal_wounds) > 0 ? new RegExp(`${res.mortal_wounds} mortal wounds? dealt!`) : /No mortal wounds dealt\./);
  // OK closes it: no engine action.
  const sent: Action[] = [];
  const p = mountPrompt(docHost(), { ctx: hum, state: s, viewer: card.player }, { onAction: (a) => sent.push(a) }, card);
  assert.match(p.el.textContent ?? '', /TANK SHOCK Result/);
  (p.el.querySelector('[data-uk-action]') as unknown as HTMLElement).click();
  assert.deepEqual(sent.map((a) => a.type), ['__UI_CANCEL__']);
  p.destroy();
  // An AI charger: Godot skips the card.
  const ai = engineContextFor(g39, { windowDecider: null, seats: { isAi: (pl: number) => pl === card.player, networked: false } });
  assert.notEqual(requestFromResult(s, use.action, r.result as State, ai, r.events as unknown as State[])?.dialog, 'TankShockResultDialog');
});

// ── Counter-Offensive on cf_g01 (Godot's AI used it twice; human seats here) ──

test('CounterOffensiveDialog on cf_g01: the fought-attack result raises it with Godot\'s texts, Godot\'s unit is offered, Fight Next and Decline dispatch', () => {
  const hum = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  let found = 0;
  for (let k = 2; k < source.steps.length; k++) {
    const rec = source.steps[k].action as (Action & { unit_id: string; player: number }) | undefined;
    const trigger = source.steps[k - 1].action;
    if (rec?.type !== 'USE_COUNTER_OFFENSIVE' || trigger === undefined || !caps.has(k - 2)) continue;
    const s = cloneValue(caps.get(k - 2)!) as State;
    // Godot's AI resolved the attack in one go; with human seats the fight pauses at each dice stage
    // (FightController's dock): continue through it as the player does, then the saves open the offer.
    let r = dispatch(hum, s, trigger);
    assert.ok(r.success, `${trigger.type} re-dispatched: ${r.error}`);
    const fight = hum.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof hum, st: State): Action[] };
    for (let g = 0; g < 10 && (s.phase_state!.fight as State).awaiting_counter_offensive !== true; g++) {
      const next = fight.availableActions(hum, s).find((a) => ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES'].includes(String(a.type)));
      assert.ok(next, 'a dice-stage step to continue with');
      r = dispatch(hum, s, { ...next, player: Number(next.player ?? trigger.player) } as Action);
      assert.ok(r.success, `${String(next.type)}: ${r.error}`);
    }
    const res = r.result as State;
    assert.equal(res.trigger_counter_offensive, true, `the attack of step ${k - 1} opens the offer`);
    const req = requestFromResult(s, r.action!, res, hum)!;
    assert.equal(req.dialog, 'CounterOffensiveDialog');
    assert.equal(req.player, rec.player);
    assert.equal(req.title, `Counter-Offensive Available - Player ${rec.player}`);
    assert.match(req.body!, new RegExp(`Cost: 2 CP \\(You have ${Number(s.players[String(rec.player)].cp)} CP\\)`));
    assert.ok(req.options.every((o) => o.label === 'Fight Next (2 CP)'));
    const mine = req.options.find((o) => o.action.unit_id === rec.unit_id);
    assert.ok(mine, `Godot's ${rec.unit_id} offered (${req.options.map((o) => o.action.unit_id)})`);
    assert.equal(mine.group, String((res.counter_offensive_eligible_units as State[]).find((u) => u.unit_id === rec.unit_id)!.unit_name));
    const used = ok(hum, cloneValue(s) as State, mine.action);
    assert.equal((used.phase_state!.fight as State).awaiting_counter_offensive, false);
    assert.equal(Number(used.players[String(rec.player)].cp), Number(s.players[String(rec.player)].cp) - 2);
    const declined = ok(hum, cloneValue(s) as State, req.decline!.action);
    assert.equal(Number(declined.players[String(rec.player)].cp), Number(s.players[String(rec.player)].cp));
    const host = docHost();
    const sent: Action[] = [];
    mountPrompt(host, { ctx: hum, state: s, viewer: rec.player }, { onAction: (a) => sent.push(a) }, req);
    assert.match(host.textContent ?? '', /Fight Next \(2 CP\)/);
    assert.match(host.textContent ?? '', /Select a unit to fight next:/);
    // Each row names its unit (Godot's NameLabel beside the button); clicking Godot's unit's button sends its USE.
    const legends = [...host.querySelectorAll('legend')].map((l) => l.textContent);
    assert.deepEqual(legends, req.options.map((o) => o.group));
    const row = [...host.querySelectorAll('fieldset')].find((f) => f.querySelector('legend')?.textContent === mine.group)!;
    (row.querySelector('button') as unknown as HTMLElement).click();
    assert.deepEqual(sent, [mine.action]);
    found++;
  }
  assert.equal(found, 2, 'both of cf_g01\'s recorded Counter-Offensives');
});

// ── Firing Deck on R1's g73 (a Battlewagon carrying two Gretchin mobs) ──

test('Firing Deck on g73 (human seat): SELECT_SHOOTER loans Godot\'s guns to the Battlewagon at once (ShootingPhase._compute_firing_deck_plan is always "auto"), so no FiringDeckDialog comes up', () => {
  const g73 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-extra/g73_cvo_take_and_hold_vs_priority_assets_2_4073.json.gz', import.meta.url)));
  const hum = engineContextFor(g73, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(g73, Phase.SHOOTING, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  // The first recorded SHOOT of the Battlewagon (Godot's AI shot it atomically); a human selects it first.
  const k = g73.steps.findIndex((st, i) => st.action?.type === 'SHOOT' && st.action.actor_unit_id === 'U_BATTLEWAGON_A' && caps.has(i - 1));
  assert.ok(k > 0, 'a recorded Battlewagon SHOOT with the engine state before it');
  const s = cloneValue(caps.get(k - 1)!) as State;
  const sel: Action = { type: 'SELECT_SHOOTER', player: Number(s.units.U_BATTLEWAGON_A.owner), actor_unit_id: 'U_BATTLEWAGON_A' };
  const r = dispatch(hum, s, sel);
  assert.equal(r.success, true, r.error ?? '');
  assert.notEqual((r.result as State | undefined)?.firing_deck_selection_required, true, 'no selection pause');
  assert.equal(requestFromResult(s, sel, r.result as State, hum), null);
  assert.ok(!pendingRequests(hum, s).some((q) => q.dialog === 'FiringDeckDialog'), 'no FiringDeckDialog');
  // The loans are Godot's: the recorded state after that SHOOT carries the same flags.firing_deck_weapons.
  const rec = cloneValue(g73.initialState) as State;
  for (const st of g73.steps.slice(0, k + 1)) {
    for (const b of st.batches ?? []) applyStateChanges(rec as never, b.changes);
    if (st.residual && st.residual.length > 0) applyStrictOps(rec as never, st.residual);
  }
  const key = (l: State): string => `${l.unit_id}|${l.model_id}|${l.weapon_id}`;
  const loans = (u: State): string[] => ((u.flags?.firing_deck_weapons ?? []) as State[]).map(key);
  assert.ok(loans(rec.units.U_BATTLEWAGON_A).length > 0, 'Godot loaned guns');
  assert.deepEqual(loans(s.units.U_BATTLEWAGON_A), loans(rec.units.U_BATTLEWAGON_A));
});

// ── READIED BRAWLERS (Codex: Orks 11e, Blitz Brigade): Godot's own MovementPhase pause (Z1's golden) ──

test('READIED BRAWLERS on Godot\'s pause (ork11e_orks_active, human): the DisembarkDialog for each waiting unit from the state (reload too); Disembark -> placement -> Godot\'s CONFIRM_DISEMBARK; Stay Embarked -> SKIP_ASSAULT_DISEMBARK', async () => {
  const { gunzipSync } = await import('node:zlib');
  const { readFileSync } = await import('node:fs');
  const { parseGodotJson } = await import('@w40k/engine/state');
  const g = parseGodotJson(gunzipSync(readFileSync(fileURLToPath(new URL('../../engine/test/fixtures/godot-readied-brawlers.json.gz', import.meta.url)))).toString('utf8')) as State;
  const c = (g.cases as State[]).find((x) => x.kind === 'human')!;
  const xy = (v: State): { x: number; y: number } => ({ x: Number(v.x), y: Number(v.y) });
  // Godot's board before the follow-up and the members its MovementPhase set when it paused (the units are unchanged by a human pause).
  const s = cloneValue(c.state) as State;
  s.meta.phase = Phase.MOVEMENT;
  const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  // The Movement phase's own members (entered by the engine on a copy), then Godot's pause members on top.
  const entered = cloneValue(s) as State;
  startPhase(hum, entered);
  const defaults = entered.phase_state.movement as State;
  s.phase_state = { base: { _window_followup_pending: c.members._window_followup_pending }, movement: { ...defaults, _ork11e_assault_disembark: cloneValue(c.members._ork11e_assault_disembark) } };
  const player = Number(c.player);
  const [first, second] = c.members._ork11e_assault_disembark.remaining as string[];

  // The first waiting unit's DisembarkDialog, with Godot's READIED BRAWLERS block; the same after a reload.
  const req = pendingRequests(hum, s)[0];
  assert.equal(req.key, `assault-disembark:${first}`);
  assert.deepEqual([req.dialog, req.title, req.player, req.options[0].label, req.decline!.label], ['DisembarkDialog', 'Disembark Unit', player, 'Disembark', 'Stay Embarked']);
  assert.match(req.body!, /^Do you want to disembark .+ from .+\?\n\nREADIED BRAWLERS — Assault Disembark \(18\.06\)\n• The disembarked unit cannot move further this phase\n• The disembarked unit CAN still declare a charge\n\nDisembark Rules:/);
  assert.deepEqual(pendingRequests(hum, JSON.parse(JSON.stringify(s)) as State)[0], req, 'rebuilt from the state alone');

  // Disembark (a click): DISEMBARK_UNIT is accepted; its result raises the placement.
  const sent: Action[] = [];
  const p1 = mountPrompt(docHost(), { ctx: hum, state: s, viewer: player }, { onAction: (a) => sent.push(a) }, req);
  (p1.el.querySelector('[data-uk-action]') as unknown as HTMLElement).click();
  assert.deepEqual(sent.map((a) => [a.type, a.actor_unit_id]), [['DISEMBARK_UNIT', first]]);
  const r1 = dispatch(hum, s, sent[0]);
  assert.equal(r1.success, true, r1.error ?? '');
  const place = requestFromResult(s, sent[0], r1.result as State, hum)!;
  assert.deepEqual([place.dialog, place.variant, place.decline?.action.type], ['DisembarkDialog', 'board', 'SKIP_ASSAULT_DISEMBARK']);
  // The board drafts Godot's set-up; Confirm sends Godot's CONFIRM_DISEMBARK and the engine accepts it.
  const godot = c.human.confirm_action as State;
  const moves: unknown[] = [];
  const sent2: Action[] = [];
  const p2 = mountPrompt(docHost(), { ctx: hum, state: s, viewer: player }, { onAction: (a) => sent2.push(a), onBoardMove: (m) => moves.push(m) }, place);
  assert.equal((moves[0] as { kind: string }).kind, 'disembark');
  assert.equal(p2.setDraft(Object.fromEntries((godot.payload.positions as State[]).map((v, i) => [String(i), xy(v)])))?.valid, true);
  (p2.el.querySelector('[data-uk-submit="board"]') as unknown as HTMLElement).click();
  assert.deepEqual({ type: sent2[0].type, actor_unit_id: sent2[0].actor_unit_id, positions: (sent2[0].payload as State).positions }, { type: godot.type, actor_unit_id: godot.actor_unit_id, positions: (godot.payload.positions as State[]).map(xy) });
  const r2 = dispatch(hum, s, sent2[0]);
  assert.equal(r2.success, true, r2.error ?? '');
  assert.equal(s.units[first].embarked_in ?? null, null, `${first} disembarked`);
  assert.deepEqual(s.phase_state.movement._ork11e_assault_disembark.remaining, c.human.members_after_confirm._ork11e_assault_disembark.remaining, 'the next unit waits, as in Godot');

  // The next waiting unit: Stay Embarked (a click) -> SKIP_ASSAULT_DISEMBARK; the follow-up is over.
  const req2 = pendingRequests(hum, s)[0];
  assert.equal(req2.key, `assault-disembark:${second}`);
  const sent3: Action[] = [];
  const p3 = mountPrompt(docHost(), { ctx: hum, state: s, viewer: player }, { onAction: (a) => sent3.push(a) }, req2);
  (p3.el.querySelector('.uk-prompt-foot [data-uk-action]') as unknown as HTMLElement).click();
  assert.deepEqual(sent3, [{ type: 'SKIP_ASSAULT_DISEMBARK', player, actor_unit_id: second, payload: { unit_id: second } }]);
  const r3 = dispatch(hum, s, sent3[0]);
  assert.equal(r3.success, true, r3.error ?? '');
  assert.equal(s.units[second].embarked_in, c.human.units_after_skip[second].embarked_in, `${second} stays embarked`);
  assert.ok(!pendingRequests(hum, s).some((q) => q.key.startsWith('assault-disembark:')), 'nothing left to ask');
});

// ── Rapid Ingress at the end of the opponent's Movement phase (g25, Godot's AI used it at steps 355/357) ──

test('RapidIngressDialog on g25 (the reacting player human): from the pending state on the other seat (hot seat / reload) with Godot\'s texts; Arrive (1 CP) on Godot\'s unit -> the set-up drafted at Godot\'s positions -> PLACE_RAPID_INGRESS_REINFORCEMENT accepted; Decline accepted', () => {
  const g25 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.json.gz', import.meta.url)));
  const k = g25.steps.findIndex((st) => st.action?.type === 'USE_RAPID_INGRESS');
  assert.ok(k > 0 && g25.steps[k - 1].action?.type === 'END_MOVEMENT');
  const use = g25.steps[k].action as Action & { unit_id?: string; payload?: { unit_id?: string } };
  const godotUnit = String(use.unit_id ?? use.payload?.unit_id);
  const place = g25.steps.find((st, i) => i > k && st.action?.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT')!.action as Action & { model_positions: Array<{ x: number; y: number }> };
  const reacting = Number(use.player);
  const s = cloneValue(g25.initialState) as State;
  for (let i = 0; i < k - 1; i++) {
    for (const b of g25.steps[i].batches ?? []) applyStateChanges(s as never, b.changes);
    if (g25.steps[i].residual?.length) applyStrictOps(s as never, g25.steps[i].residual!);
  }
  const hum = engineContextFor(g25, { windowDecider: null, seats: { isAi: (p: number) => p !== reacting, networked: false } });
  ok(hum, s, g25.steps[k - 1].action!);
  assert.equal(s.phase_state.movement._awaiting_rapid_ingress, true, 'MovementPhase waits on the reacting player');
  // The other seat has only the state.
  const handed = JSON.parse(JSON.stringify(s)) as State;
  const req = pendingRequests(hum, handed)[0];
  assert.deepEqual([req.dialog, req.player, req.title, req.decline!.label], ['RapidIngressDialog', reacting, `Rapid Ingress Available - Player ${reacting}`, 'Decline']);
  assert.match(req.body!, /^RAPID INGRESS\nCore Stratagem \(15\.07\)\nCost: 1 CP \(You have \d+ CP\)\nYour opponent's Movement phase is ending\./);
  const mine = req.options.find((o) => (o.action as State).unit_id === godotUnit)!;
  assert.ok(mine, `Godot's unit ${godotUnit} is offered (${req.options.map((o) => o.group).join(', ')})`);
  assert.equal(mine.label, 'Arrive (1 CP)');
  assert.match(mine.group ?? '', /^\[(SR|DS)\] /);
  ok(hum, cloneValue(handed) as State, req.decline!.action);
  // Arrive (a click) -> USE_RAPID_INGRESS -> the set-up from the state.
  const sent: Action[] = [];
  const p1 = mountPrompt(docHost(), { ctx: hum, state: handed, viewer: reacting }, { onAction: (a) => sent.push(a) }, req);
  const groups = [...p1.el.querySelectorAll('fieldset.uk-opt-group')];
  const fs = groups.find((f) => (f.querySelector('legend')?.textContent ?? '') === mine.group)!;
  (fs.querySelector('[data-uk-action]') as unknown as HTMLElement).click();
  assert.equal(sent[0].type, 'USE_RAPID_INGRESS');
  const cp0 = Number(handed.players[String(reacting)].cp);
  ok(hum, handed, sent[0]);
  assert.equal(Number(handed.players[String(reacting)].cp), cp0 - 1, '1 CP');
  const setup = pendingRequests(hum, JSON.parse(JSON.stringify(handed)) as State)[0];
  assert.deepEqual([setup.dialog, setup.variant, setup.player], ['RapidIngressDialog', 'board', reacting]);
  const moves: unknown[] = [];
  const sent2: Action[] = [];
  const p2 = mountPrompt(docHost(), { ctx: hum, state: handed, viewer: reacting }, { onAction: (a) => sent2.push(a), onBoardMove: (m) => moves.push(m) }, setup);
  assert.equal((moves[0] as { kind: string }).kind, 'reinforcement');
  const draft = Object.fromEntries(place.model_positions.map((v, i) => [String(i), { x: Number(v.x), y: Number(v.y) }]));
  const far = p2.setDraft(Object.fromEntries(Object.keys(draft).map((i) => [i, { x: 1, y: 1 }])))!;
  assert.equal(far.valid, false, 'a set-up the engine refuses is shown as such');
  assert.equal(p2.setDraft(draft)?.valid, true, `Godot's set-up is legal: ${JSON.stringify(p2.setDraft(draft))}`);
  (p2.el.querySelector('[data-uk-submit="board"]') as unknown as HTMLElement).click();
  assert.equal(sent2[0].type, 'PLACE_RAPID_INGRESS_REINFORCEMENT');
  ok(hum, handed, sent2[0]);
  assert.equal(handed.units[godotUnit].status, UnitStatus.DEPLOYED);
  assert.ok(!pendingRequests(hum, handed).some((q) => q.dialog === 'RapidIngressDialog'), 'nothing left to ask');
});

// ── Melee saves for the hot-seat defender (Z4-12) ──

test('melee saves (cf_g01 fight, human seats): FightPhase waits on the defender\'s wound allocation; the Roll saves prompt comes from the state on the defender\'s seat (handoff / reload) and the click is accepted', () => {
  const hum = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const fight = hum.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof hum, st: State): Action[] };
  let found = 0;
  for (let k = 1; k < source.steps.length && found < 3; k++) {
    const rec = source.steps[k].action;
    // Godot's ROLL_DICE (after CONFIRM_AND_RESOLVE_ATTACKS); with human seats the fight then pauses at each stage.
    if (rec?.type !== 'ROLL_DICE' || !caps.has(k - 1)) continue;
    const s = cloneValue(caps.get(k - 1)!) as State;
    let r = dispatch(hum, s, rec);
    if (!r.success) continue;
    // The attacker continues through the dice stages (FightController's dock) until the defender must save.
    for (let g = 0; g < 10 && (s.phase_state!.fight as State).awaiting_melee_saves !== true; g++) {
      const next = fight.availableActions(hum, s).find((a) => ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'].includes(String(a.type)));
      if (next === undefined) break;
      r = dispatch(hum, s, { ...next, player: Number(next.player ?? rec.player) } as Action);
      assert.ok(r.success, `${String(next.type)}: ${r.error}`);
    }
    if ((s.phase_state!.fight as State).awaiting_melee_saves !== true) continue;
    found++;
    const target = String(((s.phase_state!.fight as State).pending_melee_save_data as State[])[0].target_unit_id);
    const defender = Number(s.units[target].owner);
    assert.notEqual(defender, Number(rec.player), 'the defender, not the attacker, answers');
    // The defender's seat after a handoff has only the state.
    const handed = JSON.parse(JSON.stringify(s)) as State;
    const req = pendingRequests(hum, handed).find((q) => q.player === defender)!;
    assert.ok(req, 'a prompt for the defender');
    assert.deepEqual([req.dialog, req.key, req.title, req.options[0].label], ['WoundAllocation', `melee-saves:${target}`, `Saves — ${String(handed.units[target].meta.display_name ?? handed.units[target].meta.name)}`, 'Roll saves']);
    const sent: Action[] = [];
    const p = mountPrompt(docHost(), { ctx: hum, state: handed, viewer: defender }, { onAction: (a) => sent.push(a) }, req);
    (p.el.querySelector('[data-uk-action]') as unknown as HTMLElement).click();
    assert.deepEqual(sent, [{ type: 'ALLOCATE_SAVES', player: defender, payload: {} }]);
    ok(hum, handed, sent[0]);
    assert.equal((handed.phase_state!.fight as State).awaiting_melee_saves, false);
    assert.ok(!pendingRequests(hum, handed).some((q) => q.key === req.key), 'answered');
  }
  assert.ok(found > 0, 'cf_g01 reaches a melee saves pause with human seats');
});

// ── Y4's repro: ork11e_o34_hunt, the Blade Champion's fight (Vaultswords profiles) ──

test('AttackAssignmentDialog with alternative weapon profiles (Godot save ork11e_o34_hunt in the Fight phase, human seats): one profile per model — rows the engine refuses after the first start "not used"; Fight! sends one BATCH_FIGHT_ACTIONS (assign, confirm, ROLL_DICE) and the fight resolves — a P1 unit, then P2\'s Blade Champion', async () => {
  const { loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  const { SeedSource } = await import('@w40k/engine/rng');
  const { startPhase } = await import('@w40k/engine/core');
  const s = loadGodotSave('ork11e_o34_hunt');
  const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 34, counter: 0 }) });
  // Y4's repro: the save in the Fight phase (entered by the engine), both pile-in steps ended.
  s.meta.phase = Phase.FIGHT;
  startPhase(hum, s);
  const av = (): Action[] => (hum.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof hum, st: State): Action[] }).availableActions(hum, s);
  for (let i = 0; i < 2; i++) ok(hum, s, av().find((a) => a.type === 'END_PILE_IN')!);
  // Answer whatever the phase asks first as the player would (decline stratagem windows, roll saves), until `until`.
  const settle = (until: () => boolean): void => {
    for (let g = 0; g < 12 && !until(); g++) {
      const q = pendingRequests(hum, s)[0];
      if (q !== undefined && q.dialog !== 'AttackAssignmentDialog') {
        ok(hum, s, (q.decline ?? q.options[0]).action);
        continue;
      }
      // The dice stages are the dock's (FightController / the board): continue them from the phase's offers.
      const next = av().find((a) => ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'].includes(String(a.type)));
      if (next === undefined) break;
      ok(hum, s, { ...next, player: Number(next.player ?? s.meta.active_player) } as Action);
    }
  };
  const fightWith = async (unitId: string): Promise<void> => {
    ok(hum, s, av().find((a) => a.type === 'SELECT_FIGHTER' && a.unit_id === unitId)!);
    settle(() => false);
    const req = pendingRequests(hum, s).find((q) => q.dialog === 'AttackAssignmentDialog')!;
    assert.ok(req, `${unitId}: the attack form`);
    const used = req.assign!.rows.filter((r) => req.assign!.selected![r.id] !== '');
    assert.equal(used.length, 1, `${unitId}: one weapon / profile starts used (${JSON.stringify(req.assign!.selected)})`);
    assert.equal(req.assign!.problem!(req.assign!.selected!), null, `${unitId}: the default form is accepted`);
    if (req.assign!.rows.length > 1) {
      // Every profile used (the old per-row submit) is refused in place, with the engine's reason.
      const all = Object.fromEntries(req.assign!.rows.map((r) => [r.id, req.assign!.targets[0].id]));
      assert.match(String(req.assign!.problem!(all)), /only ONE melee weapon per activation/);
    }
    // A host whose board renders its own AttackAssignmentDialog (Y4's board/attack-dialog.ts) mounts the HUD with
    // skipDialogs: the HUD does not raise this one over it (the phone overlap); without it, it does.
    const hudOf = async (skip?: string[]) => (await import('../src/hud.ts')).mountHud(docHost(), { ctx: hum, state: s, viewer: req.player }, {}, skip ? { skipDialogs: skip } : {});
    const plain = await hudOf();
    assert.equal(plain.panels.prompt.request()?.dialog, 'AttackAssignmentDialog');
    plain.destroy();
    const boardOwned = await hudOf(['AttackAssignmentDialog']);
    assert.notEqual(boardOwned.panels.prompt.request()?.dialog, 'AttackAssignmentDialog');
    boardOwned.destroy();
    // Fight! (a click) sends the batch; the engine resolves the activation.
    const sent: Action[] = [];
    const p = mountPrompt(docHost(), { ctx: hum, state: s, viewer: req.player }, { onAction: (a) => sent.push(a) }, req);
    assert.equal(p.el.querySelector('[data-uk-submit="assign"]')!.textContent, 'Fight!');
    (p.el.querySelector('[data-uk-submit="assign"]') as unknown as HTMLElement).click();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'BATCH_FIGHT_ACTIONS');
    assert.deepEqual(((sent[0] as unknown as { sub_actions: Action[] }).sub_actions).map((x) => x.type), ['ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE']);
    ok(hum, s, sent[0]);
    // The dice stages / saves follow; the form never simply comes back.
    settle(() => (s.phase_state!.fight as State).active_fighter_id !== unitId);
    assert.notEqual((s.phase_state!.fight as State).active_fighter_id, unitId, `${unitId}: the activation ended — pending ${pendingRequests(hum, s).map((q) => `${q.dialog}:${q.options.map((o) => o.action.type)}`).join(' | ')} — avail ${av().map((a) => a.type).join(',')} — stage ${JSON.stringify((s.phase_state!.fight as State).staged_fight_state?.stage)}`);
  };
  // P1 picks first: a unit not engaged with the Blade Champion (so it is still standing for P2's pick).
  const p1 = av().find((a) => a.type === 'SELECT_FIGHTER' && !Object.keys(fightTargetsInEngagement(String(a.unit_id), s as never)).includes('U_BLADE_CHAMPION_A'));
  assert.ok(p1, 'a P1 unit away from the Blade Champion');
  await fightWith(String(p1.unit_id));
  settle(() => av().some((a) => a.type === 'SELECT_FIGHTER'));
  assert.ok(av().some((a) => a.type === 'SELECT_FIGHTER' && a.unit_id === 'U_BLADE_CHAMPION_A'), `P2 may fight with the Blade Champion next — avail ${av().map((a) => `${a.type}:${String(a.unit_id ?? '')}`).join(',')} — pending ${pendingRequests(hum, s).map((q) => q.dialog).join(',')} — BC alive ${(s.units.U_BLADE_CHAMPION_A.models as State[]).filter((m) => m.alive !== false).length}`);
  await fightWith('U_BLADE_CHAMPION_A');
});

test('PileInDialog / ConsolidateDialog: the moving unit\'s owner answers, also in the opponent\'s Fight phase (Z4-14)', () => {
  // The engine's PILE_IN / CONSOLIDATE offers carry no player (FightPhase.get_available_actions). With no decline
  // offered beside them (the active fighter's own pile-in, actions.ts:86), the request fell back to the active
  // player: a pile-in for the non-active player's unit showed "Waiting for Player <active>" and nobody could answer.
  const caps = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  const moveOnly = (c: EngineContext, st: State) => phaseActions(c, st).filter((a) => a.type === 'PILE_IN' || a.type === 'CONSOLIDATE');
  let total = 0;
  let opponents = 0;
  source.steps.forEach((st, i) => {
    const a = st.action;
    if (a === undefined || (a.type !== 'PILE_IN' && a.type !== 'CONSOLIDATE') || st.phaseCompleting === true) return;
    const s = caps.get(i - 1);
    if (s === undefined) return;
    const owner = Number(s.units?.[String(a.unit_id)]?.owner ?? 0);
    const uid = String(a.unit_id);
    const dialog = a.type === 'PILE_IN' ? 'PileInDialog' : 'ConsolidateDialog';
    for (const available of [undefined, moveOnly]) {
      const req: DecisionRequest | undefined = pendingRequests(ctx, s, available as never).find((r) => r.dialog === dialog && r.options.some((o) => o.action.unit_id === uid));
      if (req === undefined) continue;
      assert.equal(req.player, owner, `step ${i}: ${a.type} ${String(a.unit_id)} asked of its owner (${available ? 'move offers only' : 'phase offers'})`);
      if (req.decline) assert.equal(Number(req.decline.action.player), owner, `step ${i}: decline sent by the owner`);
      total++;
      if (owner !== Number(s.meta?.active_player)) opponents++;
    }
  });
  assert.ok(total > 0);
  assert.ok(opponents > 0, 'cf_g01 has a pile-in / consolidation by the non-active player');
});

test('Rapid Ingress for the reacting player (Z3 core_rapid_ingress_reactive: cus11e_c5_reactive, Custodian Wardens in reserves): after P1 ends Movement, P2\'s seat gets the RapidIngressDialog prompt, and the stratagem panel\'s RAPID INGRESS Use sends the same USE_RAPID_INGRESS — both accepted', async () => {
  const { loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  const { SeedSource } = await import('@w40k/engine/rng');
  const { mountHud } = await import('../src/hud.ts');
  const s = loadGodotSave('cus11e_c5_reactive');
  // Z3's prep: the Wardens (P2) into strategic reserves; the active player P1 in its Movement phase.
  s.units.U_CUSTODIAN_WARDENS_A.status = UnitStatus.IN_RESERVES;
  for (const m of s.units.U_CUSTODIAN_WARDENS_A.models as State[]) m.position = null;
  const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) });
  s.meta.phase = Phase.MOVEMENT;
  startPhase(hum, s);
  assert.equal(Number(s.meta.active_player), 1);
  ok(hum, s, { type: 'END_MOVEMENT', player: 1 });
  assert.equal(Number(s.meta.phase), Phase.MOVEMENT, 'MovementPhase waits on the Rapid Ingress decision');
  // P2's seat after the hot-seat handoff (or an online client): the state alone.
  const handed = JSON.parse(JSON.stringify(s)) as State;
  const req = pendingRequests(hum, handed).find((q) => q.player === 2)!;
  assert.ok(req, 'a prompt for P2');
  assert.deepEqual([req.dialog, req.title, req.options.map((o) => `${o.group} / ${o.label}`), req.decline?.label], ['RapidIngressDialog', 'Rapid Ingress Available - Player 2', ['[SR] Custodian Wardens / Arrive (1 CP)'], 'Decline']);
  const sent: Action[] = [];
  const hud = mountHud(docHost(), { ctx: hum, state: handed, viewer: 2, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
  assert.equal(hud.panels.prompt.request()?.dialog, 'RapidIngressDialog', 'the HUD raises it on P2\'s seat');
  (hud.panels.prompt.el.querySelector('.uk-prompt [data-uk-action]') as unknown as HTMLElement).click();
  // The stratagem panel's RAPID INGRESS row: its Use is the same answer (USE_STRATAGEM would leave the game waiting).
  const row = hud.panels.stratagems.el.querySelector('[data-uk-strat^="rapid_ingress"]')!;
  assert.ok(row, 'RAPID INGRESS listed');
  (row.querySelector('[data-uk-action]') as unknown as HTMLElement).click();
  hud.destroy();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0], 'the panel sends what the prompt sends');
  assert.deepEqual([sent[0].type, sent[0].player, sent[0].unit_id], ['USE_RAPID_INGRESS', 2, 'U_CUSTODIAN_WARDENS_A']);
  ok(hum, handed, sent[0]);
  assert.equal((handed.phase_state!.movement as State)._rapid_ingress_unit_id, 'U_CUSTODIAN_WARDENS_A');
  // Then the set-up, still on P2's seat.
  assert.equal(pendingRequests(hum, handed).find((q) => q.player === 2)?.dialog, 'RapidIngressDialog');
});

test('Rapid Ingress set-up: no way back in a Godot-faithful game (Main._begin_rapid_ingress_placement has none: GODOT DEFECT Y3-5); with Y3-5 fixed the prompt\'s "Cancel Rapid Ingress" sends the DECLINE the engine accepts (cus11e_c5_reactive)', async () => {
  const { loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  const { SeedSource } = await import('@w40k/engine/rng');
  const { FIXED_DEFECT_IDS, godotDefectsWithout } = await import('@w40k/engine/engine');
  const { mountHud } = await import('../src/hud.ts');
  const setUp = (fixed: boolean): { hum: EngineContext; s: State } => {
    const s = loadGodotSave('cus11e_c5_reactive');
    s.units.U_CUSTODIAN_WARDENS_A.status = UnitStatus.IN_RESERVES;
    for (const m of s.units.U_CUSTODIAN_WARDENS_A.models as State[]) m.position = null;
    const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }), ...(fixed ? { settings: { godotDefects: godotDefectsWithout('Y3-5') } } : {}) });
    s.meta.phase = Phase.MOVEMENT;
    startPhase(hum, s);
    ok(hum, s, { type: 'END_MOVEMENT', player: 1 });
    ok(hum, s, { type: 'USE_RAPID_INGRESS', player: 2, unit_id: 'U_CUSTODIAN_WARDENS_A', actor_unit_id: 'U_CUSTODIAN_WARDENS_A', payload: { unit_id: 'U_CUSTODIAN_WARDENS_A' } } as Action);
    return { hum, s };
  };
  const back = { type: 'DECLINE_RAPID_INGRESS', player: 2, actor_unit_id: '' } as Action;
  // Faithful: the set-up prompt, and the engine refuses the DECLINE after USE: no button for it.
  {
    const { hum, s } = setUp(false);
    const req = pendingRequests(hum, s).find((q) => q.player === 2)!;
    assert.deepEqual([req.dialog, req.variant, req.title], ['RapidIngressDialog', 'board', 'Place Custodian Wardens']);
    assert.equal(dispatch(hum, cloneValue(s), back).success, false, 'Godot refuses DECLINE after USE');
    assert.equal(req.decline, undefined, 'no way back, as in Godot');
  }
  // Fixed: offered exactly when the engine accepts it; once Y3-5 is fixed in this build, it is there and works.
  {
    const { hum, s } = setUp(true);
    const req = pendingRequests(hum, s).find((q) => q.player === 2)!;
    const accepted = dispatch(hum, cloneValue(s), back).success;
    assert.equal(req.decline !== undefined, accepted, 'the button iff the engine accepts the back-out');
    if (FIXED_DEFECT_IDS.includes('Y3-5')) assert.ok(accepted, 'Y3-5 fixed in this build: the back-out is accepted');
    if (req.decline !== undefined) {
      assert.equal(req.decline.label, 'Cancel Rapid Ingress');
      const sent: Action[] = [];
      const hud = mountHud(docHost(), { ctx: hum, state: s, viewer: 2, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
      (hud.panels.prompt.el.querySelector('.uk-prompt-foot [data-uk-action]') as unknown as HTMLElement).click();
      hud.destroy();
      assert.deepEqual(sent, [back]);
      ok(hum, s, sent[0]);
      assert.equal(Number(s.units.U_CUSTODIAN_WARDENS_A.status), UnitStatus.IN_RESERVES, 'the unit stays in reserves');
      assert.equal(pendingRequests(hum, s).find((q) => q.dialog === 'RapidIngressDialog'), undefined, 'the set-up prompt is gone');
    }
  }
});

test('AttackAssignmentDialog is not raised again once the attacks are confirmed (Y6: after the defender\'s window the engine owes ROLL_DICE; re-sending ASSIGN + CONFIRM looped, and on a phone it covered Roll dice)', async () => {
  const { loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  const { SeedSource } = await import('@w40k/engine/rng');
  const s = loadGodotSave('ork11e_o34_hunt');
  const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 34, counter: 0 }) });
  s.meta.phase = Phase.FIGHT;
  startPhase(hum, s);
  const av = (): Action[] => (hum.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof hum, st: State): Action[] }).availableActions(hum, s);
  for (let i = 0; i < 2; i++) ok(hum, s, av().find((a) => a.type === 'END_PILE_IN')!);
  // Decline whatever window opens first, as a player would.
  const declineWindows = (): void => {
    for (let g = 0; g < 8; g++) {
      const q = pendingRequests(hum, s)[0];
      if (q === undefined || q.dialog !== 'StratagemDialog') return;
      ok(hum, s, (q.decline ?? q.options[0]).action);
    }
  };
  declineWindows();
  const sel = av().find((a) => a.type === 'SELECT_FIGHTER')!;
  ok(hum, s, sel);
  declineWindows();
  const req = pendingRequests(hum, s).find((q) => q.dialog === 'AttackAssignmentDialog')!;
  assert.ok(req, 'the attack form for the selected fighter');
  const batch = req.assign!.submit(req.assign!.selected!) as Action;
  const subs = (batch as unknown as { sub_actions: Action[] }).sub_actions;
  // The fighter's assign + confirm land; ROLL_DICE is still owed (the batch stopped at a window, or the dock rolls).
  for (const a of subs.filter((x) => x.type !== 'ROLL_DICE')) ok(hum, s, a);
  declineWindows();
  const fl = s.phase_state!.fight as State;
  assert.ok((fl.confirmed_attacks as unknown[]).length > 0, 'attacks confirmed');
  assert.ok(av().some((a) => a.type === 'ROLL_DICE'), 'ROLL_DICE owed');
  assert.ok(av().some((a) => a.type === 'ASSIGN_ATTACKS_UI'), 'the engine still offers the template');
  assert.equal(pendingRequests(hum, s).find((q) => q.dialog === 'AttackAssignmentDialog'), undefined, 'no second attack form');
});

test('Unit card: a transport shows what it carries (Main.show_unit_card transport_contents_label; Godot scenario transport_deploy_shows_embarked_units on audit_374_kunnin): "Carrying:\\n  • Kommandos (10 models)"; the passengers\' own card shows none', async () => {
  const { loadGodotSave, humanContextFor } = await import('./codex-astartes-scenarios.ts');
  const { unitCardView } = await import('../src/unit-card.ts');
  const { mountHud } = await import('../src/hud.ts');
  const s = loadGodotSave('audit_374_kunnin');
  // The scenario's set-up: the Battlewagon back in its owner's undeployed list, in Deployment.
  s.units.U_BATTLEWAGON_G.status = UnitStatus.UNDEPLOYED;
  s.meta.phase = Phase.DEPLOYMENT;
  s.meta.active_player = Number(s.units.U_BATTLEWAGON_G.owner);
  const ctx = humanContextFor(s);
  const model = { ctx, state: s, viewer: Number(s.meta.active_player), log: [], selectedUnitId: 'U_BATTLEWAGON_G' };
  assert.equal(unitCardView(model, 'U_BATTLEWAGON_G').carrying, 'Carrying:\n  • Kommandos (10 models)');
  assert.equal(unitCardView(model, 'U_KOMMANDOS_H').carrying, null, 'not a transport: no label');
  const hud = mountHud(docHost(), model);
  const el = hud.panels.unit.el.querySelector('[data-uk-carrying]') as unknown as HTMLElement;
  assert.ok(el, 'on the card');
  assert.equal(el.textContent, 'Carrying:\n  • Kommandos (10 models)');
  hud.update({ ...model, selectedUnitId: 'U_KOMMANDOS_H' });
  assert.equal(hud.panels.unit.el.querySelector('[data-uk-carrying]'), null);
  // An empty transport: "Carrying: (empty)".
  const e = JSON.parse(JSON.stringify(s)) as State;
  e.units.U_BATTLEWAGON_G.transport_data.embarked_units = [];
  assert.equal(unitCardView({ ...model, state: e }, 'U_BATTLEWAGON_G').carrying, 'Carrying: (empty)');
  hud.destroy();
});

test('03.03 coherency removal (Y3 G1): hot-seat / vs AI = ONE CoherencyRemovalDialog with both players\' rows, the active player\'s (ScoringController.gd:797-811); networked = one per owner', async () => {
  const { coherencyRemovalRequests } = await import('../src/prompt.ts');
  const { loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  const s = loadGodotSave('cus11e_c5_reactive');
  // Manual set-up (the scoring phase's own pending list shape: ScoringPhase._describe_coherency_offenders): one
  // incoherent unit per player, P1 active.
  const u = (p: number): string => Object.keys(s.units).find((id) => Number(s.units[id].owner) === p && ((s.units[id].models ?? []) as State[]).length > 1)!;
  const m = (id: string): string => String(((s.units[id].models as State[])[0] as State).id);
  s.meta.active_player = 1;
  s.phase_state = { ...(s.phase_state ?? {}), scoring: { _awaiting_coherency_removal: true, _coherency_removal_pending: [1, 2].map((p) => ({ unit_id: u(p), player: p, offenders: [m(u(p))], offender_details: [] })) } } as never;
  const hot = coherencyRemovalRequests(s, { networked: false });
  assert.equal(hot.length, 1, 'one dialog on the shared screen');
  assert.equal(hot[0].player, 1, 'the active player answers it');
  assert.deepEqual([...new Set(hot[0].options.map((o) => String(o.group).replace(/^.* \(Player (\d)\)$/, '$1')))].sort(), ['1', '2'], 'rows of both players, "(Player N)"');
  const net = coherencyRemovalRequests(s, { networked: true });
  assert.deepEqual(net.map((r) => r.player), [1, 2], 'networked: each seat its own units');
  assert.deepEqual(coherencyRemovalRequests(s).map((r) => r.player), [1, 2], 'default (no opts): per owner, as before');
  // Only P2 has a unit pending (vs AI: the human's units at the end of the AI's turn): that owner answers.
  (s.phase_state as State).scoring._coherency_removal_pending = (s.phase_state as State).scoring._coherency_removal_pending.filter((e: State) => e.player === 2);
  assert.equal(coherencyRemovalRequests(s, { networked: false })[0].player, 2);
});

test('boardMoveCancelled (Z2 BoardUI onMoveCancel, Esc during a placed move): READIED BRAWLERS placement -> SKIP_ASSAULT_DISEMBARK (the engine accepts it); a plain disembark placement -> a local dismiss (null)', async () => {
  const { gunzipSync } = await import('node:zlib');
  const { readFileSync } = await import('node:fs');
  const { parseGodotJson } = await import('@w40k/engine/state');
  const { mountHud, boardMoveCancelled } = await import('../src/hud.ts');
  // READIED BRAWLERS: Godot's human pause (as the READIED BRAWLERS test), Disembark sent, its placement prompt open.
  const g = parseGodotJson(gunzipSync(readFileSync(fileURLToPath(new URL('../../engine/test/fixtures/godot-readied-brawlers.json.gz', import.meta.url)))).toString('utf8')) as State;
  const c = (g.cases as State[]).find((x) => x.kind === 'human')!;
  const s = cloneValue(c.state) as State;
  s.meta.phase = Phase.MOVEMENT;
  const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const entered = cloneValue(s) as State;
  startPhase(hum, entered);
  s.phase_state = { base: { _window_followup_pending: c.members._window_followup_pending }, movement: { ...(entered.phase_state.movement as State), _ork11e_assault_disembark: cloneValue(c.members._ork11e_assault_disembark) } };
  const player = Number(c.player);
  const ask = pendingRequests(hum, s)[0];
  const r1 = dispatch(hum, s, ask.options[0].action);
  assert.equal(r1.success, true, r1.error ?? '');
  const place = requestFromResult(s, ask.options[0].action, r1.result as State, hum)!;
  const hud = mountHud(docHost(), { ctx: hum, state: s, viewer: player, log: [], selectedUnitId: null });
  hud.prompt(place);
  assert.equal(hud.panels.prompt.request()?.key, place.key);
  const a = boardMoveCancelled(hud);
  assert.equal(a?.type, 'SKIP_ASSAULT_DISEMBARK');
  assert.notEqual(hud.panels.prompt.request()?.key, place.key, 'the placement prompt is gone');
  ok(hum, s, a as Action);
  // No board-move prompt open: nothing to do.
  assert.equal(boardMoveCancelled(hud), null);
  hud.destroy();
  // A plain disembark (g25's Captain leaving the Repulsor): the placement prompt is dismissed, nothing sent.
  const g25 = loadSource(fileURLToPath(new URL('./fixtures/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.v2.1.0.json.gz', import.meta.url)));
  const k = g25.steps.findIndex((st) => st.action?.type === 'CONFIRM_DISEMBARK');
  const rec = g25.steps[k].action as Action;
  const s2 = cloneValue(g25.initialState) as State;
  for (let i = 0; i < k; i++) {
    for (const b of g25.steps[i].batches ?? []) applyStateChanges(s2 as never, b.changes);
    if (g25.steps[i].residual?.length) applyStrictOps(s2 as never, g25.steps[i].residual!);
  }
  const c2 = engineContextFor(g25);
  const placement = disembarkPlacementRequest(c2, s2, String(rec.actor_unit_id))!;
  const hud2 = mountHud(docHost(), { ctx: c2, state: s2, viewer: Number(rec.player), log: [], selectedUnitId: null });
  hud2.prompt(placement);
  assert.equal(hud2.panels.prompt.request()?.key, placement.key);
  assert.equal(boardMoveCancelled(hud2), null, 'a local dismiss');
  assert.notEqual(hud2.panels.prompt.request()?.key, placement.key);
  hud2.destroy();
});
