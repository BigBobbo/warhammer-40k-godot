// ShootingController's targeting readouts (Z2 sweep rows 19 / 20 / 30): target chip letters (B1, first-seen order,
// stable), the weapon row's per-slice text "3→[A] Boyz, 2→[B] Nobz" (_refresh_weapon_row_split_text), the CURRENT
// TARGETS basket "3× Shoota (AP0) → [A] Boyz" (_update_ui_state) and _report_no_eligible_targets.
// ork11e_ab_shoot: the Tankbustas' hunter rokkits at the Telemon, then at the Contemptor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { weaponRows } from '@w40k/engine/preview/shooting';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const U = 'U_TANKBUSTAS_A';
const W = 'busta_rokkit_launcha___hunter_ranged';
const T = 'U_TELEMON_HEAVY_DREADNOUGHT_I';
const C = 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H';
const name = (id: string): string => ({ [T]: 'Telemon', [C]: 'Contemptor' } as Dict)[id] ?? id;

function tankbustas(mutate?: (state: Dict) => void) {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_ab_shoot.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  mutate?.(r.state);
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  return { s, decl };
}

test('chip letters, weapon-row slice text and the CURRENT TARGETS basket', () => {
  const { s, decl } = tankbustas();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  const letters = new Map<string, string>();
  assert.equal(F.weaponSliceText(s.state, W, F.updateChipLetters(s.state, letters), name), null, 'nothing aimed: "(Click to Select)"');
  assert.ok(s.dispatch(F.weaponAssign(s.ctx, s.state, U, W, T, { weapon: W, target: T }).action!).success);
  F.updateChipLetters(s.state, letters);
  assert.deepEqual([...letters], [[T, 'A']]);
  assert.deepEqual(F.weaponSliceText(s.state, W, letters, name), { text: '1→[A] Telemon', color: '#ffc733' });
  const p = F.weaponAssign(s.ctx, s.state, U, W, C, { weapon: W, target: C }).picker!;
  assert.ok(s.dispatchAll(F.splitPickerActions(p, 3)).valid);
  F.updateChipLetters(s.state, letters);
  assert.deepEqual([...letters], [[T, 'A'], [C, 'B']]);
  assert.deepEqual(F.weaponSliceText(s.state, W, letters, name), { text: '1→[A] Telemon, 3→[B] Contemptor', color: F.NO_CHIP_COLOR }, 'several targets: the default tint');
  const wrows = new Map(weaponRows(s.ctx, s.state, U).map((r) => [r.weapon_id, { name: r.name, ap: Number(r.ap) }]));
  const basket = F.targetBasketRows(s.state, letters, (w) => wrows.get(w)!, name);
  const ap = wrows.get(W)!.ap;
  assert.deepEqual(basket.map((r) => [r.text, r.color]), [
    [`1× ${wrows.get(W)!.name} (AP${ap}) → [A] Telemon`, '#ffc733'],
    [`3× ${wrows.get(W)!.name} (AP${ap}) → [B] Contemptor`, '#59ccff'],
  ]);
  // existing letters never change: the Telemon slice cleared, the Contemptor keeps B
  assert.ok(s.dispatch({ type: 'CLEAR_ASSIGNMENT', actor_unit_id: U, payload: { weapon_id: W, target_unit_id: T } }).success);
  F.updateChipLetters(s.state, letters);
  assert.deepEqual(F.weaponSliceText(s.state, W, letters, name), { text: '3→[B] Contemptor', color: '#59ccff' });
});

test('_report_no_eligible_targets: a reason per living enemy (6 at most, then "…and N more")', () => {
  // cus11e_c5_active: the Allarus Custodians have no eligible target (every enemy engaged / out of reach)
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const A = 'U_ALLARUS_CUSTODIANS_A';
  assert.equal(F.shootingTargets(s.ctx, s.state, A).length, 0);
  const report = F.noTargetReport(s.ctx, s.state, A);
  assert.match(report.header, /^✗ .+ has no eligible targets:$/);
  const enemies = Object.keys(s.state.units).filter((u) => Number(s.state.units[u].owner) !== Number(s.state.units[A].owner) && s.state.units[u].attached_to == null && ((s.state.units[u].models ?? []) as Dict[]).some((m) => m.alive !== false)).length;
  assert.ok(enemies > 0);
  assert.equal(report.lines.length, Math.min(enemies, 6) + (enemies > 6 ? 1 : 0), `${enemies} enemies: ${JSON.stringify(report.lines)}`);
  if (enemies > 6) assert.equal(report.lines[6], `…and ${enemies - 6} more`);
  assert.ok(report.lines.slice(0, 6).every((l) => l.length > 0 && l !== 'No enemy units on the board'));
});

test('_report_no_eligible_targets: no enemy at all -> "No enemy units on the board"', () => {
  const { s } = tankbustas((st) => {
    for (const u of Object.keys(st.units)) if (Number(st.units[u].owner) !== Number(st.units[U].owner)) for (const m of st.units[u].models as Dict[]) m.alive = false;
  });
  assert.deepEqual(F.noTargetReport(s.ctx, s.state, U).lines, ['No enemy units on the board']);
});

