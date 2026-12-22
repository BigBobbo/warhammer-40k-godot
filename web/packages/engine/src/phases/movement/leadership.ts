// CommandPhase._get_effective_leadership (CommandPhase.gd:946-972), the
// static helper FactionAbilityManager.force_battle_shock_test reads (the
// movement phase's 09.07 desperate-escape battle-shock roll). The Command
// phase port (checklist 2.11) owns the function; this is the same statement
// order, codex sites through ctx.codex.

import type { EngineContext, State } from '../../core/registry.ts';

type Dict = { [key: string]: any };

const gdInt = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;

export function effectiveLeadership(ctx: EngineContext, state: State, unitId: string): number {
  const env = { ctx, state };
  const units = (state.units ?? {}) as Dict;
  const unit = (units[unitId] ?? {}) as Dict;
  let ld = gdInt(unit.meta?.stats?.leadership ?? 7);
  ld = gdInt(ctx.codex.fold('leadership', env, unit, ld));
  for (const cid of (unit.attachment_data?.attached_characters ?? []) as unknown[]) {
    const cu = (units[String(cid)] ?? {}) as Dict;
    if (Object.keys(cu).length === 0) continue;
    let cld = gdInt(cu.meta?.stats?.leadership ?? 7);
    cld = gdInt(ctx.codex.fold('leadership', env, cu, cld));
    if (cld > ld) ld = cld;
  }
  ld -= gdInt(unit.flags?.effect_improve_leadership ?? 0);
  if (!ctx.codex.any('ignores_ld_modifiers', env, unitId)) ld += gdInt(ctx.codex.sum('leadership_penalty', env, unitId));
  return ld;
}
