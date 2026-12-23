// READIED BRAWLERS (Codex: Orks 11e, Blitz Brigade): the assault_disembark
// follow-up (src/phases/movement/assault-disembark.ts) against Godot's own
// MovementPhase (tools/parity/export_readied_brawlers_goldens.gd) on the
// ork11e_orks_active board: the human pause, the follow-up gate, CONFIRM_DISEMBARK
// of the Flash Gitz and SKIP_ASSAULT_DISEMBARK of the Tankbustas; the AI decider's
// auto-placement (AIDecisionMaker's own set-up served from the golden through
// ctx.services.AIDecisionMaker, then the greedy shape-aware placement) with and
// without an enemy near the WAGON; nobody embarked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { windowCtx } from '../src/engine/windows/state.ts';
import { MOVEMENT_WINDOW_SPEC } from '../src/phases/movement/spec.ts';
import { fromWindow } from '../src/phases/movement/context.ts';
import { ml, movementDefaults } from '../src/phases/movement/local.ts';
import { processConfirmDisembark, validateConfirmDisembark } from '../src/phases/movement/transports.ts';
import { assaultDisembarkGate, isAssaultDisembarkPending, ork11eGreedyDisembarkPayload, processSkipAssaultDisembark, validateSkipAssaultDisembark } from '../src/phases/movement/assault-disembark.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';
import { movementDeciderView } from './support/movement-decider.ts';

const GOLDEN = new URL('./fixtures/godot-readied-brawlers.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}
const same = (a: unknown, b: unknown, msg: string): void => assert.deepEqual(norm(a), norm(b), msg);
const toXY = (v: unknown): unknown => (v !== null && typeof v === 'object' && (v as Obj)._type === 'Vector2' ? { x: Number((v as Obj).x), y: Number((v as Obj).y) } : v);

function unitsView(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    out[uid] = { status: u.status ?? 0, embarked_in: u.embarked_in ?? null, flags: cloneValue(u.flags ?? {}), models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, position: m.position ?? null, rotation: m.rotation ?? 0.0 })) };
  }
  return out;
}
const members = (s: Obj): Obj => ({ _ork11e_assault_disembark: cloneValue(ml(s)._ork11e_assault_disembark ?? {}), _window_followup_pending: s.phase_state.base._window_followup_pending });
const gateAnswer = (a: { valid: boolean; errors: string[] } | null): Obj => (a === null || a.valid ? {} : { valid: false, errors: a.errors });

