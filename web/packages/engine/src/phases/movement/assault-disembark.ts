// READIED BRAWLERS (Codex: Orks 11e, Blitz Brigade): the assault_disembark
// follow-up of MovementPhase.gd (session Z1, Ork codex owner; Y3 told):
//
//   _ork11e_begin_assault_disembark          MovementPhase.gd:6583-6616
//   _ork11e_ai_assault_disembark_payload     :6618-6640
//   _ork11e_greedy_disembark_payload         :6642-6748
//   _ork11e_readied_brawlers_off             :6750-6762
//   _ork11e_after_assault_disembark          :6764-6770 (CONFIRM_DISEMBARK tail, :9099)
//   _ork11e_assault_disembark_next           :6772-6788
//   _validate / _process_skip_assault_disembark  :6790-6803
//   _ork11e_followup_gate (assault half)     :5963-5975
//   is_ork11e_assault_disembark_pending      :6805-6806
//
// Every unit embarked within the WAGON may make an assault disembark move
// (18.06), one at a time. Human decider: the phase pauses; each unit is
// disembarked with CONFIRM_DISEMBARK (assault mode, the WAGON carries the
// READIED BRAWLERS flag) or kept aboard with SKIP_ASSAULT_DISEMBARK; the last
// one ends the follow-up (_finish_window_followup). AI decider: every eligible
// unit is placed now (AIDecisionMaker._compute_disembark_positions — the AI
// package's, injected as ctx.services.AIDecisionMaker.computeDisembarkPositions —
// then a greedy shape-aware placement) and the diffs are merged into the window
// answer (_window_sync_diffs). Godot erased the WAGON flag in place as well:
// here the remove diff is applied through the transaction at that point.

