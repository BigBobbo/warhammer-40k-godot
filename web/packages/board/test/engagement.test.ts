// Board parity #6 (engagement aids, engagement.ts) on Godot saves at the FIGHT start (seats human, the phase_start
// windows declined): the persistent rings follow PersistentEngagementOverlay (one per engaged unit, base radius + ER,
// amber), the fighter's rings FightController._show_engagement_indicators (every alive model, pulsing orange), and
// the pile-in aids FightController._create_pile_in_visuals / _update_pile_in_visuals + PileInMovementVisual (cap
// circles, B2B lock, arrows to the closest enemy, the marching path + label). The real clicks / drags are in
// scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { engineTables } from './support/cf-g01.ts';
import { ENGAGEMENT_COLORS, activeFighter, engagedUnitIds, engagementUnderSvg, fightMoveAids, fightMoveSvg, fighterEngagementRings, persistentEngagementRings } from '../src/engagement.ts';
import type { Dict } from '../src/flows.ts';

type Live = { ctx: never; state: Dict; validate(a: Dict): { valid: boolean }; dispatch(a: Dict): { success: boolean } };

function fight(save: string): Live {
  const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${save}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = 10;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' } as never) as unknown as Live;
  for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; assert.ok(s.dispatch(F.declineWindowAction(w)).success); }
  return s;
}

const er = 2 * 40;
const baseR = (m: Dict): number => (Math.trunc(Number(m.base_mm ?? 32)) / 25.4) * 40 / 2;

test('persistent rings: one per engaged unit (an alive model within 2" of an enemy, edge to edge), at its first alive model, base radius + ER', () => {
  const s = fight('ork11e_o34_hunt');
  const units = s.state.units as Dict;
  const alive = (u: Dict): Dict[] => (u.models ?? []).filter((m: Dict) => m.alive !== false && m.position);
  const want = Object.keys(units).filter((a) => Object.keys(units).some((b) => Number(units[a].owner) !== Number(units[b].owner) && alive(units[a]).some((ma) => alive(units[b]).some((mb) => modelDistancePxState(ma, mb) <= er))));
  assert.deepEqual([...engagedUnitIds(s.state)].sort(), want.sort());
  assert.ok(want.length >= 4, `engaged units (${want.length})`);
  const rings = persistentEngagementRings(s.state);
  assert.equal(rings.length, want.length);
  for (const r of rings) {
    const m = alive(units[r.unitId])[0];
    assert.deepEqual([r.modelId, r.x, r.y], [String(m.id), Number(m.position.x), Number(m.position.y)]);
    assert.ok(Math.abs(r.r - (baseR(m) + er)) < 1e-9);
  }
  const svg = engagementUnderSvg(rings, []);
  assert.equal((svg.match(/class="er-persistent"/g) ?? []).length, rings.length);
  assert.match(svg, new RegExp(`fill="${ENGAGEMENT_COLORS.persistent.replace(/[()]/g, '\\$&')}" fill-opacity="0.2"`));
  assert.ok(!svg.includes('<animate'), 'no pulse on the ambient rings');
});

test('fighter rings: every alive model of the active fighter, pulsing orange; none before a fighter is picked', () => {
  const s = fight('ork11e_o34_hunt');
  assert.equal(activeFighter(s.state), '');
  assert.equal(fighterEngagementRings(s.state).length, 0);
  for (let i = 0; i < 6; i++) {
    const end = availableActionsFor(s.ctx, s.state).actions.find((a: Dict) => a.type === 'END_PILE_IN');
    if (!end) break;
    assert.ok(s.dispatch(end).success);
  }
  const pick = availableActionsFor(s.ctx, s.state).actions.find((a: Dict) => a.type === 'SELECT_FIGHTER');
  assert.ok(pick, 'a fighter to pick');
  assert.ok(s.dispatch(pick).success);
  for (let i = 0; i < 4 && activeFighter(s.state) === ''; i++) {
    const d = availableActionsFor(s.ctx, s.state).actions.find((a: Dict) => /^DECLINE_/.test(String(a.type)));
    if (!d) break;
    assert.ok(s.dispatch(d).success);
  }
  const fu = activeFighter(s.state);
  assert.ok(fu !== '', 'a fighter is active');
  const rings = fighterEngagementRings(s.state);
  const alive = (s.state.units[fu].models as Dict[]).filter((m) => m.alive !== false && m.position);
  assert.equal(rings.length, alive.length);
  for (const [i, r] of rings.entries()) assert.ok(Math.abs(r.r - (baseR(alive[i]) + er)) < 1e-9);
  const svg = engagementUnderSvg([], rings);
  assert.equal((svg.match(/<animate attributeName="opacity"/g) ?? []).length, rings.length);
  assert.match(svg, /values="0\.700;0\.912;1\.000;0\.912;0\.700;0\.488;0\.400;0\.488;0\.700"/);
});

