// Shared e2e steps for the what-if option builder's board (@w40k/board BoardUI): click a
// phase action in its panel; drag one of the actor's units a few inches towards the middle.
// The board has no test hooks of its own beyond BoardUI's data-* mirrors.

export interface DragPage {
  evaluate<T>(f: string): Promise<T>;
  waitForFunction(f: string, arg?: unknown, o?: { timeout?: number }): Promise<unknown>;
  mouse: { move(x: number, y: number, o?: { steps?: number }): Promise<void>; down(): Promise<void>; up(): Promise<void> };
  keyboard: { down(key: string): Promise<void>; up(key: string): Promise<void> };
  locator(sel: string): { click(o?: unknown): Promise<void>; count(): Promise<number>; first(): { click(o?: unknown): Promise<void> } };
}

/** Click the board panel's button for an action type (e.g. END_COMMAND); false when it is not offered. */
export async function boardAction(pg: DragPage, type: string): Promise<boolean> {
  const sel = `#whatif-board-panel button[data-action-type="${type}"]`;
  if ((await pg.locator(sel).count()) === 0) return false;
  const before = await pg.evaluate<string>(`document.querySelector('#whatif-board')?.dataset.history ?? ''`);
  await pg.locator(sel).first().click();
  await pg.waitForFunction(`document.querySelector('#whatif-board')?.dataset.history !== ${JSON.stringify(before)}`, undefined, { timeout: 15000 });
  return true;
}

/** How many CONFIRM_UNIT_MOVE steps the option has (the what-if's step list mirrors the board's history). */
const confirms = (pg: DragPage): Promise<number> => pg.evaluate<number>(`((document.querySelector('#whatif-steps')?.textContent ?? '').match(/CONFIRM_UNIT_MOVE/g) ?? []).length`);
/** How many STAGE_MODEL_MOVE steps (models dropped somewhere) the option has. */
const stages = (pg: DragPage): Promise<number> => pg.evaluate<number>(`((document.querySelector('#whatif-steps')?.textContent ?? '').match(/STAGE_MODEL_MOVE/g) ?? []).length`);

/**
 * Drag a unit the actor can act with `inches` towards the board's middle row (then shorter, then away); returns the
 * unit id once the engine accepted the move and it was confirmed ('' when no unit could). The board sends
 * BEGIN_NORMAL_MOVE when the drag starts (Godot's order, Z4-1), so a history change alone is not a move: the drop
 * confirms it (CONFIRM_UNIT_MOVE), or the board panel offers Confirm Move, which is pressed as the board's own e2e does.
 */
