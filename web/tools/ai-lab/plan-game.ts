// Phase 7: the LLM commander's game on Node (40k/tools/llm_commander/commander.py --runner node).
//
// The Godot commander runs PlanSimulator, catches the commanded seat's Command phase by slowing
// and freezing Engine.time_scale over the MCP bridge, snapshots the board (snapshot.gd), asks the
// LLM and injects the plan with AIDecisionMaker.set_player_plan. On Node the game is stepped
// synchronously, so there is nothing to catch or freeze: before every AI step, the first time the
// commanded seat is active in a Command phase of a battle round it has not been commanded in,
// this prints one line
//
//   SNAPSHOT {"round": .., "phase": "COMMAND", ...}     (snapshot.gd's dict, same keys)
//
// and reads one line from stdin before the game goes on:
//
//   PLAN {"name": .., "earmarks": [...], "profile_fragment"?: {...}}   -> setPlayerPlan(seat, plan)
//   KEEP                                                                  -> no change
//
// At the end it prints the runner's [AIBench] RESULT / written / RECORD lines (bench-game.ts) and
//   VERIFY {"movement_records": n, "with_earmark": n, "earmark_chosen": n, "bias_terms": n}
// (commander.py's VERIFY_CODE over the game record's decision batches).
//
// Usage: node web/tools/ai-lab/plan-game.ts --command-seat=1 --bench-fixture=... --bench-seed=N [--bench-*]
import { readSync } from 'node:fs';
import { parseBenchArgs, playBenchGame, writeBenchGame } from './bench.ts';
import { getLevelOfControl, missionState, terrainPiecesFromPx } from '@w40k/engine/missions';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { PHASE_NAMES, UnitStatus } from '@w40k/engine/state';
import { setPlayerPlan } from '@w40k/ai/plans/consume';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- game state / plan JSON
const PHASE_COMMAND = 6;

const argv = process.argv.slice(2);
const seatArg = argv.find((a) => a.startsWith('--command-seat='));
const seat = seatArg === undefined ? 0 : Number(seatArg.split('=')[1]);
const benchArgv = argv.filter((a) => !a.startsWith('--command-seat='));
if (!benchArgv.includes('--ai-benchmark')) benchArgv.unshift('--ai-benchmark');

/** One line from stdin (blocking: the game waits for the commander). */
function readLine(): string {
  const buf = new Uint8Array(1);
  const bytes: number[] = [];
  for (;;) {
    let n = 0;
    try {
      n = readSync(0, buf, 0, 1, null);
    } catch (e) {
      if ((e as { code?: string }).code === 'EAGAIN') continue;
      throw e;
    }
    if (n === 0 || buf[0] === 0x0a) return new TextDecoder().decode(new Uint8Array(bytes));
    bytes.push(buf[0]);
  }
}

const snapped = (v: number): number => Math.floor(v / 0.1 + 0.5) * 0.1; // snappedf(v, 0.1)
const r1 = (v: number): number => Number(snapped(v).toFixed(1));

