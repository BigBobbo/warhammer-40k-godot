// The Army Builder offers an enhancement to exactly the bearers the game accepts (session AI2).
//
// Oracle: Godot's army-load verdict in web/packages/engine/test/fixtures/
// godot-enhancement-bearer-goldens.json.gz (40k/tools/parity/export_enhancement_bearer_goldens.gd):
// every codex enhancement of the Orks and Adeptus Custodes detachments, alone on every pool unit (each
// datasheet the builder exports for the faction + the units of the repo's army files), loaded by
// ArmyListManager.load_army_list; `problem` is the bearer check the load-time validator applies
// (OrkEnhancements11e for codex Ork detachments, else EnhancementRules11e): "" = accepted.
// Here each pair is rebuilt in the builder (faction, the enhancement's detachment, the unit's
// datasheet by name) and store.enhancementChoices must mark it eligible exactly when Godot accepts it.
// The engine side of the same golden (the web game's army load) is
// web/packages/engine/test/enhancement-bearer-goldens.test.ts.
//
// Run: node --test web/apps/builder/tests/enhancement-bearer-godot.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const S = await import('@w40k/builder-core/store');
const R = await import('@w40k/builder-core/enhancement-rules');

const golden = JSON.parse(gunzipSync(readFileSync(new URL('../../../packages/engine/test/fixtures/godot-enhancement-bearer-goldens.json.gz', import.meta.url))).toString());
const fold = (s) => String(s).replace(/[‘’]/g, "'");
/** The builder datasheet a pool unit is: the codex datasheet of that name, else a pre-codex one (old lists). */
function datasheet(fid, name) {
  const all = (S.dc.RAW_DATA.units ?? []).filter((u) => u.faction_id === fid && fold(u.name) === fold(name));
  return all.find((u) => !u.superseded_by_codex) ?? all[0] ?? null;
}

test('enhancement offers match Godot\'s army-load bearer verdict (Orks + Custodes codex enhancements x unit pool)', () => {
  const diffs = new Set();
  const unmapped = new Set();
  const cache = new Map();
  let compared = 0;
  let refused = 0;
  for (const pr of golden.pairs) {
    const e = golden.enhancements[pr.e];
    const p = golden.pool[e.faction][pr.u];
    const raw = datasheet(e.faction, p.name);
    if (!raw) {
      unmapped.add(`${e.faction}: ${p.name} (${p.file})`);
      continue;
    }
    const key = `${e.detachment_id}|${raw.id}|${e.id}`;
    if (!cache.has(key)) {
      S.resetRoster();
      S.setFaction(e.faction);
      S.setDetachment(e.detachment_id);
      S.addUnit(raw.id);
      cache.set(key, S.enhancementChoices(0).find((c) => c.id === e.id) ?? null);
    }
    const c = cache.get(key);
    compared++;
    const godotOk = pr.problem === '';
    if (!godotOk) refused++;
    if (!c) diffs.add(`${e.name} [${e.detachment}] is not offered at all for ${p.name}`);
    else if (c.eligible !== godotOk) {
      diffs.add(`${e.name} [${e.detachment}] on ${p.name} (${p.file}): builder ${c.eligible ? 'offers it' : `refuses (${c.reason})`}, Godot ${godotOk ? 'accepts' : `refuses (${pr.problem})`}`);
    }
  }
  assert.deepEqual([...unmapped], [], 'every pool unit is a builder datasheet');
  assert.ok(golden.enhancements.length === 67 && compared > 4000, `scope: ${compared} pairs`);
  assert.ok(refused > 0 && refused < compared, 'legal and illegal bearers');
  assert.deepEqual([...diffs], []);
});

test('an "(excluding X models)" restriction is read like "(excluding X units)" (Supa-glowy Fing)', () => {
  const rec = { rules_text: 'Orks Infantry model only (excluding Weirdboy models). This model’s ranged attacks have: [Devastating Wounds].' };
  assert.deepEqual(R.parseRestriction(rec), { phrase: 'Orks Infantry', scope: 'model', excluding: 'Weirdboy' });
  assert.equal(R.canBear(rec, { name: 'Weirdboy', keywords: ['Orks', 'Infantry', 'Character', 'Psyker', 'Weirdboy'] }).ok, false);
  assert.equal(R.canBear(rec, { name: 'Big Mek', keywords: ['Orks', 'Infantry', 'Character', 'Big Mek'] }).ok, true);
  assert.equal(R.canBear(rec, { name: 'Deffkilla Wartrike', keywords: ['Orks', 'Mounted', 'Character', 'Speed Freeks'] }).ok, false);
});
