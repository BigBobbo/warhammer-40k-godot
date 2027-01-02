// End-to-end, builder -> game: the web equivalent of the Godot windowed scenario
// 40k/tests/scenarios/sp/ork11e_enh_builder_cloud_army.json (WP-O5, Codex: Orks 11e).
//
// 1. The builder half: e2e-orks-codex.mjs, unchanged, against this script's own relay. It builds the
//    Taktikal Brigade army in the real builder page (Playwright) and saves it to the cloud as WPO5_E2E_Orks.
// 2. The game half, in the web game app (web/apps/game, production build), desktop and iPhone 13, by
//    real clicks, as the scenario does on Godot's main menu:
//      Settings → relay server = this relay → New game → "Refresh Cloud Armies" → the army is listed as
//      "WPO5 E2E Orks (Cloud)" → picked for Player 1 (hot-seat) → Start ("Downloading armies...") →
//      the game starts with the cloud army. Then the scenario's checks on the started game's state:
//      - the Warboss and the Kommandos are P1 units; P1's detachment is Taktikal Brigade;
//      - OrkEnhancements11e.has(Warboss, kill_kommanda), has(Kommandos, throat_slittas);
//      - ArmyListManager.validate_army_construction_11e: no "Codex: Orks" warning on the cloud army;
//      - OrkAbilities11e.attack_mods(Kommandos, a P2 INFANTRY unit (not MONSTER / VEHICLE), Choppa, melee)
//        has lethal (Throat-slittas);
//      - Battle Formations offers the Kommandos to the Warboss ("Attach Warboss to Kommandos"); a click on
//        it, then on Confirm Battle Formations, records player_formations[1].leader_attachments[Warboss] =
//        Kommandos. (The web game lists the FORMATIONS offers as phase-panel buttons; Godot's
//        FormationsDeclarationDialog form, ui-kit formationsRequest, is not mounted by the game app.)
//
// After Formations it plays on by clicks (both seats, hot-seat): deployment of every unit (the last placement
// ends the phase), the first-turn roll-off, to Player 1's Movement phase, where the Kommandos Advance and the
// Taktikal Brigade stratagem MIND MOSTLY ON THE MISSION is used from its window (1 CP).
//
// The relay's army GETs are shared across players (relay-server.js handleArmies), so the game lists the
// builder's army whatever player id each page has.
//
// Run:  cd web && npm run test:e2e:orks-game     (SKIP_BUILD=1 reuses the last game build)
// Screenshots: E2E_SHOT_DIR, else web/test-results/screenshots/e2e-orks-codex-game/.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { startRelay, launchOptions } from '../../../tools/e2e/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../../..');
const ARMY_NAME = process.env.E2E_ARMY_NAME || 'WPO5_E2E_Orks';
const ARMY_LABEL = 'WPO5 E2E Orks (Cloud)';
// Player 2: a small bundled Custodes list (two Custodian Guard units), so the deployment by clicks is short.
const P2_ARMY = 'custodes_web_built_repro';
const SHOT_DIR = process.env.E2E_SHOT_DIR || join(web, 'test-results', 'screenshots', 'e2e-orks-codex-game');
mkdirSync(SHOT_DIR, { recursive: true });

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

/** Board inches → page coordinates (the board svg is in px, 40 px per inch). */
async function toScreen(page, xIn, yIn) {
  return page.evaluate(([x, y]) => {
    const svg = document.querySelector('#board-host svg');
    const pt = svg.createSVGPoint();
    pt.x = x * 40;
    pt.y = y * 40;
    const sp = pt.matrixTransform(svg.getScreenCTM());
    return { x: sp.x, y: sp.y };
  }, [xIn, yIn]);
}
const insidePoly = (poly, x, y) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};
// Ending a phase as a player does (Y5): ui-kit's phase bar End button, then Godot's End-Phase gate when it asks
// (ui-kit endphase.ts: its primary option; the first footer option, "Go Back", when that option is off). Copied from
// apps/game/e2e/end-phase.ts (pressEndPhase) — an app's e2e may not import another app's (check-boundaries).
// Returns the End button's label, '' if none.
const END_PHASE_GATES = ['PhaseEndConfirm', 'BattleShockConfirmationDialog', 'ChargeConfirmFirstDialog', 'DeploymentSummaryDialog', 'EndFightConfirmationDialog', 'ShootingPhaseSummaryDialog'];
async function pressEndPhase(page) {
  const end = page.locator('.uk-phase-bar .uk-end:not([disabled])').first();
  if (!(await end.count())) return '';
  const label = String((await end.textContent()) ?? '').trim() || 'End phase';
  await end.click({ timeout: 3000 }).catch(() => undefined);
  const gate = page.locator(END_PHASE_GATES.map((d) => `.uk-hud-prompt [data-uk-dialog="${d}"]`).join(', ')).first();
  await gate.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
  if (!(await gate.count())) return label;
  const yes = gate.locator('.uk-primary[data-uk-action]:not([disabled])').first();
  if (await yes.count()) {
    await yes.click({ timeout: 3000 }).catch(() => undefined);
    return label;
  }
  await gate.locator('.uk-prompt-foot [data-uk-action]').first().click({ timeout: 3000 }).catch(() => undefined);
  return '';
}
async function takeHandoff(page) {
  const b = page.locator('#handoff button');
  if (await b.count()) {
    await b.click();
    await page.waitForTimeout(300);
  }
}
/**
 * A prompt the HUD shows (it covers the phase panel on a phone): its decline ("No stratagem" / "Decline"),
 * else (`actions`: the roll-off phases) its first action button (the roll, "deploy first"...). True when clicked.
 */
