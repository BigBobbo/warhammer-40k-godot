// Ork shooting stratagems' EFFECTS on the attacks they modify (session Z3, Orks / Custodes SHOOTING +
// COMMAND rule-effect parity): the goldens of 40k/tools/parity/export_shooting_effects_goldens.gd —
// Godot's real ShootingPhase on the Orks 11e test saves (Y6's live oracle, subclassed), each stratagem
// USED on the shooter (CLOSE-RANGE DAKKA, KUSTOM / GLOWIN' / NEVER ENOUGH DAKKA, VINDICTIVE ARTILLERISTS'
// three options, DAKKASTORM, LONG, UNCONTROLLED BURSTS) or on the unit shot at (HULKING BRUTES and its
// all-ranged option, SPEEDIEST FREEKS), the same shot with the window DECLINED, and VINDICTIVE
// ARTILLERISTS used without an option (refused). The engine replays every action Godot ran and must
// reproduce every digest exactly (test/support/shooting-oracle.ts): the dice blocks (thresholds, rolls,
// re-rolls, successes, criticals, AP), wounds and casualties, flags, CP, windows and the RNG counter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runCase } from './support/shooting-oracle.ts';

type Obj = { [k: string]: any };
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-shooting-effects-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const CASES = GOLDENS.cases as Obj[];

const dice = (c: Obj): Obj[] => (c.steps as Obj[]).flatMap((s) => s.digest.dice as Obj[]);
const byName = (n: string): Obj => CASES.find((c) => c.name === n)!;
const used = (c: Obj, key: string): Obj | undefined => (c.steps as Obj[]).find((s) => /^USE_(WINDOW|REACTIVE)_STRATAGEM$/.test(s.action.type) && String(s.action.stratagem_id).includes(key) && s.success);
const refused = (c: Obj, key: string): boolean => (c.steps as Obj[]).some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && !s.success);
const declinedAny = (c: Obj): boolean => (c.steps as Obj[]).some((s) => /^DECLINE_(WINDOW|REACTIVE)_STRATAGEM$/.test(s.action.type) && s.success);
const sameDice = (a: Obj, b: Obj): boolean => JSON.stringify(dice(a)) === JSON.stringify(dice(b));

test('the Godot shooting-effects goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-shooting-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.equal(CASES.length, 20);
});

// What each case exists for, checked on Godot's own record (the effect shows in the dice where this seed lets it).
const EXPECT: { [name: string]: (c: Obj) => boolean } = {
  close_range_dakka: (c) => used(c, 'close_range_dakka') !== undefined && !sameDice(c, byName('close_range_dakka_declined')),
  kustom_dakka: (c) => used(c, 'kustom_dakka') !== undefined && !sameDice(c, byName('kustom_dakka_declined')),
  glowin_dakka: (c) => used(c, 'glowin_dakka') !== undefined && dice(c).some((d) => d.context === 'save_roll' && d.ap === -1),
  never_enough_dakka: (c) => used(c, 'never_enough_dakka') !== undefined,
  vindictive_artillerists_lethal_hits: (c) => used(c, 'vindictive_artillerists')?.action.context?.variant_id === 'lethal_hits' && !sameDice(c, byName('vindictive_artillerists_declined')),
  vindictive_artillerists_sustained_hits: (c) => used(c, 'vindictive_artillerists')?.action.context?.variant_id === 'sustained_hits',
  vindictive_artillerists_overcharge: (c) => used(c, 'vindictive_artillerists')?.action.context?.variant_id === 'overcharge',
  vindictive_artillerists_no_option: (c) => refused(c, 'vindictive_artillerists') && declinedAny(c) && sameDice(c, byName('vindictive_artillerists_declined')),
  dakkastorm: (c) => used(c, 'dakkastorm') !== undefined,
  long_uncontrolled_bursts: (c) => used(c, 'long_uncontrolled_bursts') !== undefined,
  hulking_brutes: (c) => used(c, 'hulking_brutes') !== undefined,
  hulking_brutes_all_ranged: (c) => used(c, 'hulking_brutes')?.action.context?.variant_id === 'all_ranged' && !sameDice(c, byName('hulking_brutes_declined')),
  speediest_freeks: (c) => used(c, 'speediest_freeks') !== undefined && dice(c).some((d) => String(d.threshold).includes('fails on 1-3')),
};

test('every golden case exercises its feature (Godot ran it)', () => {
  for (const c of CASES) {
    const name = String(c.name);
    const check = name.endsWith('_declined') ? declinedAny : EXPECT[name];
    assert.ok(check !== undefined, `no expectation for case ${name}`);
    assert.ok(check(c), `${name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${name}: the Shooting phase completed in Godot`);
  }
});

for (const c of CASES) {
  test(`Godot ShootingPhase effects golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}
