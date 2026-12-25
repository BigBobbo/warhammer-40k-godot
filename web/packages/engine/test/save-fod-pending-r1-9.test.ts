// R1-9: a model a fight-on-death roll keeps on the battlefield dies on save -> load.
// FightPhase._ork11e_fod_intercept (Ork Fight On Death / 'Ard as Nails, and the SW / SM / Custodes fight-on-death
// rules, which share it) rewrites the kill's alive=false to alive=true for a kept model while its damage write
// (current_wounds = 0) stands, and lists its index in the unit's flags.ork11e_fod_pending until its unit has fought or
// the phase ends (fodRemove). StateSerializer._validate_unit_data's other repair ("alive=true but current_wounds=0 ->
// alive=false", StateSerializer.gd:814-818, every deserialize_game_state) kills it on any save / load in that window.
// Godot does the same: a Godot defect, kept in the faithful profile, fixed behind meta.rules_profile { fixed: ['R1-9'] }.
// The states are Godot's own recordings (diff replay of the bundles), not hand-built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { loadSave, serializeGameState } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { fodRemove } from '../src/codex/orks/phases/fight.ts';
import { readFixture } from './support/stratagem-goldens.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped state
type Dict = { [k: string]: any };

/** Godot's recorded states after actions `at` (ascending) of a bundle. */
function statesAt(file: string, at: number[]): Dict[] {
  const b: Dict = readFixture(new URL(`./fixtures/${file}`, import.meta.url));
  const s: Dict = cloneValue(b.initial_snapshot);
  const out: Dict[] = [];
  let ei = 0;
  for (let ai = 0; ai <= at[at.length - 1]; ai++) {
    while (ei < b.phase_events.length && Number(b.phase_events[ei].after_action_index) === ai - 1) applyStateChanges(s, (b.phase_events[ei++].state_diffs ?? []) as unknown[]);
    applyStateChanges(s, (b.actions[ai].action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(s, (b.actions[ai].unrecorded_diffs ?? []) as unknown[]);
    if (at.includes(ai)) out.push(cloneValue(s));
  }
  return out;
}

/** The recorded diffs of actions from..to (phase events included), applied on `s`. */
function playRecorded(file: string, s: Dict, from: number, to: number): void {
  const b: Dict = readFixture(new URL(`./fixtures/${file}`, import.meta.url));
  for (let ai = from; ai <= to; ai++) {
    for (const ev of b.phase_events as Dict[]) if (Number(ev.after_action_index) === ai - 1) applyStateChanges(s, (ev.state_diffs ?? []) as unknown[]);
    applyStateChanges(s, (b.actions[ai].action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(s, (b.actions[ai].unrecorded_diffs ?? []) as unknown[]);
  }
}

const reload = (state: Dict, fixed: string[]): { state: Dict; repairs: string[]; warnings: string[] } => {
  const c = cloneValue(state);
  if (fixed.length > 0) c.meta.rules_profile = { fixed };
  else delete c.meta.rules_profile;
  const r = loadSave(serializeGameState(c as never, { codec: nodeGzipCodec }), { codec: nodeGzipCodec }) as unknown as { ok: boolean; state: Dict; repairs: string[]; warnings: string[]; error?: string };
  assert.equal(r.ok, true, r.error);
  return r;
};
/** Every unit's status, pending list and models' [alive, current_wounds] (a save rounds floats to 15 digits: positions differ). */
const lifeView = (s: Dict): Dict => Object.fromEntries(Object.entries(s.units as Dict).map(([id, u]: [string, Dict]) => [id, { status: u.status, pending: u.flags?.ork11e_fod_pending ?? null, models: (u.models as Dict[]).map((m) => [m.alive, m.current_wounds]) }]));
const alive = (s: Dict, uid: string): number => (s.units[uid].models as Dict[]).filter((m) => m.alive !== false).length;

const G124 = 'replay-coverage/g124_ovc_priority_assets_vs_reconnaissance_3_5124.json.gz';

test('R1-9 (Orks, g124 #367): the 8 Kommandos kept by Fight On Death are alive at 0 wounds in Godot\'s state', () => {
  const [s] = statesAt(G124, [367]);
  const k = s.units.U_KOMMANDOS_A;
  assert.equal(k.flags.ork11e_fod_pending.length, 8);
  for (const i of k.flags.ork11e_fod_pending) assert.deepEqual([k.models[i].alive, k.models[i].current_wounds], [true, 0], `model ${i}`);
  assert.equal(alive(s, 'U_KOMMANDOS_A'), 8);
});

test('R1-9 faithful (Godot): a save / load in the Fight On Death window kills them (8 -> 0)', () => {
  const [s] = statesAt(G124, [367]);
  const back = reload(s, []);
  assert.equal(alive(back.state, 'U_KOMMANDOS_A'), 0);
  assert.equal(back.repairs.filter((r) => /U_KOMMANDOS_A.*set alive=false \(0 wounds\)/.test(r)).length, 8, back.repairs.join('\n'));
});

test('R1-9 fixed: they stay alive across the load, and the Fight On Death roll still resolves as Godot recorded it', () => {
  const [s, godot372] = statesAt(G124, [367, 372]);
  const back = reload(s, ['R1-9']);
  assert.equal(alive(back.state, 'U_KOMMANDOS_A'), 8, 'all 8 stay');
  assert.deepEqual(lifeView(back.state), lifeView(s), 'every unit as saved (alive, wounds, pending)');
  assert.equal(back.repairs.filter((r) => /U_KOMMANDOS_A/.test(r)).length, 0, back.repairs.join('\n'));
  assert.equal(back.warnings.filter((w) => /U_KOMMANDOS_A.*kept alive \(fight-on-death pending\)/.test(w)).length, 8, back.warnings.join('\n'));
  // the engine's removal (FightPhase._ork11e_fod_remove, when the unit has fought / the phase ends) still finds them
  const rm = fodRemove(back.state, ['U_KOMMANDOS_A'], 'its unit has fought');
  assert.equal(rm.diffs.filter((d: Dict) => /^units\.U_KOMMANDOS_A\.models\.\d+\.alive$/.test(String(d.path)) && d.value === false).length, 8);
  // and the game goes on from the loaded state as Godot's did: its results #368..#372 reach its own units at #372
  playRecorded(G124, back.state, 368, 372);
  assert.deepEqual(lifeView(back.state), lifeView(godot372), 'after #372 every unit as in Godot\'s state (the kept Kommandos fought and were removed)');
  assert.equal(alive(back.state, 'U_KOMMANDOS_A'), 0);
});

test('R1-9 non-Ork user of the same pending list (Space Marines Chaplain, g59 #928): faithful kills it, fixed keeps it', () => {
  const file = 'replay-ai-parity/g59_wvm_disruption_vs_reconnaissance_3_5059.json.gz';
  const [s] = statesAt(file, [928]);
  assert.deepEqual(s.units.U_CHAPLAIN_A.flags.ork11e_fod_pending, [0]);
  assert.deepEqual([s.units.U_CHAPLAIN_A.models[0].alive, s.units.U_CHAPLAIN_A.models[0].current_wounds], [true, 0]);
  assert.equal(alive(reload(s, []).state, 'U_CHAPLAIN_A'), 0, 'faithful');
  assert.equal(alive(reload(s, ['R1-9']).state, 'U_CHAPLAIN_A'), 1, 'fixed');
});

test('R1-9 fixed: a model alive at 0 wounds that is NOT pending is still repaired to dead', () => {
  const [s] = statesAt(G124, [367]);
  const k = s.units.U_KOMMANDOS_A;
  const notPending = (k.models as Dict[]).map((_, i) => i).filter((i) => !k.flags.ork11e_fod_pending.includes(i));
  assert.ok(notPending.length > 0);
  const i = notPending[0];
  k.models[i].alive = true; // a hand-edited / corrupted save: alive with no wounds, no fight-on-death roll behind it
  k.models[i].current_wounds = 0;
  const back = reload(s, ['R1-9']);
  assert.equal(back.state.units.U_KOMMANDOS_A.models[i].alive, false);
  assert.equal(alive(back.state, 'U_KOMMANDOS_A'), 8, 'the 8 pending ones stay');
});
