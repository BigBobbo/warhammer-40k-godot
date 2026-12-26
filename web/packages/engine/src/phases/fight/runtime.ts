// FightPhase.gd's Node members as a per-dispatch working copy (checklist 2.15).
//
// Godot keeps 43 members on the FightPhase Node and mutates them freely inside
// process_action. Here they live in state.phase_state.fight (FightLocal,
// src/phases/state.generated.ts). A FightRt loads that section once per entry
// point (enter / exit / process / window resume / post-action kill scan),
// the phase code mutates `rt.L` like Godot mutates its members, and flush()
// writes the section back as ONE diff whenever it changed. flush() runs
// before anything that may read the section from state (the window framework:
// attacking unit, resume) and at the end of every entry point.
//
// `board` is the live state: Godot's game_state_snapshot is a property view
// over GameState.state (BasePhase.gd:62-71, ISS-024), and RulesEngine writes
// it in place where Godot does (src/attack README).

import type { Change } from '../../core/diff.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import type { HookEnv } from '../../codex/hooks.ts';
import { windowCtx } from '../../engine/windows/state.ts';
import type { WindowCtx, WindowPhaseSpec } from '../../engine/windows/state.ts';
import type { DiceRng } from '../../rules/dice.ts';
import type { MoveEnv } from '../../rules/movetypes/common.ts';
import { engagementDeps } from '../../rules/targeting-deps.ts';
import { createTargetingMemo } from '../../rules/visibility.ts';
import type { EngagementDeps } from '../../rules/deps.ts';
import { createAttackEnv } from '../../attack/env.ts';
import type { AttackEnv } from '../../attack/env.ts';
import type { LoadoutContext } from '../../data/loadout/stamping.ts';
import { Phase } from '../../state/schema.ts';
import { FIGHT_DEFAULT } from '../state.generated.ts';
import type { FightLocal } from '../state.generated.ts';
import { unported } from '../unported.ts';
import { withEngagementMemo } from '../../rules/fight-sequencer.ts';
import { owned } from '../../core/diff.ts';
import { logText } from '../../engine/context.ts';
import type { LogMessage } from '../../engine/context.ts';

/** FIGHT_DEFAULT is JSON data: parsing its string is the cheap deep copy (same value as structuredClone). */
const FIGHT_DEFAULT_JSON = JSON.stringify(FIGHT_DEFAULT);

export type Dict = { [key: string]: any };

export const SECTION = 'fight';
export const FIGHT = Phase.FIGHT;

/** FightPhase.PileInStep11e / ConsolidationStep11e. */
export const STEP_NOT_STARTED = 0;
export const STEP_ACTIVE = 1;
export const STEP_DONE = 2;

/** FightPhase.FightPriority */
export const FIGHTS_FIRST = 0;
export const NORMAL = 1;
export const FIGHTS_LAST = 2;

/** FightPhase.MOVEMENT_CAP_EPSILON */
export const MOVEMENT_CAP_EPSILON = 0.02;

const hasOwn = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/** The working FightPhase instance for one engine entry point. */
export class FightRt {
  readonly ctx: EngineContext;
  readonly state: State;
  readonly tx: Tx;
  readonly spec: WindowPhaseSpec;
  /** The FightPhase members (a deep copy of phase_state.fight; flush() writes it back). */
  L: FightLocal;
  /** Set once the phase was left inside this entry point (phase_completed inside process_action): no more flushes. */
  dead = false;
  #saved: string;
  #moveEnv: MoveEnv | null = null;
  #scopeDepth = 0;
  #attackEnv: AttackEnv | null = null;

  constructor(ctx: EngineContext, state: State, tx: Tx, spec: WindowPhaseSpec) {
    this.ctx = ctx;
    this.state = state;
    this.tx = tx;
    this.spec = spec;
    this.#saved = '';
    this.L = FIGHT_DEFAULT as FightLocal; // replaced by reload()
    this.reload();
  }

  /** The window framework's view of this dispatch (same WindowRun per Tx). */
  get w(): WindowCtx {
    this.flush();
    return windowCtx(this.ctx, this.state, this.tx, this.spec);
  }

