// The UNLEASH THE LIONS code inside CommandPhase.gd, for the Command phase
// port (2.11) to call at its Godot sites:
//   get_available_actions' USE_UNLEASH_THE_LIONS entries     CommandPhase.gd:673-701
//   validate_action USE_UNLEASH_THE_LIONS                     :804-818
//   _handle_use_unleash_the_lions                             :2688-2773
//
// GODOT DEFECT Z4-2 (copied): the handler first calls
// StratagemManager.use_stratagem, whose codex apply (CustodesCodexOther
// UNLEASH THE LIONS) already splits the unit into "<id>_L<n>" one-model
// units IN PLACE (with the CP, usage record and active effect); it then runs
// the legacy 10e split over the unit it reads AFTERWARDS (now one model):
// no "_lion_<n>" unit is made, but the original's meta.starting_strength is
// set to 1 and its meta.name becomes "<name> (Lion 1)" — the only writes the
// action records (recorded game g11 action 212). Both halves are kept.

import type { Change } from '../../../../core/diff.ts';
import type { Tx } from '../../../../core/tx.ts';
import type { EngineContext } from '../../../../engine/context.ts';
import { canUseStratagem, findFactionStratagemByName, useStratagem } from '../../../../stratagems/index.ts';
import { godotDefect } from '../../../../engine/defects.ts';
import { FLAG_UNLEASHED } from '../other.ts';
import { UnitStatus } from '../../../../state/schema.ts';
import { cloneValue } from '../../../../core/diff.ts';
import { gbool, gint, gstr } from '../../../common.ts';
import type { Dict } from '../../../common.ts';

type State = { [key: string]: any };
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const NAME = 'UNLEASH THE LIONS';

function aliveCount(u: Dict): number {
  let n = 0;
  for (const m of arrOr(u.models)) if (gbool(dictOr(m).alive ?? true)) n += 1;
  return n;
}

/** CommandPhase.get_available_actions: the USE_UNLEASH_THE_LIONS entries (ALLARUS / AQUILON units with 2+ models). */
export function unleashTheLionsActions(ctx: EngineContext, state: State, player: number): Dict[] {
  const out: Dict[] = [];
  const sid = findFactionStratagemByName(ctx, state, player, NAME);
  if (sid === '') return out;
  if (!canUseStratagem(ctx, state, player, sid).can_use) return out;
  const all = dictOr(state.units);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player) continue;
    if (gint(u.status ?? 0, 0) !== UnitStatus.DEPLOYED) continue;
    const raw = gstr(dictOr(u.meta).name ?? '').toUpperCase();
    if (!raw.includes('ALLARUS') && !raw.includes('AQUILON')) continue;
    const alive = aliveCount(u);
    if (alive < 2) continue;
    const uname = gstr(Object.hasOwn(dictOr(u.meta), 'name') ? u.meta.name : uid);
    out.push({ type: 'USE_UNLEASH_THE_LIONS', unit_id: uid, description: `Unleash the Lions: split ${uname} into ${alive} single-model units (1 CP)`, player });
  }
  return out;
}

/** CommandPhase.validate_action USE_UNLEASH_THE_LIONS: the error list. */
export function validateUnleashTheLions(state: State, action: Dict): string[] {
  const uid = gstr(action.unit_id ?? '');
  if (uid === '') return ['Missing unit_id'];
  const u = dictOr(dictOr(state.units)[uid]);
  if (Object.keys(u).length === 0) return ['Unit not found'];
  if (aliveCount(u) < 2) return ['Unit must have 2+ alive models to split'];
  return [];
}

/** CommandPhase._handle_use_unleash_the_lions: {success, changes} or {success: false, error}. use_stratagem's writes go to `tx` in place, as Godot's. */
export function handleUseUnleashTheLions(ctx: EngineContext, state: State, tx: Tx, player: number, action: Dict): { success: boolean; changes?: Change[]; error?: string } {
  const unitId = gstr(action.unit_id ?? '');
  if (Object.keys(dictOr(dictOr(state.units)[unitId])).length === 0) return { success: false, error: 'Unit not found' };
  const unitName = gstr(dictOr(state.units[unitId].meta).name ?? unitId);
  const sid = findFactionStratagemByName(ctx, state, player, NAME);
  if (sid === '') return { success: false, error: 'Unleash the Lions stratagem not found' };
  const use = useStratagem(ctx, state, tx, player, sid, unitId);
  if (!use.success) return { success: false, error: gstr(use.error ?? 'Stratagem use failed') };
  if (!godotDefect(ctx, 'Z4-2')) { // GODOT DEFECT Z4-2 fixed
    // Fixed (RULES.md:119 "Your unit is split into separate units, each containing one model. These new units each have
    // a starting strength of 1."): the codex split is the action's result (a peer / replay applying the result gets the
    // split), no legacy 10e pass over the leftover; every one-model unit, the original included, has starting strength 1.
    const diffs: Change[] = [...(use.diffs ?? [])];
    const lions = [unitId, ...Object.keys(dictOr(state.units)).filter((id) => gstr(dictOr(dictOr(state.units[id]).flags)[FLAG_UNLEASHED] ?? '') === unitId)];
    for (const id of lions) diffs.push({ op: 'set', path: `units.${id}.meta.starting_strength`, value: 1 } as Change);
    ctx.logger.info(`[6][INFO] UNLEASH THE LIONS: ${unitName} split into ${lions.length} single-model units (1 CP)`);
    ctx.logger.info(`[6][INFO] Unleash the Lions: ${unitId} -> ${lions.length} units (${JSON.stringify(lions.slice(1))})`);
    return { success: true, changes: diffs };
  }
  // The legacy split reads the unit as it is NOW (Godot's `unit` is the live dict the codex apply just rewrote).
  const unit = dictOr(dictOr(state.units)[unitId]);
  const models = arrOr(unit.models).map(dictOr);
  const meta = dictOr(unit.meta);
  const diffs: Change[] = [];
  const newIds: string[] = [];
  let aliveIdx = 0;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    if (!gbool(model.alive ?? true)) continue;
    if (aliveIdx === 0) {
      aliveIdx += 1;
      continue;
    }
    const newId = `${unitId}_lion_${aliveIdx}`;
    newIds.push(newId);
    const newMeta: Dict = cloneValue(meta);
    newMeta.name = `${unitName} (Lion ${aliveIdx + 1})`;
    newMeta.starting_strength = 1;
    diffs.push({ op: 'set', path: `units.${newId}`, value: { owner: player, status: unit.status ?? UnitStatus.DEPLOYED, meta: newMeta, models: [cloneValue(model)], flags: {} } } as Change);
    diffs.push({ op: 'set', path: `units.${unitId}.models.${i}.alive`, value: false } as Change);
    aliveIdx += 1;
  }
  diffs.push({ op: 'set', path: `units.${unitId}.meta.starting_strength`, value: 1 } as Change);
  diffs.push({ op: 'set', path: `units.${unitId}.meta.name`, value: `${unitName} (Lion 1)` } as Change);
  ctx.logger.info(`[6][INFO] UNLEASH THE LIONS: ${unitName} split into ${aliveIdx} single-model units (1 CP)`);
  ctx.logger.info(`[6][INFO] Unleash the Lions: ${unitId} -> ${aliveIdx} units (${JSON.stringify(newIds)})`);
  return { success: true, changes: diffs };
}
