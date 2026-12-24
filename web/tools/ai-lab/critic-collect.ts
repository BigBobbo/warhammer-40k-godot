// LLM critic collect on Node (critic.py collect --runner node; .llm/critic-web-port.md): one seeded
// AI-vs-AI game on the Node benchmark runner (bench.ts, the engine + AI the AI lab plays), and at
// sampled decision points what the AI would do there (requestDriverSuggestion: the K card's
// AIPlayer.request_suggestion port, a pure preview), captured the way capture.gd captures it:
//
//   <run>/bundles.jsonl                         one review bundle per decision (capture.gd's dict,
//                                               + seed + board (snapshot.gd)), appended
//   <run>/roster_s<seed>.json, terrain_s<seed>.json, mission_s<seed>.json   (roster/terrain/mission.gd)
//   <user-dir>/<id>.w40ksave, <id>.json         the position (deciding seat HUMAN, the other AI, not a
//                                               sim game) + an AISuggestionTestCases case, verdict pending
//   <user-dir>/<id>.decision.json               the captured decision, for the screenshots
//                                               (web/tools/mcp/critic-shots.ts draws its overlay)
//
//   node tools/ai-lab/critic-collect.ts --run-dir <dir> --user-dir <dir> --seed 4001
//     (--fixture <save | bundle:path> | --army1 custodes_lions [--army2 ..] [--zone hammer_anvil]
//      [--layout take_and_hold_mirror_1] [--mission take_and_hold] [--disposition1 ..] [--disposition2 ..]
//      [--layout-variant 1])
//     [--phases MOVEMENT,SHOOTING,CHARGE,FIGHT] [--per-phase 2]
//     [--stride 2] [--max-captures 40] [--max-round 5] [--seat 0] [--max-seconds 1800]
//
// The start: --fixture (a save, or a replay bundle's kick-off), or PlanSimulator's game built from the army
// lists, zone, layout, mission and dispositions (plan-sim-start.ts: MainMenu's new-game set-up, Formations on,
// both seats AI), saved as <user-dir>/start_s<seed>.w40ksave and played from there.
//
// The due rule is critic.py's: phase in --phases, at most --per-phase captures per (round, active
// player, phase), at least --stride AI actions apart, at most --max-captures per game; a capture is
// kept when the deciding seat is in --seat (0 = both). The game is stepped synchronously, so there
// is nothing to freeze: the check runs before every AI step.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cloneValue } from '@w40k/engine/core';
import type { EngineContext, State } from '@w40k/engine/core';
import { missionState } from '@w40k/engine/missions';
import { getPrimaryMissionForPlayer } from '@w40k/engine/missions/primary';
import { PHASE_NAMES, serializeGameState } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { createTargetingMemo, unitSightLine } from '@w40k/engine/targeting';
import { requestDriverSuggestion } from '@w40k/ai/suggest';
import type { AiDriver } from '@w40k/ai/driver/loop';
import { parseBenchArgs, playBenchGame } from './bench.ts';
import { buildPlanSimStart } from './plan-sim-start.ts';
import { snapshot } from './board-snapshot.ts';
import { describe, FORMAT, gameVersion, localDateTime, mainRecords, rankedOptions, signature, snapped } from './critic-case.ts';
import type { Dict } from './critic-case.ts';

function flags(argv: readonly string[]): Dict {
  const o: Dict = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) o[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) o[a.slice(2)] = argv[++i];
    else o[a.slice(2)] = true;
  }
  return o;
}

