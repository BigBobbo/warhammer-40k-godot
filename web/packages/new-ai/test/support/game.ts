// A new game for the headless runs: the web game's own setup (buildNewGame) in a real net Room, both seats
// "human" to the engine, so every action passes the same checks as a person's click.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SeedSource } from '@w40k/engine/rng';
import { createEngineContext } from '@w40k/engine/engine-context';
import type { State } from '@w40k/engine/core';
import type { TerrainLayouts } from '@w40k/engine/data';
import { nodeGameData } from '@w40k/sim/game-node';
import { buildNewGame } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import { Room } from '@w40k/net';
import { applyChanges } from '@w40k/engine/core';
import { newGameChanges } from '@w40k/engine/engine';

/** Layouts A, B and C of Take and Hold vs Purge the Foe (Event Companion v1.4, pages 12 to 14). */
export const BOARDS = {
  A: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_a', deployment: 'hammer_anvil' },
  B: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_b', deployment: 'search_and_destroy' },
  C: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_c', deployment: 'sweeping_engagement' },
} as const;
export type BoardId = keyof typeof BOARDS;

export const ARMIES = {
  custodes: { file: 'custodes_moritoi', disposition: 'take_and_hold' },
  orks: { file: 'multiple_orkasms', disposition: 'purge_the_foe' },
} as const;
export type ArmyId = keyof typeof ARMIES;

let cached: SetupTables | null = null;
function tables(): SetupTables {
  if (cached === null) {
    const army = fileURLToPath(new URL('./generated/army-40kdc.json', import.meta.resolve('@w40k/engine/data')));
    cached = { ...nodeGameData(), armyTables: JSON.parse(readFileSync(army, 'utf8')) } as SetupTables;
  }
  return cached;
}

const armyText = (file: string): string => readFileSync(fileURLToPath(new URL(`../../../../../40k/armies/${file}.json`, import.meta.url)), 'utf8');

/** Any other official board: "<matchup>_<letter>", e.g. "disruption_vs_reconnaissance_b". */
export type OtherBoard = `${string}_vs_${string}`;

function boardOf(id: BoardId | OtherBoard): { terrain: string; deployment: string; dispositions?: [string, string] } {
  if (id in BOARDS) return BOARDS[id as BoardId];
  const terrain = `ec14_${id}`;
  const dispositions = id.slice(0, -2).split('_vs_') as [string, string];
  const board = (tables() as unknown as { terrainLayouts: TerrainLayouts }).terrainLayouts.getBoardsForMatchup(...dispositions).find((b) => b.id === terrain || (String(b.id).slice(-2) === id.slice(-2) && b.id === `ec14_${dispositions[1]}_vs_${dispositions[0]}${id.slice(-2)}`));
  if (board === undefined) throw new Error(`no official board ${terrain}`);
  return { terrain: String(board.id), deployment: String((board.recommended_deployments as unknown[])[0]), dispositions };
}

export interface GameSetup {
  board: BoardId | OtherBoard;
  /** The army in seat 1 (the other plays seat 2). */
  first: ArmyId;
  seed: number;
  /** Other lists than the two default ones, for seats 1 and 2: a file of 40k/armies, or a list made on the spot. */
  lists?: readonly [ListOf, ListOf];
}
export type ListOf = string | { readonly name: string; readonly text: string };

/** `alone`: without the bookkeeping other players need (RoomOptions.alone): the same game, sooner. */
export function newRoom(g: GameSetup, alone = false): Room {
  const t = tables();
  const second: ArmyId = g.first === 'custodes' ? 'orks' : 'custodes';
  const a = { 1: ARMIES[g.first], 2: ARMIES[second] };
  const army = (seat: 1 | 2): { name: string; text: string } => { const l = g.lists?.[seat - 1] ?? a[seat].file; return typeof l === 'string' ? { name: l, text: armyText(l) } : l; };
  const board = boardOf(g.board);
  const { state, problems } = buildNewGame(t, {
    armies: { 1: army(1), 2: army(2) },
    dispositions: { 1: board.dispositions?.[0] ?? a[1].disposition, 2: board.dispositions?.[1] ?? a[2].disposition },
    deployment: board.deployment,
    terrain: board.terrain,
    seed: g.seed,
  });
  if (problems.length > 0) throw new Error(`army problems: ${problems.join('; ')}`);
  applyChanges(state as never, newGameChanges(state) as never); // the rules fixes a new web game plays (app.ts)
  const ctx = createEngineContext(t as never, { initialState: state as never }, { seeds: new SeedSource({ testModeSeed: BigInt(g.seed), counter: 0 }), seats: { isAi: () => false, networked: false, apart: true } });
  return Room.create({ room: `new-ai-${g.board}-${g.first}-${g.seed}`, ctx, state: state as State, tokens: { '1': '1', '2': '2' }, rngSeeds: 'none', shareRng: true, keepResults: 1, alone });
}
