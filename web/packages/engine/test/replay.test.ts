// The replayer (src/replay/) on recorded Godot games.
//
//   * engine mode: the ported setup phases (checklist 2.9) replay deployment
//     hash-exact; the game stops where Godot's Ork codex writes hidden state
//     (REDEPLOYMENT entry), or, assisted with those recorded writes, at COMMAND
//     (not ported).
//   * recorded mode: Godot's own phase writes replayed inside the REAL core
//     (pipeline, phase machine, turn order, phase log, game end): a whole
//     876-action game must hit every Godot hash (per action, per phase change, final),
//     from the diff goldens and from bundle v2 (there with the extended hash too).
//     The 17 batch bundles: test/replay-recorded-batch.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createContext, PhaseRegistry, seatsFromState } from '../src/core/index.ts';
import { Phase } from '../src/state/schema.ts';
import { engineContextFor, engineRegistry, formatReport, fromBundle, fromDiffGoldens, machineOwnedNet, recordedContext, recordedPathAssist, replay, residualAssist } from '../src/replay/index.ts';
import { CodexHooks } from '../src/codex/index.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';

type Obj = { [key: string]: any };

const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const read = (name: string): Obj => JSON.parse(gunzipSync(readFileSync(fixture(name))).toString('utf8'));
const BUNDLE = read('replay-bundle-asym-1001.json.gz');
const GOLD = read('godot-diff-goldens-asym-1001.json.gz');

/** The committed bundle read as format 1 (no diffs): fromBundle ignores every v2 field. */
const BUNDLE_V1 = { ...BUNDLE, version: 1 };


/** The engine reaches COMMAND (2.11): the secondary deck runs (Y1, 2.10); the entry stops at the 11e primary half (2.10, not shipped). */
// The COMMAND entry runs the real 2.10 missions (Y1) and hits Godot's hash point; with the Ork codex
// (item 3.2) merged, the unrecorded END_COMMAND and the whole first MOVEMENT phase (actions 30-99) replay
// hash-exact too, and the replay stops entering SHOOTING (no ported handler yet).
// With FIGHT (2.15) and SCORING merged too: the diff goldens (no recorded AI window decisions) enter FIGHT and
// stop in the inferred END_FIGHT at the fight_phase_end stratagem window (an AI decision they do not carry);
// the bundle (decisions recorded) plays on into battle round 2, through P2's USE_UNLEASH_THE_LIONS (Custodes
// stratagems, Z4) to action 454, and stops entering P1's COMMAND of round 4 on the EXTENDED hash only:
// mission_manager.control_at_turn_start["1"] holds the same three objectives in another order (engine: board
// order, obj_home_1, obj_nml_1, obj_center; Godot: obj_center, obj_home_1, obj_nml_1 = the fixture save's
// alphabetical objective_control_state order). MissionManager._get_controlled_objectives walks
// objective_control_state in Godot's live dict order, which objectiveControlKeysInGodotOrder (Y1) takes to be
// the board order; in this game Godot's order is the save's. (Walking the save order instead reaches action
// 724 here but breaks the codex-free COMMAND segments: Y1 to settle with a Godot probe.) The main hash stays
// exact: without the extended check the run reaches action 724 (an AI secondary-card answer, AI4).
const FIGHT_END_WINDOW_STOP = /AIDecisionMaker\.decide_window_stratagem \(set ctx\.windowDecider\) — fight_phase_end for P1 \(in the unrecorded END_FIGHT inferred after action 109 \(SKIP_CHARGE\) \+ unrecorded END_CHARGE\)/;
const OBJECTIVE_ORDER_STOP = /^extended hash \(board, managers\) after entering COMMAND/;
const BEACON_STOP = /unported rule \(4 AI \(session AI4\)\): AIPlayer\._on_secondary_requires_interaction — beacon \(drawer_selects_unit\) drawn by P2/;

