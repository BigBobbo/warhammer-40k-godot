// The web Combat Calc's attack math (web/apps/calc/src/engine.mjs), aliased
// as @w40k/calc-engine by the demo's Vite config: the Mathhammer adapter's injected `simulate`.
declare module '@w40k/calc-engine' {
  import type { CalcResult, CalcScenario } from '../src/mathhammer.ts';
  export function simulate(scenario: CalcScenario): CalcResult;
}
