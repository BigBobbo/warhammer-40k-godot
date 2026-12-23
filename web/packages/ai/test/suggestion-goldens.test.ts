// Godot goldens for the AI SUGGESTION path (src/suggest.ts, the K card) on the board states of the
// ai_suggestion_* scenarios (40k/tests/scenarios/sp). Each case is the scenario's fixture /
// rng_seed / transition_to_phase / disable_ai, its setup before the K press as `ops`, then K.
// Godot ran the same ops in the real game through ScenarioRunner
// (40k/tools/parity/export_ai_suggestion_goldens.py) and recorded every
// AIPlayer.request_suggestion() the setup and the K press made: the decision dict, its meta and
// the state hash at the call. Here the engine's scenario harness (@w40k/engine/testing/scenarios)
// replays the ops and @w40k/ai answers each request; every row must match:
//   - the state hash at the call (the setup reached Godot's board), and unchanged by the call;
//   - the decision dict (incl. _ai_model_destinations, _ai_decision_records, _ai_thinking_steps,
//     _ai_unit_order) and the meta, after NetworkManager's transport normalization.
//
// Regenerate: python3 40k/tools/parity/export_ai_suggestion_goldens.py
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ScenarioRun, fixturePath } from '@w40k/engine/testing/scenarios';
import { Tx, cloneValue } from '@w40k/engine/core';
import { initializeDispositions11e } from '@w40k/engine/missions/primary';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { applyShootingPanelStamping, applyTokenLoadoutStamping, nodeLoadoutContext, stateHash } from '@w40k/engine/replay';
import { stringifyGodotJson } from '@w40k/engine/state';
import type { State } from '@w40k/engine/core';
import { AiDriver } from '../src/driver/loop.ts';
import { availableActions } from '../src/driver/available.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { configLayers } from '../src/data.ts';
import { setAiSeed } from '../src/rng.ts';
import { acceptDriverFor, acceptSuggestion, requestDriverSuggestion } from '../src/suggest.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts
type Op = [string, ...unknown[]];
interface Row { tag: string; focus: string; board_seed: number; accept_result?: Dict; phase: number; active_player: number; state_hash: number; state_hash_after: number; decision: Dict; meta: Dict }
/** source: the ai_suggestion_* scenario the case mirrors, or an inline {fixture, rng_seed, ...}. */
interface Case { source: string | Dict; ops: Op[]; rows: Row[]; final_phase: number }

const GOLDENS = JSON.parse(gunzipSync(readFileSync(process.env.W40K_SUGGESTION_GOLDENS ?? new URL('./fixtures/godot-suggestion-goldens.json.gz', import.meta.url))).toString('utf8')) as { cases: Record<string, Case> };
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const COPY_KEYS = ['fixture', 'edition', 'rng_seed', 'transition_to_phase', 'disable_ai', 'martial_katah', 'custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c'];
const data = loadAiData();
/**
 * The scenarios' own "decline any pending stratagem window" setup snippet (tools/parity/
 * ai_suggestion_golden_helper.gd decline_windows) without its `pi.has_method(...)` guard (the
 * harness has no has_method; every phase these cases decline in has the method).
 */
const DECLINE_WINDOWS = [
  'var pi = PhaseManager.get_current_phase_instance()',
  'var n = 0',
  'while not pi.get_pending_stratagem_window().is_empty() and n < 6:',
  '\tvar w = pi.get_pending_stratagem_window()',
  '\tpi.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(pi.get_pending_stratagem_window_decider()), "window_id": w.get("window_id", "")})',
  '\tn += 1',
  'return n',
].join('\n');
const loadout = nodeLoadoutContext();

/** As the golden rows were written: Godot's JSON.stringify (15 significant digits) after NetworkManager's normalization. */
const godot = (v: unknown): unknown => JSON.parse(stringifyGodotJson(JSON.parse(JSON.stringify(v ?? null))));
const golden = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));