test('sources: bundle v1, bundle v2 and diff goldens normalize to the same game (actions, phase changes, hashes)', () => {
  const a = fromBundle(BUNDLE_V1, 'bundle v1');
  const v2 = fromBundle(BUNDLE, 'bundle v2');
  const b = fromDiffGoldens(GOLD, 'gold');
  assert.equal(a.hasRecordedDiffs, false);
  assert.equal(v2.hasRecordedDiffs, true);
  assert.equal(b.hasRecordedDiffs, true);
  assert.equal(a.initialHash, b.initialHash);
  assert.equal(v2.initialHash, b.initialHash);
  const sig = (s: typeof a): string[] => s.steps.filter((x) => x.kind !== 'tail').map((x) => `${x.kind}:${x.action?.type ?? x.phase}:${x.hashAfter}`);
  assert.deepEqual(sig(a), sig(b));
  assert.deepEqual(sig(v2), sig(b));
  // v2: the phase result (_replay_diffs) is a recorded batch, never part of the dispatched action.
  const acts = v2.steps.filter((x) => x.kind === 'action');
  assert.ok(acts.every((x) => x.action && !('_replay_diffs' in x.action)));
  assert.ok(acts.every((x) => x.batches?.map((bt) => bt.src).join() === 'replay_diffs,unrecorded_diffs'));
  assert.ok(acts.every((x) => typeof x.extendedHashAfter === 'number'));
  assert.equal(v2.initialExtendedHash, BUNDLE.initial_extended_state_hash);
});

