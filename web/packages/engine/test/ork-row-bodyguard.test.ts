// Bodyguard (Codex: Orks 11e Boyz, Extra Leader Attachment): the unit accepts
// a SECOND leader-role character (cap 2); the 11e role slots otherwise allow
// one LEADER and one SUPPORT unit per bodyguard (19.01 / 24.22 / 24.34).
// Godot CharacterAttachmentManager.can_attach (CharacterAttachmentManager.gd:116,
// the check DeploymentController uses before attach_character); web
// src/rules/attachments.ts canAttach / attachCharacter. On ork11e_o34_active the
// Warboss already leads the Boyz; two more Warbosses are copies of it.
//
// Note (Godot behaviour, copied; GODOT DEFECT Z1-BG1, fixed behind the switch in
// test/ork-bodyguard-z1-bg1.test.ts): FormationsPhase._validate_declare_leader_attachment
// and the deployment ATTACH_CHARACTER_DEPLOYMENT check count one unit per role
// at 11e and never consult Bodyguard; only this manager check grants the cap of 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { attachCharacter, canAttach } from '../src/rules/attachments.ts';

type Dict = { [k: string]: any };
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });
const BOYZ = 'U_BOYZ_B';

function board(bodyguard: boolean): Dict {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  assert.deepEqual(s.units[BOYZ].attachment_data.attached_characters, ['U_WARBOSS_A'], 'fixture: the Warboss leads the Boyz');
  for (const id of ['U_WARBOSS_B', 'U_WARBOSS_C']) {
    const w = cloneValue(s.units.U_WARBOSS_A);
    w.id = id;
    w.attached_to = null;
    w.meta.is_warlord = false;
    s.units[id] = w;
  }
  if (bodyguard) s.units[BOYZ].meta.abilities.push({ name: 'Bodyguard', type: 'Datasheet', description: 'This unit can have two Leader units attached to it.' });
  return s;
}
const env = (s: Dict) => ({ ctx, state: s });

test('Bodyguard: a second LEADER attaches to the Boyz, a third is refused (cap 2); the SUPPORT slot stays open', () => {
  const s = board(true);
  const v2 = canAttach(env(s), 'U_WARBOSS_B', BOYZ);
  assert.deepEqual(v2, { valid: true }, 'a second Warboss may lead the Bodyguard Boyz');
  const w = attachCharacter(env(s), 'U_WARBOSS_B', BOYZ);
  assert.ok(w.diffs.length > 0, 'attach_character writes the attachment');
  applyChanges(s, w.diffs);
  assert.deepEqual(s.units[BOYZ].attachment_data.attached_characters, ['U_WARBOSS_A', 'U_WARBOSS_B']);
  assert.equal(s.units.U_WARBOSS_B.attached_to, BOYZ);
  const v3 = canAttach(env(s), 'U_WARBOSS_C', BOYZ);
  assert.deepEqual(v3, { valid: false, reason: 'Unit already has 2 attached leader units (Bodyguard limit)' }, 'a third leader is refused');
  assert.equal(attachCharacter(env(s), 'U_WARBOSS_C', BOYZ).diffs.length, 0, 'and attach_character writes nothing');
  assert.deepEqual(canAttach(env(s), 'U_WEIRDBOY_A', BOYZ), { valid: true }, 'the Weirdboy (Support) still takes the SUPPORT slot');
});

test('control: without Bodyguard the Boyz take one LEADER (19.01)', () => {
  const s = board(false);
  assert.deepEqual(canAttach(env(s), 'U_WARBOSS_B', BOYZ), { valid: false, reason: 'Unit already has an attached leader unit (19.01)' });
  assert.equal(attachCharacter(env(s), 'U_WARBOSS_B', BOYZ).diffs.length, 0);
  assert.deepEqual(canAttach(env(s), 'U_WEIRDBOY_A', BOYZ), { valid: true }, 'the SUPPORT slot is separate');
});