async function answerPrompt(page, actions = false) {
  const no = page.locator('.uk-prompt:visible button', { hasText: /^(No stratagem|Decline|Skip\b.*)$/ }).first();
  if (await no.count()) {
    await no.click();
    await page.waitForTimeout(500);
    return true;
  }
  const acts = page.locator('.uk-prompt:visible button[data-uk-action]');
  if (actions && (await acts.count()) >= 1) {
    await acts.first().click();
    await page.waitForTimeout(500);
    return true;
  }
  return false;
}
/** On the phone layout `wanted` sits in the Controls drawer: opens it when it is not on screen. */
async function showControls(page, wanted) {
  if (await wanted.isVisible().catch(() => false)) return;
  const tab = page.locator('.uk-hud [data-uk-tab="controls"], .uk-hud button', { hasText: /^Controls$/ }).first();
  if (await tab.count()) {
    await tab.click();
    await page.waitForTimeout(300);
  }
}
const phaseOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.phase())));
const availOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.availableActions())));

/**
 * After Formations, by clicks only (hot-seat, both seats): P2 confirms its formations; the deployment
 * roll-off; every unit placed on the board by "Place on the board" + a click in its zone — the last one
 * ends the phase (its preview crosses into FIRST_TURN_ROLLOFF, which needed a seeded trial context);
 * the first-turn roll-off; phases ended / windows declined until Player 1's Movement phase; then the
 * Kommandos Advance and the Taktikal Brigade card MIND MOSTLY ON THE MISSION (1 CP) is used from the
 * "Unit Selected To Move" window. Faction stratagems are registered by the new game now (Godot's
 * load_faction_stratagems_for_player), so the card is offered and accepted.
 */