import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, ProcessResult, State } from '../../core/registry.ts';
import { Tx } from '../../core/tx.ts';
import { add, divS, dist, distSq, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { str as gdStr } from '../../compat/format.ts';
import { assaultDisembarkCandidates, FLAG_READIED_BRAWLERS } from '../../codex/orks/stratagems/movement.ts';
import { baseExtentPx } from '../../codex/orks/stratagems/deps.ts';
import { stableSort } from '../../codex/orks/abilities-helpers.ts';
import { finishWindowFollowup } from '../../engine/windows/queue.ts';
import { isWithinCoherency } from '../../geometry/measure.ts';
import { geomModel, modelsOverlapPx } from '../setup/placement.ts';
import { isPositionWithinDisembarkRange } from '../../rules/transports.ts';
import { getUnit } from '../base.ts';
import { unported } from '../unported.ts';
import { logPhase, mctx, result } from './context.ts';
import type { MCtx } from './context.ts';
import { positionOutsideBoardBounds } from './geometry.ts';
import { ml, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { modelInEngagementRange, processConfirmDisembark, validateConfirmDisembark } from './transports.ts';

const PX_IN = 40.0;

const isEmptyDict = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'object' && Object.keys(v as object).length === 0);
const truthy = (v: unknown): boolean => !(v === null || v === undefined || v === false || v === 0 || v === '');
const env = (m: MCtx) => ({ ctx: m.ctx, state: m.state });

/** The candidate units, then SMAbilitiesA.filter_assault_disembark (WP-M4a AERIAL ASSAULT: Deep Strike units only). */
function eligibleUnits(m: MCtx, transportId: string): string[] {
  const units = assaultDisembarkCandidates(m.state, transportId);
  if (!m.ctx.codex.has('filter_assault_disembark')) return units;
  return (m.ctx.codex.concat('filter_assault_disembark', env(m), transportId, units) as unknown[]).map(gdStr);
}

/** MovementPhase._ork11e_readied_brawlers_off(transport_id): the WAGON flag and the SM assault grants are spent. */
export function readiedBrawlersOff(m: MCtx, transportId: string): Change[] {
  const off: Change[] = [{ op: 'remove', path: `units.${transportId}.flags.${FLAG_READIED_BRAWLERS}` } as Change];
  off.push(...(m.ctx.codex.concat('assault_disembark_off_diffs', env(m), transportId) as Change[]));
  return off;
}

/** MovementPhase._ork11e_begin_assault_disembark(player, followup). true = paused for the human decider. */
export function beginAssaultDisembark(m: MCtx, player: number, followup: Dict): boolean {
  const transportId = gdStr(followup.transport_id ?? '');
  const units = eligibleUnits(m, transportId);
  if (units.length === 0) {
    const off = readiedBrawlersOff(m, transportId);
    m.tx.apply('window_followup', off);
    m.w.run.syncDiffs.push(...off);
    return false;
  }
  if (m.ctx.seats.isAi(player)) {
    const aiDiffs: Change[] = [];
    for (const uid of units) {
      const payload = aiAssaultDisembarkPayload(m, uid, transportId, player);
      if (isEmptyDict(payload)) {
        logPhase(m, `READIED BRAWLERS: AI found no assault disembark set-up for ${uid} — it stays embarked`);
        continue;
      }
      const res = processConfirmDisembark(m, { type: 'CONFIRM_DISEMBARK', actor_unit_id: uid, player, payload } as Action);
      if (!res.success) {
        logPhase(m, `READIED BRAWLERS: AI assault disembark of ${uid} refused: ${gdStr(res.error ?? '')}`);
        continue;
      }
      const changes = ((res.changes ?? []) as Change[]).slice();
      if (changes.length > 0) m.tx.apply('window_followup', changes);
      aiDiffs.push(...changes);
    }
    const off = readiedBrawlersOff(m, transportId);
    m.tx.apply('window_followup', off);
    aiDiffs.push(...off);
    m.w.run.syncDiffs.push(...aiDiffs);
    return false;
  }
  setMl(m.tx, '_ork11e_assault_disembark', { player, transport_id: transportId, remaining: units.slice() });
  logPhase(m, `READIED BRAWLERS: Player ${player} may assault disembark ${gdStrArray(units)} from ${transportId}`);
  m.tx.emit({ type: 'phase_signal', name: 'ork11e_assault_disembark_requested', data: { player, transport_id: transportId, unit_id: units[0] } });
  return true;
}

/** GDScript str() of an Array of Strings: ["a", "b"]. */
function gdStrArray(a: readonly string[]): string {
  return `[${a.map((s) => `"${s}"`).join(', ')}]`;
}

/**
 * MovementPhase._ork11e_ai_assault_disembark_payload: AIDecisionMaker's own
 * set-up first (one unit, no attached CHARACTER), else the greedy shape-aware
 * placement. {} = no legal set-up.
 */
function aiAssaultDisembarkPayload(m: MCtx, uid: string, transportId: string, player: number): Dict {
  const group: string[] = [uid];
  for (const c of (getUnit(m.state, uid).attachment_data?.attached_characters ?? []) as unknown[]) {
    if (gdStr(getUnit(m.state, gdStr(c)).embarked_in ?? '') === transportId) group.push(gdStr(c));
  }
  if (group.length === 1) {
    const adm = ((m.ctx.services as Dict).AIDecisionMaker ?? {}) as { computeDisembarkPositions?: (unit: Dict, transport: Dict, units: Dict, player: number, state: Dict) => unknown[] };
    if (typeof adm.computeDisembarkPositions !== 'function') {
      return unported('4 AI (session AI4)', 'AIDecisionMaker._compute_disembark_positions (READIED BRAWLERS, AI decider)', 'inject ctx.services.AIDecisionMaker.computeDisembarkPositions');
    }
    const positions = adm.computeDisembarkPositions(getUnit(m.state, uid), getUnit(m.state, transportId), (m.state.units ?? {}) as Dict, player, m.state);
    if (positions.length > 0) {
      const payload: Dict = { positions };
      const v = validateConfirmDisembark(m, { type: 'CONFIRM_DISEMBARK', actor_unit_id: uid, payload } as Action);
      if (truthy(v.valid)) return payload;
      logPhase(m, `READIED BRAWLERS: AI default disembark set-up for ${uid} rejected (${gdStrArray(((v.errors ?? []) as unknown[]).map(gdStr))}) — using shape-aware placement`);
    }
  }
  return greedyDisembarkPayload(m, uid, group, transportId, player);
}

/**
 * MovementPhase._ork11e_greedy_disembark_payload: a 0.5" grid around the hull;
 * the first model takes the legal spot nearest the enemy, the rest pack around
 * the models already placed (coherent). Vector2 maths in float32 (compat/f32).
 */
export function greedyDisembarkPayload(m: MCtx, uid: string, group: readonly string[], transportId: string, player: number): Dict {
  const transport = getUnit(m.state, transportId);
  const tmodels = (transport.models ?? []) as Dict[];
  if (tmodels.length === 0 || tmodels[0].position === null || tmodels[0].position === undefined) return {};
  const tp = tmodels[0].position as Dict;
  const tpos = vec(Number(tp.x), Number(tp.y));
  const toPlace: Array<[string, number, Dict]> = [];
  let maxR = 0.0;
  for (const gid of group) {
    const gm = (getUnit(m.state, gid).models ?? []) as Dict[];
    for (let i = 0; i < gm.length; i++) {
      if ((gm[i].alive ?? true) !== false) {
        toPlace.push([gid, i, gm[i]]);
        maxR = Math.max(maxR, baseExtentPx(gm[i]));
      }
    }
  }
  if (toPlace.length === 0) return {};
  const reach = baseExtentPx(tmodels[0]) + 3.0 * PX_IN + 2.0 * maxR;
  // Obstacles near the hull (every other on-board model) and enemy models.
  const obstacles: Dict[] = [];
  const enemies: V[] = [];
  const units = (m.state.units ?? {}) as Dict;
  for (const oid of Object.keys(units)) {
    if (group.includes(oid)) continue;
    const ou = units[oid] as Dict;
    if (ou.embarked_in !== null && ou.embarked_in !== undefined) continue;
    for (const om of (ou.models ?? []) as Dict[]) {
      if ((om.alive ?? true) === false || om.position === null || om.position === undefined) continue;
      const opos = vec(Number(om.position.x), Number(om.position.y));
      if (Math.trunc(Number(ou.owner ?? 0)) !== player) enemies.push(opos);
      if (dist(opos, tpos) <= reach + 4.0 * PX_IN) obstacles.push(om);
    }
  }
  const cands: Array<{ pos: V; enemy: number }> = [];
  const step = 0.5 * PX_IN;
  const n = Math.trunc(Math.ceil(reach / step));
  for (let gx = -n; gx <= n; gx++) {
    for (let gy = -n; gy <= n; gy++) {
      const c = add(tpos, vec(gx * step, gy * step));
      let near = Infinity;
      for (const e of enemies) near = Math.min(near, dist(c, e));
      cands.push({ pos: c, enemy: near });
    }
  }
  stableSort(cands, (a, b) => a.enemy < b.enemy);
  const placed: Dict[] = [];
  const out: Dict = {};
  for (const [gid, , model] of toPlace) {
    let order = cands;
    if (placed.length > 0) {
      let centroid = vec(0, 0);
      for (const pm of placed) centroid = add(centroid, vec(Number(pm.position.x), Number(pm.position.y)));
      centroid = divS(centroid, placed.length);
      order = cands.slice();
      stableSort(order, (a, b) => distSq(a.pos, centroid) < distSq(b.pos, centroid));
    }
    let chosen: Dict | null = null;
    for (const cand of order) {
      const pos = cand.pos;
      const at: Dict = { ...model, position: { x: pos.x, y: pos.y } };
      if (!truthy((isPositionWithinDisembarkRange(pos, model, transport, 3.0) as Dict).within_range)) continue;
      if (positionOutsideBoardBounds(m.state, pos, at)) continue;
      let clash = false;
      for (const other of placed) {
        if (modelsOverlapPx(at, other)) {
          clash = true;
          break;
        }
      }
      if (clash) continue;
      if (placed.length > 0) {
        let coherent = false;
        for (const other of placed) {
          if (isWithinCoherency(geomModel(at), geomModel(other))) {
            coherent = true;
            break;
          }
        }
        if (!coherent) continue;
      }
      for (const other of obstacles) {
        if (modelsOverlapPx(at, other)) {
          clash = true;
          break;
        }
      }
      if (clash || modelInEngagementRange(m, at, Math.trunc(Number(getUnit(m.state, gid).owner ?? player)))) continue;
      chosen = at;
      break;
    }
    if (chosen === null) return {};
    placed.push(chosen);
    if (!Object.hasOwn(out, gid)) out[gid] = [];
    (out[gid] as Dict[]).push({ x: Number(chosen.position.x), y: Number(chosen.position.y) });
  }
  const payload: Dict = { positions: out[uid] ?? [] };
  if (group.length > 1) payload.group_positions = out;
  const v = validateConfirmDisembark(m, { type: 'CONFIRM_DISEMBARK', actor_unit_id: uid, payload } as Action);
  if (!truthy(v.valid)) {
    logPhase(m, `READIED BRAWLERS: AI shape-aware set-up for ${uid} failed validation: ${gdStrArray(((v.errors ?? []) as unknown[]).map(gdStr))}`);
    return {};
  }
  return payload;
}

/** MovementPhase._ork11e_after_assault_disembark(unit_id, dis_changes): the CONFIRM_DISEMBARK tail. */
export function afterAssaultDisembark(m: MCtx, unitId: string, disChanges: Change[]): ProcessResult {
  const ad = (ml(m.state)._ork11e_assault_disembark ?? {}) as Dict;
  if (isEmptyDict(ad) || !((ad.remaining ?? []) as unknown[]).includes(unitId)) return result(true, disChanges);
  setMl(m.tx, '_ork11e_assault_disembark', { ...ad, remaining: ((ad.remaining ?? []) as unknown[]).filter((u) => u !== unitId) });
  return assaultDisembarkNext(m, disChanges);
}

/** MovementPhase._ork11e_assault_disembark_next(changes). */
function assaultDisembarkNext(m: MCtx, changes: Change[]): ProcessResult {
  const ad = (ml(m.state)._ork11e_assault_disembark ?? {}) as Dict;
  const tid = gdStr(ad.transport_id ?? '');
  const eligible = eligibleUnits(m, tid);
  const still = ((ad.remaining ?? []) as unknown[]).map(gdStr).filter((u) => eligible.includes(u));
  if (still.length > 0) {
    setMl(m.tx, '_ork11e_assault_disembark', { ...ad, remaining: still });
    m.tx.emit({ type: 'phase_signal', name: 'ork11e_assault_disembark_requested', data: { player: Math.trunc(Number(ad.player ?? 0)), transport_id: tid, unit_id: still[0] } });
    return result(true, changes);
  }
  setMl(m.tx, '_ork11e_assault_disembark', {});
  const out = [...changes, ...readiedBrawlersOff(m, tid)];
  logPhase(m, `READIED BRAWLERS: assault disembark follow-up complete for ${tid}`);
  return finishWindowFollowup(m.w, out);
}

/** MovementPhase._validate_skip_assault_disembark. */
export function validateSkipAssaultDisembark(state: Dict, action: Action): { valid: boolean; errors: string[] } {
  const ad = (ml(state)._ork11e_assault_disembark ?? {}) as Dict;
  if (isEmptyDict(ad)) return { valid: false, errors: ['No READIED BRAWLERS assault disembark is pending'] };
  const uid = gdStr((action.payload as Dict | undefined)?.unit_id ?? action.actor_unit_id ?? '');
  if (!((ad.remaining ?? []) as unknown[]).includes(uid)) return { valid: false, errors: [`${uid} is not waiting to assault disembark`] };
  return { valid: true, errors: [] };
}

/** MovementPhase._process_skip_assault_disembark. */
export function processSkipAssaultDisembark(m: MCtx, action: Action): ProcessResult {
  const uid = gdStr((action.payload as Dict | undefined)?.unit_id ?? action.actor_unit_id ?? '');
  const ad = (ml(m.state)._ork11e_assault_disembark ?? {}) as Dict;
  setMl(m.tx, '_ork11e_assault_disembark', { ...ad, remaining: ((ad.remaining ?? []) as unknown[]).filter((u) => u !== uid) });
  logPhase(m, `READIED BRAWLERS: ${uid} stays embarked`);
  return assaultDisembarkNext(m, []);
}

/**
 * The assault-disembark half of MovementPhase._ork11e_followup_gate: while a
 * human READIED BRAWLERS follow-up owns the phase, only DISEMBARK_UNIT /
 * CONFIRM_DISEMBARK / SKIP_ASSAULT_DISEMBARK of a waiting unit, by its owner,
 * are accepted. null = no follow-up in progress (or a DEBUG_ action).
 */
export function assaultDisembarkGate(state: Dict, action: Dict): { valid: boolean; errors: string[] } | null {
  const t = gdStr(action.type ?? '');
  if (t.startsWith('DEBUG_')) return null;
  const ad = (ml(state)._ork11e_assault_disembark ?? {}) as Dict;
  if (isEmptyDict(ad)) return null;
  const remaining = ((ad.remaining ?? []) as unknown[]).map(gdStr);
  let adUid = gdStr(action.actor_unit_id ?? (action.payload as Dict | undefined)?.unit_id ?? '');
  if (adUid === '') adUid = gdStr((action.payload as Dict | undefined)?.unit_id ?? '');
  if (['DISEMBARK_UNIT', 'CONFIRM_DISEMBARK', 'SKIP_ASSAULT_DISEMBARK'].includes(t) && remaining.includes(adUid)) {
    const owner = Math.trunc(Number(ad.player ?? 0));
    if (Object.hasOwn(action, 'player') && Math.trunc(Number(action.player ?? 0)) !== owner) {
      return { valid: false, errors: [`Player ${owner} makes this READIED BRAWLERS assault disembark, not Player ${Math.trunc(Number(action.player ?? 0))}`] };
    }
    return { valid: true, errors: [] };
  }
  return { valid: false, errors: [`Finish READIED BRAWLERS first: assault disembark (or stay embarked) with ${remaining.join(', ')}`] };
}

/** MovementPhase.is_ork11e_assault_disembark_pending(unit_id) (UI). */
export function isAssaultDisembarkPending(state: Dict, unitId: string): boolean {
  const ad = (ml(state)._ork11e_assault_disembark ?? {}) as Dict;
  return !isEmptyDict(ad) && ((ad.remaining ?? []) as unknown[]).includes(unitId);
}

/**
 * MovementPhase._ork11e_greedy_disembark_payload(unit_id, group, transport_id, player) on `state` (a read: the
 * scenario harness's phase binding; nothing is written).
 */
export function ork11eGreedyDisembarkPayload(ctx: EngineContext, state: State, uid: string, group: readonly string[], transportId: string, player: number): Dict {
  return greedyDisembarkPayload(mctx(ctx, state, new Tx(state)), uid, group, transportId, player);
}
