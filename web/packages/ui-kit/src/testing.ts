// For browser scripts (Playwright), not the apps. On a phone the HUD's panels are a sheet that is closed until its tab
// is tapped (hud.ts). Most phone scripts are about the game, not that sheet, and read / press the panel all the time:
// they keep it open.   const ctx = await pinned(browser.newContext(opts));
// The closed sheet, as a player meets it, is apps/game/e2e/phone-layout.ts's subject.
import { SHEET_PIN_KEY } from './sheet-pin.ts';

export function pinned<P extends Promise<unknown>>(context: P): P {
  const pin = async (): Promise<unknown> => {
    const ctx = await context;
    await (ctx as { addInitScript(script: string): Promise<unknown> }).addInitScript(`try { localStorage.setItem(${JSON.stringify(SHEET_PIN_KEY)}, 'pinned'); } catch {}`);
    return ctx;
  };
  return pin() as P;
}

interface PressablePage {
  locator(selector: string): { isVisible(): Promise<boolean>; click(): Promise<void> };
}

/** Make a top-bar control reachable: on a phone everything but ☰ is behind it (apps/game play.ts #btn-topbar-more). */
export async function openTopbar(page: unknown, selector: string): Promise<void> {
  const p = page as PressablePage;
  if (!(await p.locator(selector).isVisible()) && (await p.locator('#btn-topbar-more').isVisible())) await p.locator('#btn-topbar-more').click();
}

/** Press a top-bar button of the game app, on a desktop or a phone. */
export async function topbarClick(page: unknown, selector: string): Promise<void> {
  await openTopbar(page, selector);
  await (page as PressablePage).locator(selector).click();
}
