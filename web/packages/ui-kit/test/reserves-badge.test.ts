// The top bar's Reserves badge (ReservesBadge.gd + ReservesData.gd) on cf_g01's real states: both players' units in
// Reserves ("You" for the viewer), the arrival deadline by round, hidden when nobody has reserves, Godot's tooltip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { UnitStatus } from '@w40k/engine/state';
import { phaseBarHtml, phaseBarView } from '../src/phase-bar.ts';
import { collectReserves, formatPoints, reservesBadgeHtml, reservesBadgeView } from '../src/reserves.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

const sc = scenarios();
const ctx = engineContextFor(sc.source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
const at = (id: string): State => cloneValue(sc.scenarios.find((x) => x.id === id)!.state) as State;

test('ReservesData.collect / summary on cf_g01: P2\'s units in Reserves (attached characters folded in), points desc', () => {
  const st = at('movement_window');
  const p2 = collectReserves(ctx, st, 2);
  const inRes = Object.entries(st.units).filter(([, u]) => Number((u as State).owner) === 2 && Number((u as State).status) === UnitStatus.IN_RESERVES && !(u as State).attached_to);
  assert.equal(p2.length, inRes.length);
  assert.ok(p2.length >= 1);
  for (let i = 1; i < p2.length; i++) assert.ok(p2[i - 1].points >= p2[i].points, 'richest first');
  assert.deepEqual(collectReserves(ctx, st, 1), [], 'P1 has none');
  assert.equal(formatPoints(1270), '1,270');
  assert.equal(formatPoints(380), '380');
});

test('the badge: "P2 3·380  R2+" in round 1, "by R3" in round 2, "!! LAST ROUND" from round 3; "You" for the viewer; hidden with no reserves', () => {
  const st = at('movement_window');
  const n = collectReserves(ctx, st, 2).length;
  const pts = collectReserves(ctx, st, 2).reduce((s, e) => s + e.points, 0);
  const r1 = reservesBadgeView(ctx, st, 1);
  assert.equal(r1.summary, `P2 ${n}·${formatPoints(pts)}  R2+`);
  assert.equal(reservesBadgeView(ctx, st, 2).segments[2], `You ${n}·${formatPoints(pts)}`);
  st.meta.battle_round = 2;
  assert.equal(reservesBadgeView(ctx, st, 1).deadline, 'by R3');
  st.meta.battle_round = 3;
  const last = reservesBadgeView(ctx, st, 1);
  assert.equal(last.deadline, '!! LAST ROUND');
  assert.match(reservesBadgeHtml(last), /uk-res-deadline uk-res-last">!! LAST ROUND/);
  assert.match(last.tooltip, /^Units still in Reserves:\n\nPlayer 2 — .+ \(\d[\d,]* pts\)\n {2}• \[(DS|SR)\] .+ \(\d+ models, \d[\d,]* pts\)/);
  assert.match(last.tooltip, /Anything still in Reserves at the end of Battle Round 3 is destroyed\.$/);
  for (const u of Object.values(st.units) as State[]) if (Number(u.status) === UnitStatus.IN_RESERVES) u.status = UnitStatus.DEPLOYED;
  const none = reservesBadgeView(ctx, st, 1);
  assert.equal(none.shown, false);
  assert.equal(reservesBadgeHtml(none), '');
});

test('the phase bar carries the badge; the viewer is the active player off-line (ReservesData.viewing_player)', () => {
  const st = at('shooting');
  const v = phaseBarView({ ctx, state: st, viewer: 1 });
  const active = Number(st.meta.active_player);
  const html = phaseBarHtml(v).html;
  assert.match(html, /<div class="uk-reserves-badge" data-uk-reserves title="Units still in Reserves:/);
  assert.match(html, new RegExp(`data-uk-res-player="2">${active === 2 ? 'You' : 'P2'} \\d+·`));
});