test('pile-in aids: a cap circle per model, an arrow to the closest enemy, green while the move closes on it, the dashed path + label once moved', () => {
  const s = fight('ork11e_o34_hunt');
  const unit = 'U_BEAST_SNAGGA_BOYZ_A';
  assert.ok(availableActionsFor(s.ctx, s.state).actions.some((a: Dict) => a.type === 'PILE_IN' && (a.unit_id ?? a.actor_unit_id) === unit));
  const still = fightMoveAids(s.ctx, s.state, unit, 'pile_in')!;
  assert.equal(still.capInches, 3);
  assert.ok(still.models.length > 1 && still.models.every((m) => !m.locked && m.aim && m.valid && m.inches === 0));
  const svg0 = fightMoveSvg(still);
  assert.equal((svg0.match(/class="move-cap"/g) ?? []).length, still.models.length);
  assert.match(svg0, /class="move-cap"[^>]* r="120"/);
  assert.equal((svg0.match(/class="pile-in-arrow" data-valid="true"/g) ?? []).length, still.models.length);
  assert.ok(!svg0.includes('pile-in-path'), 'no path before a model moves');
  // model 0 one inch toward its aim (closer: valid) / one inch away (invalid)
  const m0 = still.models[0];
  const d = Math.hypot(m0.aim!.x - m0.original.x, m0.aim!.y - m0.original.y);
  const u = { x: (m0.aim!.x - m0.original.x) / d, y: (m0.aim!.y - m0.original.y) / d };
  const toward = fightMoveAids(s.ctx, s.state, unit, 'pile_in', { [m0.key]: { x: m0.original.x + u.x * 40, y: m0.original.y + u.y * 40 } })!;
  assert.equal(toward.models[0].valid, true);
  assert.ok(Math.abs(toward.models[0].inches - 1) < 1e-9);
  const svg1 = fightMoveSvg(toward);
  assert.match(svg1, new RegExp(`class="pile-in-path" data-key="${m0.key}" data-inches="1.00" data-ok="true"`));
  assert.match(svg1, />1\.0&quot;<\/text>/);
  assert.match(svg1, /stroke-dasharray="10 6"><animate attributeName="stroke-dashoffset" from="0" to="-16" dur="0.40s"/);
  const away = fightMoveAids(s.ctx, s.state, unit, 'pile_in', { [m0.key]: { x: m0.original.x - u.x * 40, y: m0.original.y - u.y * 40 } })!;
  assert.equal(away.models[0].valid, false);
  assert.match(fightMoveSvg(away), /class="pile-in-arrow" data-valid="false"/);
  // past the cap (4"): invalid, and the path is "over" (the hard-coded 3", GODOT DEFECT)
  const over = fightMoveAids(s.ctx, s.state, unit, 'pile_in', { [m0.key]: { x: m0.original.x + u.x * 160, y: m0.original.y + u.y * 160 } })!;
  assert.equal(over.models[0].valid, false);
  assert.match(fightMoveSvg(over), /data-inches="4.00" data-ok="false"/);
});

test('B2B: a model already in base contact (<= 0.1") is locked — a red X + "B2B", no cap circle, no arrow', () => {
  const s = fight('co_pretrigger');
  const unit = 'U_WARBOSS_B';
  assert.ok(availableActionsFor(s.ctx, s.state).actions.some((a: Dict) => a.type === 'PILE_IN' && (a.unit_id ?? a.actor_unit_id) === unit));
  const a = fightMoveAids(s.ctx, s.state, unit, 'pile_in')!;
  assert.equal(a.models.filter((m) => m.locked).length, 1);
  const svg = fightMoveSvg(a);
  assert.match(svg, /data-locked="1"/);
  assert.match(svg, /<g class="b2b"[^>]*><path d="M[^"]+" stroke="rgb\(255,77,77\)" stroke-opacity="0.8" stroke-width="3"\/><text[^>]*font-size="16"[^>]*>B2B<\/text><\/g>/);
  assert.ok(!svg.includes('move-cap') && !svg.includes('pile-in-arrow'));
});

// ---- GODOT DEFECT Z4-5 fixed behind the switch: the path is coloured against the unit's own fight-move cap
test('Z4-5: a 3.5" pile-in under a 4" cap (Unstoppable Destroyer) — faithful paints the path "over" (3"), fixed does not', async () => {
  const { godotDefectsWithout } = await import('@w40k/engine/engine');
  const s = fight('cus11e_c7_fight');
  const unit = 'U_TRAJANN_A';
  // TEST SETUP: Trajann carries Unstoppable Destroyer (cus11e_enh_unstoppable_destroyer's own setup: meta.enhancements)
  s.state.units[unit].meta.enhancements = ['Unstoppable Destroyer'];
  const base = fightMoveAids(s.ctx, s.state, unit, 'pile_in')!;
  assert.equal(base.capInches, 4);
  assert.equal(base.overInches, 3, 'faithful: the hard-coded 3"');
  const m0 = base.models[0];
  const d = Math.hypot(m0.aim!.x - m0.original.x, m0.aim!.y - m0.original.y);
  const to = { [m0.key]: { x: m0.original.x + ((m0.aim!.x - m0.original.x) / d) * 140, y: m0.original.y + ((m0.aim!.y - m0.original.y) / d) * 140 } };
  const faithful = fightMoveAids(s.ctx, s.state, unit, 'pile_in', to)!;
  assert.equal(faithful.models[0].valid, true, 'the arrow says the 3.5" move is fine');
  assert.match(fightMoveSvg(faithful), /data-inches="3.50" data-ok="false"/);
  const fctx = { ...(s.ctx as unknown as { settings: object }), settings: { ...(s.ctx as unknown as { settings: object }).settings, godotDefects: godotDefectsWithout('Z4-5') } } as never;
  const fixed = fightMoveAids(fctx, s.state, unit, 'pile_in', to)!;
  assert.ok(Math.abs(fixed.overInches - 4.05) < 1e-9);
  assert.match(fightMoveSvg(fixed), /data-inches="3.50" data-ok="true"/);
  assert.match(fightMoveSvg(fixed), /stroke="rgb\(77,255,128\)"/, 'the valid green path');
});
