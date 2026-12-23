// Ork / Custodes Fight-phase stratagem EFFECTS (session Z3, R1's never-fired stratagems,
// .llm/orks-custodes-rule-coverage.md): the goldens of 40k/tools/parity/export_fight_effects_goldens.gd —
// Y6's live FightPhase oracle with each stratagem USED and the same fight with its window DECLINED (same
// seed, same board): HIT 'EM HARDER, UNBRIDLED CARNAGE, MOW 'EM DOWN, CRAZED RAMPAGE, KEEP IT RUNNIN',
// BEARERS OF HIS LIGHT, SLAYERS OF NIGHTMARES, ANATHEMA BLADEMASTERY (lethal / sustained / refused without
// an option), LIGHTNING WRATH (a 4" pile-in accepted vs refused at the 3" cap), EMPEROR'S DOMAIN, HONOURED
// INTERRED (panel). The engine replays every action Godot ran and must reproduce every digest exactly
// (test/support/fight-oracle.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runCase } from './support/fight-oracle.ts';

type Obj = { [k: string]: any };
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-fight-effects-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
// Y6's base exporter appends its APPLY_MELEE_SAVES members case (checked by fight-godot-goldens.test.ts).
const CASES = (GOLDENS.cases as Obj[]).filter((c) => c.kind !== 'members');

const byName = (n: string): Obj => CASES.find((c) => c.name === n)!;
const endUnits = (c: Obj): Obj => (c.steps as Obj[])[c.steps.length - 1].digest.units;
const differs = (c: Obj, twin: string): boolean => JSON.stringify(endUnits(c)) !== JSON.stringify(endUnits(byName(twin)));
const used = (c: Obj, key: string): Obj | undefined => (c.steps as Obj[]).find((s) => /^USE_(WINDOW_)?STRATAGEM$/.test(s.action.type) && String(s.action.stratagem_id).includes(key) && s.success);
const refused = (c: Obj, key: string): boolean => (c.steps as Obj[]).some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && !s.success);
const noUse = (c: Obj): boolean => !(c.steps as Obj[]).some((s) => /^USE_(WINDOW_)?STRATAGEM$/.test(s.action.type) && s.success && /hit_em|carnage|mow_em|crazed|runnin|bearers|slayers|anathema|lightning|domain|interred/.test(String(s.action.stratagem_id)));
const pileIns = (c: Obj): boolean[] => (c.steps as Obj[]).filter((s) => s.action.type === 'PILE_IN').map((s) => s.success);

test('the Godot fight-effects goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-fight-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.equal(CASES.length, 24);
  for (const c of CASES) assert.equal(c.phase_done, true, `${c.name}: Godot completed the Fight phase`);
});

// What each case exists for, checked on Godot's record: used, and the board after the phase differs from the declined twin.
const PAIRS: [string, string, string][] = [
  ['hit_em_harder', 'hit_em_harder', 'hit_em_harder_declined'],
  ['unbridled_carnage', 'unbridled_carnage', 'unbridled_carnage_declined'],
  ['mow_em_down', 'mow_em_down', 'mow_em_down_declined'],
  ['crazed_rampage', 'crazed_rampage', 'crazed_rampage_declined'],
  ['keep_it_runnin', 'keep_it_runnin', 'keep_it_runnin_declined'],
  ['bearers_of_his_light', 'bearers_of_his_light', 'bearers_of_his_light_declined'],
  ['slayers_of_nightmares', 'slayers_of_nightmares', 'slayers_of_nightmares_declined'],
  ['anathema_blademastery_lethal_hits', 'anathema_blademastery', 'anathema_blademastery_declined'],
  ['anathema_blademastery_sustained_hits', 'anathema_blademastery', 'anathema_blademastery_declined'],
  ['lightning_wrath', 'lightning_wrath', 'lightning_wrath_declined'],
  ['emperors_domain', 'emperors_domain', 'emperors_domain_declined'],
  ['honoured_interred', 'honoured_interred', 'honoured_interred_declined'],
];

test('each golden case shows the effect it exists for (on Godot\'s record)', () => {
  for (const [name, key, twin] of PAIRS) {
    assert.ok(used(byName(name), key) !== undefined, `${name}: used`);
    assert.ok(differs(byName(name), twin), `${name}: the board differs from ${twin}`);
    assert.ok(noUse(byName(twin)), `${twin}: not used`);
  }
  assert.equal(used(byName('anathema_blademastery_lethal_hits'), 'anathema')?.action.context?.variant_id, 'lethal_hits');
  assert.equal(used(byName('anathema_blademastery_sustained_hits'), 'anathema')?.action.context?.variant_id, 'sustained_hits');
  assert.ok(refused(byName('anathema_blademastery_no_option'), 'anathema') && used(byName('anathema_blademastery_no_option'), 'anathema') !== undefined);
  // LIGHTNING WRATH: the 4" pile-in is accepted with it (D3+3 >= 4), refused at the 3" cap without (then 3").
  assert.equal(pileIns(byName('lightning_wrath'))[0], true);
  assert.deepEqual(pileIns(byName('lightning_wrath_declined')), [false, true]);
  // EMPEROR'S DOMAIN marks the unit; KEEP IT RUNNIN' embarks the Breaka Boyz (no position on the board).
  assert.ok((byName('emperors_domain').steps as Obj[]).some((s) => s.digest.units.U_CUSTODIAN_GUARD_A.flags.cus11e_emperors_domain === true));
  assert.ok((endUnits(byName('keep_it_runnin')).U_BREAKA_BOYZ_A.models as Obj[]).every((m) => m.position === null));
});

for (const c of CASES) test(`engine matches Godot: ${c.name}`, () => runCase(c));