  /** Write the members back when they changed (one diff). */
  flush(): void {
    if (this.dead) return;
    if (Number(this.state.meta?.phase) !== FIGHT) return;
    const now = JSON.stringify(this.L);
    if (now === this.#saved) return;
    // The members are JSON data: the string just built is the deep copy (structuredClone was a fight hot spot).
    this.tx.apply('phase_local', [{ op: 'set', path: `phase_state.${SECTION}`, value: owned(JSON.parse(now)) }]);
    this.#saved = now;
  }

  /** Re-read the members after the window framework ran code that may have written them (a resume). */
  reload(): void {
    const cur = this.state.phase_state?.[SECTION];
    // One stringify gives both the snapshot flush() compares against and the working copy (phase_state is JSON data).
    this.#saved = JSON.stringify(cur ?? null);
    this.L = { ...(JSON.parse(FIGHT_DEFAULT_JSON) as FightLocal), ...(cur && typeof cur === 'object' ? JSON.parse(this.#saved) : {}) } as FightLocal;
  }

  /**
   * The codex hook env right after an explicit flush() with no member write in between (perf:
   * `env` would stringify the members a second time to find them unchanged).
   */
  get flushedEnv(): HookEnv {
    return { ctx: this.ctx, state: this.state };
  }

  /** The codex hook env: the working copy is flushed first, so hooks read current phase members (phase_state.fight). */
  get env(): HookEnv {
    this.flush();
    return { ctx: this.ctx, state: this.state };
  }

  /** The engagement queries (RulesEngine.is_unit_engaged & co.), barricade-aware. */
  get eng(): EngagementDeps {
    return this.moveEnv.eng;
  }

  /**
   * Perf (not in Godot): run `fn` with RulesEngine.is_unit_engaged answered once per unit
   * (withEngagementMemo; nested scopes share the outer memo). isUnitEngaged reads only the units
   * map, owners, the models' alive / position / rotation / base / elevation and the board's
   * terrain, so a scope may wrap only fight code that writes none of those: phase_state.fight
   * members, decisions, log lines, and unit flags (`units.<id>.flags.*`) are fine.
   */
  engagementScope<T>(fn: () => T): T {
    const outer = this.moveEnv; // built (and kept) before the scope: its targeting memo outlives it
    if (this.#scopeDepth === 0) this.#moveEnv = withEngagementMemo(outer);
    this.#scopeDepth++;
    try {
      return fn();
    } finally {
      if (--this.#scopeDepth === 0) this.#moveEnv = outer;
    }
  }

  get moveEnv(): MoveEnv {
    if (this.#moveEnv === null) {
      const eng = engagementDeps({ memo: createTargetingMemo(), env: this.env, log: (l: string) => this.ctx.logger.debug(l) });
      this.#moveEnv = { ctx: this.ctx, state: this.state, eng };
      // A read-only runtime (no Tx: get_available_actions, previews, gates) never writes the board.
      if ((this.tx as Tx | null) === null) this.#moveEnv = withEngagementMemo(this.#moveEnv);
    }
    return this.#moveEnv;
  }

  /** The attack pipeline's context (one per entry point, like Godot's per-call RulesEngine reads). */
  get attackEnv(): AttackEnv {
    if (this.#attackEnv === null) this.#attackEnv = createAttackEnv(this.ctx, this.state, loadoutOf(this.ctx), { ledgerTx: this.tx as Tx | null });
    return this.#attackEnv;
  }

  get loadout(): LoadoutContext {
    return loadoutOf(this.ctx);
  }

  /** log_phase_message: `[<phase int>][INFO] msg` (DebugLogger). */
  /** A phase log line; a thunk is formatted only when the logger keeps the line (the text is the same). */
  log(msg: LogMessage, level = 'INFO'): void {
    this.ctx.logger.info(() => `[${FIGHT}][${level}] ${logText(msg)}`);
  }

  debug(msg: LogMessage): void {
    this.ctx.logger.debug(msg);
  }

  /** PhaseManager.apply_state_changes mid-action (Godot applies, then the result re-applies idempotently). */
  apply(changes: readonly Change[]): void {
    if (changes.length > 0) this.tx.apply('mid_action', changes);
  }

  /** RulesEngine.RNGService.new(seed): payload seed >= 0 wins, else the test-seed counter. */
  rng(seed = -1): DiceRng {
    return this.ctx.seeds.newRng(seed);
  }

  /** RulesEngine.make_rng(). */
  makeRng(): DiceRng {
    return this.ctx.seeds.make();
  }

  units(): Dict {
    return (this.state.units ?? {}) as Dict;
  }

  /** BasePhase.get_unit / GameState.get_unit: {} when missing (live reference). */
  unit(id: string): Dict {
    const u = this.units();
    return hasOwn(u, id) ? (u[id] as Dict) : {};
  }

  activePlayer(): number {
    return Math.trunc(Number(this.state.meta?.active_player));
  }

  /** BasePhase.get_current_player() */
  currentPlayer(): number {
    return this.activePlayer();
  }
}

/** The loadout resolver the attack pipeline reads (ctx.data.loadout: a LoadoutContext). */
export function loadoutOf(ctx: EngineContext): LoadoutContext {
  const l = (ctx.data as Dict).loadout as LoadoutContext | undefined;
  if (l === undefined || l === null) unported('2.15 fight (context)', 'RulesEngine loadout resolver', 'set ctx.data.loadout to a LoadoutContext (replay: nodeLoadoutContext())');
  return l;
}

// ── small GDScript helpers ─────────────────────────────────────────────

export const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
export const get = (d: unknown, k: string, dflt: any = undefined): any => (isDict(d) && hasOwn(d, k) ? (d as Dict)[k] : dflt);
export const isEmpty = (d: unknown): boolean => d === null || d === undefined || (typeof d === 'object' && Object.keys(d as object).length === 0);
export const truthy = (v: unknown): boolean => !(v === null || v === undefined || v === false || v === 0 || v === '' || (typeof v === 'number' && Number.isNaN(v)));
export const gdInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
export const other = (p: number): number => (p === 1 ? 2 : 1);
export const metaName = (u: Dict, dflt: string): string => String(get(get(u, 'meta', {}), 'name', dflt));
export const flagsOf = (u: Dict): Dict => (get(u, 'flags', {}) ?? {}) as Dict;
export const modelsOf = (u: Dict): Dict[] => (get(u, 'models', []) ?? []) as Dict[];
export const aliveModel = (m: Dict): boolean => truthy(get(m, 'alive', true));
export { hasOwn };

/** The target's name of the confirmed assignment that swings `weaponId` ('' when none): the melee log's save line (Z1-GEL-1 fixed). */
export function assignedTargetName(rt: FightRt, weaponId: string): string {
  for (const a of (rt.L.confirmed_attacks ?? []) as Dict[]) {
    if (String(get(a, 'weapon', '')) !== weaponId) continue;
    const tid = String(get(a, 'target', ''));
    return tid === '' ? '' : metaName(rt.unit(tid), tid);
  }
  return '';
}
