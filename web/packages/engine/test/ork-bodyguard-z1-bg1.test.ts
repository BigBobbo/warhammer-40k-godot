// GODOT DEFECT Z1-BG1 (.llm/defect-fix-plan.md): 11e Boyz with Bodyguard take TWO leader units
// (Codex: Orks, Extra Leader Attachment). Godot's CharacterAttachmentManager.can_attach grants the cap
// of 2 (test/ork-row-bodyguard.test.ts), but FormationsPhase._validate_declare_leader_attachment
// (FormationsPhase.gd:240-247) and the deployment ATTACH_CHARACTER_DEPLOYMENT check count one unit per
// role and never read Bodyguard. Both profiles:
//   * Godot-faithful (default context): the second leader is refused, as Godot.
//   * fixed (withGodotDefectsFixed 'Z1-BG1'): the second leader is accepted and offered, the third is
//     refused, Boyz without Bodyguard still take one, the SUPPORT slot is separate; Formations end
//     writes both attachments; the deployment check accepts two leaders + a support.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { deploymentPhase, formationsAvailableActions, formationsPhase } from '../src/phases/setup/index.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

type Obj = { [k: string]: any };
const BODYGUARD = { name: 'Bodyguard', type: 'Datasheet', description: 'This unit can have two Leader units attached to it.' };

function ctxFor(fixed: boolean, phase: 'formations' | 'deployment'): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([phase === 'formations' ? formationsPhase : deploymentPhase]), seeds: new SeedSource({ testModeSeed: 7 }) });
  return fixed ? withGodotDefectsFixed(ctx, 'Z1-BG1') : ctx;
}

function state(phase: number, bodyguard: boolean): State {
  const models = (n: number): Obj[] => Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, wounds: 1, current_wounds: 1, base_mm: 32, position: null, alive: true }));
  const mk = (id: string, meta: Obj, n: number): Obj => ({ id, squad_id: id, owner: 1, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: id, points: 80, abilities: [], ...meta }, models: models(n) });
  const boss = (id: string): Obj => mk(id, { name: 'Warboss', keywords: ['CHARACTER', 'INFANTRY', 'ORKS', 'WARBOSS'], abilities: [{ name: 'Leader' }], leader_data: { can_lead: ['BOYZ'] } }, 1);
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase, defender: 1, attacker: 2 },
    units: {
      boyz: mk('boyz', { name: 'Boyz', keywords: ['INFANTRY', 'ORKS', 'BOYZ', 'MOB'], abilities: bodyguard ? [BODYGUARD] : [], points: 85 }, 10),
      boss_a: boss('boss_a'),
      boss_b: boss('boss_b'),
      boss_c: boss('boss_c'),
      painboy: mk('painboy', { name: 'Painboy', keywords: ['CHARACTER', 'INFANTRY', 'ORKS'], abilities: [{ name: 'Support' }], leader_data: { can_lead: ['BOYZ'] } }, 1),
      enemy: { ...mk('enemy', { keywords: ['INFANTRY'] }, 1), owner: 2 },
    },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: { '1': { name: 'Orks', points: 2000 }, '2': { name: 'Adeptus Custodes', points: 2000 } },
    phase_log: [],
    history: [],
  } as unknown as State;
}

const declare = (c: string): Action => ({ type: 'DECLARE_LEADER_ATTACHMENT', character_id: c, bodyguard_id: 'boyz', player: 1 }) as Action;
const offered = (ctx: EngineContext, s: State, c: string): boolean =>
  formationsAvailableActions(ctx, s).some((a) => a.type === 'DECLARE_LEADER_ATTACHMENT' && a.character_id === c && a.bodyguard_id === 'boyz');

function formations(fixed: boolean, bodyguard: boolean): { ctx: EngineContext; s: State } {
  const ctx = ctxFor(fixed, 'formations');
  const s = state(Phase.FORMATIONS, bodyguard);
  startPhase(ctx, s);
  const r = dispatch(ctx, s, declare('boss_a'));
  assert.equal(r.success, true, r.error);
  return { ctx, s };
}

