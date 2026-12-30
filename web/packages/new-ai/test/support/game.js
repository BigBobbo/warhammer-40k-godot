// A new game for the headless runs: the web game's own setup (buildNewGame) in a real net Room, both seats
// "human" to the engine, so every action passes the same checks as a person's click.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SeedSource } from '@w40k/engine/rng';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeGameData } from '@w40k/sim/game-node';
import { buildNewGame } from '@w40k/board/setup';
import { Room } from '@w40k/net';
import { applyChanges } from '@w40k/engine/core';
import { rulesProfileChange } from '@w40k/engine/engine';
/** Layouts A, B and C of Take and Hold vs Purge the Foe (Event Companion v1.4, pages 12 to 14). */
export const BOARDS = {
    A: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_a', deployment: 'hammer_anvil' },
    B: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_b', deployment: 'search_and_destroy' },
    C: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_c', deployment: 'sweeping_engagement' },
};
export const ARMIES = {
    custodes: { file: 'custodes_moritoi', disposition: 'take_and_hold' },
    orks: { file: 'multiple_orkasms', disposition: 'purge_the_foe' },
};
let cached = null;
function tables() {
    if (cached === null) {
        const army = fileURLToPath(new URL('./generated/army-40kdc.json', import.meta.resolve('@w40k/engine/data')));
        cached = { ...nodeGameData(), armyTables: JSON.parse(readFileSync(army, 'utf8')) };
    }
    return cached;
}
const armyText = (file) => readFileSync(fileURLToPath(new URL(`../../../../../40k/armies/${file}.json`, import.meta.url)), 'utf8');
function boardOf(id) {
    if (id in BOARDS)
        return BOARDS[id];
    const terrain = `ec14_${id}`;
    const dispositions = id.slice(0, -2).split('_vs_');
    const board = tables().terrainLayouts.getBoardsForMatchup(...dispositions).find((b) => b.id === terrain);
    if (board === undefined)
        throw new Error(`no official board ${terrain}`);
    return { terrain, deployment: String(board.recommended_deployments[0]), dispositions };
}
export function newRoom(g) {
    const t = tables();
    const second = g.first === 'custodes' ? 'orks' : 'custodes';
    const a = { 1: ARMIES[g.first], 2: ARMIES[second] };
    const board = boardOf(g.board);
    const { state, problems } = buildNewGame(t, {
        armies: { 1: { name: a[1].file, text: armyText(a[1].file) }, 2: { name: a[2].file, text: armyText(a[2].file) } },
        dispositions: { 1: board.dispositions?.[0] ?? a[1].disposition, 2: board.dispositions?.[1] ?? a[2].disposition },
        deployment: board.deployment,
        terrain: board.terrain,
        seed: g.seed,
    });
    if (problems.length > 0)
        throw new Error(`army problems: ${problems.join('; ')}`);
    applyChanges(state, rulesProfileChange()); // the rules fixes a new web game plays (app.ts)
    const ctx = createEngineContext(t, { initialState: state }, { seeds: new SeedSource({ testModeSeed: BigInt(g.seed), counter: 0 }), seats: { isAi: () => false, networked: false } });
    return Room.create({ room: `new-ai-${g.board}-${g.first}-${g.seed}`, ctx, state: state, tokens: { '1': '1', '2': '2' }, rngSeeds: 'none', shareRng: true, keepResults: 1 });
}