test('engine mode: setup phases replay hash-exact through REDEPLOYMENT entry with the Ork codex hooks (Waaagh! Effigy)', () => {
  // Diff goldens (GameState hash only): every setup action and phase change through the COMMAND (2.11) entry (real 2.10 missions),
  // then COMMAND and the first MOVEMENT phase (Ork codex, item 3.2), SHOOTING (2.13, unrecorded END_SHOOTING),
  // CHARGE (unrecorded END_CHARGE) and the FIGHT entry (2.15), up to the fight_phase_end window.
  const gold = fromDiffGoldens(GOLD, 'gold');
  const g = replay(gold, { mode: 'engine', ctx: engineContextFor(gold), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
  assert.equal(g.actionsReplayed, 110, formatReport(g));
  assert.equal(g.phaseChangesMatched, 9);
  assert.equal(g.stop?.reason, 'unported_rule');
  assert.equal(g.stop?.phase, Phase.FIGHT);
  assert.match(g.stop!.detail, FIGHT_END_WINDOW_STOP);
  // Bundle v2 (both hashes): the codex modules (Waaagh! Effigy) and the mission core's
  // phase_completed listener (objective control) make every hidden write Godot made, so the
  // bundle enters COMMAND (real 2.10 missions) with the main hash, RNG counter and extended hash exact.
  const source = fromBundle(BUNDLE, 'bundle');
  const r = replay(source, { mode: 'engine', ctx: engineContextFor(source), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
  assert.equal(r.status, 'stopped');
  // DEPLOY_UNIT x22 + PLACE_IN_RESERVES x6 + ROLL_OFF_FIRST_TURN + CONFIRM_FIRST_TURN (actions 0-29),
  // then COMMAND (DECLINE_COMMAND_REROLL) and MOVEMENT (actions 30-99), SHOOTING and CHARGE (actions 100-109),
  // FIGHT and SCORING of P1's turn, P2's whole turn, round 2 (P2's USE_UNLEASH_THE_LIONS, Z4) and on to action
  // 454: the extended hash entering P1's COMMAND of round 4 (the objective order, see OBJECTIVE_ORDER_STOP).
  assert.equal(r.actionsReplayed, 455, formatReport(r));
  assert.equal(r.phaseChangesMatched, 34);
  assert.equal(r.stop?.reason, 'hash_mismatch');
  assert.equal(r.stop?.index, 454);
  assert.match(r.stop!.detail, OBJECTIVE_ORDER_STOP);
  assert.equal(r.totalActions, 876);
  assert.equal(r.actionTypes.DEPLOY_UNIT, 22);
  // Taking objective control from Godot's recording instead changes nothing: the engine already wrote it.
  const assist = recordedPathAssist(source, ['mission_manager.objective_control_state']);
  const a = replay(source, { mode: 'engine', ctx: engineContextFor(source), beforeAction: (s) => void applyTokenLoadoutStamping(s), atHashPoint: (s, st) => assist.apply(s, st) });
  assert.equal(a.actionsReplayed, 455, formatReport(a));
  assert.equal(a.phaseChangesMatched, 34);
  assert.match(a.stop!.detail, OBJECTIVE_ORDER_STOP);
  // Without the codex modules the state hash itself differs on REDEPLOYMENT entry (the Waaagh! Effigy flags).
  const bare = replay(gold, { mode: 'engine', ctx: engineContextFor(gold, { codex: new CodexHooks() }), beforeAction: (s) => void applyTokenLoadoutStamping(s) });
  assert.equal(bare.actionsReplayed, 27, formatReport(bare));
  assert.equal(bare.stop?.reason, 'hash_mismatch');
  assert.match(bare.stop!.detail, /^after entering REDEPLOYMENT/);
});

test('engine mode without the token loadout stamping stops at action 1 (Godot UI writes into hashed state)', () => {
  const source = fromBundle(BUNDLE, 'bundle');
  const r = replay(source, { mode: 'engine', ctx: engineContextFor(source) });
  assert.equal(r.actionsReplayed, 1);
  assert.deepEqual({ index: r.stop?.index, actionType: r.stop?.actionType, reason: r.stop?.reason }, { index: 1, actionType: 'PLACE_IN_RESERVES', reason: 'hash_mismatch' });
});

test('engine mode, assisted with the recorded codex writes: every setup action and phase change up to COMMAND', () => {
  const source = fromBundle(BUNDLE, 'bundle');
  // The assist comes from the diff goldens: GameState writes only. That is enough for the
  // bundle-v2 extended hash too (the Ork hook writes no manager state; the mission
  // manager's objective control comes from the engine's own phase_completed listener),
  // so the run is the same with the extended check on and off.
  const run = (checkExtendedHash: boolean) => {
    const a = residualAssist(source, fromDiffGoldens(GOLD, 'gold'));
    return { a, r: replay(source, { mode: 'engine', ctx: engineContextFor(source), beforeAction: (s) => void applyTokenLoadoutStamping(s), atHashPoint: (s, st) => a.apply(s, st), checkExtendedHash }) };
  };
  const strict = run(true).r;
  // With the extended check: the objective-order stop at action 454 (OBJECTIVE_ORDER_STOP).
  assert.equal(strict.stop?.reason, 'hash_mismatch', formatReport(strict));
  assert.equal(strict.actionsReplayed, 455, formatReport(strict));
  assert.equal(strict.phaseChangesMatched, 34);
  assert.match(strict.stop!.detail, OBJECTIVE_ORDER_STOP);
  const { a: assist, r } = run(false);
  // actions 0-29 (deployment, ROLL_OFF_FIRST_TURN, CONFIRM_FIRST_TURN); DEPLOYMENT, REDEPLOYMENT,
  // FIRST_TURN_ROLLOFF (RNG counter 1 checked), SCOUT, then every phase of battle rounds 1-4 and round 5 up to
  // action 724 (USE_UNLEASH_THE_LIONS at 264 included, Z4); stops at P2's REPLACE_SECONDARY_MISSION drawing
  // BEACON, whose drawer_selects_unit answer is the AI's (AI4's responder, not installed in this context).
  assert.equal(r.actionsReplayed, 724, formatReport(r));
  assert.equal(r.phaseChangesMatched, 53);
  assert.equal(r.stop?.reason, 'unported_rule');
  assert.equal(r.stop?.actionType, 'REPLACE_SECONDARY_MISSION');
  assert.match(r.stop!.detail, BEACON_STOP);
  // the only hidden write Godot recorded: OrkAbilities11e.on_phase_transition -> _apply_permanent_states
  // (Waaagh! Effigy); the engine's Ork hook now makes the same write, so applying it changes nothing
  assert.equal(assist.log[0].phase, Phase.REDEPLOYMENT);
  // Reaching the COMMAND hash point now (real 2.10 missions), the assist also supplies the Ork battleline
  // grant (OrkArmyRules11e, item 3.2) written in COMMAND; nothing else.
  // Past COMMAND (SHOOTING 2.13 and CHARGE ported), the goldens' residual also holds Godot's SHOOTING entry
  // in_engagement refresh and the CHARGE entry clearing Advance-and-Shoot; the unassisted run above is
  // hash-exact through both, so the engine makes those writes itself and the assist changes nothing there.
  // Through round 2 (FIGHT and SCORING ported) the same holds for the residual at the later SHOOTING / CHARGE
  // entries, the next COMMAND and the SCORING entry: the unassisted run reaches action 264 too.
  assert.deepEqual(assist.log.slice(0, 9).map((l) => l.phase), [Phase.REDEPLOYMENT, Phase.COMMAND, Phase.SHOOTING, Phase.CHARGE, Phase.CHARGE, Phase.COMMAND, Phase.SHOOTING, Phase.CHARGE, Phase.SCORING]);
  // Rounds 3-5 (to action 724) add the same kinds of residual (the later phase entries); the unassisted
  // run without the extended check reaches the same stop, so the engine makes those writes itself too.
  const bare = replay(source, { mode: 'engine', ctx: engineContextFor(source), beforeAction: (s) => void applyTokenLoadoutStamping(s), checkExtendedHash: false });
  assert.equal(bare.actionsReplayed, 724, formatReport(bare));
  assert.equal(bare.phaseChangesMatched, 53);
  assert.match(bare.stop!.detail, BEACON_STOP);
  assert.deepEqual([...new Set(assist.log[0].ops.map((o) => o.segs[1]))], ['U_STOMPA_A']);
});

test('engine mode: a handler without the action type stops with unported_action', () => {
  const source = fromBundle(BUNDLE, 'bundle');
  const deploy = { phase: Phase.DEPLOYMENT, actionTypes: new Set<string>(['PLACE_IN_RESERVES']), validate: () => ({ valid: true }), process: () => ({ success: true }) };
  const ctx = createContext({ registry: new PhaseRegistry([deploy]), seats: seatsFromState(source.initialState) });
  const r = replay(source, { mode: 'engine', ctx });
  assert.equal(r.stop?.reason, 'unported_action');
  assert.equal(r.stop?.actionType, 'DEPLOY_UNIT');
});

test('recorded mode: the real core replays the whole Godot game hash for hash', (t) => {
  const r = replay(fromDiffGoldens(GOLD, 'gold'), { mode: 'recorded' });
  t.diagnostic(formatReport(r));
  assert.equal(r.stop, null, formatReport(r));
  assert.equal(r.actionsReplayed, 876);
  assert.equal(r.phaseChangesMatched, 64);
});

test('recorded mode needs recorded diffs', () => {
  assert.throws(() => replay(fromBundle(BUNDLE_V1, 'bundle'), { mode: 'recorded' }), /recorded diffs/);
});

test('a registry missing one phase replays up to that phase and stops at its first action', () => {
  const source = fromDiffGoldens(GOLD, 'gold');
  const { ctx } = recordedContext(source);
  const partial = new PhaseRegistry(ctx.registry.phases().filter((p) => p !== Phase.SHOOTING).map((p) => ctx.registry.get(p)!));
  const r = replay(source, { mode: 'engine', ctx: { ...ctx, registry: partial } });
  assert.equal(r.stop?.reason, 'no_handler');
  assert.equal(r.stop?.phase, Phase.SHOOTING);
  // Godot first enters SHOOTING after some action; the replay stops at the next action.
  const entry = source.steps.find((s) => s.kind === 'phase' && s.phase === Phase.SHOOTING)!;
  const next = source.steps.slice(entry.step).find((s) => s.kind === 'action')!;
  assert.equal(r.stop?.index, next.actionIndex);
  assert.equal(r.actionsReplayed, next.actionIndex);
  assert.match(r.stop?.detail ?? '', /no handler to enter SHOOTING/);
});

test('a wrong recorded write is caught at the step it happens', () => {
  const g = structuredClone(GOLD);
  const s = g.steps.find((x: Obj) => x.kind === 'action' && x.action.type === 'SHOOT');
  const b = s.batches.find((x: Obj) => x.changes.length > 0);
  b.changes.push({ op: 'set', path: 'players.2.cp', value: 99 });
  const r = replay(fromDiffGoldens(g, 'tampered'), { mode: 'recorded' });
  assert.equal(r.stop?.reason, 'hash_mismatch');
  assert.equal(r.stop?.index, s.action_index);
});

test('recorded mode on bundle v2: the real core replays the whole game, state and extended hash for hash', (t) => {
  const r = replay(fromBundle(BUNDLE, 'v2'), { mode: 'recorded' });
  t.diagnostic(formatReport(r));
  assert.equal(r.stop, null, formatReport(r));
  assert.equal(r.actionsReplayed, 876);
  assert.equal(r.phaseChangesMatched, 64);
});

test('bundle v2: the core regenerates the stripped writes (meta.phase, meta.active_player); the rest is checked', () => {
  // machineOwnedNet: the core's own writes in a NET diff list.
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.phase', value: 2 }, false), true);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.active_player', value: 2 }, false), true);
  assert.equal(machineOwnedNet({ op: 'remove', path: 'units.U_A.flags.embarked_this_phase' }, false), true);
  assert.equal(machineOwnedNet({ op: 'remove', path: 'units.U_A.flags.has_shot' }, false), false);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.winner', value: 1 }, false), false);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.winner', value: 1 }, true), true);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.battle_round', value: 2 }, false), false);
  // ScoutPhase sets meta.active_player itself; the core never does during SCOUT (only when it completes).
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.active_player', value: 1 }, false, Phase.SCOUT), false);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.phase', value: 4 }, false, Phase.SCOUT), true);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.active_player', value: 1 }, false, Phase.COMMAND), true);

  // Garbage in every stripped write changes nothing: the core wrote the real values.
  const g = structuredClone(BUNDLE);
  let poisoned = 0;
  for (const e of g.phase_events) for (const c of e.state_diffs) if (c.path === 'meta.phase') (c.value = 99), poisoned++;
  for (const a of g.actions) for (const c of a.unrecorded_diffs) if (c.path === 'meta.active_player') (c.value = 7), poisoned++;
  assert.ok(poisoned > 60, `only ${poisoned} stripped writes`);
  const ok = replay(fromBundle(g, 'poisoned-stripped'), { mode: 'recorded', maxActions: 120 });
  assert.equal(ok.stop, null, formatReport(ok));

  // A wrong write the phases own is caught where it lands, by the extended hash when the state hash cannot see it.
  const h = structuredClone(BUNDLE);
  const k = h.actions.findIndex((a: Obj) => a.unrecorded_diffs.some((c: Obj) => c.path.startsWith('mission_manager.')));
  assert.ok(k > 0);
  h.actions[k].unrecorded_diffs.push({ op: 'set', path: 'mission_manager.tampered', value: 1 });
  const bad = replay(fromBundle(h, 'tampered-manager'), { mode: 'recorded' });
  assert.equal(bad.stop?.reason, 'hash_mismatch');
  assert.equal(bad.stop?.index, k);
  assert.match(bad.stop?.detail ?? '', /extended hash/);
});

