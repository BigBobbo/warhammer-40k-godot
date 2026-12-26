// What covers the board on screen (BoardUI #fitView): the host's panels over the board's lower part (the game's Pile In
// prompt, the phone's tab sheet) leave the units under them out of reach unless the view pans up. `probe(x, y)` says
// whether a screen point shows the board (true) or something over it (false): document.elementFromPoint in the board.

/** A screen point shows the board (true) or something covers it (false). */
export type BoardProbe = (x: number, y: number) => boolean;

/**
 * The top of what covers the board in the column at screen x: walk up from the board's bottom edge while something
 * covers it. A thin strip of board under a panel that stops a few px short of the edge (Y6: the desktop Pile In prompt)
 * is not where the cover ends: only `gap` px of board in a row is. `bottom` when nothing covers the column.
 */
export function coverTop(probe: BoardProbe, x: number, top: number, bottom: number, step = 6, gap = 32): number {
  let y = bottom - 1;
  let cover = bottom;
  while (y > top) {
    if (!probe(x, y)) cover = y;
    else if (cover - y > gap) break;
    y -= step;
  }
  return cover;
}

/**
 * The board is under a full overlay (the game's in-game Settings menu, a modal): every probed column is covered right
 * at the board's visible top edge AND at the middle of its visible height. A panel over its lower part never reaches
 * the top; a page header over its top (the calc's sticky tab bar, once the board is scrolled under it) never reaches
 * the middle. The fit then leaves the camera as it is (Y5 wave 12: a redraw under Settings measured the menu and panned
 * the view 366 px). `top` / `bottom`: the board's visible screen rows.
 */
export function boardUnderOverlay(probe: BoardProbe, xs: readonly number[], top: number, bottom: number, inset = 8): boolean {
  const middle = (top + bottom) / 2;
  return xs.length > 0 && xs.every((x) => !probe(x, top + inset) && !probe(x, middle));
}
