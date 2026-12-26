// Codex: Orks AI window rule choices (AI4): OrkDetachments11e.ai_decide
// (OrkDetachments11e.gd:1241-1279), ai_pick_hop_splat (:907), _ai_roar_pick
// (:1281), _ai_visions_worth_it (:1288).

import { attachedGroupIds, isBattleShocked, points, unit } from '@w40k/engine/codex';
import { isUnitEngaged } from '@w40k/engine/targeting';
import type { AiContext } from '../../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../../gd.ts';

const PREFIX = 'ork11e_rule_';
const RULE_TRY_DAT_BUTTON = 'ork11e_rule_try_dat_button';
const RULE_HOP_SPLAT = 'ork11e_rule_hop_splat';
const RULE_ROAR_OF_MORK = 'ork11e_rule_roar_of_mork';
const RULE_VISIONS = 'ork11e_rule_visions_of_violence';
const RULE_WAR_CRY = 'ork11e_rule_war_cry';

const st = (c: AiContext): Dict => c.gameState.state as Dict;

function groupUnits(c: AiContext, u: Dict): Dict[] {
  const uid = String(get(u, 'id', ''));
  if (uid === '') return [u];
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(st(c), uid)) {
    const gu = gid === uid ? u : unit(st(c), gid);
    if (!isEmpty(gu)) out.push(gu);
  }
  return out.length === 0 ? [u] : out;
}

/** ai_pick_hop_splat(options) */
export function aiPickHopSplat(c: AiContext, options: readonly string[]): string {
  let best = '';
  let bestScore = -Infinity;
  for (const uid of options) {
    const u = unit(st(c), uid);
    let w = 99;
    let alive = 0;
    for (const m of get(u, 'models', []) as Dict[]) {
      if (truthy(get(m, 'alive', true))) {
        w = Math.min(w, gdInt(get(m, 'current_wounds', get(m, 'wounds', 1))));
        alive += 1;
      }
    }
    const score = gdFloat(points(u)) / Math.max(1.0, alive) / Math.max(1, w);
    if (score > bestScore) {
      bestScore = score;
      best = uid;
    }
  }
  return best !== '' ? best : String(options[0]);
}

function roarPick(c: AiContext, options: readonly Dict[]): string {
  let best = '';
  let bestScore = -1.0;
  for (const o of options) {
    const eid = String(get(o, 'id', ''));
    const e = unit(st(c), eid);
    if (isEmpty(e) || groupUnits(c, e).some((gu) => isBattleShocked(gu))) continue;
    const score = gdFloat(points(e)) + 1.0;
    if (score > bestScore) {
      bestScore = score;
      best = eid;
    }
  }
  return best;
}

function visionsWorthIt(c: AiContext, uid: string): boolean {
  for (const gid of attachedGroupIds(st(c), uid)) if (isUnitEngaged(gid, st(c))) return true;
  return false;
}

/**
 * OrkDetachments11e.ai_decide — NOT the live path: nothing imports this file's orkRuleAiDecide (nor so roarPick /
 * visionsWorthIt). The AI's window decisions go through reactive/codex-ai.ts orkRuleAiDecide, which calls the
 * engine's codex aiDecide (engine codex/orks/detachments.ts, tested by test/ork-row-wurrband-psychic-ai.test.ts).
 * Kept as-is (coordinator, wave 12): do not fix rules here without moving the caller.
 */
export function orkRuleAiDecide(c: AiContext, _player: number, _windowId: string, offers: readonly Dict[]): Dict {
  for (const offer of offers) {
    const sid = String(get(offer, 'stratagem_id', ''));
    if (!sid.startsWith(PREFIX)) continue;
    const targets = get(offer, 'targets', []) as Dict[];
    if (targets.length === 0) continue;
    switch (sid) {
      case RULE_TRY_DAT_BUTTON: {
        const t = targets[0];
        return { use: true, stratagem_id: sid, target_unit_id: String(get(t, 'unit_id', '')), context: { variant_id: String(get(t, 'ai_variant', 'one')) }, name: String(get(offer, 'name', sid)) };
      }
      case RULE_HOP_SPLAT:
        return { use: true, stratagem_id: sid, target_unit_id: aiPickHopSplat(c, targets.map((x) => String(get(x, 'unit_id', '')))), context: {}, name: String(get(offer, 'name', sid)) };
      case RULE_ROAR_OF_MORK:
        for (const t of targets) {
          const pick = roarPick(c, get(get(t, 'secondary', {}), 'options', []) as Dict[]);
          if (pick !== '') return { use: true, stratagem_id: sid, target_unit_id: String(get(t, 'unit_id', '')), context: { secondary_id: pick }, name: String(get(offer, 'name', sid)) };
        }
        break;
      case RULE_VISIONS:
        for (const t of targets) {
          const uid = String(get(t, 'unit_id', ''));
          if (visionsWorthIt(c, uid)) return { use: true, stratagem_id: sid, target_unit_id: uid, context: {}, name: String(get(offer, 'name', sid)) };
        }
        break;
      case RULE_WAR_CRY:
        break; // the AI calls its Waaagh! in its own Command phase (AIDecisionMaker)
    }
  }
  return {};
}