const f = flags(process.argv.slice(2));
const runDir = String(f['run-dir'] ?? '');
const userDir = String(f['user-dir'] ?? '');
const hasFixture = typeof f.fixture === 'string' && f.fixture !== '';
const hasArmy = typeof f.army1 === 'string' && f.army1 !== '';
if (runDir === '' || userDir === '' || f.seed === undefined || hasFixture === hasArmy) {
  console.error('usage: critic-collect.ts --run-dir <dir> --user-dir <dir> --seed <n> (--fixture <save | bundle:path> | --army1 <army> [--army2 ..] [--zone ..] [--layout ..] [--mission ..] [--disposition1 ..] [--disposition2 ..] [--layout-variant n]) [...]');
  process.exit(2);
}
const seed = Math.trunc(Number(f.seed));
const phases = new Set(String(f.phases ?? 'MOVEMENT,SHOOTING,CHARGE,FIGHT').split(',').map((p) => p.trim().toUpperCase()).filter((p) => p !== '').map((p) => (PHASE_NAMES as readonly string[]).indexOf(p)));
if (phases.has(-1)) {
  console.error(`unknown phase in --phases ${String(f.phases)} (one of ${PHASE_NAMES.join(',')})`);
  process.exit(2);
}
const perPhase = Math.trunc(Number(f['per-phase'] ?? 2));
const stride = Math.trunc(Number(f.stride ?? 2));
const maxCaptures = Math.trunc(Number(f['max-captures'] ?? 40));
const maxRound = Math.trunc(Number(f['max-round'] ?? 5));
const seatArg = Math.trunc(Number(f.seat ?? 0));
const seats = new Set(seatArg === 0 ? [1, 2] : [seatArg]);
mkdirSync(runDir, { recursive: true });
mkdirSync(userDir, { recursive: true });

const r1 = (px: number): number => snapped(px / 40, 0.1); // board px -> inches, snappedf(.., 0.1)
const unitName = (u: Dict, uid: string): string => String(u?.meta?.display_name ?? u?.meta?.name ?? uid);

/** roster.gd: one datasheet line per unit. */
function roster(state: Dict): Dict {
  const out: Dict = {};
  const KW = ['INFANTRY', 'VEHICLE', 'MONSTER', 'CHARACTER', 'BATTLELINE', 'MOUNTED', 'FLY', 'TRANSPORT', 'EPIC HERO', 'BEAST', 'SWARM', 'WALKER', 'AIRCRAFT', 'TOWERING', 'PSYKER'];
  const i = (v: unknown): string => String(Math.trunc(Number(v ?? 0)) || 0);
  for (const [uid, u] of Object.entries<Dict>(state.units ?? {})) {
    const m = u.meta ?? {};
    const s = m.stats ?? {};
    const inv = Math.trunc(Number(s.invuln ?? 0)) || 0;
    let line = `P${i(u.owner)} ${unitName(u, uid)} (${i(m.points)}pts): M${i(s.move)} T${i(s.toughness)} Sv${i(s.save)}+${inv > 0 ? ` inv${inv}+` : ''} W${i(s.wounds)} OC${i(s.objective_control)} Ld${i(s.leadership)}+`;
    line += ` [${((m.keywords ?? []) as unknown[]).map(String).filter((k) => KW.includes(k)).join(', ')}]`;
    const ws = ((m.weapons ?? []) as Dict[]).map((w) => {
      const r = String(w.range ?? '');
      const rng = r !== '' && r.toLowerCase() !== 'melee' && String(w.type ?? '') !== 'Melee' ? `R${r}"` : 'melee';
      const sr = String(w.special_rules ?? '');
      return `${String(w.name ?? '')} ${rng} A${String(w.attacks ?? '')} S${String(w.strength ?? '')} AP${String(w.ap ?? '')} D${String(w.damage ?? '')}${sr !== '' ? ` {${sr}}` : ''}`;
    });
    if (ws.length > 0) line += ` | ${ws.join('; ')}`;
    out[uid] = line;
  }
  return out;
}

const pt = (p: unknown): [number, number] | null => {
  if (Array.isArray(p) && p.length >= 2) return [Number(p[0]), Number(p[1])];
  if (p !== null && typeof p === 'object' && 'x' in (p as Dict)) return [Number((p as Dict).x), Number((p as Dict).y)];
  return null;
};

