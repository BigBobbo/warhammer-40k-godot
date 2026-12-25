// Godot's board-token loadout stamping (MA-LOADOUT, port-inventory §6 N17), the
// UI write into hashed state that godot-ui-effects.ts documents: browser-safe
// (the caller passes the engine data, e.g. ctx.data, or only its LoadoutContext, ctx.data.loadout: see StampingData).

import { ensureLoadoutResolved } from '../data/loadout/index.ts';
import type { LoadoutContext } from '../data/loadout/index.ts';
import { Phase, UnitStatus } from '../state/schema.ts';
import { createContext, PhaseRegistry } from '../core/registry.ts';
import type { EngineContext, State } from '../core/registry.ts';
import type { EngineData, EngineDataTables } from '../engine/context.ts';
import { registerCodexModules } from '../codex/register.ts';
import { shootingFor } from '../phases/shooting/phase.ts';

/**
 * What the stamping reads: the engine data (ctx.data: the loadout tables AND the stratagem tables the Select-Shooter
 * refresh's _can_unit_shoot consults, e.g. Custodes ADVANCED STABILISERS for an Advanced GRAV-ASSAULT unit), or only
 * its LoadoutContext (older callers: a _can_unit_shoot that reaches a stratagem table then throws, as before).
 */
export type StampingData = LoadoutContext | (EngineDataTables & { readonly loadout: LoadoutContext });
const loadoutOf = (d: StampingData): LoadoutContext => ('resolver' in d ? d : d.loadout);

/** Units whose board tokens exist: set up on the battlefield (not undeployed/in reserves, not embarked). */
function hasTokens(u: { [k: string]: any }): boolean {
  const st = Number(u.status ?? 0);
  if (st === UnitStatus.UNDEPLOYED || st === UnitStatus.IN_RESERVES) return false;
  if (u.embarked_in !== null && u.embarked_in !== undefined) return false;
  return (u.models ?? []).some((m: { [k: string]: any }) => m.position !== null && m.position !== undefined);
}

/**
 * Run the token refresh Godot does before the next action: stamp every
 * drawn multi-model unit (idempotent: _ensure_loadout_resolved returns at
 * once for a stamped unit). Returns the ids it stamped for the first time.
 */
export function stampTokenLoadouts(state: State, data: StampingData, tokenless: ReadonlySet<string> = NONE): string[] {
  const out: string[] = [];
  if (Number(state.meta?.phase) === Phase.SHOOTING) out.push(...stampShootingPanel(state, data));
  const ctx = loadoutOf(data);
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (!hasTokens(u) || (u.models ?? []).length < 2 || tokenless.has(id)) continue;
    const before = u._loadout_version;
    // Godot's token draw calls get_special_weapon_model_ids, whose only write is this resolve
    // (the signatures it computes are discarded): resolve directly, bit-identical (AI4).
    ensureLoadoutResolved(u, ctx);
    if (u._loadout_version !== before) out.push(id);
  }
  return out;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * 3. Units that leave a transport have no board token. Godot creates tokens in
 *    Main._recreate_unit_visuals (a full rebuild); after an AI CONFIRM_DISEMBARK
 *    only _on_ai_action_taken runs, which updates EXISTING tokens
 *    (update_unit_visuals: "Tokens not found" for the disembarked models), so
 *    the unit gets a token only at a later full rebuild (an AI RESET_UNIT_MOVE ->
 *    MovementController._on_unit_move_reset, a frame-deferred await). Its loadout
 *    is stamped lazily, by the first read: a token drawn after that rebuild, the
 *    AI's next movement plan (AIDecisionMaker reads the unit's weapons), or a rule
 *    the engine runs itself (Firing Deck, shooting panel, ...). The first two
 *    depend on frame timing and on the AI's plan cache, which a replay of recorded
 *    actions does not run: the stamp is made where Godot's recording shows it (a
 *    net write of units.<id>._loadout_version at that hash point), resolved by
 *    the engine (ensureLoadoutResolved) so the hash still checks the values.
 *    Observed: g71 (disembark at action 55, stamped at 65), g72 (58 -> the CHARGE
 *    entry after 93), g70, g73 (test/fixtures/replay-extra).
 */
