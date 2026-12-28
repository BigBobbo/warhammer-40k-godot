// Wave 12 batch B — the game app's player features (Orks + Custodes parity audit, "Player features"), by real key
// presses / taps on desktop and iPhone 13 (production build), each with a screenshot of its effect:
//   1 VP Timeline (Main.gd T-099): after P1's first turn scores its primary, V (desktop) or a tap on the score chip's
//     "N VP" (phone) shows "R1 P1 +N <reason>" and the totals; V / the hint closes it; Shift+V never opens
//     it (GODOT DEFECT Y5-UI-V: the board's rotate_board under the fixed profile)
//   2 Reserves badge (ReservesBadge.gd): the top bar shows both players' units in Reserves and the arrival deadline,
//     matching the game state, on screen on both layouts
//   3 Phase transition banner (PhaseTransitionBanner.gd): End Movement Phase (a real click + Godot's question) shows
//     "◎  SHOOTING PHASE  ◎", the round / faction and the rules brief over the board, then it goes; the phone run uses
//     prefers-reduced-motion (no slide / fade)
//   4 Animated dice roll (DiceRollVisual.gd): "Roll 2D6 for charge distance" (a real click) rolls the two dice in the
//     board's tray (random faces first), which settle on the engine's charge roll with Godot's colours, then fade out
//   5 Weapon Range Comparison (Main.gd T-103): the "Weapon ranges" button above the army strip shows every ranged weapon
//     of both players, longest first (the game's own count), and its bottom line closes it
//   6 New game (MainMenu): "Sort By:" Newest First orders the army lists by their files' created_date (each pick kept),
//     Alphabetical restores it; "Primary Mission:" shows each player's disposition-vs-opponent card, the ones the
//     started game gives them
//   7 Redeployment (web addition: Godot has no player UI for it): "Redeploy Witchseekers" opens the set-up prompt, a
//     real drag (mouse; one finger on the phone) drafts the unit's new place ("Move is legal."), Confirm sends each
//     SET_REDEPLOY_MODEL_POS and CONFIRM_REDEPLOY: the unit is moved, the phase moves on (scenario redeploy_placement)
//   7b Redeployment, fixed profile (GODOT DEFECT Y5-REDEPLOY-ZONE; scenario redeploy_placement_fixed): a drag of the
//     unit to mid-board is refused ("Model must be placed within own deployment zone"), Confirm off, nothing moves
//   8 Load a save into an online game (WebLobby SAVE-15: host only): the host (desktop, then phone) saves, plays on,
//     loads the save: a new hosted room from it with a fresh invite; the old room's guest gets Connection Lost; the
//     guest's own Load is refused (Godot's "Only host can load games in multiplayer"); with the new invite the guest
//     (the other device) gets the loaded state
//   9 Unit colour / label: a right-click on a token (desktop) opens Change Color / Change Label / Unit Stats; a palette
//     swatch recolours the squad's ring and the army strip's row swatch; Change Label puts "ZZ9" under its bases and in
//     the strip row; the strip's swatch / label (the phone's way in) open the same picker / dialog; Settings › Visual ›
//     Unit Color "Full Base" fills the bases with the squad colour (unit_color_display_mode) at once, while the menu is
//     still open, and the board view does not pan
//   10 Heroic Intervention before the Fight phase (GODOT DEFECT Y5-5; scenarios hi_fight_entry_{faithful,fixed}): after
//     P2's Strike Force counter-charges at the end of P1's Charge phase, the fixed profile's Fight phase starts with it
//     engaged and eligible; Godot's order (faithful) entered the Fight phase before the move landed
//   11 Charge target pick after a Shooting weapon hover (W13 GX-charge-u-no-declare-charge-button-after-a-target, Y4's
//     app-turn gap state): the target row takes the press (the panel is not redrawn under the pointer) and the charge
//     is declared
//   12 A ui-kit highlight's hover-out (a window option -> a board panel button) clears the board highlight without
//     replacing the button under the pointer (W13 follow-up)
//   node apps/game/e2e/player-features.ts   (screenshots: web/test-results/game/player-features-*.png;
//   BASE_URL=<a running game-test app server> skips the build; ONLY=<step ids, comma-separated> runs those steps)
import { topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';

type Dict = { [k: string]: unknown };
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const only = new Set((process.env.ONLY ?? '').split(',').filter((x) => x !== ''));
const want = (id: string): boolean => only.size === 0 || only.has(id);

let srv: { url: string; close(): Promise<void> };
if (process.env.BASE_URL) srv = { url: process.env.BASE_URL, close: async () => undefined };
else {
  const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
  const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
  srv = await startAppServer();
}
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const takeHandoff = async (page: Page): Promise<void> => {
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
};
const scenario = async (page: Page, id: string): Promise<void> => {
  await page.goto(`${srv.url}?scenario=${id}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await takeHandoff(page);
  // the scenario's own phase move after the HUD is up shows the phase banner: let it go (clean screenshots)
  await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
};
/**
 * Set-up only (not the feature under test): play the game on with the phases' own End / decline offers through the
 * same pipeline the UI uses (__game.dispatch) until `until(state)` holds; returns the steps taken.
 */
const playOn = (page: Page, until: string, max = 200): Promise<{ steps: number; note: string }> =>
  page.evaluate(
    ({ until, max }) => {
      const g = (window as unknown as { __game: { getState(): Dict; availableActions(): Dict[]; dispatch(a: Dict): { success: boolean; error?: string } } }).__game;
      const done = new Function('st', `return (${until});`) as (st: Dict) => boolean;
      for (let i = 0; i < max; i++) {
        const st = g.getState() as { meta: Dict };
        if (done(st)) return { steps: i, note: 'ok' };
        const acts = g.availableActions();
        const pick = acts.find((a) => /^DECLINE|^SKIP_|^PASS/.test(String(a.type))) ?? acts.find((a) => /^END_/.test(String(a.type)));
        if (!pick) return { steps: i, note: `stuck at r${String(st.meta.battle_round)} phase ${String(st.meta.phase)}: ${acts.map((a) => String(a.type)).slice(0, 8).join(',')}` };
        const r = g.dispatch({ ...pick, player: pick.player ?? st.meta.active_player });
        if (!r.success) return { steps: i, note: `refused ${String(pick.type)}: ${String(r.error)}` };
      }
      return { steps: max, note: 'max steps' };
    },
    { until, max },
  );

async function run(name: string, ctxOpts: Dict, phone: boolean): Promise<void> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  const shot = (step: string) => page.screenshot({ path: join(out, `player-features-${name}-${step}.png`) });

  // ── 1 VP Timeline ────────────────────────────────────────────────────
  if (want('1')) {
    await scenario(page, 'movement_lock_mode');
    const set = await playOn(page, "Number(st.players?.['1']?.primary_vp ?? 0) + Number(st.players?.['2']?.primary_vp ?? 0) > 0");
    check(set.note === 'ok', `${name} 1: set-up — P1's turn played on to its first primary VP (${set.steps} steps, ${set.note})`);
    await takeHandoff(page);
    const panel = page.locator('.uk-vp-timeline');
    if (!phone) {
      await page.keyboard.press('Shift+V');
      check(!(await panel.isVisible()), `${name} 1: Shift+V does not open the VP Timeline`);
      await page.keyboard.press('v');
    } else {
      // the phone has no V: the score chip's "N VP" opens it (always on screen, whatever prompt is up)
      await page.locator('.uk-phase-bar .uk-score[data-uk-player="1"] [data-uk-vpt-open]').click();
    }
    await panel.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const rows = await panel.locator('.uk-vpt-row').allInnerTexts();
    const totals = (await panel.locator('[data-uk-vpt-totals]').innerText().catch(() => '')).trim();
    const vp = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { players: { [p: string]: { primary_vp?: number } } } } }).__game.getState();
      return [Number(st.players['1']?.primary_vp ?? 0), Number(st.players['2']?.primary_vp ?? 0)];
    });
    const first = (rows[0] ?? '').replace(/\s+/g, ' ').trim();
    check(rows.length >= 1 && /^R1 P1 \+\d+ \S/.test(first) && totals === `Totals — P1: ${vp[0]}   P2: ${vp[1]}`, `${name} 1: ${phone ? 'a tap on the VP chip' : 'V'} shows the VP Timeline: "${first}", "${totals}" (game: P1 ${vp[0]}, P2 ${vp[1]} primary VP)`);
    await shot('1-vp-timeline');
    if (phone) await panel.locator('[data-uk-vpt-close]').click();
    else await page.keyboard.press('v');
    await page.waitForTimeout(150);
    check(!(await panel.isVisible()), `${name} 1: ${phone ? 'a tap on "Press V to close"' : 'V again'} closes it`);
  }

  // ── 2 Reserves badge ─────────────────────────────────────────────────
  if (want('2')) {
    await scenario(page, 'movement_lock_mode');
    const badge = page.locator('.uk-phase-bar .uk-reserves-badge');
    const shown = await badge.isVisible();
    const text = (await badge.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const exp = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { meta: { battle_round: number; active_player: number }; units: { [id: string]: { owner: number; status: number; attached_to?: string | null } } } } }).__game.getState();
      const count = (p: number) => Object.values(st.units).filter((u) => Number(u.owner) === p && Number(u.status) === 7 /* UnitStatus.IN_RESERVES */ && !(u.attached_to ?? '')).length;
      return { p1: count(1), p2: count(2), round: st.meta.battle_round, active: st.meta.active_player };
    });
    const box = await badge.boundingBox();
    const vw = page.viewportSize()?.width ?? 0;
    const seg = (p: 1 | 2): RegExp => new RegExp(`${exp.active === p ? 'You' : `P${p}`} ${p === 1 ? exp.p1 : exp.p2}·\\d`);
    // (a phone's badge is short, "Res. R2+": the counts are in the panel a tap opens)
    const short = await badge.locator('.uk-res-p').first().isHidden();
    const wantText = (short || exp.p1 === 0 || seg(1).test(text)) && (short || exp.p2 === 0 || seg(2).test(text)) && text.startsWith('RESERVES') && text.endsWith(exp.round < 2 ? 'R2+' : exp.round >= 3 ? '!! LAST ROUND' : 'by R3');
    check(shown && exp.p1 + exp.p2 > 0 && wantText && box !== null && box.x >= 0 && box.x + box.width <= vw + 1, `${name} 2: the top bar shows the Reserves badge "${text}" (game: P1 ${exp.p1}, P2 ${exp.p2} in Reserves, round ${exp.round}) on screen (${box ? `${Math.round(box.x)}-${Math.round(box.x + box.width)} of ${vw}px` : 'no box'})`);
    const tip = String(await badge.getAttribute('title'));
    check(/^Units still in Reserves:/.test(tip) && /• \[(DS|SR)\] /.test(tip), `${name} 2: its tooltip lists the units ("${tip.split('\n').slice(0, 4).join(' / ')}…")`);
    await badge.scrollIntoViewIfNeeded();
    await shot('2-reserves-badge');
  }

  // ── 3 Phase transition banner ────────────────────────────────────────
  if (want('3')) {
    // the phone run plays it with prefers-reduced-motion: the banner shows without its slide / fade
    if (phone) await page.emulateMedia({ reducedMotion: 'reduce' });
    await scenario(page, 'movement_lock_mode');
    const banner = page.locator('.uk-phase-banner');
    // (the scenario's own move to the Movement phase after the HUD is up shows a banner too: let it go first)
    await banner.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
    const atStart = await banner.isVisible();
    await page.locator('.uk-phase-bar .uk-end').click();
    // Godot's End-Phase question ("End Movement Phase?"), answered by its primary button
    const ask = page.locator('.uk-hud-prompt .uk-prompt [data-uk-action].uk-primary').first();
    if (await ask.isVisible().catch(() => false)) await ask.click();
    await banner.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(phone ? 200 : 900); // into the hold
    const title = ((await banner.locator('[data-uk-pb-title]').textContent().catch(() => '')) ?? '').trim();
    const body = (await banner.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const anim = await banner.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { name: cs.animationName, opacity: cs.opacity, pe: cs.pointerEvents };
    });
    await shot('3-phase-banner');
    // (a phone's banner is a thin line: no rules text)
    check(!atStart && title === '◎  SHOOTING PHASE  ◎' && (phone ? /Round 1 • [^.]+$/ : /Round 1 • .+ Select units to shoot\./).test(body) && anim.pe === 'none', `${name} 3: End Movement Phase shows the banner "${title}" ("${body.slice(title.length, title.length + 70).trim()}…"), clicks pass through (pointer-events ${anim.pe}, at start ${atStart})`);
    check(phone ? anim.name === 'none' && anim.opacity === '1' : anim.name === 'uk-pb-anim', `${name} 3: ${phone ? 'prefers-reduced-motion: no animation, shown at once' : 'animated (slide + fade keyframes)'} (animation ${anim.name}, opacity ${anim.opacity})`);
    await banner.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
    check(!(await banner.isVisible()), `${name} 3: the banner goes after its 3.25s`);
    if (phone) await page.emulateMedia({ reducedMotion: 'no-preference' });
  }

  // ── 4 Animated dice roll ─────────────────────────────────────────────
  if (want('4')) {
    await scenario(page, 'charge_declare_roll');
    // set-up (not under test): Boyz E declare their charge and are selected, as a token tap does
    const declared = await page.evaluate(() => {
      const g = (window as unknown as { __game: { dispatch(a: Dict): { success: boolean }; selectUnit(id: string): boolean } }).__game;
      const ok = g.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: 'U_BOYZ_E', payload: { target_unit_ids: ['U_SHIELD_CAPTAIN_A'] } }).success;
      return ok && g.selectUnit('U_BOYZ_E');
    });
    await takeHandoff(page);
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click();
    const roll = page.locator('button', { hasText: 'Roll 2D6 for charge distance' });
    await roll.click();
    const tray = page.locator('.uk-dice-tray');
    await tray.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const rolling = await tray.locator('.uk-rdie-rolling').count();
    await shot('4a-dice-rolling');
    await page.waitForTimeout(800);
    const faces = (await tray.locator('[data-uk-die]').allTextContents()).map(Number);
    const label = (await tray.locator('.uk-droll-label').first().textContent()) ?? '';
    const tones = await tray.locator('[data-uk-die]').evaluateAll((els) => els.map((e) => [...e.classList].find((c) => /^uk-rdie-(crit|fumble|neutral)$/.test(c)) ?? ''));
    const rolled = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { phase_state?: { charge?: { pending_charges?: { [u: string]: { dice_rolls?: number[] } } } } } } }).__game.getState();
      return (st.phase_state?.charge?.pending_charges?.U_BOYZ_E?.dice_rolls ?? []).map(Number);
    });
    await shot('4b-dice-settled');
    check(declared && rolling === 2, `${name} 4: the charge roll's two dice roll in the tray first (${rolling} rolling)`);
    check(label.startsWith('Charge Roll (2D6)') && JSON.stringify(faces) === JSON.stringify(rolled) && tones.every((t) => t !== ''), `${name} 4: then settle on the rolled faces "${label}" ${JSON.stringify(faces)} (game: ${JSON.stringify(rolled)}), coloured ${tones.join('/')}`);
    await tray.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => undefined);
    check(!(await tray.isVisible()), `${name} 4: the tray fades out after its 4s`);
  }

  // ── 5 Weapon range comparison ────────────────────────────────────────
  if (want('5')) {
    await scenario(page, 'movement_lock_mode');
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="army"]').click();
    await page.locator('[data-uk-wr-open]').click();
    const panel = page.locator('.uk-weapon-ranges');
    await panel.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const rows = (await panel.locator('.uk-wr-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    // the game's own count of distinct ranged weapons (owner|name|range over units with an alive model)
    const want5 = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { units: { [id: string]: { owner: number; models: Array<{ alive?: boolean }>; meta?: { weapons?: Array<{ name?: string; range?: string }> } } } } } }).__game.getState();
      const keys = new Set<string>();
      let longest = 0;
      for (const u of Object.values(st.units)) {
        if (!u.models.some((m) => m.alive !== false)) continue;
        for (const w of u.meta?.weapons ?? []) {
          const r = Number.parseInt(String(w.range ?? '-').replace(/"/g, ''), 10) || 0;
          if (r <= 0) continue;
          keys.add(`${u.owner}|${String(w.name)}|${r}`);
          longest = Math.max(longest, r);
        }
      }
      return { n: keys.size, longest };
    });
    check(rows.length === want5.n && rows[0]?.startsWith(`${want5.longest}"`) && rows.some((r) => / P1$/.test(r)) && rows.some((r) => / P2$/.test(r)), `${name} 5: the Weapon ranges button shows the Weapon Range Comparison: ${rows.length} weapons (game: ${want5.n}), longest first "${rows[0]}"`);
    await shot('5-weapon-ranges');
    await panel.locator('[data-uk-wr-close]').click();
    check(!(await panel.isVisible()), `${name} 5: its bottom line closes it`);
  }

  // ── 6 New game: Sort By + Primary Mission read-out ───────────────────
  if (want('6')) {
    await page.goto(srv.url);
    await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'hotseat');
    const order = (): Promise<string[]> => page.locator('#p1-army option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    const alpha = await order();
    const pick = alpha[Math.min(2, alpha.length - 1)];
    await page.selectOption('#p1-army', pick);
    await page.selectOption('#army-sort', 'newest_first');
    const newest = await order();
    // the oracle: each local list's faction.created_date from the files themselves (undated last, ties in name order)
    const dateOf = (id: string): string => {
      try {
        return String((JSON.parse(readFileSync(join(web, '..', '40k', 'armies', `${id}.json`), 'utf8')) as { faction?: { created_date?: string } }).faction?.created_date ?? '');
      } catch {
        return '';
      }
    };
    const want6 = [...alpha].map((id, i) => ({ id, i, d: dateOf(id) })).sort((a, b) => (a.d > b.d ? -1 : a.d < b.d ? 1 : a.i - b.i)).map((x) => x.id);
    const kept = await page.locator('#p1-army').inputValue();
    check(alpha.length > 2 && JSON.stringify(newest) === JSON.stringify(want6) && JSON.stringify(newest) !== JSON.stringify(alpha) && kept === pick, `${name} 6: "Sort By: Newest First" orders the army lists by their created_date (${newest.slice(0, 3).join(', ')}…) and P1 keeps "${kept}"`);
    await page.selectOption('#army-sort', 'alphabetical');
    check(JSON.stringify(await order()) === JSON.stringify(alpha), `${name} 6: Alphabetical restores the name order`);
    // Primary Mission: each player's disposition-vs-opponent card
    const disps = await page.locator('#p2-disp option:not([disabled])').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    const before = (await page.locator('#primary-mission').textContent()) ?? '';
    const other = disps.find((d) => d !== (disps[0] ?? '')) ?? disps[0];
    await page.selectOption('#p2-disp', other).catch(() => undefined);
    const text = ((await page.locator('#primary-mission').textContent()) ?? '').trim();
    await page.locator('#primary-mission').scrollIntoViewIfNeeded();
    await shot('6-new-game-sort-primary');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    const cards = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { mission_manager?: { player_primary_missions?: { [p: string]: { name?: string } } } } } }).__game.getState();
      const m = st.mission_manager?.player_primary_missions ?? {};
      return [String(m['1']?.name ?? ''), String(m['2']?.name ?? '')];
    });
    const expected = cards[0] === cards[1] ? cards[0] : `Player 1: ${cards[0]}\nPlayer 2: ${cards[1]}`;
    check(text !== '' && text !== '—' && text === expected && before.trim() !== '', `${name} 6: "Primary Mission:" reads "${text.replace('\n', ' / ')}" — the cards the game then gives each player (${cards.join(' / ')})`);
  }

  // ── 7 Redeployment placement ─────────────────────────────────────────
  if (want('7')) {
    await scenario(page, 'redeploy_placement');
    // phone: the unit stands on the board's top edge under the caption, a few px wide: turn the view a quarter (the
    // touch toolbar's Board button) so it sits on the right edge, clear of the caption and the prompt
    if (phone) await page.locator('#board-host button[data-touch="board-rotate"]').first().tap();
    await page.evaluate(() => (window as unknown as { __game: { selectUnit(id: string): boolean } }).__game.selectUnit('U_WITCHSEEKERS_C')); // a token tap
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click();
    await page.locator('button', { hasText: 'Redeploy Witchseekers' }).first().click();
    const prompt = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="RedeployPlacement"]');
    await prompt.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const shown = await prompt.isVisible();
    const pos0 = await page.evaluate(() => (window as unknown as { __game: { getState(): { units: { [id: string]: { models: Array<{ position: { x: number; y: number } }> } } } } }).__game.getState().units.U_WITCHSEEKERS_C.models.map((m) => m.position));
    // drag the second model on the board (a real pointer drag)
    const m2 = page.locator('#board-host svg g.model[data-unit="U_WITCHSEEKERS_C"][data-model="m2"]');
    const bb = await m2.boundingBox();
    if (bb) {
      const a = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
      if (phone) {
        // one finger (CDP touch events, as a hand on the screen; apps/game/e2e/rotate.ts)
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y, id: 1 }] });
        for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x - i * 5, y: a.y + i, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else {
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + i * 2, a.y + i * 5);
        await page.mouse.up();
      }
    }
    await page.waitForTimeout(400);
    const status = ((await prompt.locator('[data-uk-board-status]').textContent().catch(() => '')) ?? '').trim();
    await shot('7-redeploy-drafted');
    const confirm = prompt.locator('[data-uk-submit="board"]');
    const enabled = await confirm.isEnabled().catch(() => false);
    if (enabled) await confirm.click();
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { meta: { phase: number }; units: { [id: string]: { models: Array<{ position: { x: number; y: number } }> } } } } }).__game.getState();
      return { phase: st.meta.phase, pos: st.units.U_WITCHSEEKERS_C.models.map((m) => m.position) };
    });
    const moved = Math.hypot(after.pos[1].x - pos0[1].x, after.pos[1].y - pos0[1].y);
    check(shown && bb !== null && status === 'Move is legal.' && enabled, `${name} 7: "Redeploy Witchseekers" opens the redeploy set-up; a drag of a model drafts it ("${status}")`);
    check(moved > 10 && after.phase !== 2, `${name} 7: Confirm redeploys the unit (the drag moved it as a whole: model 2 ${moved.toFixed(0)}px) and the Redeployment phase is done (phase ${after.phase})`);
    await shot('7-redeploy-done');
  }

  // ── 7b Redeployment out of the zone, fixed profile (GODOT DEFECT Y5-REDEPLOY-ZONE) ───────────────────────────
  if (want('7b')) {
    await scenario(page, 'redeploy_placement_fixed');
    const fixedOn = await page.evaluate(() => {
      const d = (window as unknown as { __game: { play: { mounted: { ui: { session: { ctx: { settings: { godotDefects?: Set<string> } } } } } } } }).__game.play.mounted.ui.session.ctx.settings.godotDefects;
      return d !== undefined && !d.has('Y5-REDEPLOY-ZONE');
    });
    // phone: the view turned to exactly 90° (the turn is kept on the device: step 7 may have turned it already)
    for (let i = 0; phone && i < 4; i++) {
      const rot = await page.evaluate(() => Number(document.querySelector('#board-host svg')?.getAttribute('data-rot') ?? 0));
      if (rot === 90) break;
      await page.locator('#board-host button[data-touch="board-rotate"]').first().tap();
      await page.waitForTimeout(150);
    }
    await page.evaluate(() => (window as unknown as { __game: { selectUnit(id: string): boolean } }).__game.selectUnit('U_WITCHSEEKERS_C'));
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click();
    await page.locator('button', { hasText: 'Redeploy Witchseekers' }).first().click();
    const prompt = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="RedeployPlacement"]');
    await prompt.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const promptShown = await prompt.isVisible();
    const m2 = page.locator('#board-host svg g.model[data-unit="U_WITCHSEEKERS_C"][data-model="m2"]');
    const bb = await m2.boundingBox();
    if (bb) {
      const a = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
      // far out of P1's zone (to mid-board): down the board on the desktop; on the turned phone view the board's
      // y runs right-to-left
      if (phone) {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y, id: 1 }] });
        for (let i = 1; i <= 20; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x - i * 9, y: a.y + i, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else {
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        for (let i = 1; i <= 20; i++) await page.mouse.move(a.x + i, a.y + i * 20);
        await page.mouse.up();
      }
    }
    await page.waitForTimeout(400);
    const status = ((await prompt.locator('[data-uk-board-status]').textContent().catch(() => '')) ?? '').trim();
    const confirmOn = await prompt.locator('[data-uk-submit="board"]').isEnabled().catch(() => true);
    const drafted = await page.evaluate(() => {
      const el = document.querySelector('#board-host svg g.model[data-unit="U_WITCHSEEKERS_C"][data-model="m2"]');
      return el ? el.getBoundingClientRect().y : null;
    });
    await shot('7b-redeploy-out-of-zone');
    const st = await page.evaluate(() => {
      const s = (window as unknown as { __game: { getState(): { meta: { phase: number }; units: { [id: string]: { models: Array<{ position: { x: number; y: number } }> } } } } }).__game.getState();
      return { phase: s.meta.phase, y: s.units.U_WITCHSEEKERS_C.models[1].position.y };
    });
    check(fixedOn, `${name} 7b: the game plays Y5-REDEPLOY-ZONE fixed (scenario rules_profile)`);
    check(promptShown && /Model must be placed within own deployment zone/.test(status) && !confirmOn, `${name} 7b: a drag of the unit to mid-board is refused ("${status}"), Confirm off (drafted model at screen y ${drafted === null ? '?' : Math.round(drafted)})`);
    check(st.phase === 2 && st.y === 50, `${name} 7b: nothing redeployed (phase ${st.phase}, model 2 still at y ${st.y})`);
  }

  // ── 10 Heroic Intervention before the Fight phase (GODOT DEFECT Y5-5; scenarios hi_fight_entry_{faithful,fixed}) ──
  if (want('10')) {
    for (const prof of ['faithful', 'fixed'] as const) {
      await scenario(page, `hi_fight_entry_${prof}`);
      // set-up (not the feature under test): P1 ends the Charge phase; P2's Strike Force makes a Heroic Intervention
      // (Into the Fray) on the Shield-Captain 2.5" away and its move, through the same pipeline the UI uses
      const setup = await page.evaluate(() => {
        const g = (window as unknown as { __game: { getState(): Dict; dispatch(a: Dict): { success: boolean; error?: string } } }).__game;
        const out: string[] = [];
        const end = g.dispatch({ type: 'END_CHARGE', player: 1 });
        out.push(`END_CHARGE ${end.success}`);
        let used = false;
        for (let seed = 0; seed < 20 && !used; seed++) {
          const r = g.dispatch({ type: 'USE_HEROIC_INTERVENTION', unit_id: 'U_STRIKE_FORCE_A', player: 2, mode: 'into_the_fray', payload: { rng_seed: seed } });
          const st = g.getState() as { phase_state?: { charge?: { heroic_intervention_unit_id?: string } } };
          used = r.success && st.phase_state?.charge?.heroic_intervention_unit_id === 'U_STRIKE_FORCE_A';
          if (!r.success) out.push(`USE ${seed}: ${r.error}`);
        }
        out.push(`USE ${used}`);
        const st = g.getState() as { units: { [id: string]: { models: Array<{ position: { x: number; y: number } }> } } };
        const a = st.units.U_STRIKE_FORCE_A.models[0].position;
        const c = st.units.U_SHIELD_CAPTAIN_A.models[0].position;
        // 2" straight at the Shield-Captain: its base edge ends 0.5" away (engagement range)
        const k = 80 / Math.hypot(c.x - a.x, c.y - a.y);
        const to = { x: a.x + (c.x - a.x) * k, y: a.y + (c.y - a.y) * k };
        const mv = g.dispatch({ type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U_STRIKE_FORCE_A', player: 2, payload: { per_model_paths: { m1: [[a.x, a.y], [to.x, to.y]] } } });
        out.push(`APPLY ${mv.success}${mv.error ? ` ${mv.error}` : ''}`);
        return { text: out.join('; '), end: to };
      });
      await takeHandoff(page);
      await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
      await page.waitForTimeout(400);
      const st = await page.evaluate(() => {
        const s = (window as unknown as { __game: { getState(): Dict } }).__game.getState() as { meta: { phase: number }; units: { [id: string]: { flags: Dict; models: Array<{ position: { x: number; y: number } }> } }; phase_state: { fight?: { sequencer_11e?: { engaged_at_step_start?: Dict } } } };
        return { phase: s.meta.phase, wb: s.units.U_STRIKE_FORCE_A.flags, pos: s.units.U_STRIKE_FORCE_A.models[0].position, engaged: s.phase_state.fight?.sequencer_11e?.engaged_at_step_start ?? {} };
      });
      const prompt = ((await page.locator('.uk-hud-prompt').textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
      await shot(`10-hi-fight-entry-${prof}`);
      check(/USE true/.test(setup.text) && /APPLY true/.test(setup.text) && st.phase === 10 && Math.hypot(st.pos.x - setup.end.x, st.pos.y - setup.end.y) < 0.5, `${name} 10 ${prof}: set-up — Heroic Intervention used and the Strike Force moved 2" into the Shield-Captain; the Fight phase began (${setup.text}; phase ${st.phase})`);
      // on screen: the Pile In prompt tags the Shield-Captain "[Engaged]" only when the entry saw the Strike Force beside it
      const scEngaged = /Pile in: Shield-Captain \[Engaged\]/.test(prompt);
      if (prof === 'fixed') check(scEngaged && st.wb.is_engaged === true && st.wb.was_eligible_to_fight === true && st.engaged.U_STRIKE_FORCE_A === true, `${name} 10 fixed: the Fight phase starts with the Strike Force engaged and eligible (flags ${JSON.stringify(st.wb)}; sequencer ${JSON.stringify(st.engaged)}); prompt "${prompt.slice(0, 120)}"`);
      else check(!scEngaged && st.wb.is_engaged !== true && st.engaged.U_STRIKE_FORCE_A !== true, `${name} 10 faithful: Godot's order — the Fight phase was entered before the move landed (Strike Force not engaged at entry: ${JSON.stringify(st.engaged)}); prompt "${prompt.slice(0, 120)}"`);
    }
  }

  // ── 11 Charge target pick after a Shooting-phase weapon hover (W13 GX-charge-u-no-declare-charge-button-after-a-target) ──
  if (want('11')) {
    // Y4's app-turn gap state (fixed profile, R4 P1; apps/game/e2e/charge-ui-scenarios/gx_charge_t7_state.json.gz),
    // re-entered at its Shooting phase (has_shot cleared) so the same turn reaches the Charge phase through the UI's own path
    const gz = readFileSync(join(here, 'charge-ui-scenarios', 'gx_charge_t7_state.json.gz'));
    const st = JSON.parse(gunzipSync(gz).toString('utf8')).state as { meta: Dict; units: { [id: string]: { owner: number; flags?: Dict } } };
    st.meta.phase = 8;
    for (const u of Object.values(st.units)) if (u.owner === 1 && u.flags) { delete u.flags.has_shot; delete u.flags.last_shot_idx; }
    await page.goto(srv.url);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(async (s) => { await (window as unknown as { __game: { app: { startLoaded(s: Dict, c: Dict): Promise<void> } } }).__game.app.startLoaded(s, { mode: 'hotseat', label: 'gx charge t7', seed: 1, aiSeed: 2, inActionSeed: 3 }); }, st as Dict);
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    await takeHandoff(page);
    await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
    // Shooting: a shooter's weapon tree, the pointer over a weapon row (its forecast), then the phase ends
    await page.evaluate(() => (window as unknown as { __game: { selectUnit(id: string): boolean } }).__game.selectUnit('U_CUSTODIAN_GUARD_B'));
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click().catch(() => undefined);
    const selShooter = page.locator('button[data-action-type="SELECT_SHOOTER"]').first();
    if (await selShooter.count()) await selShooter.click();
    // the "Unit Selected To Shoot" stratagem window opens over the board first: No stratagem
    const noStrat = page.getByRole('button', { name: 'No stratagem' });
    if (await noStrat.isVisible().catch(() => false)) await noStrat.click();
    await page.waitForTimeout(300);
    // the pointer on a weapon row (its ⚔ FORECAST follows the hovered weapon): a plain pointer move, as a player's
    const wrow = page.locator('#weapon-tree .weapon-row[data-weapon]').first();
    await wrow.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    if (await wrow.isVisible()) await wrow.scrollIntoViewIfNeeded().catch(() => undefined);
    const wb = (await wrow.isVisible()) ? await wrow.boundingBox() : null;
    if (wb) await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2);
    await page.waitForTimeout(300);
    const hovered = wb !== null && (await page.evaluate((p) => !!document.elementFromPoint(p.x, p.y)?.closest('#weapon-tree .weapon-row'), { x: wb.x + wb.width / 2, y: wb.y + wb.height / 2 }));
    // then the pointer goes to the board (as a player's next token tap does): no panel hover until the charge pick
    const bb = await page.locator('#board-host svg').boundingBox();
    if (bb) await page.mouse.move(bb.x + bb.width * 0.5, bb.y + bb.height * 0.15);
    // set-up: the Shooting phase played on (skip / end) to the Charge phase, through the UI's own pipeline
    const ended = await page.evaluate(() => {
      const g = (window as unknown as { __game: { getState(): Dict; availableActions(): Dict[]; dispatch(a: Dict): { success: boolean } } }).__game;
      for (let i = 0; i < 40; i++) {
        const st = g.getState() as { meta: { phase: number; active_player: number }; phase_state?: { base?: { _window_pending?: { player?: number } } } };
        if (Number(st.meta.phase) === 9) break;
        const decider = Number(st.phase_state?.base?._window_pending?.player ?? 0);
        if (decider > 0) {
          if (!g.dispatch({ type: 'DECLINE_WINDOW_STRATAGEM', player: decider }).success) break;
          continue;
        }
        const acts = g.availableActions();
        const pick = acts.find((a) => String(a.type) === 'SKIP_UNIT') ?? acts.find((a) => /^END_/.test(String(a.type)));
        if (!pick || !g.dispatch({ ...pick, player: pick.player ?? st.meta.active_player }).success) break;
      }
      return Number((g.getState() as { meta: { phase: number } }).meta.phase);
    });
    await takeHandoff(page);
    await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
    // Charge: the Blade Champion, then its target row pressed through the element itself (as app-turn's press does):
    // the hover must not redraw the panel under the pointer
    await page.evaluate(() => (window as unknown as { __game: { selectUnit(id: string): boolean } }).__game.selectUnit('U_BLADE_CHAMPION_A'));
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click().catch(() => undefined);
    const row = await page.$('#charge-targets [data-ui="charge-target"][data-target="U_GHAZGHKULL_THRAKA_A"]');
    let clickErr = '';
    // the pointer arrives on the row first (hover): the row must still be the node the press is bound to
    if (row) await row.hover({ timeout: 3000 }).catch((e: unknown) => { clickErr = String(e).split('\n')[0]; });
    const stillSame = row ? await row.evaluate((el) => el.isConnected) : false;
    if (row && clickErr === '') await row.click({ timeout: 3000 }).catch((e: unknown) => { clickErr = String(e).split('\n')[0]; });
    const declare = page.locator('#declare-charge');
    const declareText = ((await declare.textContent().catch(() => '')) ?? '').trim();
    const declareOn = await declare.isEnabled().catch(() => false);
    await shot('11-charge-target-picked');
    check(hovered && ended === 9 && row !== null && clickErr === '' && stillSame && declareText === 'Declare charge (1)' && declareOn, `${name} 11: after a weapon-row hover in Shooting (pointer on a weapon row ${hovered}; phase after END_SHOOTING ${ended}), the Charge phase's "Ghazghkull Thraka" row takes the press (the row not redrawn: ${stillSame}; ${clickErr || 'clicked'}) and "${declareText}" is on`);
    if (declareOn) await declare.click();
    await page.waitForTimeout(400);
    const declared = await page.evaluate(() => {
      const s = (window as unknown as { __game: { getState(): { phase_state?: { charge?: { pending_charges?: Dict } } } } }).__game.getState();
      return Object.keys(s.phase_state?.charge?.pending_charges ?? {});
    });
    await shot('11-charge-declared');
    check(declared.includes('U_BLADE_CHAMPION_A'), `${name} 11: Declare charge declares the Blade Champion's charge on Ghazghkull (pending ${JSON.stringify(declared)})`);
  }

  // ── 12 A ui-kit highlight's hover-out leaves the board panel's buttons in place (W13 follow-up) ──
  if (want('12')) {
    // the same gap state at its Shooting phase: SELECT_SHOOTER opens the "Unit Selected To Shoot" window, whose
    // option highlights its unit on the board (data-uk-highlight -> BoardUI.setHighlights)
    const gz = readFileSync(join(here, 'charge-ui-scenarios', 'gx_charge_t7_state.json.gz'));
    const st = JSON.parse(gunzipSync(gz).toString('utf8')).state as { meta: Dict; units: { [id: string]: { owner: number; flags?: Dict } } };
    st.meta.phase = 8;
    for (const u of Object.values(st.units)) if (u.owner === 1 && u.flags) { delete u.flags.has_shot; delete u.flags.last_shot_idx; }
    await page.goto(srv.url);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(async (s) => { await (window as unknown as { __game: { app: { startLoaded(s: Dict, c: Dict): Promise<void> } } }).__game.app.startLoaded(s, { mode: 'hotseat', label: 'gx highlight', seed: 1, aiSeed: 2, inActionSeed: 3 }); }, st as Dict);
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    await takeHandoff(page);
    await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
    await page.evaluate(() => (window as unknown as { __game: { selectUnit(id: string): boolean } }).__game.selectUnit('U_CUSTODIAN_GUARD_B'));
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click().catch(() => undefined);
    const selShooter = page.locator('button[data-action-type="SELECT_SHOOTER"]').first();
    if (await selShooter.count()) await selShooter.click();
    // the pointer on the window's option: its unit is highlighted on the board
    const opt = page.locator('[data-uk-highlight]').filter({ hasText: 'Custodian Guard' }).first();
    await opt.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const ob = (await opt.isVisible()) ? await opt.boundingBox() : null;
    if (ob) await page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2);
    await page.waitForTimeout(300);
    const lit = await page.evaluate(() => (window as unknown as { __game: { play: { mounted: { ui: { highlights: string[] } } } } }).__game.play.mounted.ui.highlights.join(','));
    // then onto a board panel button (a weapon row's button): the hover-out clears the highlight, the button stays put
    const wbtn = await page.$('#weapon-tree .weapon-row[data-weapon] button[data-ui="weapon"]');
    if (wbtn && phone) await wbtn.scrollIntoViewIfNeeded().catch(() => undefined);
    const wb = wbtn ? await wbtn.boundingBox() : null;
    if (wb) await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2);
    await page.waitForTimeout(300);
    const cleared = await page.evaluate(() => (window as unknown as { __game: { play: { mounted: { ui: { highlights: string[] } } } } }).__game.play.mounted.ui.highlights.length === 0);
    const same = wbtn ? await wbtn.evaluate((el) => el.isConnected) : false;
    await shot('12-highlight-hover-out');
    check(ob !== null && lit === 'U_CUSTODIAN_GUARD_B' && wb !== null && cleared && same, `${name} 12: the window option highlights ${lit || '(nothing)'}; the pointer moving on to a weapon button clears it (${cleared}) and that button is the same node (${same})`);
  }

  // ── 9 Unit colour / label (UnitColorPickerPopup, the Custom Label dialog, ArmyPanel row, unit_color_display_mode) ──
  if (want('9')) {
    await scenario(page, 'movement_lock_mode');
    // a P1 squad of 2+ models on the board (its letter shows under the bases without the name plate)
    const uid = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { units: { [id: string]: { owner: number; status: number; models: Array<{ alive?: boolean; position?: unknown }> } } } } }).__game.getState();
      const ids = [...document.querySelectorAll('#board-host svg g.unit[data-owner="1"]')].map((g) => g.getAttribute('data-unit') ?? '');
      return ids.find((id) => (st.units[id]?.models ?? []).filter((m) => m.alive !== false && m.position).length >= 2) ?? '';
    });
    const ringOf = () => page.evaluate((u) => document.querySelector(`#board-host svg g.unit[data-unit="${u}"] .faction-ring`)?.getAttribute('data-color') ?? '', uid);
    const swatchOf = () => page.locator(`.uk-army-strip [data-uk-unit="${uid}"] .uk-strip-swatch`).getAttribute('data-color');
    const lettersOf = () => page.evaluate((u) => [...document.querySelectorAll(`#board-host svg text.letter-label[data-unit="${u}"]`)].map((t) => t.textContent ?? ''), uid);
    const stripLabel = () => page.locator(`.uk-army-strip [data-uk-unit="${uid}"] .uk-strip-label`).innerText();
    const pickOther = async (): Promise<string> => {
      const picker = page.locator('#unit-color-picker');
      await picker.waitFor({ state: 'visible', timeout: 5000 });
      const b = picker.locator('button.swatch:not([data-current])').first();
      const c = String(await b.getAttribute('data-color'));
      await b.click();
      return c;
    };
    const c0 = await ringOf();
    check(uid !== '' && c0 !== '' && (await swatchOf()) === c0, `${name} 9: set-up — P1 squad ${uid}: board ring #${c0}, the army strip's swatch the same`);
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="army"]').click();
    let c1 = '';
    if (!phone) {
      // the right-click menu on its token (Main._show_unit_context_menu)
      const box = await page.locator(`#board-host svg g.unit[data-unit="${uid}"] g.model:not(.dead)`).last().boundingBox();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, { button: 'right' });
      const menu = page.locator('#unit-context-menu');
      await menu.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
      const items = (await menu.locator('button').allInnerTexts()).map((t) => t.trim());
      await shot('9a-context-menu');
      check(items.slice(0, 3).join('|') === 'Change Color|Change Label|Unit Stats' && (await menu.getAttribute('data-unit')) === uid, `${name} 9: a right-click on the token opens its menu (${items.join(' | ')})`);
      await menu.locator('button[data-ctx="color"]').click();
      c1 = await pickOther();
    } else {
      // the phone has no right-click: the army strip row's swatch
      await page.locator(`.uk-army-strip [data-uk-unit="${uid}"] .uk-strip-swatch`).click();
      c1 = await pickOther();
    }
    await page.waitForTimeout(200);
    check(c1 !== c0 && (await ringOf()) === c1 && (await swatchOf()) === c1 && (await page.locator('#unit-color-picker').count()) === 0, `${name} 9: Change Color (${phone ? 'strip swatch' : 'menu'}) -> a palette swatch: board ring #${await ringOf()}, strip swatch #${await swatchOf()} (was #${c0})`);
    // the label: the menu's Change Label (desktop) / the strip's label field (phone)
    if (!phone) {
      const box = await page.locator(`#board-host svg g.unit[data-unit="${uid}"] g.model:not(.dead)`).last().boundingBox();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, { button: 'right' });
      await page.locator('#unit-context-menu button[data-ctx="label"]').click();
    } else await page.locator(`.uk-army-strip [data-uk-unit="${uid}"] .uk-strip-label`).click();
    await page.locator('#unit-label-input').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#unit-label-input').fill('ZZ9');
    await shot('9b-label-dialog');
    await page.locator('#unit-label-dialog button[data-lbl="ok"]').click();
    await page.waitForTimeout(200);
    const letters = await lettersOf();
    check(letters.length > 0 && letters.every((l) => l === 'ZZ9') && (await stripLabel()).trim() === 'ZZ9', `${name} 9: Change Label "ZZ9": the squad's letters on the board ${JSON.stringify(letters)}, the strip's label "${(await stripLabel()).trim()}"`);
    let c2 = c1;
    if (!phone) {
      // the desktop strip swatch too (ArmyPanel row)
      await page.locator(`.uk-army-strip [data-uk-unit="${uid}"] .uk-strip-swatch`).click();
      c2 = await pickOther();
      await page.waitForTimeout(200);
      check(c2 !== c1 && (await ringOf()) === c2 && (await swatchOf()) === c2, `${name} 9: the army strip's swatch opens the same picker: board ring #${await ringOf()} (was #${c1})`);
    }
    // Settings > Visual > Unit Color: Full Base -> every base in its squad colour
    // the base's fill as rrggbb (the letter style writes '#rrggbb' or 'rgb(r,g,b)')
    const baseFill = () => page.evaluate((u) => {
      const f = document.querySelector(`#board-host svg g.unit[data-unit="${u}"] g.model:not(.dead) > :first-child`)?.getAttribute('fill') ?? '';
      const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(f);
      return m ? `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}` : f.toLowerCase();
    }, uid);
    const ringFill = await baseFill();
    const panOf = () => page.evaluate(() => (document.querySelector('#board-host [data-pan]') as HTMLElement | null)?.dataset.pan ?? (document.querySelector('[data-pan]') as HTMLElement | null)?.dataset.pan ?? '?');
    const pan0 = await panOf();
    await topbarClick(page, '#btn-game-settings');
    const set = page.locator('#settings-screen .uk-settings');
    await set.waitFor({ state: 'visible', timeout: 5000 });
    await set.locator('[data-uk-set-tab="Visual"]').click();
    await set.locator('select[data-uk-set="unit_color_display_mode"]').selectOption('full');
    await page.waitForTimeout(300);
    // live, under the open Settings menu (SettingsService.unit_color_display_changed): the tokens repaint now and the
    // board's camera stays put (Z2 fb12e5086: the fit leaves it alone under a full-screen overlay)
    const liveOn = (await page.locator('#board-host svg g.units[data-unit-color="full"]').count()) === 1;
    const liveFill = await baseFill();
    const panLive = await panOf();
    const menuOpen = await set.isVisible();
    await shot('9c-full-base-live-settings');
    check(menuOpen && liveOn && liveFill === `#${c2}` && panLive === pan0, `${name} 9: with Settings still open, Unit Color "Full Base" repaints the tokens at once (fill ${liveFill}) and the view does not move (pan ${pan0} -> ${panLive})`);
    await set.locator('[data-uk-set-close]').click();
    await page.waitForTimeout(300);
    const fullOn = (await page.locator('#board-host svg g.units[data-unit-color="full"]').count()) === 1;
    const fullFill = await baseFill();
    const pan1 = await panOf();
    if (phone) await page.locator('.uk-tab[data-uk-hud-tab="army"]').click().catch(() => undefined);
    await shot('9c-full-base');
    check(fullOn && fullFill === `#${c2}` && ringFill !== fullFill && pan0 === pan1, `${name} 9: Settings › Unit Color "Full Base": the squad's bases fill with #${c2} (fill ${fullFill}; Ring Only was ${ringFill}); the view did not move (pan ${pan0} -> ${pan1})`);
  }

  check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