/** terrain.gd: every terrain piece in board inches. */
function terrain(state: Dict): Dict[] {
  const out: Dict[] = [];
  for (const t of (state.board?.terrain_features ?? []) as Dict[]) {
    const raw = t.polygon;
    const pts: unknown[] = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
    const poly = pts.map(pt).filter((p): p is [number, number] => p !== null).map(([x, y]) => [r1(x), r1(y)]);
    const row: Dict = { id: String(t.id ?? ''), type: String(t.type ?? ''), height_in: t.height_inches ?? t.height_category ?? '', traits: t.traits ?? [] };
    if (poly.length > 0) row.polygon_in = poly;
    else {
      const pos = pt(t.position) ?? [0, 0];
      const size = pt(t.size) ?? [0, 0];
      row.center_in = [r1(pos[0]), r1(pos[1])];
      row.size_in = [r1(size[0]), r1(size[1])];
      row.rotation = t.rotation ?? 0.0;
    }
    const cmt = t.can_move_through;
    if (cmt !== null && typeof cmt === 'object' && Object.keys(cmt).length > 0) row.blocks_movement_for = Object.keys(cmt).filter((k) => !cmt[k]);
    out.push(row);
  }
  return out;
}

/** mission.gd: each player's Force Disposition and primary card, the mission name. */
function mission(state: State): Dict {
  const ms = missionState(state) as Dict;
  const out: Dict = {};
  for (const p of [1, 2]) {
    const card = getPrimaryMissionForPlayer(state, p);
    out[String(p)] = { disposition: String(ms.player_dispositions?.[String(p)] ?? ''), card_id: String(card.id ?? ''), card_name: String(card.name ?? '') };
  }
  out.mission = String(ms.current_mission?.name ?? '');
  return out;
}

/** capture.gd's line of sight + centroid distance from the acting unit to every enemy unit. */
function lineOfSight(engine: EngineContext, state: Dict, actorId: string): Dict[] {
  const units = (state.units ?? {}) as Dict;
  const actor = units[actorId];
  if (actor === undefined || actor === null) return [];
  const centroid = (u: Dict): [number, number] | null => {
    let sx = 0, sy = 0, n = 0;
    for (const m of (u.models ?? []) as Dict[]) {
      if (m.alive === false) continue;
      const p = pt(m.position);
      if (p === null) continue;
      sx += p[0];
      sy += p[1];
      n += 1;
    }
    return n > 0 ? [sx / n, sy / n] : null;
  };
  const ac = centroid(actor);
  if (ac === null) return [];
  const board = cloneValue(state); // GameState.create_snapshot(false)
  const deps = { memo: createTargetingMemo(), env: { ctx: engine, state: board } };
  const out: Dict[] = [];
  for (const [uid, u] of Object.entries<Dict>(units)) {
    if (Math.trunc(Number(u.owner ?? 0)) === Math.trunc(Number(actor.owner ?? 0))) continue;
    const c = centroid(u);
    if (c === null) continue;
    const sl = unitSightLine(actorId, uid, board, deps, false);
    out.push({ enemy: unitName(u, uid), id: uid, has_los: sl.has_los === true, centroid_dist_in: snapped(Math.hypot(ac[0] - c[0], ac[1] - c[1]) / 40, 0.1) });
  }
  return out;
}