test('CLI prints one progress line per file and a summary', () => {
  const cli = fileURLToPath(new URL('../src/replay/cli.ts', import.meta.url));
  const out = execFileSync(process.execPath, [cli, fileURLToPath(fixture('replay-bundle-asym-1001.json.gz')), fileURLToPath(fixture('godot-diff-goldens-asym-1001.json.gz'))], { encoding: 'utf8' });
  const lines = out.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^replay-bundle-asym-1001\.json\.gz \[engine, w40k-replay-bundle v2\]: 455\/876 actions, 34 phase changes.* at action 454 - in COMMAND \(6\): hash_mismatch: extended hash \(board, managers\) after entering COMMAND/);
  assert.match(lines[1], /^godot-diff-goldens-asym-1001\.json\.gz .*: 110\/876 actions, 9 phase changes.* in FIGHT \(10\): unported_rule: unported rule \(4 AI\): AIDecisionMaker\.decide_window_stratagem .* fight_phase_end for P1/);
  assert.match(lines[2], /2 files: 0 complete, 2 stopped/);
  const json = JSON.parse(execFileSync(process.execPath, [cli, '--mode=recorded', '--json', fileURLToPath(fixture('godot-diff-goldens-asym-1001.json.gz'))], { encoding: 'utf8' }));
  assert.equal(json[0].status, 'complete');
});