// ── 8 Load a save into an online game (WebLobby SAVE-15 "Resume Saved Game": host only) ──────────────
type Game = { getState(): { meta: { phase: number; battle_round: number } }; play: { roomId: string; hosted?: unknown; guest?: { link: { client: { state: { meta: { phase: number; battle_round: number } } } } } } };
async function openOnline(ctxOpts: Dict, who: string, relayUrl: string, errors: string[]): Promise<Page> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(`${who}: ${String(e)}`));
  pg.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(`${who}: ${m.text()}`);
  });
  await pg.goto(srv.url);
  await pg.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await pg.click('#btn-settings');
  await pg.fill('#set-relay', relayUrl);
  await pg.click('#btn-save-settings');
  return pg;
}
const guestJoin = async (guest: Page, invite: string): Promise<void> => {
  await guest.goto('about:blank'); // a hash-only navigation would not reload the page
  await guest.goto(invite);
  await guest.waitForSelector('#game #board-host svg', { timeout: 60000 });
};
const guestMeta = (guest: Page): Promise<{ phase: number; round: number; room: string } | null> =>
  guest.evaluate(() => {
    const p = (window as unknown as { __game: Game }).__game.play;
    const st = p?.guest?.link.client.state;
    return st ? { phase: Number(st.meta.phase), round: Number(st.meta.battle_round), room: String(p.roomId) } : null;
  });
