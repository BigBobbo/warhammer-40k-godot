// "Pick on board" on the Command-phase mission prompts (CommandController._begin_board_pick, :2692-2800; Z2 sweep
// row 93): the prompt hides, the host's board pick (Z2's BoardUI.beginBoardPick) gets the banner text and the
// eligible ids, and the click answers the prompt as Godot's dialogs do: Condemn toggles its checkbox (capped, "n / max
// selected", Done), the Burden of Trust row's picker takes the unit, Beacon is designated at once. No host pick: no
// button. On real recorded states (g03 Condemn, cf_g01 guards, cf_g02 Beacon), answered through the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { fileURLToPath } from 'node:url';
import { mountHud } from '../src/hud.ts';
import { mountPrompt, pendingRequests, promptHtml } from '../src/prompt.ts';
import type { BoardPickRequest, DecisionRequest, PromptPickState } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const fx = (p: string): string => fileURLToPath(new URL(`../../engine/test/fixtures/${p}`, import.meta.url));
const CF_G02 = fx('replay/cf_g02_ovo_disruption_vs_priority_assets_3_4002.json.gz');
const G03 = fx('replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz');
const humanCtx = (source: ReplaySource): EngineContext => engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });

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

const host = (): HTMLElement => {
  const w = new Window();
  const h = w.document.createElement('div');
  w.document.body.appendChild(h);
  return h as unknown as HTMLElement;
};
const click = (el: Element | null): void => {
  assert.ok(el, 'element present');
  (el as unknown as HTMLElement).click();
};
const accepted = (ctx: EngineContext, state: State, a: Action): void => {
  const r = dispatch(ctx, cloneValue(state) as State, a);
  assert.equal(r.success, true, `${String(a.type)}: ${r.error ?? (r.errors ?? []).join('; ')}`);
};

test('no host board pick: no "Pick on board" button (the prompts are as before)', () => {
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const { req } = firstRecorded(source, ctx, 'CondemnChoiceDialog');
  assert.ok(req.boardPick, 'Condemn carries a board pick');
  assert.doesNotMatch(promptHtml(req, req.player).html, /Pick on board/);
  assert.match(promptHtml(req, req.player, { boardPick: true }).html, /data-uk-board-pick=""[^>]*>Pick on board</);
  assert.doesNotMatch(promptHtml(req, req.player === 1 ? 2 : 1, { boardPick: true }).html, /Pick on board/, 'not on the waiting seat');
});

test('Condemn (g03): Pick on board hides the prompt; picks toggle the checkboxes up to 3 ("n / 3 selected"); Done shows it again; Confirm sends the board picks', () => {
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const { state, req } = firstRecorded(source, ctx, 'CondemnChoiceDialog');
  const picks: BoardPickRequest[] = [];
  const sent: Action[] = [];
  const p = mountPrompt(host(), { ctx, state, viewer: req.player }, { onAction: (a) => sent.push(a), boardPick: (b) => picks.push(b) }, req);
  for (const b of p.el.querySelectorAll('input[data-uk-pick]')) (b as unknown as HTMLInputElement).checked = false;
  click(p.el.querySelector('[data-uk-board-pick]'));
  assert.equal(picks.length, 1);
  const bp = picks[0];
  assert.equal(bp.kind, 'unit');
  assert.equal(bp.multi, true);
  assert.equal(bp.prompt, 'Click enemy units to condemn (up to 3), then Done');
  assert.equal(bp.wrongMsg, "That isn't a condemnable enemy unit — click an eligible enemy unit, or Done.");
  assert.deepEqual(bp.eligible, req.options.map((o) => o.id));
  assert.ok(p.el.classList.contains('uk-board-picking'), 'the prompt hides while picking');
  assert.ok(bp.eligible.length >= 2);
  assert.equal(bp.onPick(bp.eligible[0]), '1 / 3 selected');
  assert.equal(bp.onPick(bp.eligible[1]), '2 / 3 selected');
  assert.equal(bp.onPick(bp.eligible[1]), '1 / 3 selected', 'a second click unticks');
  assert.equal(bp.onPick('not_a_unit'), undefined, 'an ineligible id does nothing');
  if (bp.eligible.length >= 4) {
    for (const id of bp.eligible.slice(1, 4)) bp.onPick(id);
    const ticked = [...p.el.querySelectorAll('input[data-uk-pick]')].filter((x) => (x as unknown as HTMLInputElement).checked);
    assert.equal(ticked.length, 3, 'the 4th pick is ignored (the cap)');
    bp.onPick(bp.eligible[1]);
    bp.onPick(bp.eligible[2]);
  }
  assert.deepEqual(sent, [], 'picking sends nothing');
  bp.onEnd?.(false);
  assert.ok(!p.el.classList.contains('uk-board-picking'), 'Done shows the prompt again');
  const ticked = [...p.el.querySelectorAll('input[data-uk-pick]')].filter((x) => (x as unknown as HTMLInputElement).checked).map((x) => (x as unknown as HTMLInputElement).value);
  assert.deepEqual(ticked, [bp.eligible[0]], 'the board picks are the ticks');
  click(p.el.querySelector('[data-uk-submit="pick"]'));
  assert.deepEqual(sent, [{ type: 'RESOLVE_CONDEMN', player: req.player, unit_ids: [bp.eligible[0]] }]);
  accepted(ctx, state, sent[0]);
});