test('READIED BRAWLERS assault_disembark follow-up matches Godot (human: pause, gate, confirm, skip; AI: auto-placement; nobody embarked)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  const tally: Obj = { human: 0, ai: 0, empty: 0, ai_placed: 0, greedy: 0 };
  for (const c of g.cases as Obj[]) {
    const label = `${c.kind} ${JSON.stringify(c.embark)} ${JSON.stringify(c.place)}`;
    const s: Obj = cloneValue(c.state);
    s.meta.phase = 7;
    s.phase_state = { base: { ...cloneValue(BASE_DEFAULT), _window_followup_pending: true }, movement: movementDefaults() };
    const adm = c.adm_positions as Obj;
    const services = { AIDecisionMaker: { computeDisembarkPositions: (unit: Obj): unknown[] => ((adm[String(unit.id)] ?? []) as unknown[]).map(toXY) } };
    const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() }, seats: { isAi: (p: number) => c.kind === 'ai' && p === c.player, networked: false }, services: services as never });
    // MovementPhase._ork11e_greedy_disembark_payload(uid, [uid], WAGON, 1), each embarked unit on its own (a read).
    for (const [uid, payload] of Object.entries((c.greedy ?? {}) as Obj)) {
      same(ork11eGreedyDisembarkPayload(ctx, s, uid, [uid], String(g.transport_id), c.player), payload, `${label}: greedy payload ${uid}`);
      tally.greedy += 1;
    }
    const tx = new Tx(s);
    const w = windowCtx(ctx, s, tx, MOVEMENT_WINDOW_SPEC);
    const paused = MOVEMENT_WINDOW_SPEC.executeFollowup!(w, c.player, 'unit_ended_normal_move', { type: 'assault_disembark', transport_id: g.transport_id, source: 'READIED BRAWLERS' }, {});
    assert.equal(paused, c.paused, `${label}: paused`);
    same(w.run.syncDiffs, c.sync_diffs, `${label}: window answer diffs`);
    same(members(s), c.members, `${label}: phase members`);
    same(movementDeciderView(ctx, s, (c.embark as string[])[0] ?? ''), c.decider, `${label}: pending-window decider + cross-turn`);
    same(unitsView(s), c.units, `${label}: units after`);
    tally[c.kind] += 1;
    if (c.kind === 'ai' && (c.embark as string[]).some((u) => (c.units as Obj)[u].embarked_in === null)) tally.ai_placed += 1;
    if (c.human === undefined) continue;
    const h = c.human as Obj;
    const m = fromWindow(w);
    for (const p of h.gate as Obj[]) same(gateAnswer(assaultDisembarkGate(s, p.action)), p.answer, `${label}: gate ${JSON.stringify(p.action)}`);
    same(validateSkipAssaultDisembark(s, { type: 'SKIP_ASSAULT_DISEMBARK', actor_unit_id: 'U_KOMMANDOS_A' }), h.skip_validate_other, `${label}: skip of a unit not waiting`);
    assert.ok(isAssaultDisembarkPending(s, 'U_FLASH_GITZ_A') && isAssaultDisembarkPending(s, 'U_TANKBUSTAS_A'));
    const conf = cloneValue(h.confirm_action) as Obj;
    conf.payload.positions = (conf.payload.positions as unknown[]).map(toXY);
    same(validateConfirmDisembark(m, conf as never), h.confirm_validate, `${label}: CONFIRM_DISEMBARK validate`);
    const cr = processConfirmDisembark(m, conf as never);
    assert.equal(cr.success, h.confirm_success, `${label}: CONFIRM_DISEMBARK success`);
    same(cr.changes ?? [], h.confirm_changes, `${label}: CONFIRM_DISEMBARK changes`);
    if ((cr.changes ?? []).length > 0) tx.apply('test', cr.changes as Change[]);
    same(members(s), h.members_after_confirm, `${label}: members after confirm`);
    same(movementDeciderView(ctx, s, 'U_TANKBUSTAS_A'), h.decider_after_confirm, `${label}: decider after confirm`);
    same(unitsView(s), h.units_after_confirm, `${label}: units after confirm`);
    const skip = { type: 'SKIP_ASSAULT_DISEMBARK', actor_unit_id: 'U_TANKBUSTAS_A', payload: { unit_id: 'U_TANKBUSTAS_A' } };
    same(validateSkipAssaultDisembark(s, skip), h.skip_validate, `${label}: SKIP validate`);
    const sr = processSkipAssaultDisembark(m, skip);
    assert.equal(sr.success, h.skip_success, `${label}: SKIP success`);
    same(sr.changes ?? [], h.skip_changes, `${label}: SKIP changes`);
    if ((sr.changes ?? []).length > 0) tx.apply('test', sr.changes as Change[]);
    same(members(s), h.members_after_skip, `${label}: members after skip`);
    same(movementDeciderView(ctx, s, 'U_TANKBUSTAS_A'), h.decider_after_skip, `${label}: decider after skip`);
    same(unitsView(s), h.units_after_skip, `${label}: units after skip`);
  }
  console.log(`READIED BRAWLERS: ${JSON.stringify(tally)}`);
  assert.ok(tally.human === 1 && tally.ai >= 3 && tally.empty === 1 && tally.ai_placed >= 3 && tally.greedy === 7, JSON.stringify(tally));
});