export async function boardDrag(pg: DragPage, inches = 3): Promise<string> {
  const ids = await pg.evaluate<string[]>(`[...document.querySelectorAll('#whatif-board svg g.unit.can-act')].map((g) => g.getAttribute('data-unit'))`);
  const c0 = await confirms(pg);
  for (const id of ids) {
    const tries: Array<[number, number]> = [[inches, 1], [Math.min(2, inches), 1], [1, 1], [inches, -1], [1, -1]];
    let declined = 0;
    for (let t = 0; t < tries.length; t++) {
      const [len, sign] = tries[t];
      const pts = await pg.evaluate<{ a: { x: number; y: number }; b: { x: number; y: number } } | null>(`(() => {
        const svg = document.querySelector('#whatif-board svg'); const g = svg && svg.querySelector('g.unit[data-unit="${id}"] .model');
        if (!g) return null;
        g.scrollIntoView({ block: 'center' });
        const r = g.getBoundingClientRect(); const ctm = svg.getScreenCTM(); const inv = ctm.inverse();
        const a = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        const boardY = new DOMPoint(a.x, a.y).matrixTransform(inv).y; const dir = (boardY < 1200 ? 1 : -1) * ${sign};
        const to = new DOMPoint(a.x, a.y).matrixTransform(inv); const b = new DOMPoint(to.x, to.y + dir * ${len} * 40).matrixTransform(ctm);
        return { a, b: { x: b.x, y: b.y } };
      })()`);
      if (!pts) break;
      const s0 = await stages(pg);
      await pg.mouse.move(pts.a.x, pts.a.y);
      // the whole unit: Shift held on the press (Godot's MovementController, Y3 fb1e3813a: a plain drag carries ONE model,
      // which a 3" drag would take out of coherency, so End This Unit's Move stays disabled)
      await pg.keyboard.down('Shift');
      await pg.mouse.down();
      await pg.keyboard.up('Shift');
      await pg.mouse.move(pts.b.x, pts.b.y, { steps: 12 });
      await pg.waitForFunction(`(() => { const g = document.querySelector('#whatif-board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== null && g.getAttribute('data-valid') !== ''; })()`, undefined, { timeout: 15000 }).catch(() => undefined);
      // a red ghost (the unit cannot end there as a whole): pulled back along the line, as a player watching it would
      // (Y3's active-human dragUnit), released where it turns green; none: released at the start (nothing to move)
      const verdict = (): Promise<string> => pg.evaluate<string>(`document.querySelector('#whatif-board svg g.ghost')?.getAttribute('data-valid') ?? ''`);
      if ((await verdict()) === 'false') {
        let ok = false;
        for (const f of [0.9, 0.75, 0.6, 0.45, 0.3, 0.15]) {
          await pg.mouse.move(pts.a.x + (pts.b.x - pts.a.x) * f, pts.a.y + (pts.b.y - pts.a.y) * f, { steps: 3 });
          await pg.waitForFunction(`(() => { const g = document.querySelector('#whatif-board svg g.ghost'); return !!g && (g.getAttribute('data-valid') ?? '') !== ''; })()`, undefined, { timeout: 5000 }).catch(() => undefined);
          if ((await verdict()) === 'true') {
            console.log(`  [board-drive] ${id} ${len}" x${sign}: red ghost, green at ${f} of the way`);
            ok = true;
            break;
          }
        }
        if (!ok) {
          await pg.mouse.move(pts.a.x, pts.a.y, { steps: 3 });
          console.log(`  [board-drive] ${id} ${len}" x${sign}: no legal spot along the line — released at the start`);
        }
      }
      await pg.mouse.up();
      const decline = '#whatif-board-panel button[data-ui="decline-window"]';
      const declineAll = async (): Promise<void> => {
        for (let i = 0; i < 4 && (await pg.locator(decline).count()) > 0; i++) await pg.locator(decline).first().click();
      };
      // (an enabled one: a drop the engine refuses for coherency leaves it disabled; the next try drags again)
      const confirm = `#whatif-board-panel button[data-action-type="CONFIRM_UNIT_MOVE"]:not([disabled])`;
      // Confirm Move only when this drop staged the models: the BEGIN alone also offers it, and confirming then would
      // record a move of 0" (nothing staged), which is not the drag this helper reports
      if ((await confirms(pg)) === c0 && (await stages(pg)) > s0 && (await pg.locator(confirm).count()) > 0) await pg.locator(confirm).first().click();
      if ((await confirms(pg)) > c0) {
        // a window the move's end opens (e.g. an enemy's reaction to it) is declined, as a player passing would
        await declineAll();
        return id;
      }
      // a drop that staged models the engine will not end the move with (End This Unit's Move disabled, e.g. a group
      // drop placed in part): Reset Unit puts them back before the next try, as a player would
      if ((await confirms(pg)) === c0 && (await stages(pg)) > s0) {
        const why = await pg.evaluate<string>(`document.querySelector('#whatif-board-panel #end-unit-move-why')?.textContent ?? ''`);
        console.log(`  [board-drive] ${id} ${len}" x${sign}: staged, not ended (${why || 'no reason shown'}) — Reset Unit`);
        const reset = '#whatif-board-panel button[data-action-type="RESET_UNIT_MOVE"]:not([disabled])';
        if ((await pg.locator(reset).count()) > 0) await pg.locator(reset).first().click();
      }
      // the press sent BEGIN_NORMAL_MOVE and a stratagem window opened (unit_selected_to_move): decline it as a player
      // would, then drag the same unit again (once per unit)
      if ((await pg.locator(decline).count()) > 0 && declined < 2) {
        await declineAll();
        declined++;
        t--;
      }
    }
  }
  return '';
}