test('NOT EVERY MODEL CAN SHOOT (row 18): the hunter rokkits at the Telemon — only 1 of 6 will shoot', () => {
  const { s, decl } = tankbustas();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  const rows = weaponRows(s.ctx, s.state, U);
  assert.ok(s.dispatch(F.weaponAssign(s.ctx, s.state, U, W, T, { weapon: W, target: T }).action!).success);
  const notice = F.blockedBearersNotice(s.ctx, s.state, U, rows);
  const n = notice.find((x) => x.weaponId === W)!;
  assert.ok(n, JSON.stringify(notice));
  const wname = rows.find((r) => r.weapon_id === W)!.name;
  assert.equal(n.line, `▸ ${wname} — only 1 of 6 will shoot`);
  assert.match(n.detail, /^(\d+ no line of sight, )?\d+ out of range \(Telemon Heavy Dreadnought\)$|^\d+ no line of sight \(Telemon Heavy Dreadnought\)$/);
  assert.match(n.tooltip, new RegExp(`^5 of 6 ${wname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} bearers cannot shoot Telemon Heavy Dreadnought \\(.+\\)\\. Only 1 will fire\\.$`));
  // once every bearer is aimed somewhere it can reach, the hunter row drops out of the notice
  const p = F.weaponAssign(s.ctx, s.state, U, W, C, { weapon: W, target: C }).picker!;
  assert.ok(s.dispatchAll(F.splitPickerActions(p, p.max)).valid);
  assert.equal(F.blockedBearersNotice(s.ctx, s.state, U, rows).find((x) => x.weaponId === W), undefined);
});

