// The web Combat Calc's attack math (web/apps/calc/src/engine.mjs), aliased as @w40k/calc-engine by this app's Vite
// config: the HUD Mathhammer tab's injected `simulate` (ui/mount.ts -> mountHud opts.simulate), as in the ui-kit demo.
declare module '@w40k/calc-engine' {
  import type { CalcResult, CalcScenario } from '@w40k/ui-kit';
  export function simulate(scenario: CalcScenario): CalcResult;
}
