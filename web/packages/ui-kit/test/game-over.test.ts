// Game over (src/game-over.ts) on the final recorded states of cf_g01 (Custodes
// beat Orks 87–44) and g28 (Custodes beat Space Wolves 76–24): GameOverDialog.gd's
// texts, MissionManager.get_vp_summary / get_vp_timeline from the engine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { getVpSummary } from '@w40k/engine/missions/primary';
import { gameOverReasonText, gameOverView, mountGameOver, vpTimelineView } from '../src/game-over.ts';
import type { State } from '../src/model.ts';
import { CF_G01 } from './fixture.ts';
import { G28, recordedStates } from './codex-scenarios.ts';

const final = (p: string): State => {
  const { states } = recordedStates(p);
  return states[states.length - 1];
};

test('gameOverView on cf_g01: "<faction> Wins!", rounds_complete, FINAL SCORE from get_vp_summary, Battle Rounds 5 / 5', () => {
  const st = final(CF_G01);
  assert.equal(st.meta.game_ended, true);
  const v = gameOverView(st, { reason: 'rounds_complete' });
  const s = getVpSummary(st as never) as { player1: { total: number }; player2: { total: number } };
  assert.equal(v.winner, 1);
  assert.equal(v.banner, 'Adeptus Custodes (codex-free) Wins!');
  assert.equal(v.tone, 'p1');
  assert.equal(v.reason, 'All 5 battle rounds completed');
  assert.deepEqual(v.finalScore, [
    `Adeptus Custodes (codex-free): ${s.player1.total} VP  (Primary 45 + Secondary 42)`,
    `Orks (codex-free): ${s.player2.total} VP  (Primary 20 + Secondary 24)`,
  ]);
  assert.equal(v.rounds, 'Battle Rounds: 5 / 5');
});

test('gameOverView: VICTORY! / DEFEAT for the local seat of a networked game; DRAW; the reason texts (_get_reason_text)', () => {
  const st = final(G28);
  assert.equal(gameOverView(st, { localPlayer: 2 }).banner, 'VICTORY!');
  assert.equal(gameOverView(st, { localPlayer: 1 }).banner, 'DEFEAT');
  assert.equal(gameOverView({ ...st, meta: { ...st.meta, winner: 0 } }).banner, 'DRAW');
  assert.equal(gameOverReasonText('surrender', 2), 'Player 1 surrendered');
  assert.equal(gameOverReasonText('tabled', 1), 'Player 2 has no models remaining');
  assert.equal(gameOverReasonText('turn_timeout', 1), 'Player 2 ran out of time');
  assert.equal(gameOverReasonText('disconnect', 1), 'Opponent disconnected');
  assert.equal(gameOverReasonText('', 1), 'Game concluded');
});

test('vpTimelineView (VPTimelineChart data): Start = 0, then each recorded round; y axis to the next multiple of 10', () => {
  const t = vpTimelineView(final(G28))!;
  assert.deepEqual(t.labels, ['Start', 'R1', 'R2', 'R3', 'R4', 'R5']);
  assert.deepEqual(t.p1.slice(0, 5), [0, 0, 3, 3, 15]);
  assert.deepEqual(t.p2.slice(0, 5), [0, 6, 22, 45, 57]);
  assert.equal(t.p2[5], 76);
  assert.equal(t.maxVp, 80);
  assert.deepEqual(t.ticks, [0, 16, 32, 48, 64, 80]);
  const { states } = recordedStates(G28);
  assert.equal(vpTimelineView(states[0]), null, 'no snapshot yet: the chart is skipped');
});

test('mountGameOver: the dialog renders banner, scores, rounds and the chart; Return to Menu calls back', () => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  let menu = 0;
  const go = mountGameOver(host, final(G28), { reason: 'rounds_complete' }, { onReturnToMenu: () => menu++ });
  const text = go.el.textContent ?? '';
  for (const s of ['Game Over', 'Adeptus Custodes Wins!', 'All 5 battle rounds completed', 'FINAL SCORE', 'Space Wolves: 24 VP  (Primary 9 + Secondary 15)', 'Adeptus Custodes: 76 VP  (Primary 41 + Secondary 35)', 'Battle Rounds: 5 / 5', 'VP Progression', '— Player 1', '— Player 2']) assert.ok(text.includes(s), s);
  assert.equal(go.el.querySelectorAll('circle.uk-vp-p2').length, 6);
  assert.equal(go.el.querySelector('circle.uk-vp-p2:last-of-type')?.getAttribute('data-vp'), '76');
  (go.el.querySelector('[data-uk-go-menu]') as unknown as HTMLElement).click();
  assert.equal(menu, 1);
  go.destroy();
  assert.equal(host.querySelector('.uk-game-over'), null);
});