export interface TokenStamper {
  /** Before each action: the token refresh (stampTokenLoadouts) over units that have tokens. */
  beforeAction(state: State): string[];
  /** At each hash point, before comparing: a token-less unit Godot stamped there is stamped. */
  atHashPoint(state: State, step: { batches?: ReadonlyArray<{ src: string; changes: ReadonlyArray<{ path: string }> }> }): string[];
  /**
   * Segment callers only (a replay that starts from Godot's state mid-game): mark as
   * token-less every unit on the board (not embarked, a positioned model, 2+ models) whose
   * loadout is not stamped. At one of Godot's hash points a unit with a token has been
   * stamped (the refresh stamps it one hash point after it is set up), so an unstamped one
   * left a transport before the segment and has no token yet (Z3: g72 SHOOTING#1, step 107,
   * U_BURNA_BOYZ_A, off its Battlewagon at action 58). A full replay starts before any
   * stamping and must not seed: there every unit is unstamped until its token is drawn.
   */
  seed(state: State): string[];
  /** Multi-model units off a transport, not stamped yet. */
  readonly tokenless: ReadonlySet<string>;
}

const NET_SRCS = new Set(['unrecorded_diffs', 'state_diffs', 'final_state_diffs']);

export function createTokenStamper(ctx: StampingData): TokenStamper {
  const embarked = new Set<string>();
  const tokenless = new Set<string>();
  const track = (state: State): void => {
    const units = state.units ?? {};
    for (const id of Object.keys(units)) {
      const u = units[id];
      if (u.embarked_in !== null && u.embarked_in !== undefined) {
        embarked.add(id);
        continue;
      }
      if (embarked.delete(id) && (u.models ?? []).length >= 2 && u._loadout_version === undefined) tokenless.add(id);
    }
    for (const id of [...tokenless]) if (units[id] === undefined || units[id]._loadout_version !== undefined) tokenless.delete(id);
  };
  return {
    tokenless,
    seed(state) {
      const out: string[] = [];
      const units = state.units ?? {};
      for (const id of Object.keys(units)) {
        const u = units[id];
        if (u.embarked_in !== null && u.embarked_in !== undefined) {
          embarked.add(id);
          continue;
        }
        if (!hasTokens(u) || (u.models ?? []).length < 2 || u._loadout_version !== undefined || tokenless.has(id)) continue;
        tokenless.add(id);
        out.push(id);
      }
      return out;
    },
    beforeAction(state) {
      track(state);
      return stampTokenLoadouts(state, ctx, tokenless);
    },
    atHashPoint(state, step) {
      track(state);
      const out: string[] = [];
      if (tokenless.size === 0) return out;
      for (const b of step.batches ?? []) {
        if (!NET_SRCS.has(b.src)) continue;
        for (const c of b.changes) {
          const m = /^units\.([^.]+)\._loadout_version$/.exec(c.path);
          if (m === null || !tokenless.has(m[1]!)) continue;
          const u = (state.units ?? {})[m[1]!];
          ensureLoadoutResolved(u, loadoutOf(ctx));
          tokenless.delete(m[1]!);
          out.push(m[1]!);
        }
      }
      return out;
    },
  };
}

const panelCtxs = new WeakMap<object, EngineContext>();

/**
 * 2. The Select-Shooter list refresh (ShootingController._refresh_unit_list,
 *    on phase entry and after every action): for each unit of the active
 *    player that is its own shooting actor, `_can_unit_shoot` (Pistol /
 *    Assault checks read the unit's weapons) and, for a unit that can shoot
 *    and has not, `unit_has_shooting_phase_activity` -> `_has_eligible_targets`
 *    -> RulesEngine.get_eligible_targets, whose first statement is
 *    get_unit_weapons(unit): _ensure_loadout_resolved stamps single-model
 *    units too (`_resolve_single_model_loadout`). Observed: the active
 *    player's single-model units appear stamped at the first hash point of
 *    their Shooting phase (cf_g06 action 163, cf_g02 action 204).
 */
export function stampShootingPanel(state: State, data: StampingData): string[] {
  let panelCtx = panelCtxs.get(data);
  if (panelCtx === undefined) {
    panelCtx = createContext({ registry: new PhaseRegistry(), data: 'resolver' in data ? { loadout: data } : (data as EngineData), codex: registerCodexModules() });
    panelCtxs.set(data, panelCtx);
  }
  const out: string[] = [];
  const sp = shootingFor(panelCtx, state, null);
  const units = state.units ?? {};
  const player = Number(state.meta?.active_player);
  const shot = sp.L.units_that_shot as string[];
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (Number(u.owner ?? 0) !== player) continue;
    if (!hasAlive(u)) continue;
    const before = u._loadout_version;
    if (sp.shootingActorFor(id) !== id) continue;
    if (sp.canUnitShoot(u) && !shot.includes(id) && id !== sp.L.active_shooter_id) sp.unitWeapons(id);
    if (u._loadout_version !== before) out.push(id);
  }
  return out;
}

function hasAlive(u: { [k: string]: any }): boolean {
  return (u.models ?? []).some((m: { [k: string]: any }) => m.alive ?? true);
}
