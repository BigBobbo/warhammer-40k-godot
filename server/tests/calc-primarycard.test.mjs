// Primary mission cards in words (calc/primarycard.mjs from calc/primary-cards-data.mjs): every card says when each
// part scores, in the card's own order, with no data ids left in the text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryCard, primaryCardHtml, roundsText, whenText } from '../public/calc/primarycard.mjs';
import { PRIMARY_CARDS } from '../public/calc/primary-cards-data.mjs';
import { PRIMARIES } from '../public/calc/missions-11e.mjs';

test('every primary the calculator plays has a card (25)', () => {
  assert.equal(PRIMARY_CARDS.length, 25);
  for (const name of Object.keys(PRIMARIES)) assert.ok(primaryCard(name), name);
  assert.equal(primaryCard('No such card'), null);
});

test('timing in words', () => {
  assert.equal(whenText({ timing: 'end-of-phase', phase: 'command', player_turn: 'your-turn' }), 'End of your Command phase');
  assert.equal(whenText({ timing: 'end-of-turn', player_turn: 'your-turn' }), 'End of your turn');
  assert.equal(whenText({ timing: 'end-of-turn', player_turn: 'either' }), "End of either player's turn");
  assert.equal(whenText({ timing: 'end-of-battle' }), 'End of the battle');
  assert.equal(roundsText(null), '');
  assert.equal(roundsText({ max: 2 }), 'battle rounds 1–2');
  assert.equal(roundsText({ min: 2 }), 'from battle round 2');
  assert.equal(roundsText({ min: 1, max: 1 }), 'battle round 1');
});

test('Battlefield Dominance: Command phase from R2 (3 VP each, +2 each non-home with home), end of turn R1-2 (2 VP for more)', () => {
  const c = primaryCard('Battlefield Dominance');
  assert.deepEqual(c.groups.map(g => `${g.when} · ${g.rounds}`), ['End of your Command phase · from battle round 2', 'End of your turn · battle rounds 1–2']);
  assert.deepEqual(c.groups[0].lines.map(l => l.text), ['3 VP per objective you control', '2 VP per objective you control other than your home objective if you control your home objective']);
  assert.equal(c.groups[0].lines[1].extra, true);
  assert.equal(c.groups[1].lines[0].text, '2 VP if you control more objectives than your opponent');
  assert.equal(c.r5, true);
});

test('every card: each line has VP and no raw ids; exclusive tiers read "or"', () => {
  for (const card of PRIMARY_CARDS) {
    const c = primaryCard(card.name);
    assert.ok(c.groups.length, card.name);
    for (const g of c.groups) for (const l of g.lines) {
      assert.match(l.text, /^\d+ VP (per|if) /, `${card.name}: ${l.text}`);
      assert.doesNotMatch(l.text, /undefined|null|[a-z]+-[a-z]+-[a-z]+|_/, `${card.name}: ${l.text}`);
    }
  }
  const html = primaryCardHtml('Consecrate', s => s);
  assert.match(html, /<li>3 VP if 1–2 objectives are consecrated<\/li><li><span class="muted">or <\/span>6 VP if 3 or more objectives are consecrated<\/li>/);
});
