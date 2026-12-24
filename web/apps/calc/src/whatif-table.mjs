// The live table -> the what-if's start (@w40k/whatif calc-table.ts CalcLiveTable): the calc hands over
// plain data it already has, and the what-if's adapter builds the engine state from it.
//   - per side: the army in the Godot army format (adapter armyToGame), the engine player (the side's
//     deployment zone: zone 1 = player 1), and each combat unit's members as game unit ids (rosterToGame
//     keys units in roster order and skips what it cannot resolve: replayed on growing roster prefixes, as
//     web/packages/whatif/scripts/gen-calc-fixtures.ts does for the adapter's fixtures);
//   - the "now" tokens with the models as the board draws them (boardview boardWhatIfInput);
//   - the tracker: battle round, whose turn, who went first, VP and CP.
// The start is the beginning of the side-to-move's turn (Command phase of the tracker's round).

/**
 * @param {{ layout: string, deployment: string, zoneA: 1|2, tokens: object, out?: string[], shock?: string[] }} input
 * @param {{ armies: { A: object, B: object }, game: { round: number, turn: 'A'|'B', first?: 'A'|'B'|null, vp?: object, cp?: object }, armyToGame: Function, today?: Date }} o
 * @returns {{ table: object, problems: string[] }}
 */
export function liveTableFor(input, o) {
  const today = o.today ?? new Date();
  const problems = [];
  const sides = {};
  for (const X of ['A', 'B']) {
    const army = o.armies[X];
    if (!army?.units?.length) { problems.push(`side ${X} has no army`); continue; }
    const game = o.armyToGame(army, today).game;
    const ids = gameIds(army, o.armyToGame, today);
    const units = army.units.map(cu => ({
      key: cu.key,
      members: cu.members.map(m => ({ gameId: ids[m.index] ?? null, name: m.dcUnit?.name ?? '', leader: m.role === 'leader', models: m.ru?.model_count ?? 1 })),
    }));
    for (const u of units) for (const m of u.members) if (m.gameId === null) problems.push(`${X}: ${m.name} has no engine unit (not in the game's army data)`);
    sides[X] = { player: X === 'A' ? input.zoneA : 3 - input.zoneA, army: game, units };
  }
  const g = o.game ?? {};
  const table = {
    layout: input.layout,
    deployment: input.deployment,
    round: Math.max(1, Math.trunc(Number(g.round) || 1)),
    active: g.turn === 'B' ? 'B' : 'A',
    ...(g.first === 'A' || g.first === 'B' ? { firstTurn: g.first } : {}),
    tokens: input.tokens,
    sides,
    out: input.out ?? [],
    shock: input.shock ?? [],
    ...(g.vp ? { vp: { A: Number(g.vp.A) || 0, B: Number(g.vp.B) || 0 } } : {}),
    ...(g.cp ? { cp: { A: Number(g.cp.A) || 0, B: Number(g.cp.B) || 0 } } : {}),
  };
  return { table, problems };
}

/** Roster index -> game unit id: armyToGame on growing roster prefixes (the id each prefix adds). */
export function gameIds(army, armyToGame, today = new Date()) {
  const ids = {};
  let prev = new Set();
  const units = army.roster?.units ?? [];
  for (let i = 0; i < units.length; i++) {
    const g = armyToGame({ ...army, roster: { ...army.roster, units: units.slice(0, i + 1) } }, today).game;
    const keys = Object.keys(g.units ?? {});
    const fresh = keys.filter(k => !prev.has(k));
    if (fresh.length === 1) ids[i] = fresh[0];
    prev = new Set(keys);
  }
  return ids;
}

/** The start's name in the what-if: "Calc live table · <A> vs <B> · round N, <side>'s turn". */
export function liveTableLabel(armies, game) {
  const f = (X) => armies?.[X]?.faction ?? X;
  return `Calc live table · ${f('A')} vs ${f('B')} · round ${Math.max(1, Math.trunc(Number(game?.round) || 1))}, ${f(game?.turn === 'B' ? 'B' : 'A')} to move`;
}