async function runOnline(name: string, hostOpts: Dict, guestOpts: Dict, relayUrl: string): Promise<void> {
  const errors: string[] = [];
  const host = await openOnline(hostOpts, 'host', relayUrl, errors);
  const guest = await openOnline(guestOpts, 'guest', relayUrl, errors);
  const shot = (pg: Page, step: string) => pg.screenshot({ path: join(out, `player-features-${name}-${step}.png`) });
  await host.goto(`${srv.url}?scenario=movement_lock_mode&mode=host`);
  await host.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await host.waitForSelector('#invite-link', { timeout: 30000 });
  await guestJoin(guest, await host.inputValue('#invite-link'));
  await host.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 20000 }).catch(() => undefined);
  const room0 = await host.evaluate(() => (window as unknown as { __game: Game }).__game.play.roomId);
  // the host saves (the Save & Load dialog), then the game goes on past the save
  await topbarClick(host, '#btn-save-load');
  await host.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await host.fill('#sl-name', 'W12 online');
  await host.locator('#sl-save').click();
  if (!(await host.locator('.uk-sl-row[data-name="W12 online"]').waitFor({ timeout: 10000 }).then(() => true, () => false))) {
    await shot(host, '8-debug-save');
    const lines = await host.evaluate(() => ((window as unknown as { __game: { lines: string[] } }).__game.lines ?? []).filter((l) => /save-load/.test(l)).slice(-5));
    throw new Error(`the host's save is not listed: ${JSON.stringify(lines)}`);
  }
  await host.locator('#sl-close').click();
  const saved = await host.evaluate(() => { const m = (window as unknown as { __game: Game }).__game.getState().meta; return { phase: Number(m.phase), round: Number(m.battle_round) }; });
  const on = await playOn(host, `Number(st.meta.phase) !== ${saved.phase}`);
  const moved = await host.evaluate(() => Number((window as unknown as { __game: Game }).__game.getState().meta.phase));
  for (let t = 0; t < 20 && (await guestMeta(guest))?.phase !== moved; t++) await guest.waitForTimeout(250);
  check(on.note === 'ok' && (await guestMeta(guest))?.phase === moved, `${name} 8: set-up — online game (host P1, guest P2), host saved "W12 online" in phase ${saved.phase}, the game went on to phase ${moved} on both pages (${on.note})`);
  // the guest cannot load (Godot's SaveLoadDialog hides Load when the peer is not the host)
  await topbarClick(guest, '#btn-save-load');
  await guest.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  const guestLoads = await guest.locator('#save-load-dialog [data-sl="load"], #save-load-dialog [data-sl="slot-load"]').count();
  await shot(guest, '8-guest-no-load');
  await guest.locator('#sl-close').click();
  check(guestLoads === 0, `${name} 8: the guest's Save & Load has no Load (${guestLoads} load buttons)`);
  // the host loads it: a new hosted room from the save, its invite in the lobby panel
  await topbarClick(host, '#btn-save-load');
  await host.locator('.uk-sl-row[data-name="W12 online"]').click();
  await host.locator('#sl-load').click();
  await host.locator('[data-sl="confirm-yes"]').click();
  await host.waitForFunction((r) => { const p = (window as unknown as { __game: Game }).__game.play; return !!p?.hosted && p.roomId !== r; }, room0, { timeout: 30000 });
  await host.waitForSelector('#invite-link', { timeout: 30000 });
  const loaded = await host.evaluate(() => { const g = (window as unknown as { __game: Game }).__game; const m = g.getState().meta; return { phase: Number(m.phase), round: Number(m.battle_round), room: g.play.roomId, hosted: !!g.play.hosted }; });
  check(loaded.hosted && loaded.phase === saved.phase && loaded.round === saved.round, `${name} 8: the host's Load starts a new hosted room ${loaded.room} from the save (R${loaded.round} phase ${loaded.phase} == saved R${saved.round} phase ${saved.phase}); the lobby panel shows its invite`);
  await shot(host, '8-host-loaded-invite');
  await guest.waitForSelector('#host-gone, #disconnect-dialog', { timeout: 20000 }).catch(() => undefined);
  const gone = await guest.evaluate(() => ({ goneEl: !!document.getElementById('host-gone'), overlay: (document.querySelector('#overlay')?.firstElementChild as HTMLElement | null)?.id ?? '', hostGone: !!(window as unknown as { __game: { play: { guest?: { link: { hostGone: boolean } } } } }).__game.play?.guest?.link.hostGone }));
  await shot(guest, '8-guest-old-room');
  check(gone.hostGone && (gone.goneEl || gone.overlay === 'disconnect-dialog'), `${name} 8: the guest of the old room is told the host left (the Connection Lost dialog / host-gone panel: ${JSON.stringify(gone)})`);
  // the guest joins the new invite and plays the loaded game
  await guestJoin(guest, await host.inputValue('#invite-link'));
  await host.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 20000 }).catch(() => undefined);
  let gm = await guestMeta(guest);
  for (let t = 0; t < 20 && gm?.room !== loaded.room; t++) {
    await guest.waitForTimeout(250);
    gm = await guestMeta(guest);
  }
  const lobbyGone = !(await host.locator('#lobby-panel').count());
  check(gm !== null && gm.room === loaded.room && gm.phase === saved.phase && gm.round === saved.round && lobbyGone, `${name} 8: the guest joins with the new invite and gets the loaded state (${JSON.stringify(gm)}); the host's lobby panel closes`);
  await guest.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
  await shot(guest, '8-guest-joined-loaded');
  check(errors.length === 0, `${name} 8: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await host.context().close();
  await guest.context().close();
}

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
let relay: { start(): Promise<number>; close(): Promise<void> } | null = null;
try {
  await run('desktop', DESKTOP, false);
  await run('phone', { ...devices['iPhone 13'] }, true);
  if (want('8')) {
    const { LegacyRelay } = (await import('@w40k/net/test-support/legacy-relay')) as unknown as { LegacyRelay: new () => { start(): Promise<number>; close(): Promise<void> } };
    relay = new LegacyRelay();
    const relayUrl = `ws://127.0.0.1:${await relay.start()}`;
    await runOnline('desktop', DESKTOP, { ...devices['iPhone 13'] }, relayUrl);
    await runOnline('phone', { ...devices['iPhone 13'] }, DESKTOP, relayUrl);
  }
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await relay?.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed === 0 ? 0 : 1);
