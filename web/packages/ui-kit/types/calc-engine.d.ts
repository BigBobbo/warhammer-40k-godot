// The web Combat Calc's attack math (server/public/calc/engine.mjs; web/apps/calc after the app move), aliased
// as @w40k/calc-engine by the demo's Vite config: the Mathhammer adapter's injected `simulate`.
declare module '@w40k/calc-engine' {
  import type { CalcResult, CalcScenario } from '../src/mathhammer.ts';
  export function simulate(scenario: CalcScenario): CalcResult;
}