async function playToOrkStratagem(page, name, errors, stateOf, ko) {
  const errorsBefore = errors.length;
  await takeHandoff(page);
  // Player 2's Battle Formations: the HUD form's Confirm when it is shown (it covers the phase panel on a phone),
  // else the phase panel's CONFIRM_FORMATIONS.
  const p2form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]').first();
  const p2conf = page.locator('#game button[data-action-type="CONFIRM_FORMATIONS"]:visible').first();
  if (await p2form.count()) await p2form.click({ timeout: 5000 });
  else if (await p2conf.count()) await p2conf.click();
  await page.waitForTimeout(500);
  let placed = 0;
  let lastPlaced = '';
  let splitDeclined = 0;
  const usedBlocks = new Map();
  for (let i = 0; i < 40; i++) {
    await takeHandoff(page);
    const ph = await phaseOf(page);
    if (ph.name === 'ROLL_OFF') {
      if (await answerPrompt(page, true)) continue;
      // the phone's roll-off button is the HUD's own, outside the prompt and without data-action-type: by its words
      const b = page.locator('#game button[data-action-type^="ROLL_OFF"]:visible, #game button[data-action-type^="CHOOSE"]:visible')
        .or(page.getByRole('button', { name: /^Roll off to determine/ })).first();
      if (await b.count()) {
        await b.click();
        await page.waitForTimeout(500);
        continue;
      }
    }
    if (ph.name !== 'DEPLOYMENT') break;
    const dep = (await availOf(page)).find((a) => a.type === 'DEPLOY_UNIT');
    if (!dep) break;
    const s = await stateOf();
    const uid = String(dep.unit_id);
    const p = Number(s.units[uid].owner);
    // the phone keeps the unit list, "Place on the board" and "Confirm Deploy" in its Controls drawer
    const offboard = page.locator(`#offboard-units button[data-unit="${uid}"]`);
    await showControls(page, offboard);
    await offboard.click();
    await page.waitForTimeout(200);
    // DeploymentController._maybe_offer_combat_squad_split: the 10-model Kommandos (Taktikal Know-wotz) are offered
    // "Split Unit?" first; this run keeps them whole ("Deploy as 10"), as the Godot scenario does.
    const splitNo = page.locator('#board-host #split-no');
    const placeBtn = page.locator('#board-host #place');
    await page.waitForTimeout(300);
    await showControls(page, page.locator('#board-host #place, #board-host #split-no').first());
    const shown = await page.locator('#board-host #place, #board-host #split-no').first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    if (!shown) {
      const panel = await page.locator('#board-host').evaluate((h) => h.innerText.slice(0, 1500));
      throw new Error(`neither "Place on the board" nor "Split Unit?" shown for ${uid} (P${p}); board panel: ${panel}`);
    }
    if (await splitNo.count()) {
      await splitNo.click();
      await page.waitForTimeout(200);
      splitDeclined++;
      // board declineSplit: "Deploy as 10" starts placement itself (no "Place on the board" step).
    } else {
      await placeBtn.click({ timeout: 5000 });
    }
    // Per-model deployment (Godot's DeploymentController, board 92a4f8149): "Deploy Formation: Single" (the default)
    // puts one model in the draft per click; Confirm Deploy appears once every model is down and sends ONE DEPLOY_UNIT.
    // Clicks fill a compact block, 5 across and 3 deep at 1.7": 03.03 wants every model within 2" of another and
    // within 9" of all (one long row is refused). An illegal spot is a toast and places nothing.
    const poly = s.board.deployment_zones.find((z) => z.player === p).poly;
    const confirmBtn = page.locator('#board-host #deploy-confirm');
    let ok = false;
    // each unit gets a block of its own
    const blocksUsed = usedBlocks.get(p) ?? new Set();
    usedBlocks.set(p, blocksUsed);
    const blocks = [];
    for (let y0 = 3; y0 < 55; y0 += 6) for (let x0 = 3; x0 < 36; x0 += 10) blocks.push([x0, y0]);
    for (const [x0, y0] of blocks) {
      if (ok) break;
      if (blocksUsed.has(`${x0},${y0}`) || !insidePoly(poly, x0, y0) || !insidePoly(poly, x0 + 6.8, y0 + 3.4)) continue;
      blocksUsed.add(`${x0},${y0}`);
      // a block that could not take the whole unit: start the draft again in the next one
      const reset = page.locator('#board-host button:visible', { hasText: /^Reset$/ }).first();
      if (await reset.count()) await reset.click();
      for (let j = 0; j < 15 && !ok; j++) {
        const x = x0 + (j % 5) * 1.7;
        const y = y0 + Math.floor(j / 5) * 1.7;
        // MA-15 / MA-19 (DeploymentController model-type picker): a unit with several model types (an attached
        // CHARACTER's own row: "Kommandos 0/10 | Warboss 0/1") places nothing until a type is picked; pick the first
        // one not yet placed when none is picked (a type finished hands over to the next by itself)
        const types = page.locator('#board-host #deploy-types button[data-ui="deploy-type"]');
        if ((await types.count()) && !(await page.locator('#board-host #deploy-types button[aria-pressed="true"]').count())) {
          const next = page.locator('#board-host #deploy-types button[data-ui="deploy-type"]:not([disabled])').first();
          if (await next.count()) { await next.click(); await page.waitForTimeout(100); }
        }
        const sp = await toScreen(page, x, y);
        await page.mouse.move(sp.x, sp.y);
        await page.mouse.click(sp.x, sp.y);
        await page.waitForTimeout(80);
        if (await confirmBtn.count()) {
          await showControls(page, confirmBtn);
          await confirmBtn.click();
          await page.waitForTimeout(300);
          ok = (await page.evaluate((id) => window.__game.getState().units[id].status, uid)) !== 0;
          break;
        }
      }
    }
    if (!ok) break;
    placed++;
    lastPlaced = uid;
  }
  const afterDeploy = await phaseOf(page);
  const s1 = await stateOf();
  const undeployed = Object.values(s1.units).filter((u) => u.status === 0).length;
  check(`${name}: "Split Unit?" offered for the Kommandos (Taktikal Know-wotz) and declined ("Deploy as 10")`, splitDeclined >= 1, `${splitDeclined} declined`);
  check(`${name}: every unit deployed by clicks (${placed} placements; an attached CHARACTER comes with its bodyguard), the last one (${lastPlaced}) ending the phase`, placed >= 2 && undeployed === 0 && afterDeploy.name === 'FIRST_TURN_ROLLOFF', `${placed} placed, ${undeployed} left, phase ${afterDeploy.name}`);
  check(`${name}: no page error while deploying (no "SeedSource: no seed available")`, errors.length === errorsBefore, errors.slice(errorsBefore).join(' | '));
  await page.screenshot({ path: join(SHOT_DIR, `${name}-4-deployed-by-clicks.png`) });

  // First-turn roll-off, then end phases / decline windows until Player 1's Movement phase.
  let reached = false;
  const trace = [];
  let waaaghChecked = false;
  let guardsFirst = false;
  for (let i = 0; i < 60 && !reached; i++) {
    await takeHandoff(page);
    const ph = await phaseOf(page);
    const seat = Number(await page.locator('#game').evaluate((g) => (g.textContent.match(/You: P(\d)/) ?? [])[1]));
    trace.push(`${ph.name}/P${ph.activePlayer}@P${seat}`);
    if (ph.name === 'MOVEMENT' && ph.activePlayer === 1 && seat === 1 && !(await page.locator('button:visible', { hasText: /^No stratagem$/ }).count())) {
      reached = true;
      break;
    }
    // P1's Command phase: the WAAAGH! prompt (Godot: a Command-panel button) can be put off with "Not now" — the
    // prompt closes, no action is sent, and the board's WAAAGH! section keeps CALL DA WAAAGH! (tutorial gap #12).
    if (ph.name === 'COMMAND' && ph.activePlayer === 1 && seat === 1 && !waaaghChecked) {
      // the drawn-missions review comes first (CommandController opens it at set-up): Continue past it
      const review = page.locator('.uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"]:visible button', { hasText: /^Continue$/ }).first();
      if (await review.count()) {
        trace.push('review:Continue');
        await review.click();
        await page.waitForTimeout(400);
        continue;
      }
      // the modal mission dialogs (Burden of Trust's GuardDialog here) come before the WAAAGH! panel prompt (Godot: the
      // popup opens over the Command panel); Keep Auto Picks, then the WAAAGH! prompt shows
      const guards = page.locator('.uk-prompt[data-uk-dialog="GuardDialog"]:visible').first();
      if (await guards.count()) {
        guardsFirst = true;
        await page.screenshot({ path: join(SHOT_DIR, `${name}-4a-guards-before-waaagh.png`) });
        trace.push('guards:Keep Auto Picks');
        await guards.locator('button', { hasText: /^Keep Auto Picks$/ }).first().click();
        await page.waitForTimeout(400);
        continue;
      }
      const box = page.locator('.uk-prompt[data-uk-dialog="OrkWaaaghBox"]:visible').first();
      if (await box.count()) {
        waaaghChecked = true;
        const hist0 = await page.evaluate(() => window.__game.play.local.room.log.length);
        await page.screenshot({ path: join(SHOT_DIR, `${name}-4b-waaagh-prompt-not-now.png`) });
        const notNow = box.locator('button', { hasText: /^Not now$/ });
        check(`${name}: the WAAAGH! prompt offers "Not now" (Godot's panel button needs no answer), after the modal GuardDialog`, (await notNow.count()) === 1 && guardsFirst);
        if (await notNow.count()) await notNow.click();
        await page.waitForTimeout(400);
        const gone = (await page.locator('.uk-prompt[data-uk-dialog="OrkWaaaghBox"]:visible').count()) === 0;
        const hist1 = await page.evaluate(() => window.__game.play.local.room.log.length);
        const panelBtn = await page.locator('#board-host #call-waaagh').count();
        check(`${name}: "Not now" closes the WAAAGH! prompt without an action; the board's CALL DA WAAAGH! button stays`, gone && hist1 === hist0 && panelBtn === 1, `gone=${gone} log ${hist0}->${hist1} panel button=${panelBtn}`);
        await page.screenshot({ path: join(SHOT_DIR, `${name}-4c-waaagh-not-now-panel-button-stays.png`) });
        continue;
      }
    }
    const promptText = await page.locator('.uk-prompt:visible').first().textContent().catch(() => '');
    if (ph.name === 'COMMAND') trace.push(`prompts[${(await page.locator('.uk-prompt:visible').evaluateAll((ps) => ps.map((x) => x.getAttribute('data-uk-dialog')))).join(',')}]`);
    if (await answerPrompt(page, ph.name === 'FIRST_TURN_ROLLOFF')) {
      trace.push(`prompt(${(promptText ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)})`);
      continue;
    }
    const roll = page.locator('#game button[data-action-type^="ROLL_OFF"]:visible, #game button[data-action-type="CONFIRM_FIRST_TURN"]:visible')
      .or(page.getByRole('button', { name: /^Begin the battle/ })).first();
    if (await roll.count()) {
      trace.push('roll');
      await roll.click();
      await page.waitForTimeout(500);
      continue;
    }
    const skip = (await availOf(page)).find((a) => /^SKIP_/.test(a.type) && a.unit_id);
    if (skip) {
      await page.evaluate((id) => window.__game.selectUnit(id), skip.unit_id);
      await page.waitForTimeout(200);
      const b = page.locator(`#game button[data-action-type="${skip.type}"]:visible`).first();
      if (await b.count()) {
        trace.push(skip.type);
        await b.click();
        await page.waitForTimeout(400);
        continue;
      }
    }
    const endLabel = await pressEndPhase(page);
    if (endLabel) {
      const label = `end(${endLabel})`;
      if (trace.at(-2) === label && trace.at(-1) === trace.at(-3)) {
        // The same End button twice in the same phase: it did nothing. Dump what the player sees.
        await page.screenshot({ path: join(SHOT_DIR, `${name}-end-stuck.png`) });
        const seen = await page.evaluate(() => ({ text: document.body.innerText.replace(/\s+/g, ' ').slice(-1500), avail: window.__game.availableActions().map((x) => x.type) }));
        console.log(`  end button did nothing: ${JSON.stringify(seen)}`);
        break;
      }
      trace.push(label);
      await page.waitForTimeout(600);
      continue;
    }
    const es = page.locator('#game button[data-action-type="END_SCORING"]:visible').first();
    if (await es.count()) {
      await es.click();
      await page.waitForTimeout(600);
      continue;
    }
    const diag = await page.evaluate(() => ({ prompts: [...document.querySelectorAll('.uk-prompt')].map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 300)), buttons: [...document.querySelectorAll('#game button')].filter((b) => b.offsetParent).map((b) => b.textContent.trim().slice(0, 60)).slice(0, 25), avail: window.__game.availableActions().map((a) => a.type) }));
    console.log(`  stuck at ${JSON.stringify(ph)} seat P${seat}: ${JSON.stringify(diag)}`);
    break;
  }
  console.log(`  ${name}: steps to P1's Movement: ${trace.join(' > ')}`);
  check(`${name}: Player 1's Movement phase reached by clicks`, reached, `${JSON.stringify(await phaseOf(page))}; steps: ${trace.join(' > ')}`);
  if (!reached) return;
  // The stratagem panel lists the Taktikal Brigade cards (Faction) next to Core.
  const panel = await page.locator('#game').evaluate((g) => g.textContent);
  check(`${name}: the stratagem panel lists the Taktikal Brigade cards`, /MIND MOSTLY ON THE MISSION/.test(panel) && /DUBIOUS RESTRAINT/.test(panel) && /WHILE THEIR BACKS ARE TURNED/.test(panel));
  const before = await stateOf();
  await page.evaluate((id) => window.__game.selectUnit(id), ko);
  await page.waitForTimeout(300);
  // Selecting the Kommandos opens their pre-move window first (Intimidating Motivation, Warboss -> Kommandos): pass it,
  // then Advance; MIND MOSTLY ON THE MISSION is offered once the move is an advance (codex/orks/stratagems/movement.ts).
  const preMove = page.locator('.uk-prompt:visible', { hasText: 'Intimidating Motivation' }).first();
  if (await preMove.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await preMove.locator('button', { hasText: /^No stratagem$/ }).first().click();
    await page.waitForTimeout(500);
    await takeHandoff(page);
  }
  const adv = page.locator('#game button[data-action-type="BEGIN_ADVANCE"]:visible').first();
  await showControls(page, adv);
  if (!(await adv.waitFor({ timeout: 5000 }).then(() => true, () => false))) {
    const diag = await page.evaluate(() => ({ selected: window.__game.selectedUnit(), prompts: [...document.querySelectorAll('.uk-prompt')].map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 300)), buttons: [...document.querySelectorAll('#game button')].filter((b) => b.offsetParent).map((b) => `${b.dataset.actionType ?? ''}:${b.textContent.trim().slice(0, 40)}`).slice(0, 40), avail: window.__game.availableActions().map((x) => `${x.type}:${x.actor_unit_id ?? x.unit_id ?? ''}`) }));
    throw new Error(`no visible BEGIN_ADVANCE for ${ko}: ${JSON.stringify(diag)}`);
  }
  await adv.click();
  await page.waitForTimeout(800);
  await takeHandoff(page);
  const prompt = page.locator('.uk-prompt:visible', { hasText: 'MIND MOSTLY ON THE MISSION' }).first();
  const offered = (await prompt.count()) > 0;
  check(`${name}: "Unit Selected To Move" window offers MIND MOSTLY ON THE MISSION (1 CP) for the Kommandos`, offered && /MIND MOSTLY ON THE MISSION · 1 CP/.test((await prompt.textContent()) ?? ''));
  if (!offered) return;
  await page.screenshot({ path: join(SHOT_DIR, `${name}-5-taktikal-stratagem-offered.png`) });
  await prompt.locator('button', { hasText: /^Kommandos$/ }).first().click();
  await page.waitForTimeout(900);
  await takeHandoff(page);
  const after = await stateOf();
  const used = (after.stratagem_manager?.usage_history?.['1'] ?? []).some((u) => u.stratagem_id === 'faction_ork_taktikal_brigade_mind_mostly_on_the_mission' && u.target_unit_id === ko);
  check(`${name}: MIND MOSTLY ON THE MISSION used on the Kommandos (1 CP spent, flag set)`, used && Number(after.players['1'].cp) === Number(before.players['1'].cp) - 1 && after.units[ko].flags?.ork11e_mind_on_mission === true,
    `used=${used} cp ${before.players['1'].cp}->${after.players['1'].cp} flags ${JSON.stringify(after.units[ko].flags)}`);
  await page.screenshot({ path: join(SHOT_DIR, `${name}-6-taktikal-stratagem-used.png`) });
}