test('after game over the HUD asks nothing more (Godot: the phase button returns "Game is complete", ScoringController\'s discard / end handlers return early) though ScoringPhase still offers DISCARD_SECONDARY / END_SCORING', async () => {
  const { recordedPoints } = await import('./fixture.ts');
  const { scenarios } = await import('./scenarios.ts');
  const { pendingRequests } = await import('../src/prompt.ts');
  const { phaseActions } = await import('../src/phase-bar.ts');
  const { mountHud } = await import('../src/hud.ts');
  const { ctx } = scenarios();
  const { points } = recordedPoints();
  const s = points[points.length - 1].state;
  assert.equal(s.meta.game_ended, true);
  const offered = phaseActions(ctx, s).map((a) => String(a.type));
  assert.ok(offered.includes('END_SCORING') && offered.includes('DISCARD_SECONDARY'), 'the engine (as Godot\'s ScoringPhase) still lists them');
  assert.deepEqual(pendingRequests(ctx, s).map((r) => r.dialog), [], 'no MissionDiscardDialog / phase prompt');
  const w = new Window();
  const host = w.document.createElement('div');
  w.document.body.appendChild(host);
  const sent: unknown[] = [];
  const viewer = Number(s.meta.active_player);
  const hud = mountHud(host as unknown as HTMLElement, { ctx, state: s, viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
  assert.equal(hud.panels.prompt.request(), null);
  const end = hud.panels.phaseBar.el.querySelector('.uk-end') as unknown as HTMLElement;
  assert.ok(end, 'the End Turn button stays');
  assert.ok(end.hasAttribute('disabled'));
  assert.equal(end.getAttribute('title'), 'Game is complete');
  end.click();
  assert.deepEqual(sent, []);
  hud.destroy();
});

test('after game over the Stratagems pane offers nothing (Z3 Phase 6 evidence: COMMAND RE-ROLL still showed ELIGIBLE / Use): every row off, "Game is complete", 0 eligible', async () => {
  const { recordedPoints } = await import('./fixture.ts');
  const { scenarios } = await import('./scenarios.ts');
  const { stratagemListView } = await import('../src/stratagems.ts');
  const { mountHud } = await import('../src/hud.ts');
  const { ctx } = scenarios();
  const { points } = recordedPoints();
  const s = points[points.length - 1].state;
  assert.equal(s.meta.game_ended, true);
  for (const viewer of [1, 2]) {
    const v = stratagemListView({ ctx, state: s, viewer, log: [], selectedUnitId: null });
    const rows = v.groups.flatMap((g) => g.rows);
    assert.ok(rows.length > 0, 'the pane still lists the cards');
    assert.equal(v.eligible, 0);
    assert.ok(rows.every((r) => !r.canUse && r.reason === 'Game is complete'), JSON.stringify(rows.filter((r) => r.canUse).map((r) => r.id)));
    const w = new Window();
    const host = w.document.createElement('div');
    w.document.body.appendChild(host);
    const hud = mountHud(host as unknown as HTMLElement, { ctx, state: s, viewer, log: [], selectedUnitId: null }, {});
    const pane = hud.panels.stratagems.el;
    assert.doesNotMatch(pane.textContent ?? '', /ELIGIBLE/);
    assert.ok([...pane.querySelectorAll('[data-uk-action]')].every((b) => b.hasAttribute('disabled')), 'every Use is off');
    hud.destroy();
  }
});

test('the phase bar after game over: "Game over — Player N wins" instead of the turn, End disabled — for the engine\'s end (meta.game_ended) and for a host-ended game (UiModel.gameOver: a room concede / turn timeout) mid-turn, where no prompt or stratagem is offered either', async () => {
  const { recordedPoints } = await import('./fixture.ts');
  const { scenarios } = await import('./scenarios.ts');
  const { mountHud } = await import('../src/hud.ts');
  const { phaseBarView } = await import('../src/phase-bar.ts');
  const { ctx } = scenarios();
  const mk = () => {
    const w = new Window();
    const host = w.document.createElement('div');
    w.document.body.appendChild(host);
    return host as unknown as HTMLElement;
  };
  // The engine's end: cf_g01's final state.
  const { points } = recordedPoints();
  const fin = points[points.length - 1].state;
  const winner = Number(fin.meta.winner ?? 0);
  const v = phaseBarView({ ctx, state: fin, viewer: Number(fin.meta.active_player), log: [], selectedUnitId: null });
  assert.equal(v.gameOver, true);
  const h1 = mountHud(mk(), { ctx, state: fin, viewer: Number(fin.meta.active_player), log: [], selectedUnitId: null }, {});
  assert.equal(h1.panels.phaseBar.el.querySelector('.uk-bar-turn')!.textContent, `Game over — ${winner > 0 ? `Player ${winner} wins` : 'draw'}`);
  assert.ok(h1.panels.phaseBar.el.querySelector('.uk-end')!.hasAttribute('disabled'));
  h1.destroy();
  // A host-ended game mid-turn: the shooting scenario (a prompt pending, End Shooting Phase on) after a room concede.
  const sc = scenarios().scenarios.find((s) => s.id === 'shooting')!;
  const live = { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null };
  const before = mountHud(mk(), live, {});
  assert.ok(before.panels.prompt.request() !== null, 'a prompt while the game runs');
  assert.ok(!before.panels.phaseBar.el.querySelector('.uk-end')?.hasAttribute('disabled'), 'End on while the game runs');
  before.destroy();
  const sent: unknown[] = [];
  const over = mountHud(mk(), { ...live, gameOver: { winner: 2, reason: 'concede' } }, { onAction: (a) => sent.push(a) });
  assert.equal(over.panels.prompt.request(), null, 'no prompt');
  assert.equal(over.panels.phaseBar.el.querySelector('.uk-bar-turn')!.textContent, 'Game over — Player 2 wins');
  const end = over.panels.phaseBar.el.querySelector('.uk-end') as unknown as HTMLElement | null;
  if (end) {
    assert.ok(end.hasAttribute('disabled'));
    end.click();
  }
  assert.ok([...over.panels.stratagems.el.querySelectorAll('[data-uk-action]')].every((b) => b.hasAttribute('disabled')), 'no stratagem usable');
  // An update keeps it so (the HUD re-mounts the prompt).
  over.update({ ...live, gameOver: { winner: 2, reason: 'concede' } });
  assert.equal(over.panels.prompt.request(), null);
  assert.deepEqual(sent, []);
  over.destroy();
});