test('Z1-BG1 Godot-faithful: Formations refuses a second leader on Bodyguard Boyz (FormationsPhase.gd:246)', () => {
  const { ctx, s } = formations(false, true);
  const v = formationsPhase.validate(ctx, s, declare('boss_b'));
  assert.equal(v.valid, false);
  assert.deepEqual(v.errors, ['Bodyguard already has a leader unit attached: boss_a']);
  assert.equal(offered(ctx, s, 'boss_b'), false, 'nor offered (10e dual rule: 20 models)');
});

test('Z1-BG1 fixed: Formations takes a second leader on Bodyguard Boyz, refuses a third; support slot separate', () => {
  const { ctx, s } = formations(true, true);
  assert.equal(offered(ctx, s, 'boss_b'), true, 'the second Warboss is offered');
  const r = dispatch(ctx, s, declare('boss_b'));
  assert.equal(r.success, true, r.error);
  const v3 = formationsPhase.validate(ctx, s, declare('boss_c'));
  assert.deepEqual(v3.errors, ['Bodyguard already has 2 leader units attached (Bodyguard limit): boss_a, boss_b']);
  assert.equal(offered(ctx, s, 'boss_c'), false, 'a third is not offered');
  const vp = formationsPhase.validate(ctx, s, declare('painboy'));
  assert.equal(vp.valid, true, `the Support character takes the SUPPORT slot ${JSON.stringify(vp.errors)}`);
  // Formations end: both attachments are written (FormationsPhase._build_formation_changes).
  const w = dispatch(ctx, s, { type: 'DESIGNATE_WARLORD', unit_id: 'boss_a', player: 1 } as Action);
  assert.equal(w.success, true, w.error);
  const c1 = dispatch(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 1 } as Action);
  assert.equal(c1.success, true, c1.error);
  s.meta.active_player = 2;
  const c2 = dispatch(ctx, s, { type: 'CONFIRM_FORMATIONS', player: 2 } as Action);
  assert.equal(c2.success, true, c2.error);
  if (s.meta.phase === Phase.FORMATIONS) dispatch(ctx, s, { type: 'END_FORMATIONS' } as Action);
  assert.deepEqual(s.units.boyz.attachment_data?.attached_characters, ['boss_a', 'boss_b']);
  assert.equal(s.units.boss_b.attached_to, 'boyz');
});

test('Z1-BG1 fixed: Boyz without Bodyguard still take one leader', () => {
  const { ctx, s } = formations(true, false);
  assert.deepEqual(formationsPhase.validate(ctx, s, declare('boss_b')).errors, ['Bodyguard already has a leader unit attached: boss_a']);
  assert.equal(offered(ctx, s, 'boss_b'), false);
});

test('Z1-BG1 deployment ATTACH_CHARACTER_DEPLOYMENT: faithful one leader; fixed two leaders + support, not three', () => {
  const attach = (ids: string[]): Action => ({ type: 'ATTACH_CHARACTER_DEPLOYMENT', bodyguard_id: 'boyz', character_ids: ids }) as Action;
  const faithful = ctxFor(false, 'deployment');
  const sf = state(Phase.DEPLOYMENT, true);
  const vf = deploymentPhase.validate(faithful, sf, attach(['boss_a', 'boss_b']));
  assert.equal(vf.valid, false);
  assert.ok((vf.errors ?? []).includes('Bodyguard already has a leader unit attached (11e 24.22/24.34): boss_b'), JSON.stringify(vf.errors));
  const fixed = ctxFor(true, 'deployment');
  assert.deepEqual(deploymentPhase.validate(fixed, state(Phase.DEPLOYMENT, true), attach(['boss_a', 'boss_b', 'painboy'])), { valid: true, errors: [] });
  const v3 = deploymentPhase.validate(fixed, state(Phase.DEPLOYMENT, true), attach(['boss_a', 'boss_b', 'boss_c']));
  assert.ok((v3.errors ?? []).includes('Bodyguard already has a leader unit attached (11e 24.22/24.34): boss_c'), JSON.stringify(v3.errors));
  const vNo = deploymentPhase.validate(fixed, state(Phase.DEPLOYMENT, false), attach(['boss_a', 'boss_b']));
  assert.equal(vNo.valid, false, 'without Bodyguard: one leader');
});