const server = await startRelay();
const BASE = server.base;
const RELAY_WS = BASE.replace(/^http/, 'ws');
let preview = null;
let browser = null;
let exitCode = 1;
try {
  // --- 1. builder half ----------------------------------------------------------
  console.log('[builder half] e2e-orks-codex.mjs against', BASE);
  const builderExit = await new Promise((res) => {
    const p = spawn(process.execPath, [join(here, 'e2e-orks-codex.mjs')], { stdio: 'inherit', env: { ...process.env, E2E_BASE: BASE, E2E_ARMY_NAME: ARMY_NAME, E2E_SHOT_DIR: SHOT_DIR } });
    p.on('exit', (code) => res(code ?? 1));
  });
  check('builder half passed (army saved to the cloud)', builderExit === 0, `exit ${builderExit}`);
  const listed = await (await fetch(`${BASE}/api/armies`)).json();
  check('the relay lists the saved army', (listed.armies ?? []).some((a) => a.army_name === ARMY_NAME), JSON.stringify(listed));

  // --- 2. game half: the web game app ---------------------------------------------
  // apps/game installs window.__game only in dev or with VITE_W40K_TEST_HOOK=1 (AI4 be38c4e7b): this build reads it.
  process.env.VITE_W40K_TEST_HOOK = '1';
  const { build, preview: vitePreview } = await import('vite');
  const configFile = join(web, 'apps', 'game', 'vite.config.mjs');
  const outDir = join(web, '.build', 'game-e2e-cloud');
  if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  preview = await vitePreview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const url0 = preview.resolvedUrls.local[0];
  const gameUrl = url0.replace(/\/$/, '') + (url0.endsWith('/game/') ? '' : '/game');
  console.log(`[game half] web game ${gameUrl}/ · relay ${RELAY_WS}`);

  const { engineDataFromJson, ENGINE_DATA_FILES } = await import('@w40k/engine/engine-context');
  const { orks } = await import('@w40k/engine/codex');
  const readGenerated = (f) => JSON.parse(readFileSync(fileURLToPath(import.meta.resolve(`@w40k/engine/data/generated/${f}`)), 'utf8'));
  const files = {};
  for (const f of ENGINE_DATA_FILES) files[f] = readGenerated(f);
  const tables = { ...engineDataFromJson(files), armyTables: readGenerated('army-40kdc.json') };
  const E = orks.orkEnhancements;

  browser = await chromium.launch(launchOptions());
  for (const [name, ctxOpts] of [['desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }], ['phone', { ...devices['iPhone 13'] }]]) {
    console.log(`[game half: ${name}]`);
    const ctx = await browser.newContext(ctxOpts);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const ready = () => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.goto(`${gameUrl}/`);
    await ready();
    // Settings → relay server (the relay the builder saved to)
    await page.click('#btn-settings');
    await page.fill('#set-relay', RELAY_WS);
    await page.click('#btn-save-settings');
    await page.reload();
    await ready();
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    check(`${name}: "Army Lists:" row with Army Builder (browser) and Refresh Cloud Armies`,
      (await page.locator('#army-lists').textContent()).includes('Army Lists:') && (await page.locator('#btn-army-builder').textContent()) === 'Army Builder (browser)' && (await page.locator('#btn-refresh-cloud').textContent()) === 'Refresh Cloud Armies');
    await page.click('#btn-refresh-cloud');
    const option = page.locator(`#p1-army option[value="${ARMY_NAME}"]`);
    await option.waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const label = (await option.count()) ? await option.textContent() : '';
    check(`${name}: Refresh Cloud Armies lists the builder's army as "${ARMY_LABEL}"`, label === ARMY_LABEL, label);
    check(`${name}: a cloud army is listed, not auto-selected`, (await page.inputValue('#p1-army')) !== ARMY_NAME);
    await page.selectOption('#mode', 'hotseat');
    await page.selectOption('#p1-army', ARMY_NAME);
    await page.selectOption('#p2-army', P2_ARMY);
    await page.screenshot({ path: join(SHOT_DIR, `${name}-1-new-game-cloud-army-selected.png`), fullPage: true });
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    check(`${name}: Start downloads the cloud army and starts the game (board mounted)`, (await page.locator('#game #board-host svg').count()) > 0, await page.locator('#setup-problems').textContent().catch(() => ''));
    const stateOf = () => page.evaluate(() => JSON.stringify(window.__game?.play?.local?.room?.state ?? null)).then((s) => JSON.parse(s));
    const state = await stateOf();
    if (state === null) {
      check(`${name}: game state readable`, false);
      await ctx.close();
      continue;
    }
    const unitsOf = (p, n) => Object.keys(state.units).filter((id) => Number(state.units[id].owner) === p && String(state.units[id].meta?.name ?? '') === n);
    const wb = unitsOf(1, 'Warboss')[0] ?? '';
    const ko = unitsOf(1, 'Kommandos')[0] ?? '';
    check(`${name}: the cloud army's Warboss and Kommandos are in the game`, wb !== '' && ko !== '', `${wb} / ${ko}`);
    check(`${name}: P1 detachment is Taktikal Brigade`, String(state.factions?.['1']?.detachment ?? '') === 'Taktikal Brigade', String(state.factions?.['1']?.detachment));
    check(`${name}: codex module recognises Kill Kommanda (Warboss) and Throat-slittas (Kommandos)`,
      wb !== '' && ko !== '' && E.has(state, state.units[wb], 'kill_kommanda') === true && E.has(state, state.units[ko], 'throat_slittas') === true,
      `${JSON.stringify(state.units[wb]?.meta?.enhancements)} / ${JSON.stringify(state.units[ko]?.meta?.enhancements)}`);
    const target = Object.values(state.units).find((t) => {
      const kw = t.meta?.keywords ?? [];
      return Number(t.owner) === 2 && kw.includes('INFANTRY') && !kw.includes('MONSTER') && !kw.includes('VEHICLE');
    });
    const ctxE = { ctx: { codex: null, data: {} }, state };
    const mods = target && ko !== '' ? orks.orkAbilitiesCombat.attackModsWithEnhancements(ctxE, state.units[ko], target, { name: 'Choppa', type: 'Melee' }, true, state, []) : {};
    check(`${name}: Throat-slittas in force: the Kommandos' melee has [LETHAL HITS] against a P2 INFANTRY unit`, mods.lethal === true, target ? JSON.stringify(mods.sources ?? []) : 'no P2 infantry');

    // Battle Formations. Godot shows FormationsDeclarationDialog (a leader dropdown per CHARACTER, then
    // "Confirm Formations"); the web game app lists the same FORMATIONS offers as action buttons in its
    // phase panel (one per leader attachment, then CONFIRM_FORMATIONS), so those are what is clicked here.
    const attach = page.locator('#game button[data-action-type="DECLARE_LEADER_ATTACHMENT"]', { hasText: 'Attach Warboss to Kommandos' });
    await attach.first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => undefined);
    const offered = await page.locator('#game button[data-action-type="DECLARE_LEADER_ATTACHMENT"]').evaluateAll((bs) => bs.map((b) => b.textContent.trim()));
    console.log(`  leader attachments offered: ${offered.join(' | ')}`);
    check(`${name}: Battle Formations offers the Kommandos as a bodyguard for the Warboss`, (await attach.count()) === 1, offered.join(' | '));
    if ((await attach.count()) === 1) {
      await page.screenshot({ path: join(SHOT_DIR, `${name}-2-formations-offer-warboss-kommandos.png`) });
      // FormationsDeclarationDialog (the HUD form; it covers the phase panel on a phone): the Warboss's leader row is
      // set to the Kommandos by a real <select> pick, then "Confirm Formations". Without the form, the phase panel's
      // DECLARE_LEADER_ATTACHMENT button, then CONFIRM_FORMATIONS.
      const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
      const row = page.locator(`.uk-hud-prompt select[data-uk-assign="leader:${wb}"]`);
      const viaForm = (await form.count()) > 0 && (await row.count()) > 0;
      if (viaForm) {
        await row.selectOption(ko);
        await form.click({ timeout: 5000 });
      } else {
        await attach.click();
      }
      await page.waitForFunction((args) => {
        const s = window.__game?.play?.local?.room?.state;
        return s?.phase_state?.formations?.player_formations?.['1']?.leader_attachments?.[args.wb] === args.ko;
      }, { wb, ko }, { timeout: 15000 }).catch(() => undefined);
      const confirm = page.locator('#game button[data-action-type="CONFIRM_FORMATIONS"]');
      check(`${name}: Confirm Battle Formations is offered${viaForm ? ' (the Formations form\'s Confirm)' : ''}`, viaForm || (await confirm.count()) >= 1);
      if (!viaForm && (await confirm.count())) await confirm.first().click();
      await page.waitForTimeout(500);
      const after = await stateOf();
      const la = after?.phase_state?.formations?.player_formations?.['1']?.leader_attachments ?? {};
      check(`${name}: FormationsPhase recorded P1's leader attachment Warboss -> Kommandos`, String(la[wb] ?? '') === ko, JSON.stringify(la));
      await page.screenshot({ path: join(SHOT_DIR, `${name}-3-game-started-with-cloud-army.png`) });
      await playToOrkStratagem(page, name, errors, stateOf, ko);
    } else {
      await page.screenshot({ path: join(SHOT_DIR, `${name}-2-no-formations-offer.png`) });
    }
    check(`${name}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ArmyListManager.validate_army_construction_11e on the cloud army (once; same army for both pages)
  const saved = await (await fetch(`${BASE}/api/armies/${encodeURIComponent(ARMY_NAME)}`)).json();
  const cloudArmy = typeof saved.army_data === 'string' ? JSON.parse(saved.army_data) : saved.army_data;
  const owns = E.ownsArmyValidation(tables.armyTables, cloudArmy);
  const orkWarnings = owns ? E.validateArmy(tables.armyTables, cloudArmy).warnings.filter((w) => String(w).includes('Codex: Orks')) : [];
  check("OrkEnhancements11e owns the cloud army's validation", owns === true);
  check('no codex Ork enhancement warning (bearers legal, Upgrade on a non-CHARACTER)', orkWarnings.length === 0, JSON.stringify(orkWarnings));
  exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  // a throw is a failed check, not a silent stop (Z5: "0 check(s) failed" printed after a TimeoutError)
  check('the run completed without throwing', false, e instanceof Error ? e.stack ?? e.message : String(e));
  exitCode = 1;
} finally {
  await browser?.close().catch(() => undefined);
  await preview?.close().catch(() => undefined);
  server.kill();
}
console.log(failures === 0 && exitCode === 0 ? '\nE2E (Orks codex, builder -> web game): all checks passed' : `\nE2E (Orks codex, builder -> web game): ${failures} check(s) failed`);
process.exit(exitCode);