/** snapshot.gd: the commander-view board (positions in inches, OC per objective, units). */
function snapshot(state: Dict, ctx: unknown): Dict {
  const meta = state.meta ?? {};
  const players = state.players ?? {};
  const phase = Math.trunc(Number(meta.phase ?? 0));
  const ms = missionState(state) as Dict;
  const removed = new Set<string>([...((ms.removed_objectives ?? []) as string[]), ...((ms.burned_objectives_arr ?? []) as string[])]);
  const features = terrainPiecesFromPx(state.board?.terrain_features ?? state.board?.terrain ?? []);
  const snap: Dict = {
    round: Math.trunc(Number(meta.battle_round ?? 1)),
    phase: phase >= 0 && phase < PHASE_NAMES.length ? PHASE_NAMES[phase] : String(phase),
    active_player: Math.trunc(Number(meta.active_player ?? 1)),
    vp: { p1: Math.trunc(Number(players['1']?.vp ?? 0)), p2: Math.trunc(Number(players['2']?.vp ?? 0)) },
    cp: { p1: Math.trunc(Number(players['1']?.cp ?? 0)), p2: Math.trunc(Number(players['2']?.cp ?? 0)) },
    objectives: [] as Dict[],
    units: [] as Dict[],
  };
  const units = (state.units ?? {}) as Dict;
  for (const obj of (state.board?.objectives ?? []) as Dict[]) {
    const oid = String(obj.id ?? '');
    if (removed.has(oid)) continue;
    const p = obj.position ?? { x: 0, y: 0 };
    const loc = getLevelOfControl(obj, state, ctx as never, features, units);
    snap.objectives.push({
      id: oid, pos_inches: [r1(Number(p.x) / 40), r1(Number(p.y) / 40)], designation: String(obj.designation ?? ''),
      oc_p1: Math.trunc(loc[1]), oc_p2: Math.trunc(loc[2]), holder: Math.trunc(Number(ms.objective_control_state?.[oid] ?? 0)),
    });
  }
  for (const [uid, u] of Object.entries<Dict>(units)) {
    if ((u.meta?.keywords ?? []).includes('UNKNOWN')) continue; // GameState.is_placeholder_unit
    const models = (u.models ?? []) as Dict[];
    let alive = 0, wl = 0, cx = 0, cy = 0, npos = 0;
    for (const m of models) {
      if (m.alive === false) continue;
      alive += 1;
      wl += Math.trunc(Number(m.current_wounds ?? m.wounds ?? 1));
      if (m.position != null) {
        cx += Number(m.position.x);
        cy += Number(m.position.y);
        npos += 1;
      }
    }
    const st = Math.trunc(Number(u.status ?? 0));
    const embarked = u.embarked_in != null;
    const inRes = st === UnitStatus.IN_RESERVES || st === UnitStatus.UNDEPLOYED;
    const engaged = alive > 0 && npos > 0 && !inRes && !embarked && isUnitEngaged(uid, state);
    const row: Dict = { id: uid, name: String(u.meta?.display_name ?? u.meta?.name ?? uid), owner: Math.trunc(Number(u.owner ?? 0)), alive, total: models.length, wounds_left: wl };
    if (inRes) row.in_reserve = true;
    if (engaged) row.engaged = true;
    if (npos > 0) row.centroid_inches = [r1(cx / npos / 40), r1(cy / npos / 40)];
    if (embarked) row.embarked_in = String(u.embarked_in);
    snap.units.push(row);
  }
  return snap;
}

const commanded = new Set<number>();
const args = parseBenchArgs(benchArgv);
const game = playBenchGame(args, {
  log: (l) => console.log(l),
  beforeStep: (state, drv) => {
    const s = state as Dict;
    const round = Math.trunc(Number(s.meta?.battle_round ?? 0));
    if (seat === 0 || round < 1 || commanded.has(round)) return;
    if (Math.trunc(Number(s.meta?.active_player ?? 0)) !== seat || Math.trunc(Number(s.meta?.phase ?? 0)) !== PHASE_COMMAND) return;
    commanded.add(round);
    console.log(`SNAPSHOT ${JSON.stringify(snapshot(s, (drv as unknown as { engine: unknown }).engine))}`);
    const line = readLine().trim();
    if (line.startsWith('PLAN ')) setPlayerPlan(drv.c, seat, JSON.parse(line.slice(5)));
  },
});
const { resultPath, recordPath } = writeBenchGame(args, game);
console.log(`[AIBench] written: ${resultPath}`);
console.log(`[AIBench] RECORD ${recordPath}`);
// commander.py VERIFY_CODE over the record's decision batches.
let tot = 0, withEm = 0, chosen = 0, terms = 0;
for (const b of (game.record.decisions ?? []) as Dict[]) {
  if (Math.trunc(Number(b.player ?? 0)) !== seat) continue;
  for (const r of (b.records ?? []) as Dict[]) {
    if (String(r.decision_type ?? '') !== 'movement') continue;
    tot += 1;
    const em = String(r.context?.earmark ?? '');
    if (em !== '') withEm += 1;
    if (em.includes(':')) chosen += 1;
    for (const c of (r.candidates ?? []) as Dict[]) if (Math.abs(Number(c.score_breakdown?.plan_earmark ?? 0)) > 0.01) terms += 1;
  }
}
console.log(`VERIFY ${JSON.stringify({ movement_records: tot, with_earmark: withEm, earmark_chosen: chosen, bias_terms: terms, rounds_commanded: [...commanded] })}`);
process.exitCode = game.exitCode;
