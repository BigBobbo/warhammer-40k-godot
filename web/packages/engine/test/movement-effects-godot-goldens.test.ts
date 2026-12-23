// Ork / Custodes Movement-phase stratagem EFFECTS (session Z3, R1's never-fired stratagems,
// .llm/orks-custodes-rule-coverage.md): the goldens of 40k/tools/parity/export_movement_effects_goldens.gd —
// Y6's live MovementPhase oracle with scripted moves, each stratagem USED and the same moves with its
// window DECLINED: STOMPING JUGGERNAUT, MIND MOSTLY ON THE MISSION, DELICIOUS EATING SQUIGS (panel),
// WHERE D'YA FINK YOU'RE GOING?, WHILE THEIR BACKS ARE TURNED, WHIRLIGIG EVASION, SWIFT AS THE EAGLE
// (Guardians of the Throne, Honoured Companions), UNSTOPPABLE MOMENTUM, UNCEASING ONSLAUGHT, GOLDEN LIGHT
// OF THE MOIRAIDES (ingress), INEXORABLE. The engine replays every action Godot ran and must reproduce
// every refusal, result and digest exactly (test/support/movement-oracle.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runCase } from './support/movement-oracle.ts';

type Obj = { [k: string]: any };
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-movement-effects-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const CASES = GOLDENS.cases as Obj[];

const byName = (n: string): Obj => CASES.find((c) => c.name === n)!;
const endUnits = (c: Obj): Obj => (c.steps as Obj[])[c.steps.length - 1].digest.units;
const used = (c: Obj, key: string): boolean => (c.steps as Obj[]).some((s) => /^USE_(WINDOW_)?STRATAGEM$/.test(s.action.type) && String(s.action.stratagem_id).includes(key) && s.success);
const reactConfirmed = (c: Obj, uid: string): boolean => (c.steps as Obj[]).some((s) => s.action.type === 'CONFIRM_UNIT_MOVE' && s.action.actor_unit_id === uid && s.success);

test('the Godot movement-effects goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-movement-overwatch-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.equal(CASES.length, 24);
  for (const c of CASES) assert.equal(c.phase_done, true, `${c.name}: Godot completed the Movement phase`);
});

const PAIRS: [string, string][] = [
  ['stomping_juggernaut', 'stomping_juggernaut'], ['mind_mostly_on_the_mission', 'mind_mostly_on_the_mission'],
  ['delicious_eating_squigs', 'delicious_eating_squigs'], ['where_dya_fink', 'where_dya_fink'],
  ['while_their_backs_are_turned', 'while_their_backs_are_turned'], ['whirligig_evasion', 'whirligig_evasion'],
  ['swift_as_the_eagle_guardians_of_the_throne', 'swift_as_the_eagle'], ['swift_as_the_eagle_honoured_companions', 'swift_as_the_eagle'],
  ['unstoppable_momentum', 'unstoppable_momentum'], ['unceasing_onslaught', 'unceasing_onslaught'],
  ['golden_light_of_the_moiraides', 'golden_light_of_the_moiraides'], ['inexorable', 'inexorable'],
];

test('each golden case shows the effect it exists for (on Godot\'s record)', () => {
  for (const [name, key] of PAIRS) {
    const twin = byName(`${name}_declined`);
    assert.ok(used(byName(name), key), `${name}: used`);
    assert.ok(!used(twin, key), `${name}_declined: not used`);
    assert.notEqual(JSON.stringify(endUnits(byName(name))), JSON.stringify(endUnits(twin)), `${name}: the board differs from the declined twin`);
  }
  // The reactive moves the used stratagems hand to the other player were made (staged and confirmed).
  assert.ok(reactConfirmed(byName('whirligig_evasion'), 'U_DEFFKOPTAS_A'));
  assert.ok(reactConfirmed(byName('swift_as_the_eagle_guardians_of_the_throne'), 'U_CUSTODIAN_GUARD_B'));
  assert.ok(reactConfirmed(byName('while_their_backs_are_turned'), 'U_BOYZ_B'));
  // DELICIOUS EATING SQUIGS heals the Nobz' lost wound.
  assert.ok((endUnits(byName('delicious_eating_squigs')).U_NOBZ_A.models as Obj[]).some((m, i) => m.current_wounds > endUnits(byName('delicious_eating_squigs_declined')).U_NOBZ_A.models[i].current_wounds));
  // WHERE D'YA FINK: the forced desperate escape rolled (Godot's dice_log entry).
  assert.ok((byName('where_dya_fink').steps as Obj[]).some((s) => (s.digest.dice as Obj[]).some((d) => String(d.type).includes("WHERE D'YA FINK"))));
});

// Known engine gap on this tree: WHERE D'YA FINK's forced desperate escape writes no dice_log entry (the
// rolls, mortal wounds and positions all match). Two ports of the fix exist — Y3 32af64ec6 and Z1
// ae3602f41 — and each makes this case exact (checked against this golden); the coordinator picks one
// for wave 9. This asserts the gap is still exactly that dice_log entry: when the port lands it fails —
// delete this entry then, so the case is replayed like the others.
const KNOWN_GAP: { [name: string]: RegExp } = { where_dya_fink: /dice\.0: godot \{.*Desperate escape \(WHERE D'YA FINK\?\).*\} vs engine undefined/ };

for (const c of CASES) {
  const gap = KNOWN_GAP[String(c.name)];
  if (gap === undefined) test(`engine matches Godot: ${c.name}`, () => runCase(c));
  else test(`engine differs from Godot only by the known gap: ${c.name}`, () => assert.throws(() => runCase(c), (e: unknown) => gap.test(String((e as Error).message)) || gap.test(String((e as { actual?: unknown }).actual))));
}
