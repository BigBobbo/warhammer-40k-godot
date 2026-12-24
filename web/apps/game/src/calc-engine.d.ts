// The web Combat Calc's attack math (web/apps/calc/src/engine.mjs), aliased as @w40k/calc-engine by this app's Vite
// config: the in-game Mathhammer panel's injected `simulate` (ui/mathhammer-host.ts), as in the ui-kit demo.
declare module '@w40k/calc-engine' {
  import type { CalcResult, CalcScenario } from '@w40k/ui-kit';
  export function simulate(scenario: CalcScenario): CalcResult;
}