test('quick-assign labels (row 15): "All → <name>  [range T Sv Inv (models)]  ~dmg" + tooltip', () => {
  const { s, decl } = tankbustas();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  const labels = F.quickAssignLabels(s.ctx, s.state, U);
  assert.deepEqual(Object.keys(labels).sort(), F.shootingTargets(s.ctx, s.state, U).sort());
  for (const [tid, l] of Object.entries(labels)) {
    assert.match(l.label, /^All → .+ {2}\[\d+" T\d+ Sv\d\+( Inv\d\+)? \(\d+\)\] {2}~\d+\.\d dmg$/, l.label);
    assert.match(l.tooltip, /^Assign all usable weapons to .+ \(\d+\.\d" away, \d+ models, T\d+, Sv\d\+\)\.\nExpected total damage after saves: ~\d+\.\d$/);
    const st = s.state.units[tid].meta.stats;
    assert.ok(l.label.includes(`T${st.toughness} Sv${st.save}+`), l.label);
    assert.ok(l.expected >= 0);
  }
  const tel = labels[T];
  assert.ok(tel.expected > 0, 'the Telemon is in range of some weapon: damage expected');
  assert.equal(F.closestRangeInches(s.state, U, 'U_NOPE'), -1);
});

test('⚔ FORECAST (row 16) and ⚔ COMBINED FORECAST (row 17)', () => {
  const { s, decl } = tankbustas();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  assert.equal(F.combinedForecast(s.ctx, s.state, U), null, 'nothing assigned: hidden');
  // before any assignment: the first eligible target, every bearer
  const first = F.shootingTargets(s.ctx, s.state, U)[0];
  const browse = F.weaponForecastCard(s.ctx, s.state, U, W)!;
  assert.equal(browse.targetId, first);
  assert.deepEqual(browse.bars.map((b) => b.label), ['Atk', 'Hit', 'Wnd', 'Fail']);
  assert.equal(browse.bars[0].pct, 1);
  assert.match(browse.def, /^T\d+ {2}Sv\d\+( {2}Inv\d\+)?( {2}FNP\d\+)?$/);
  assert.deepEqual(F.forecastBar(0.5), { filled: '████', empty: '░░░░' });
  assert.deepEqual(F.forecastBar(2), { filled: '████████', empty: '' });
  // assigned: the assigned target, only the declared bearers (1 of 6 reaches the Telemon)
  assert.ok(s.dispatch(F.weaponAssign(s.ctx, s.state, U, W, T, { weapon: W, target: T }).action!).success);
  const one = F.weaponForecastCard(s.ctx, s.state, U, W)!;
  assert.equal(one.targetId, T);
  assert.ok(one.damage > 0);
  const p = F.weaponAssign(s.ctx, s.state, U, W, C, { weapon: W, target: C }).picker!;
  assert.ok(s.dispatchAll(F.splitPickerActions(p, p.max)).valid);
  const comb = F.combinedForecast(s.ctx, s.state, U)!;
  // weapon_assignments keeps one target per weapon (the last): the Contemptor
  assert.equal(comb.targets.length, 1);
  assert.equal(comb.targets[0].id, C);
  assert.match(comb.targets[0].def, /^T\d+ Sv\d\+( Inv\d\+)?( FNP\d\+)? \d+W \d+ alive$/);
  assert.equal(comb.targets[0].weapons.length, 1);
  assert.match(comb.targets[0].weapons[0], /^▸ .+: \d+\.\d dmg( ≈\d+ kills)?$/);
  assert.match(comb.targets[0].total, /^→ \d+\.\d total dmg( {2}≈\d+\.\d kills)?$/);
  assert.equal(comb.grand, null, 'one target: no grand total');
  // a second weapon at the Telemon: two targets -> Grand Total
  const other = weaponRows(s.ctx, s.state, U).find((r) => !r.disabled && r.weapon_id !== W && F.weaponAssign(s.ctx, s.state, U, r.weapon_id, T, { weapon: 'x', target: 'T' }).action);
  if (other) {
    assert.ok(s.dispatch(F.weaponAssign(s.ctx, s.state, U, other.weapon_id, T, { weapon: 'x', target: 'T' }).action!).success);
    const two = F.combinedForecast(s.ctx, s.state, U)!;
    assert.equal(two.targets.length, 2);
    assert.match(two.grand ?? '', /^Grand Total: \d+\.\d dmg/);
  }
});

test('weapon keyword badges + tooltip and the Pistol / Assault tint (row 12)', () => {
  const base = { is_torrent: false, is_one_shot: false, is_pistol: false, is_assault: false, is_heavy: false, rapid_fire_value: 0, has_lethal_hits: false, sustained_hits_display: '', has_devastating_wounds: false, is_blast: false };
  assert.deepEqual(F.weaponKeywordBadges(base), { badges: [], tooltip: '' });
  const all = F.weaponKeywordBadges({ ...base, is_torrent: true, is_one_shot: true, is_pistol: true, is_assault: true, is_heavy: true, rapid_fire_value: 2, has_lethal_hits: true, sustained_hits_display: 'D3', has_devastating_wounds: true, is_blast: true });
  assert.deepEqual(all.badges.map((b) => b.label), ['T', '1', 'P', 'A', 'H', 'RF', 'LH', 'SH', 'DW', 'B']);
  assert.equal(all.tooltip.split('\n')[5], 'RAPID FIRE 2 – Extra 2 attacks at half range');
  assert.equal(all.tooltip.split('\n')[7], 'SUSTAINED HITS D3 – Bonus hits on critical hits');
  assert.equal(all.badges[8].color, '#ff004d');
  // the real rows: every row's badges follow its keyword flags
  const { s } = tankbustas();
  for (const r of weaponRows(s.ctx, s.state, U)) {
    const k = F.weaponKeywordBadges(r);
    assert.equal(k.badges.some((b) => b.key === 'pistol'), r.is_pistol);
    assert.equal(k.badges.some((b) => b.key === 'blast'), r.is_blast);
  }
  const st = { units: { X: { flags: { in_engagement: true, advanced: false } } } };
  assert.equal(F.weaponRowTinted(st, 'X', { is_pistol: true, is_assault: false, disabled: false }), true);
  assert.equal(F.weaponRowTinted(st, 'X', { is_pistol: false, is_assault: true, disabled: false }), false);
  assert.equal(F.weaponRowTinted(st, 'X', { is_pistol: true, is_assault: false, disabled: true }), false);
  assert.equal(F.weaponRowTinted({ units: { X: { flags: { advanced: true } } } }, 'X', { is_pistol: false, is_assault: true, disabled: false }), true);
});

test('SELECT SHOOTER list (row 10): rows, [ACTIVE] / [SHOT] tags, the default filter and its hidden count', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  const all = F.shooterList(s.ctx, s.state, true);
  const filtered = F.shooterList(s.ctx, s.state, false);
  assert.equal(all.hidden, 0);
  assert.ok(all.rows.length > 0);
  assert.equal(filtered.rows.length + filtered.hidden, all.rows.length, 'the filter only hides rows');
  // the Allarus Custodians have no eligible target (and no mission action here): hidden by default, listed with Show all
  assert.ok(all.rows.some((x) => x.id === 'U_ALLARUS_CUSTODIANS_A'));
  assert.ok(!filtered.rows.some((x) => x.id === 'U_ALLARUS_CUSTODIANS_A'));
  assert.ok(filtered.hidden >= 1);
  for (const row of all.rows) assert.match(row.label, /\(\d+\)( \[(ACTIVE|SHOT|ACTION)\])?$/, row.label);
  // an attached CHARACTER shoots in its bodyguard's row: never a row of its own
  const ids = new Set(all.rows.map((x) => x.id));
  for (const id of ids) assert.equal(s.state.units[id].attached_to ?? null, null, `${id} is a bodyguard / standalone row`);
  // select a shooter: [ACTIVE]
  const U = 'U_PROSECUTORS_A';
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  assert.equal(F.shooterList(s.ctx, s.state, false).rows.find((x) => x.id === U)?.tag, 'ACTIVE');
});