test('Burden of Trust (cf_g01): a Pick on board per objective row; the pick fills that row (kept over a re-render); Cancel shows the prompt again; Confirm Guards is accepted', () => {
  const source = loadSource();
  const ctx = humanCtx(source);
  const { state, req } = firstRecorded(source, ctx, 'GuardDialog');
  const picks: BoardPickRequest[] = [];
  const sent: Action[] = [];
  const model = { ctx, state, viewer: req.player };
  const p = mountPrompt(host(), model, { onAction: (a) => sent.push(a), boardPick: (b) => picks.push(b) }, req);
  const rows = req.assign!.rows;
  const btns = [...p.el.querySelectorAll('[data-uk-board-pick]')];
  assert.deepEqual(btns.map((b) => b.getAttribute('data-uk-board-pick')), rows.map((r) => r.id), 'one button per objective row');
  const row = rows[0].id;
  click(btns[0]);
  const bp = picks[0];
  assert.equal(bp.prompt, `Click one of your units on the board to guard ${rows[0].label}`);
  assert.equal(bp.multi, false);
  assert.deepEqual(bp.eligible, req.assign!.rowTargets![row].map((t) => t.id).filter((id) => id !== ''));
  // a unit other than the pre-set guard
  const other = bp.eligible.find((id) => id !== req.assign!.selected![row])!;
  assert.ok(other, 'another eligible unit');
  assert.equal(bp.onPick(other), undefined);
  const sel = (): HTMLSelectElement => p.el.querySelector(`select[data-uk-assign="${row}"]`) as unknown as HTMLSelectElement;
  assert.equal(sel().value, other, 'the row takes the picked unit');
  p.update(model);
  assert.equal(sel().value, other, 'kept over a re-render');
  bp.onEnd?.(true);
  assert.ok(!p.el.classList.contains('uk-board-picking'));
  // the picked unit may already guard another row: clear it there so the set is legal
  for (const s of p.el.querySelectorAll('select[data-uk-assign]')) {
    const ss = s as unknown as HTMLSelectElement;
    if (ss.getAttribute('data-uk-assign') !== row && ss.value === other) ss.value = '';
  }
  click(p.el.querySelector('[data-uk-submit="assign"]'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'RESOLVE_GUARDS');
  assert.equal((sent[0].guards as Record<string, string>)[row], other);
  accepted(ctx, state, sent[0]);
});

test('Beacon (cf_g02) through the HUD: the pick survives the HUD re-mounting the prompt; the click designates the Beacon at once; the prompt going away disarms the board', () => {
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
  const picks: BoardPickRequest[] = [];
  const sent: Action[] = [];
  let ended = 0;
  const model = { ctx, state, viewer: req.player, log: [], selectedUnitId: null };
  const hud = mountHud(host(), model, { onAction: (a) => sent.push(a), boardPick: (b) => picks.push(b), endBoardPick: () => void ended++ });
  hud.prompt(req);
  click(hud.el.querySelector('.uk-hud-prompt [data-uk-board-pick]'));
  assert.equal(picks.length, 1);
  const bp = picks[0];
  assert.equal(bp.prompt, 'Click one of your units on the board to designate as your Beacon');
  assert.equal(bp.multi, false);
  assert.deepEqual(bp.eligible, req.options.map((o) => o.id));
  assert.ok(hud.el.querySelector('.uk-hud-prompt .uk-panel')!.classList.contains('uk-board-picking'), 'hidden while picking');
  hud.update(model); // the HUD re-mounts its prompt
  assert.ok(hud.el.querySelector('.uk-hud-prompt .uk-panel')!.classList.contains('uk-board-picking'), 'still hidden after the re-mount');
  assert.equal(ended, 0, 'a re-mount does not disarm the board');
  bp.onPick(bp.eligible[1]);
  assert.deepEqual(sent, [req.options[1].action]);
  accepted(ctx, state, sent[0]);
  // the board ends a single pick itself (onEnd); here the request goes away first: the HUD disarms the board
  hud.prompt(null);
  hud.update({ ...model, state: (() => { const s = cloneValue(state) as State; dispatch(ctx, s, sent[0]); return s; })() });
  assert.equal(ended, 1, 'the answered prompt disarms the board pick');
  hud.destroy();
});

test('PromptPickState: a caller-held pick keeps working across mountPrompt re-mounts (the HUD path)', () => {
  const source = loadSource(G03);
  const ctx = humanCtx(source);
  const { state, req } = firstRecorded(source, ctx, 'CondemnChoiceDialog');
  const picks: BoardPickRequest[] = [];
  const ps: PromptPickState = { picking: null, held: null };
  const h = host();
  const ev = { boardPick: (b: BoardPickRequest) => void picks.push(b) };
  const p1 = mountPrompt(h, { ctx, state, viewer: req.player }, ev, req, { pickState: ps });
  const start = new Set(req.pick!.selected ?? []);
  click(p1.el.querySelector('[data-uk-board-pick]'));
  p1.destroy();
  const p2 = mountPrompt(h, { ctx, state, viewer: req.player }, ev, req, { pickState: ps });
  assert.ok(p2.el.classList.contains('uk-board-picking'));
  // untick one of the auto picks from the board: the live mount's checkbox goes off
  const id = picks[0].eligible.find((x) => start.has(x))!;
  assert.ok(id, 'g03 starts with auto picks');
  assert.equal(picks[0].onPick(id), `${start.size - 1} / 3 selected`, 'acts on the live mount');
  const box = [...p2.el.querySelectorAll('input[data-uk-pick]')].find((x) => (x as unknown as HTMLInputElement).value === id) as unknown as HTMLInputElement;
  assert.equal(box.checked, false);
  p2.update({ ctx, state, viewer: req.player });
  const again = [...p2.el.querySelectorAll('input[data-uk-pick]')].find((x) => (x as unknown as HTMLInputElement).value === id) as unknown as HTMLInputElement;
  assert.equal(again.checked, false, 'the board pick is re-applied over a re-render');
  p2.destroy();
});