/** Debug (W40K_SUGGESTION_DIFF=1): the paths where TS and Godot differ. */
function diffPaths(a: unknown, b: unknown, path: string, out: string[] = []): string[] {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Dict);
    const kb = Object.keys(b as Dict);
    for (const k of new Set([...ka, ...kb])) {
      if (!(k in (a as Dict))) out.push(`${path}.${k}: missing in TS (Godot ${JSON.stringify((b as Dict)[k]).slice(0, 160)})`);
      else if (!(k in (b as Dict))) out.push(`${path}.${k}: extra in TS (${JSON.stringify((a as Dict)[k]).slice(0, 160)})`);
      else diffPaths((a as Dict)[k], (b as Dict)[k], `${path}.${k}`, out);
    }
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: TS ${JSON.stringify(a).slice(0, 160)} != Godot ${JSON.stringify(b).slice(0, 160)}`);
  return out;
}

/**
 * MissionManager is an autoload: its _ready runs initialize_default_mission() before ScenarioRunner
 * loads the fixture (11e: initialize_dispositions_11e(take_and_hold, take_and_hold) from the
 * default game_config, "Battlefield Dominance" for both players). A save with no
 * "mission_manager" section (GameState.gd:1790) leaves those cards in place; the load then
 * replaces GameState.state, so the init's meta.dispositions_11e write does not survive. The
 * engine's ScenarioRun does not model the autoload, so this mirrors it for such fixtures.
 */
function godotMissionAutoload(run: ScenarioRun, fixture: string): void {
  const raw = readFileSync(fixturePath(fixture)!, 'utf8');
  let text = raw;
  try {
    text = gunzipSync(Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0))).toString('utf8');
  } catch {
    // a plain JSON save
  }
  const save = JSON.parse(text) as Dict;
  if ('mission_manager' in save) return;
  const meta = run.state.meta as Dict;
  const had = Object.prototype.hasOwnProperty.call(meta, 'dispositions_11e');
  const before = meta.dispositions_11e;
  initializeDispositions11e(run.ctx, run.state, new Tx(run.state), 'take_and_hold', 'take_and_hold');
  if (had) meta.dispositions_11e = before;
  else delete meta.dispositions_11e;
}

/** The TS state at each row's call (for stampedHash). */
const hashSource = new Map<Row, State>();

/**
 * The state hash once the lazy loadout stamps are on every unit (Main's TokenVisuals and the
 * Select-Shooter list stamp them as the board refreshes, frames the harness does not model; the
 * stamps are a cache of the resolved loadout: no rule reads differently). Accepted for the
 * at-the-call hash only, and only when the plain hash differs.
 */
function stampedHash(st: State): number {
  const copy = cloneValue(st) as State;
  applyTokenLoadoutStamping(copy);
  return stateHash(copy);
}

function play(id: string, c: Case): { rows: Array<{ row: Row; hash: number; hashAfter: number; decision: Dict; meta: Dict; accept?: Dict }> } {
  const src = typeof c.source === 'string' ? JSON.parse(readFileSync(`${SP}${c.source}.json`, 'utf8')) as Dict : c.source;
  const sc: Dict = { id: `suggestion_golden_${id}`, steps: [] };
  for (const k of COPY_KEYS) if (k in src) sc[k] = src[k];
  const run = new ScenarioRun(sc as Scenario);
  const state = run.state as State & Dict;
  godotMissionAutoload(run, String(sc.fixture));
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const seats: Record<number, string> = {};
  const drv = new AiDriver({ engine: run.ctx, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, isAi: (p) => seats[p] === 'AI', ...(process.env.W40K_SUGGESTION_DIFF ? { log: (s: string) => console.log(`[${id}] ${s}`) } : {}) });
  const out: Array<{ row: Row; hash: number; hashAfter: number; decision: Dict; meta: Dict; accept?: Dict }> = [];
  let k = 0;
  const suggest = (tag: string): Dict => {
    const row = c.rows[k++];
    assert.ok(row !== undefined, `${id}: TS asked for a suggestion Godot did not (${tag})`);
    assert.equal(row.tag, tag, `${id}: row ${k - 1} tag`);
    const hash = stateHash(state);
    hashSource.set(row, cloneValue(state) as State);
    if (process.env.W40K_SG_SNAPDIFF && (row as Dict).snapshot) {
      const g = (row as Dict).snapshot as Dict;
      const ts = JSON.parse(stringifyGodotJson(JSON.parse(JSON.stringify({ units: state.units, players: state.players, factions: state.factions, meta: state.meta }))));
      for (const d of diffPaths(ts, g, 'state').filter((l) => !l.includes('created_at')).slice(0, 30)) console.log(`${id} row ${k - 1} ${d}`);
    }
    // Godot's board seed (an unseeded AI's preview seed): see rng.ts BoardSeedFn
    const s = requestDriverSuggestion(drv, row.focus, { boardSeed: () => row.board_seed });
    out.push({ row, hash, hashAfter: stateHash(state), decision: s.decision, meta: s.meta });
    return s.decision;
  };
  // The setup snippets run through the harness's GDScript interpreter (as ScenarioRunner's execute_script).
  const script = (src: string): void => {
    const o = run.step({ act: 'execute_script', multiline: true, script: src });
    assert.equal(o.status, 'pass', `${id}: ${src.split('\n')[0]}: ${String(o.error ?? '')}`);
  };
  const unitRef = (u: unknown): string => `GameState.state.units.${String(u)}`;
  for (const op of c.ops) {
    switch (op[0]) {
      case 'ai_seed': setAiSeed(mem, Number(op[1])); break;
      case 'configure': for (const [p, t] of Object.entries(op[1] as Dict)) seats[Number(p)] = String(t); break;
      case 'active': script(`GameState.set_active_player(${Number(op[1])})`); break;
      case 'transition':
        script(`PhaseManager.transition_to_phase(${Number(op[1])})`);
        // Main's Select-Shooter list refreshes on entering Shooting and its RulesEngine queries
        // stamp the listed units' loadouts (the harness models it for dispatched actions only).
        if (Number(state.meta.phase) === 8) applyShootingPanelStamping(state);
        break;
      case 'battle_round': script(`GameState.state["meta"]["battle_round"] = ${Number(op[1])}`); break;
      case 'decline_windows': script(DECLINE_WINDOWS); break;
      case 'add_ability': script(`${unitRef(op[1])}.meta.abilities.append(${JSON.stringify(op[2])})`); break;
      case 'active_owner': script(`GameState.set_active_player(int(${unitRef(op[1])}.owner))`); break;
      case 'fight_step': {
        script(DECLINE_WINDOWS);
        const d = suggest('setup');
        if (((d._ai_decision_records ?? []) as Dict[]).some((r) => String(r.decision_type ?? '') === 'fight_order')) break;
        run.execute(d);
        break;
      }
      case 'exec_suggestion': run.execute(suggest('setup')); break;
      case 'accept': {
        // the card's Accept (AIPlayer.accept_suggestion), then the frame ScenarioRunner awaits
        const d = suggest('setup');
        const last = out[out.length - 1];
        last.accept = acceptSuggestion(acceptDriverFor(drv, { isAi: (p) => seats[p] === 'AI' }), d, last.meta);
        drv.drainDeferred();
        run.endOfFrame();
        break;
      }
      case 'begin_other': {
        const t = String(op[1]);
        const picked = String(suggest('setup').actor_unit_id ?? '');
        let uid = '';
        for (const a of availableActions(run.ctx, state)) {
          if (String(a.type ?? '') !== t) continue;
          const u = String(a.actor_unit_id ?? '');
          if (uid === '' || u !== picked) {
            uid = u;
            if (u !== picked) break;
          }
        }
        let r = run.execute({ type: t, actor_unit_id: uid });
        if ((state.phase_state as Dict)?.movement?._awaiting_reroll_decision === true) r = run.execute({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid });
        assert.equal(r.success, true, `${id}: ${t} ${uid}`);
        break;
      }
      default: throw new Error(`unknown op ${op[0]}`);
    }
  }
  suggest('K');
  assert.equal(k, c.rows.length, `${id}: Godot asked ${c.rows.length} suggestions, TS ${k}`);
  return { rows: out };
}

/**
 * Strict expected failures: a case listed here must fail at the given row (an engine gap outside
 * @w40k/ai, with its owner); when the engine is fixed it passes, this test fails, and the entry
 * is removed.
 */
const EXPECTED_FAIL: Record<string, { row: number; what: RegExp; cause: string }> = {};

for (const [id, c] of Object.entries(GOLDENS.cases)) {
  test(`suggestion golden: ${id} (${typeof c.source === 'string' ? c.source : String(c.source.fixture)})`, () => {
    const check = (): void => {
      const { rows } = play(id, c);
      rows.forEach(({ row, hash, hashAfter, decision, meta, accept }, i) => {
        const at = `${id} row ${i} (${row.tag})`;
        assert.equal(hash >>> 0 === row.state_hash >>> 0 ? hash >>> 0 : stampedHash(hashSource.get(row)!) >>> 0, row.state_hash >>> 0, `${at}: state hash at the call (the setup reached Godot's board)`);
        assert.equal(hashAfter, hash, `${at}: the suggestion changed the state`);
        assert.deepEqual(godot(meta), golden(row.meta), `${at}: meta`);
        if (process.env.W40K_SUGGESTION_DIFF) for (const d of diffPaths(godot(decision), golden(row.decision), 'decision').slice(0, 40)) console.log(`${at}: ${d}`);
        assert.deepEqual(godot(decision), golden(row.decision), `${at}: decision`);
        if (row.accept_result !== undefined) assert.deepEqual(godot(accept), golden(row.accept_result), `${at}: accept result`);
      });
    };
    const xf = EXPECTED_FAIL[id];
    if (xf === undefined) return check();
    assert.throws(check, (e: Error) => e.message.startsWith(`${id} row ${xf.row} `) && xf.what.test(e.message.split('\n')[0]),
      `${id}: expected to fail at row ${xf.row} (${xf.cause}); it now passes or fails elsewhere: update EXPECTED_FAIL`);
  });
}