/** capture.gd, after the suggestion: the bundle, the save and the case; or why it was skipped. */
function capture(drv: AiDriver, cid: string): Dict {
  const state = drv.state as Dict;
  const { decision, meta } = requestDriverSuggestion(drv);
  if (Object.keys(decision).length === 0) return { skipped: 'empty', reason: String(meta.empty_reason ?? '') };
  const recs = mainRecords(decision);
  if (recs.length === 0) return { skipped: 'no_records', type: String(decision.type ?? ''), description: String(decision._ai_description ?? '') };
  const rec = recs[0];
  const { sorted, picked, total } = rankedOptions(decision);
  if (total < 2) return { skipped: 'single_option', type: String(decision.type ?? ''), description: String(decision._ai_description ?? '') };
  const actorId = String('actor_unit_id' in decision ? decision.actor_unit_id : 'unit_id' in decision ? decision.unit_id : rec.unit_id ?? '');
  const los = lineOfSight(drv.engine, state, actorId);
  const options = sorted.slice(0, 8).map((c) => {
    const o: Dict = { option: String(c.description ?? ''), score: snapped(Number(c.score ?? 0), 0.01), chosen: c === picked };
    const sb = c.score_breakdown;
    if (sb !== null && typeof sb === 'object' && Object.keys(sb).length > 0) {
      o.score_terms = Object.fromEntries(Object.entries<unknown>(sb).map(([k, v]) => [k, typeof v === 'number' ? snapped(v, 0.01) : v]));
    }
    const p = c.pos;
    if (Array.isArray(p) && p.length === 2) o.pos_in = [r1(Number(p[0])), r1(Number(p[1]))];
    return o;
  });
  const ctx = cloneValue((rec.context ?? {}) as Dict);
  if (Array.isArray(ctx.unit_pos) && ctx.unit_pos.length === 2) {
    ctx.unit_pos_in = [r1(Number(ctx.unit_pos[0])), r1(Number(ctx.unit_pos[1]))];
    delete ctx.unit_pos;
  }
  // The position as the K card sees it: the deciding seat HUMAN, the other AI, not a sim game.
  const copy = cloneValue(state);
  const decider = Math.trunc(Number(meta.player ?? 0));
  copy.meta ??= {};
  const gc = { ...((copy.meta.game_config ?? {}) as Dict) };
  gc.player1_type = decider === 1 ? 'HUMAN' : 'AI';
  gc.player2_type = decider === 2 ? 'HUMAN' : 'AI';
  gc.plan_sim = false;
  copy.meta.game_config = gc;
  const savePath = join(userDir, `${cid}.w40ksave`);
  writeFileSync(savePath, serializeGameState(copy as State, { codec: nodeGzipCodec, timestamp: Math.floor(Date.now() / 1000) }));
  const suggestion = describe(decision);
  const kase = {
    format: FORMAT, version: 1, id: cid,
    created: localDateTime(),
    game_version: gameVersion(),
    verdict: 'pending', note: '',
    player: meta.player ?? 0, phase_name: meta.phase_name ?? '',
    round: meta.round ?? 0, difficulty: meta.difficulty ?? '',
    difficulty_level: Math.trunc(Number(meta.difficulty_level ?? -1)),
    focus_unit_id: String(meta.focus_unit_id ?? ''),
    suggestion,
    chosen_option: String(picked?.description ?? ''),
    signature: signature(decision),
    save_file: `${cid}.w40ksave`,
    source: 'llm_critic',
    // Node runner: the game's seed, which critic-verify.ts reloads the position with.
    seed,
  };
  const casePath = join(userDir, `${cid}.json`);
  writeFileSync(casePath, JSON.stringify(kase, null, 2));
  writeFileSync(join(userDir, `${cid}.decision.json`), JSON.stringify({ decision, meta }));
  drv.c.log(`LLM critic captured suggestion ${JSON.stringify({ id: cid, phase: meta.phase_name ?? '', suggestion })}`);
  return {
    id: cid,
    player: meta.player ?? 0, phase: meta.phase_name ?? '', round: meta.round ?? 0,
    suggestion,
    action_type: String(decision.type ?? ''),
    decision_type: String(rec.decision_type ?? ''),
    unit_name: String(rec.unit_name ?? ''),
    unit_id: String(rec.unit_id ?? ''),
    context: ctx,
    line_of_sight: los,
    options,
    options_total: total,
    ai_reasoning: decision._ai_thinking_steps ?? [],
    case_json: casePath,
    save_path: savePath,
  };
}

