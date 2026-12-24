// Board-driving helpers shared by the plan tools e2e scripts (plans.ts, plan-editor.ts): the phase-moving
// buttons and pointer deployment (as e2e/custodes.ts), the Battle Formations form (as e2e/run.ts).
import type { Page } from 'playwright';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The board's phase-moving buttons (e2e/custodes.ts advance). */
export async function advance(page: Page): Promise<string> {
  for (const sel of ['button[data-action-type="CONFIRM_FORMATIONS"]', 'button[data-action-type^="ROLL_OFF"]:not([disabled])', 'button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])', 'button[data-action-type="CONFIRM_FIRST_TURN"]:not([disabled])', '#phase-actions button[data-action-type^="END_"]:not([disabled])', '.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])']) {
    const b = page.locator(`#board-host ${sel}`).first();
    if (await b.count()) {
      const t = (await b.getAttribute('data-action-type')) ?? sel;
      await b.click({ timeout: 3000 }).catch(() => undefined);
      return t;
    }
  }
  return '';
}

/** Deploy the human's next unit by pointer placement in its zone (e2e/custodes.ts deployOne). */
export async function deployOne(page: Page, unitId: string): Promise<void> {
  const btn = page.locator(`#board-host #offboard-units button[data-unit="${unitId}"]`);
  if (!(await btn.count())) return;
  await btn.click();
  const spot = await page.evaluate((u: string) => {
    const ui = (window as any).__game.play.mounted.ui;
    const st = ui.session.state;
    const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[u].owner).poly;
    const inside = (x: number, y: number): boolean => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
    ui.startPlacing(u);
    for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) if (inside(x, y) && ui.placementVerdict(x * 40, y * 40).valid) return { x: x * 40, y: y * 40 };
    return null;
  }, unitId);
  if (!spot) {
    const r = page.locator('#board-host #deploy button[data-action-type="PLACE_IN_RESERVES"]').first();
    if (await r.count()) await r.click();
    return;
  }
  const p = await page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board-host svg')!.scrollIntoView({ block: 'center' }); const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [spot.x, spot.y] as [number, number]);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.waitForFunction(() => document.querySelector('#board-host svg g.ghost.placement')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 }).catch(() => undefined);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(250);
}


/** Board px -> page coordinates through the board SVG's CTM (the board scrolled into view first). */
export async function boardToScreen(page: Page, bx: number, by: number): Promise<{ x: number; y: number }> {
  return page.evaluate(([x, y]: [number, number]) => {
    document.querySelector('#board-host svg')!.scrollIntoView({ block: 'center' });
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, [bx, by] as [number, number]);
}
