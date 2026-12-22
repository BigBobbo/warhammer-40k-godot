// Codex: Orks (11e): the hook implementations ported so far, registered on a
// CodexHooks registry (ctx.codex) in Godot's call order (HOOK_SPECS[*].impls).
// Coverage: everything the game runs from its start through the first Command
// phase entry (setup phases, their transitions), plus the setup-phase queries.
// Not yet: the Command phase itself (Waaagh! / Da Boss / Adrenaline Junkies
// BATTLELINE grants, FactionAbilityManager), attack / movement / window hooks.

import type { Change } from '../../core/diff.ts';
import type { CodexHooks } from '../hooks.ts';
import { gbool, gint, gstr, inPlaceDiffs, unit, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { hasId, onPhaseTransitionInPlace, orkUnported } from './abilities.ts';
import { grantsDeepStrike, grantsInfiltrators, grantsStealth, leaderExtras, scoutsDistance, detachmentsOf } from './enhancements.ts';

import { registerOrkArmyRules } from './army-rules.ts';

export * as orkAbilities from './abilities.ts';
export * as orkArmyRules from './army-rules.ts';
export * from './phases/index.ts';
export * as orkEnhancements from './enhancements.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** OrkDetachments11e.reserves_points_value (Skyborne Loons: Flyboyz ORKS AIRCRAFT count 0). Every unit, any faction. */
export function reservesPointsValue(state: Dict, u: Dict): number {
  const pts = gint(dictOr(u.meta).points, 0);
  const has = (kw: string): boolean => (dictOr(u.meta).keywords ?? []).some((k: unknown) => gstr(k).toUpperCase() === kw);
  if (detachmentsOf(state, gint(u.owner, 0)).includes('flyboyz') && has('ORKS') && has('AIRCRAFT')) return 0;
  return pts;
}

/** OrkAbilities11e.transport_space(unit_id, alive_models): Downtrodden Gretchin take half a space each. */
export function transportSpace(state: Dict, unitId: string, aliveModels: number): number {
  if (!hasId(state, unitId, 'downtrodden')) return aliveModels;
  let gretchin = 0;
  let other = 0;
  for (const m of unit(state, unitId).models ?? []) {
    if (!gbool(m.alive ?? true)) continue;
    const mt = gstr(m.model_type ?? m.name ?? '').toLowerCase();
    if (mt.includes('runtherd')) other += 1;
    else gretchin += 1;
  }
  return Math.ceil(gretchin / 2.0) + other;
}

/** OrkCodexMovement.transport_grants_assault_disembark: READIED BRAWLERS on the transport. */
export function transportGrantsAssaultDisembark(transport: Dict): boolean {
  return gbool(dictOr(transport.flags).ork11e_readied_brawlers ?? false);
}

/**
 * OrkDetachments11e.on_phase_end(phase_name): called by ShootingPhase /
 * FightPhase._on_phase_exit with "shooting" / "fight" (a String), never by
 * BasePhase.exit_phase (which passes the int phase to the Custodes hook that
 * shares the name). An int phase is ignored here.
 */
export function orkOnPhaseEnd(state: Dict, phase: unknown): Change[] {
  if (typeof phase !== 'string') return [];
  const out: Change[] = [];
  for (const uid of Object.keys(units(state))) {
    const flags = dictOr(dictOr(units(state)[uid]).flags);
    if (Object.prototype.hasOwnProperty.call(flags, 'ork11e_tdb')) out.push({ op: 'remove', path: `units.${uid}.flags.ork11e_tdb` } as Change);
    if (phase === 'shooting' && Object.prototype.hasOwnProperty.call(flags, 'ork11e_ug')) orkUnported('OrkDetachments11e._finish_ug', `${uid}: end of the Shooting phase`);
    if (phase === 'fight' && gbool(flags.ork11e_visions_ff ?? false)) {
      out.push({ op: 'remove', path: `units.${uid}.flags.ork11e_visions_ff` } as Change);
      if (!gbool(flags.charged_this_turn ?? false)) out.push({ op: 'remove', path: `units.${uid}.flags.fights_first` } as Change);
    }
    if (phase === 'fight' && gstr(flags.ork11e_fod_source ?? '') === "'Ard as Nails") out.push({ op: 'remove', path: `units.${uid}.flags.ork11e_fod_source` } as Change);
  }
  return out;
}

/** Register the Ork implementations (source tags = the Godot function). */
export function registerOrks(codex: CodexHooks): CodexHooks {
  codex.register('on_phase_transition', (env, oldPhase, newPhase) => inPlaceDiffs(env.state, (w) => onPhaseTransitionInPlace(w, oldPhase, newPhase)), 'OrkAbilities11e.on_phase_transition');
  codex.register('on_phase_end', (env, phase) => orkOnPhaseEnd(env.state, phase), 'OrkDetachments11e.on_phase_end');
  codex.register('grants_deep_strike', (env, u) => grantsDeepStrike(env.state, u), 'OrkEnhancements11e.grants_deep_strike');
  codex.register('grants_infiltrators', (env, u) => grantsInfiltrators(env.state, u), 'OrkEnhancements11e.grants_infiltrators');
  codex.register('grants_stealth', (env, u) => grantsStealth(env.state, u), 'OrkEnhancements11e.grants_stealth');
  codex.register('leader_extras', (env, c) => leaderExtras(env.state, c), 'OrkEnhancements11e.leader_extras');
  codex.register('scouts_distance', (env, u) => scoutsDistance(env.state, u), 'OrkEnhancements11e.scouts_distance');
  codex.register('reserves_points_value', (env, u) => reservesPointsValue(env.state, u), 'OrkDetachments11e.reserves_points_value');
  codex.register('transport_space', (env, unitId, alive) => transportSpace(env.state, unitId, alive), 'OrkAbilities11e.transport_space');
  codex.register('transport_grants_assault_disembark', (_env, t) => transportGrantsAssaultDisembark(t), 'OrkCodexMovement.transport_grants_assault_disembark');
  registerOrkArmyRules(codex);
  return codex;
}
