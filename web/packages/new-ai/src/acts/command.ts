// The command model's moves (.llm/new-ai-phase-models.md): what a plan is, and what it is expected to lead to.
// A first version that shows how a phase plugs in: it chooses from today's list. The phase's own work goes on in this file, in
// experts/command.ts and in scripts/acts/command.ts.
import { commandExpert } from '../experts/command.ts';
import type { Look, Option } from '../experts/types.ts';
import type { Act, ActCard, ActTarget, Plan, Sight } from '../models/general-action.ts';
import { choosing } from './part.ts';
import type { ActPart } from './part.ts';

export type CommandPlan = Plan & {
  readonly kind: (typeof KINDS)[number]; readonly unit?: string; readonly objective?: string;
  /** Which mission card in hand goes. */
  readonly card?: number;
  /** Command Points it brings, or costs (less than 0). */
  readonly cp?: number;
};

const KINDS = ['battle-shock test', 'stratagem', 'army rule', 'swap a card', 'discard a card', 'use', 'decline', 'choose', 'end'] as const;

/** What an option of today's expert is, as a plan; null: none of the model's moves. */
export function commandPlan(o: Option, look: Pick<Look, 'offers'>): CommandPlan | null {
  const a = o.actions[0] ?? {};
  const id = a.target_unit_id ?? a.unit_id ?? a.actor_unit_id;
  const unit = id === undefined || id === '' ? {} : { unit: String(id) };
  switch (a.type) {
    case 'BATTLE_SHOCK_TEST': return { kind: 'battle-shock test', ...unit };
    case 'USE_STRATAGEM': return { kind: 'stratagem', ...unit, cp: -1 };
    case 'CALL_WAAAGH':
    case 'PLANT_WAAAGH_BANNER': return { kind: 'army rule', ...unit };
    case 'REPLACE_SECONDARY_MISSION':
    case 'USE_NEW_ORDERS': return { kind: 'swap a card', card: Number(a.mission_index), cp: -1 };
    case 'DISCARD_SECONDARY': {
      // a Command Point for it, unless that would be one too many this round; only the game's own offer says which
      const pays = look.offers.some((x) => x.type === a.type && Number(x.mission_index) === Number(a.mission_index) && String(x.description).includes('gain 1 CP'));
      return { kind: 'discard a card', card: Number(a.mission_index), ...(pays ? { cp: 1 } : {}) };
    }
    case 'USE_COMMAND_REROLL': return { kind: 'use', ...unit, cp: -1 };
    case 'DECLINE_COMMAND_REROLL': return { kind: 'decline' };
    case 'RESOLVE_TEMPTING_TARGET': return { kind: 'choose', objective: String(a.objective_id) };
    case 'RESOLVE_BEACON_UNIT': return { kind: 'choose', ...unit };
    case 'END_COMMAND':
    case 'END_SCORING': return { kind: 'end' };
    default: return null;
  }
}

function actOf({ world, seat }: Sight, plan: Plan): Act {
  const p = plan as CommandPlan;
  const b = p.unit === undefined ? undefined : world.bodies.get(p.unit) ?? [...world.bodies.values()].find((x) => x.parts.includes(p.unit!));
  const after = p.cp === undefined && p.card === undefined ? world : {
    ...world, cp: { ...world.cp, [seat]: world.cp[seat] + (p.cp ?? 0) },
    cards: p.card === undefined ? world.cards : { ...world.cards, [seat]: world.cards[seat].filter((_c, i) => i !== p.card) },
  };
  return { kind: p.kind, unit: b?.id ?? null, targets: p.objective === undefined ? [] : [{ objective: p.objective } satisfies ActTarget], after };
}

const card: ActCard = { phase: 'command', kinds: KINDS, more: [], battle: false, actOf };
export const commandPart: ActPart = { card, expert: (o) => choosing(commandExpert, commandPlan, o) };
