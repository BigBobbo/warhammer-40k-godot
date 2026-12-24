// Game log cards (AI1's AI Turn Summary, Godot GameLogPanel._make_ai_thinking_block_card): a LogEntry with `details`
// renders as a card — bold gold header, the lines behind a <details> that starts open ("  hide details" / "  N
// details…"), in its category (the 'ai' filter chip hides it). Entries without details render as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { gameLogHtml, gameLogView, mountGameLog } from '../src/log.ts';
import type { LogEntry } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

test('LogEntry.details: the AI Turn Summary card; plain entries unchanged; the AI chip hides it', () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'charge_reroll')!;
  const card: LogEntry = { seq: 9999, round: 1, phase: 1, player: 2, type: 'AI_TURN_SUMMARY', text: 'AI Turn Summary — Player 2 (Orks), Battle Round 1', category: 'ai', details: ['Plan: Da Free-Grab Grip (assigned)', 'Movement', '  > Units moved: 3'] };
  const log = [...sc.log, card];
  const model = { ctx: undefined as never, state: sc.state, viewer: 1, log, selectedUnitId: null };
  const before = gameLogHtml(gameLogView({ ...model, log: sc.log }));
  const html = gameLogHtml(gameLogView(model));
  const plain = before.match(/<li class="uk-log-entry [^]*?<\/li>/g) ?? [];
  assert.ok(plain.length > 0);
  for (const li of plain) assert.ok(html.includes(li), 'a plain entry renders as before');
  const win = new Window({ width: 1200, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const panel = mountGameLog(host as unknown as HTMLElement, model);
  const li = panel.el.querySelector('[data-uk-seq="9999"]')!;
  assert.ok(li.classList.contains('uk-log-card') && li.classList.contains('uk-log-ai'));
  assert.equal(li.querySelector('.uk-log-card-head')?.textContent, card.text);
  const det = li.querySelector('details.uk-log-details')!;
  assert.ok(det.hasAttribute('open'), 'expanded by default');
  assert.equal(det.querySelector('.uk-open')?.textContent, '  hide details');
  assert.equal(det.querySelector('.uk-closed')?.textContent, '  3 details…');
  assert.deepEqual([...det.querySelectorAll('.uk-log-detail')].map((d) => d.textContent), card.details);
  // The AI chip hides it.
  const hidden = gameLogHtml(gameLogView(model, { hidden: new Set(['ai']) }));
  assert.ok(!hidden.includes('data-uk-seq="9999"'));
  panel.destroy();
});