const bundles = join(runDir, 'bundles.jsonl');
const seen = new Map<string, [number, number]>(); // (round, active, phase) -> [captures, actions at the last]
let nGame = 0;
let haveStatic = false;
const t0 = Date.now();
let fixture = String(f.fixture ?? '');
if (hasArmy) {
  // PlanSimulator._bootstrap: the new game from the menu options, saved as the start.
  const opt = (k: string): string => (typeof f[k] === 'string' ? (f[k] as string) : '');
  const start = buildPlanSimStart({
    army1: opt('army1'), army2: opt('army2'), zone: opt('zone'), layout: opt('layout'), mission: opt('mission'),
    disposition1: opt('disposition1'), disposition2: opt('disposition2'), layoutVariant: Math.trunc(Number(f['layout-variant'] ?? 1)),
  });
  if ('error' in start) {
    console.error(`PlanSimulator start: ${start.error}`);
    process.exit(2);
  }
  for (const p of start.problems) console.log(`  warning: ${p}`);
  fixture = join(userDir, `start_s${seed}.w40ksave`);
  writeFileSync(fixture, serializeGameState(start.state as State, { codec: nodeGzipCodec, timestamp: Math.floor(Date.now() / 1000) }));
  const c = start.config;
  console.log(`=== seed ${seed}: ${String(c.player1_army)} vs ${String(c.player2_army)} (${String(c.deployment)}, ${String(c.terrain) || 'no terrain'}, ${String(c.mission)}; dispositions ${String(c.player1_disposition) || 'take_and_hold'} / ${String(c.player2_disposition) || 'take_and_hold'}) (Node runner) ===`);
} else console.log(`=== seed ${seed}: ${fixture} (Node runner) ===`);
const args = parseBenchArgs([`--bench-fixture=${fixture}`, `--bench-seed=${seed}`, `--bench-stop-round=${maxRound}`, `--bench-max-seconds=${Number(f['max-seconds'] ?? 1800)}`]);
const game = playBenchGame(args, {
  beforeStep: (state, drv) => {
    const s = state as Dict;
    const round = Math.trunc(Number(s.meta?.battle_round ?? 0));
    const active = Math.trunc(Number(s.meta?.active_player ?? 1));
    const phase = Math.trunc(Number(s.meta?.phase ?? 0));
    const actions = drv.submitted;
    const key = `${round}|${active}|${phase}`;
    let st = seen.get(key);
    if (st === undefined) seen.set(key, (st = [0, -1e9]));
    if (!(phases.has(phase) && st[0] < perPhase && actions - st[1] >= stride && nGame < maxCaptures)) return;
    const cid = `s${seed}_r${round}_p${active}_${String(PHASE_NAMES[phase] ?? phase).toLowerCase()}_${st[0] + 1}`;
    if (!haveStatic) {
      haveStatic = true;
      writeFileSync(join(runDir, `roster_s${seed}.json`), JSON.stringify(roster(s), null, 1));
      writeFileSync(join(runDir, `terrain_s${seed}.json`), JSON.stringify(terrain(s), null, 1));
      writeFileSync(join(runDir, `mission_s${seed}.json`), JSON.stringify(mission(state), null, 1));
    }
    const cap = capture(drv, cid);
    st[0] += 1;
    st[1] = actions;
    if (cap.id !== undefined && seats.has(Math.trunc(Number(cap.player ?? 0)))) {
      cap.seed = seed;
      cap.board = snapshot(s, drv.engine);
      appendFileSync(bundles, `${JSON.stringify(cap)}\n`);
      nGame += 1;
      console.log(`  captured ${cid}: ${String(cap.suggestion).slice(0, 110)}`);
    } else if (cap.skipped !== undefined) {
      console.log(`  skipped ${cid}: ${String(cap.skipped)} ${String(cap.reason ?? cap.description ?? '')}`.trimEnd());
    }
  },
});
console.log(`  game ${String(game.result.status ?? '?')} (${String(game.result.note ?? game.result.error ?? '')}) at round ${String((game.state as Dict | null)?.meta?.battle_round ?? '?')}`);
console.log(`  seed ${seed} done: ${nGame} decisions captured in ${Math.round((Date.now() - t0) / 1000)}s`);
console.log(`CAPTURED ${nGame}`);
process.exitCode = game.exitCode === 0 || game.exitCode === 3 ? 0 : game.exitCode;
