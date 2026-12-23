// End-to-end, builder -> game: the web equivalent of the Godot windowed scenario
// 40k/tests/scenarios/sp/ork11e_enh_builder_cloud_army.json (WP-O5, Codex: Orks 11e).
//
// 1. The builder half: e2e-orks-codex.mjs, unchanged, against this script's own relay. It builds the
//    Taktikal Brigade army in the real builder page (Playwright) and saves it to the cloud as WPO5_E2E_Orks.
// 2. The game half: the cloud army as the relay serves it (GET /api/armies/WPO5_E2E_Orks), loaded the way
//    the web game starts a new game (@w40k/board/setup newGameSession: the engine's army loader + new game
//    state). Then the scenario's checks, each on the engine port of the Godot call the scenario makes:
//      - the Warboss and the Kommandos are P1 units; P1's detachment is Taktikal Brigade;
//      - OrkEnhancements11e.has(Warboss, kill_kommanda), has(Kommandos, throat_slittas);
//      - ArmyListManager.validate_army_construction_11e: no "Codex: Orks" warning
//        (OrkEnhancements11e.owns_army_validation -> validate_army(army).warnings, on the cloud army);
//      - OrkAbilities11e.attack_mods(Kommandos, a P2 INFANTRY unit (not MONSTER / VEHICLE), Choppa, melee)
//        has lethal (Throat-slittas, merged from OrkEnhancements11e.merge_attack_mods);
//      - the Battle Formations dialog (ui-kit formationsRequest, the web dialog's model) has a Warboss leader
//        row offering the Kommandos; Confirm Formations with the Kommandos picked records
//        player_formations[1].leader_attachments[Warboss] = Kommandos.
//
// The web game app (web/apps/game) lists only the bundled 40k/armies files, not cloud armies, so the
// scenario's menu steps (Refresh Cloud Armies, pick it for Player 1, Start Game) have no web screen. This
// script loads the cloud army through the same new-game code the game app's Start button calls instead.
//
// Run:  cd web && node apps/builder/e2e/e2e-orks-codex-game.mjs
//   (E2E_BASE / E2E_PORT / E2E_SHOT_DIR as for the other builder scripts; the builder half's screenshots go
//   to E2E_SHOT_DIR.)

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../../../tools/e2e/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ARMY_NAME = process.env.E2E_ARMY_NAME || 'WPO5_E2E_Orks';

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const server = await startRelay();
const BASE = server.base;
let exitCode = 1;
try {
  // --- 1. builder half ----------------------------------------------------------
  console.log('[builder half] e2e-orks-codex.mjs against', BASE);
  const builderExit = await new Promise((res) => {
    const p = spawn(process.execPath, [join(here, 'e2e-orks-codex.mjs')], { stdio: 'inherit', env: { ...process.env, E2E_BASE: BASE, E2E_ARMY_NAME: ARMY_NAME } });
    p.on('exit', (code) => res(code ?? 1));
  });
  check('builder half passed (army saved to the cloud)', builderExit === 0, `exit ${builderExit}`);

  // --- 2. game half ---------------------------------------------------------------
  console.log('[game half] the cloud army in a new web game');
  const saved = await (await fetch(`${BASE}/api/armies/${encodeURIComponent(ARMY_NAME)}`)).json();
  const armyText = typeof saved.army_data === 'string' ? saved.army_data : JSON.stringify(saved.army_data);
  const cloudArmy = JSON.parse(armyText);

  const { engineDataFromJson, ENGINE_DATA_FILES } = await import('@w40k/engine/engine-context');
  const S = await import('@w40k/board/setup');
  const { orks } = await import('@w40k/engine/codex');
  const { formationsRequest } = await import('@w40k/ui-kit/forms');
  const readGenerated = (f) => JSON.parse(readFileSync(fileURLToPath(import.meta.resolve(`@w40k/engine/data/generated/${f}`)), 'utf8'));
  const files = {};
  for (const f of ENGINE_DATA_FILES) files[f] = readGenerated(f);
  const tables = { ...engineDataFromJson(files), armyTables: readGenerated('army-40kdc.json') };
  const p2Text = readFileSync(fileURLToPath(new URL('../../../../40k/armies/adeptus_custodes.json', import.meta.url)), 'utf8');

  const lay = S.setupOptions(tables).layoutsFor('take_and_hold', 'disruption')[0];
  const { session, problems } = S.newGameSession(tables, {
    armies: { 1: { name: ARMY_NAME, text: armyText }, 2: { name: 'adeptus_custodes', text: p2Text } },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: lay.deployments[0],
    terrain: lay.id,
    seed: 42,
  });
  console.log('  army load problems:', JSON.stringify(problems));
  const state = session.state;
  const unitsOf = (p, name) => Object.keys(state.units).filter((id) => Number(state.units[id].owner) === p && String(state.units[id].meta?.name ?? '') === name);
  const wb = unitsOf(1, 'Warboss')[0] ?? '';
  const ko = unitsOf(1, 'Kommandos')[0] ?? '';
  check("the cloud army's Warboss and Kommandos are in the game", wb !== '' && ko !== '', `${wb} / ${ko}`);
  check('P1 detachment is Taktikal Brigade', String(state.factions?.['1']?.detachment ?? '') === 'Taktikal Brigade', String(state.factions?.['1']?.detachment));

  const E = orks.orkEnhancements;
  console.log('  Warboss enh=', JSON.stringify(state.units[wb]?.meta?.enhancements), ' Kommandos enh=', JSON.stringify(state.units[ko]?.meta?.enhancements));
  check('codex module recognises Kill Kommanda (Warboss) and Throat-slittas (Kommandos)',
    wb !== '' && ko !== '' && E.has(state, state.units[wb], 'kill_kommanda') === true && E.has(state, state.units[ko], 'throat_slittas') === true);

  const owns = E.ownsArmyValidation(tables.armyTables, cloudArmy);
  const orkWarnings = owns ? E.validateArmy(tables.armyTables, cloudArmy).warnings.filter((w) => String(w).includes('Codex: Orks')) : [];
  check('OrkEnhancements11e owns the cloud army\'s validation', owns === true);
  check('no codex Ork enhancement warning (bearers legal, Upgrade on a non-CHARACTER)', orkWarnings.length === 0, JSON.stringify(orkWarnings));

  const target = Object.keys(state.units).map((id) => state.units[id]).find((t) => {
    const kw = t.meta?.keywords ?? [];
    return Number(t.owner) === 2 && kw.includes('INFANTRY') && !kw.includes('MONSTER') && !kw.includes('VEHICLE');
  });
  const mods = target && ko !== '' ? orks.orkAbilitiesCombat.attackModsWithEnhancements({ ctx: session.ctx, state }, state.units[ko], target, { name: 'Choppa', type: 'Melee' }, true, state, []) : {};
  check('Throat-slittas in force: the Kommandos\' melee has [LETHAL HITS] against a P2 INFANTRY unit', mods.lethal === true, target ? JSON.stringify(mods.sources ?? []) : 'no P2 infantry');

  const req = formationsRequest(session.ctx, session.state, 1);
  const row = `leader:${wb}`;
  const offered = req?.assign?.rowTargets?.[row] ?? [];
  console.log(`  ${req?.title ?? '(no formations dialog)'}: Warboss row offers ${offered.map((o) => o.label).join(' | ')}`);
  check('Battle Formations dialog offers the Kommandos as a bodyguard for the Warboss', offered.some((o) => o.id === ko && o.label.startsWith('Kommandos')));
  if (req?.assign) {
    const pick = { ...req.assign.selected, [row]: ko };
    const problem = req.assign.problem(pick);
    check('Confirm Formations with the Kommandos picked is accepted', problem === null, String(problem));
    for (const a of req.assign.submit(pick)) {
      const r = session.dispatch(a);
      if (!r.success) check(`dispatch ${a.type}`, false, String(r.error ?? ''));
    }
    const la = session.state.phase_state?.formations?.player_formations?.['1']?.leader_attachments ?? {};
    check('FormationsPhase recorded P1\'s leader attachment Warboss -> Kommandos', String(la[wb] ?? '') === ko, JSON.stringify(la));
  }
  exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  server.kill();
}
console.log(failures === 0 && exitCode === 0 ? '\nE2E (Orks codex, builder -> game): all checks passed' : `\nE2E (Orks codex, builder -> game): ${failures} check(s) failed`);
process.exit(exitCode);
