// Detachment BATTLELINE grants run when an army is applied to the game state:
// OrkDetachments11e.apply_keyword_grants (40k/scripts/codex/orks/OrkDetachments11e.gd:371-399)
// and CustodesDetachments.apply_keyword_grants (40k/scripts/codex/custodes/CustodesDetachments.gd:784-808).
// In place on state.units, like Godot; the diffs are returned for callers.
import { toLower } from '../../godot-string.ts';
import { playerDetachmentKeys } from '../army-detachments.ts';
import { gdInt, gdStr, get, has, hasKeyword } from '../godot.ts';
import type { Obj } from '../godot.ts';

/** OrkDetachments11e.RULE_NAMES (:69). */
export const ORK_RULE_NAMES: { readonly [det: string]: string } = {
  'war horde': 'Get Stuck In', 'madcap meks': 'Unpredictable Genius', wurrband: 'Powers of da Waaagh!',
  'runt swarm': 'Sneaky Little Gitz', wreckas: "Wreckin' and Lootin'", 'brute bosses': "'Ard as Nails",
  'bully boyz': 'Displays of Savagery', 'da big hunt': 'Da Hunt is On', 'dread mob': 'Try Dat Button!',
  'shoota boyz': 'Dakka! Dakka! Dakka!', flyboyz: 'Skyborne Loons', 'kult of speed': 'Adrenaline Junkies',
  'blitz brigade': 'Unstoppable Momentum', 'green tide': 'Mob-handed Brutality', 'taktikal brigade': 'Suspiciously Well Organised',
};
/** OrkDetachments11e.BATTLELINE_GRANTS (:88). */
export const ORK_BATTLELINE_GRANTS: { readonly [det: string]: string } = { 'kult of speed': 'WARBIKERS', 'taktikal brigade': 'STORMBOYZ', 'runt swarm': 'GRETCHIN' };
const ORK_F_BATTLELINE_GRANT = 'ork11e_battleline_grant';

const CUS_NULL_MAIDEN = 'null maiden vigil';
const CUS_RULE_NULL_MAIDEN = 'Silent Sisterhood';
const CUS_F_BATTLELINE_GRANT = 'cus11e_battleline_grant';

type State = { units: Obj; factions: Obj };

function grant(units: Obj, uid: string, flag: string, rule: string, diffs: Obj[]): void {
  const u = units[uid];
  const kws: unknown[] = get(get(u, 'meta', {}), 'keywords', []);
  if (kws.includes('BATTLELINE')) return;
  kws.push('BATTLELINE');
  if (!has(u, 'flags')) u.flags = {};
  u.flags[flag] = rule;
  diffs.push({ op: 'set', path: `units.${uid}.meta.keywords`, value: kws.slice() });
  diffs.push({ op: 'set', path: `units.${uid}.flags.${flag}`, value: rule });
}

/** OrkDetachments11e.apply_keyword_grants (:371). */
export function orkApplyKeywordGrants(state: State, player: number): Obj[] {
  const diffs: Obj[] = [];
  if (player <= 0) return diffs;
  for (const det of playerDetachmentKeys(player, state.factions)) {
    if (!Object.prototype.hasOwnProperty.call(ORK_BATTLELINE_GRANTS, det)) continue;
    const kw = ORK_BATTLELINE_GRANTS[det];
    for (const uid of Object.keys(state.units)) {
      const u = state.units[uid];
      if (gdInt(get(u, 'owner', 0)) !== player || !hasKeyword(u, kw)) continue;
      grant(state.units, uid, ORK_F_BATTLELINE_GRANT, gdStr(ORK_RULE_NAMES[det] ?? ''), diffs);
    }
  }
  return diffs;
}

function isProsecutorSquad(u: Obj): boolean {
  if (hasKeyword(u, 'PROSECUTOR SQUAD') || hasKeyword(u, 'PROSECUTORS')) return true;
  return toLower(gdStr(get(get(u, 'meta', {}), 'name', ''))).startsWith('prosecutor');
}

/** CustodesDetachments.apply_keyword_grants (:784). */
export function custodesApplyKeywordGrants(state: State, player: number): Obj[] {
  const diffs: Obj[] = [];
  if (player <= 0 || !playerDetachmentKeys(player, state.factions).includes(CUS_NULL_MAIDEN)) return diffs;
  for (const uid of Object.keys(state.units)) {
    const u = state.units[uid];
    if (gdInt(get(u, 'owner', 0)) !== player || !isProsecutorSquad(u)) continue;
    grant(state.units, uid, CUS_F_BATTLELINE_GRANT, CUS_RULE_NULL_MAIDEN, diffs);
  }
  return diffs;
}
