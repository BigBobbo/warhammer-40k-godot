// The Board planner's table as a CalcLiveTable (@w40k/board/calc): the input of calcTableToState / calcBoardView, so the
// calc's live game and the what-if start from exactly the table the player set up (.llm/one-board-plan.md S3 / S6).
// Pure (no DOM): the page and the tests build it with the same code.
//
// Per side: the army in the Godot army format (armyToGame), which game units each combat unit is made of (rosterToGame
// keys units in roster order and skips the ones it cannot resolve, so the roster index -> game id map is read by
// replaying armyToGame on growing roster prefixes), and per placed token its models as the board draws them (centre,
// facing, offsets: tokenModels). The table never re-derives a formation.

import { armyToGame } from './adapter.mjs';

/** Roster index -> game unit id (armyToGame keys units in roster order; an unresolved unit gets none). */
export function gameUnitIds(army, day = new Date()) {
  const ids = {};
  let prev = new Set();
  const units = army?.roster?.units ?? [];
  for (let i = 0; i < units.length; i++) {
    const keys = Object.keys(armyToGame({ ...army, roster: { ...army.roster, units: units.slice(0, i + 1) } }, day).game.units ?? {});
    const fresh = keys.filter((k) => !prev.has(k));
    if (fresh.length === 1) ids[i] = fresh[0];
    prev = new Set(keys);
  }
  return ids;
}

/** One side of the table: { player, army (Godot army format), units: [{ key, members: [{ gameId, name, leader, models }] }] }. */
export function liveTableSide(army, player, day = new Date()) {
  const ids = gameUnitIds(army, day);
  const game = armyToGame(army, day).game;
  const units = (army?.units ?? []).map((cu) => ({
    key: cu.key,
    members: (cu.members ?? []).map((m) => ({ gameId: ids[m.index] ?? null, name: m.dcUnit?.name ?? '', leader: m.role === 'leader', models: m.ru?.model_count ?? 1 })),
  }));
  return { player, army: game, units };
}

/** A token's models as CalcTokenModel (offsets in inches, facing in degrees). */
export const tableModels = (models) => (models ?? []).map((m) => ({ dx: m.dx, dy: m.dy, label: m.label, leader: !!m.leader, rot: m.rot ?? 0 }));

/**
 * The live table.
 *   layout, deployment   the calc layout id and its deployment (LAYOUTS[].id / .deployment)
 *   round, active        battle round and the side whose turn it is ('A' | 'B'); firstTurn defaults to A
 *   armies               { A, B }: the calc armies (state.armies)
 *   placed               the units on the board: [{ tk, x, y, rot, models }] (boardview placedIn)
 *   embarked             { passengerTk: transportTk } (boardview embarkedIn)
 *   out, shock           token keys not in this game / battle-shocked
 *   vp, cp               { A, B } (optional)
 *   players              { A, B }: engine player of each side (default A 1, B 2)
 */
export function liveTable({ layout, deployment, round = 1, active = 'A', firstTurn, armies, placed = [], embarked = {}, out = [], shock = [], vp, cp, players = { A: 1, B: 2 }, day = new Date() }) {
  const tokens = {};
  for (const t of placed) tokens[t.tk] = { x: t.x, y: t.y, rot: t.rot ?? 0, models: tableModels(t.models) };
  for (const [tk, tr] of Object.entries(embarked ?? {})) tokens[tk] = { x: 0, y: 0, in: tr };
  const table = {
    layout,
    deployment,
    round,
    active,
    tokens,
    sides: { A: liveTableSide(armies.A, players.A, day), B: liveTableSide(armies.B, players.B, day) },
  };
  if (firstTurn) table.firstTurn = firstTurn;
  if (out.length) table.out = [...out];
  if (shock.length) table.shock = [...shock];
  if (vp) table.vp = { ...vp };
  if (cp) table.cp = { ...cp };
  return table;
}
