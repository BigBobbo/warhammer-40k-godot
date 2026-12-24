// The calc's 🔮 What-if (one board, S6; lazy: imported when the player opens it): @w40k/whatif mounted on the table
// the player set up. The start is the Board's step as a live table (livetable.mjs) on the calc's own official terrain
// (enginegeo.mjs calcEngineState: terrain, zones and objectives of the Event Companion layout, decision D2), entered
// at its Command phase. Play-outs are AI4's driver on both seats in the calc's sim workers (sim.worker.mjs).
// "Play this branch" hands the state after the option to the host (the calc's live game, livegame.mjs).
import '@w40k/whatif/whatif.css';
import { mount } from '@w40k/whatif/controller';
import { stateSource } from '@w40k/whatif/sources';
import { createBrowserPool } from '@w40k/sim/browser';
import { calcEngineState, calcTableDeps } from './enginegeo.mjs';
import { calcAiScenario } from './simscenario.mjs';

let scenarioP = null;
/** The main-thread scenario (the option builder's board, option checks, "play this branch"): the same AI game as the workers. */
const mainScenario = () => (scenarioP ??= calcAiScenario());

/** The option builder's board as the calc draws its own (the flat mat, no scatter props; @w40k/whatif boardOptions). */
export const CALC_BOARD_LOOK = Object.freeze({ surface: 'flat', scatter: false });

/**
 * Mount the what-if in `el` on `table` (a CalcLiveTable). `label`: the start's name; `onPlayBranch(state, option)`;
 * `n`: play-outs per option (default 10); `workers`: pool size (default: the pool's); `theme`: the board's BoardTheme
 * (the calc's map look). Returns { handle, state, warnings }.
 */
export async function openWhatIf(el, { table, label, onPlayBranch, n = 10, workers, storage = null, theme }) {
  const { state, warnings } = calcEngineState(table, 'calc-whatif');
  for (const w of warnings) console.warn(`[whatif] table: ${w}`);
  const scenario = await mainScenario();
  const handle = mount(el, {
    scenario,
    scenarioRef: { id: 'calc-ai', options: {} },
    sources: [stateSource('calc-table', label, state, true)],
    createExecutor: () => createBrowserPool({ size: workers, createWorker: () => new Worker(new URL('./sim.worker.mjs', import.meta.url), { type: 'module' }) }),
    policies: [{ id: 'ai', label: 'AI (both seats)', spec: null }],
    calcDeps: async () => calcTableDeps(),
    onPlayBranch,
    defaultN: n,
    storage,
    boardOptions: { ...CALC_BOARD_LOOK, ...(theme ? { theme } : {}), caption: () => `what-if option · ${label}` },
  });
  console.log(`[whatif] opened on ${label}: ${Object.keys(state.units ?? {}).length} engine units, round ${state.meta?.battle_round}, player ${state.meta?.active_player} (${warnings.length} warning(s))`);
  return { handle, state, warnings };
}
