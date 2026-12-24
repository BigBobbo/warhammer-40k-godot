// The board's view rotation: Godot's Main.rotate_board_view (Main.gd:8085: +90° per press, snapped to a quarter turn;
// the rotate_board key V, the touch toolbar's "Board"), on the web board (USER DECISION 2026-12-24, C1). View only:
// the state, the actions, saves, replays and online sync never see it; each player / tab turns its own view.
// The board markup (renderBoardSvg) goes inside one group, <g class="w40k-rot" transform="matrix(…)">, and the SVG's
// viewBox takes the turned size, so the camera (zoom / pan on the viewBox) works in VIEW coordinates unchanged and
// every pointer maps to BOARD coordinates through the group's screen CTM. Texts stay upright (ROTATION_CSS, in the
// turned markup only, turns each back about its own box). The HUD caption stays outside the group (top-left of the view, as unturned).
export type BoardRotation = 0 | 90 | 180 | 270;

export const ROTATIONS: readonly BoardRotation[] = [0, 90, 180, 270];

/** A rotation from any number (degrees; snapped to the nearest quarter turn, clockwise). */
export function normRotation(deg: number): BoardRotation {
  const q = ((Math.round(Number(deg) / 90) % 4) + 4) % 4;
  return ROTATIONS[q];
}

/**
 * The clockwise turn of a W x H board as an SVG matrix (a b c d e f: x' = a x + c y + e, y' = b x + d y + f) and the
 * view's size. 90: the board's top edge is on the right of the view; 180: upside down; 270: the top edge on the left.
 */
export function rotationMatrix(rot: BoardRotation, W: number, H: number): { m: [number, number, number, number, number, number]; w: number; h: number } {
  switch (rot) {
    case 90:
      return { m: [0, 1, -1, 0, H, 0], w: H, h: W };
    case 180:
      return { m: [-1, 0, 0, -1, W, H], w: W, h: H };
    case 270:
      return { m: [0, -1, 1, 0, 0, W], w: H, h: W };
    default:
      return { m: [1, 0, 0, 1, 0, 0], w: W, h: H };
  }
}

/** A board point (px) in view coordinates (the turned board's viewBox). */
export function boardToView(rot: BoardRotation, W: number, H: number, x: number, y: number): { x: number; y: number } {
  const { m } = rotationMatrix(rot, W, H);
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** A view point back in board coordinates. */
export function viewToBoard(rot: BoardRotation, W: number, H: number, x: number, y: number): { x: number; y: number } {
  switch (rot) {
    case 90:
      return { x: y, y: H - x };
    case 180:
      return { x: W - x, y: H - y };
    case 270:
      return { x: W - y, y: x };
    default:
      return { x, y };
  }
}

/**
 * The CSS that keeps texts upright on a turned board: each text, and each label box drawn behind one (rect.lbl, a
 * unit's name plate), turned back about its own box (they carry no transform attribute of their own to override).
 */
export const ROTATION_CSS = [90, 180, 270]
  .map((r) => {
    const sel = ['text', 'rect.lbl', 'g.name-plate rect'].map((q) => `.w40k-board[data-rot="${r}"] g.w40k-rot ${q}`).join(', ');
    return `${sel} { transform-box: fill-box; transform-origin: center; transform: rotate(${-r}deg); }`;
  })
  .join('\n');

/**
 * Turn renderBoardSvg's markup: the viewBox gets the turned size, the content goes in the w40k-rot group, the HUD
 * caption (<text class="hud">) stays outside it, and the root says data-rot for the upright-text CSS. Rotation 0
 * returns the markup unchanged (byte for byte).
 */
export function rotateBoardMarkup(svg: string, rot: BoardRotation): string {
  if (!rot) return svg;
  const open = /<svg\b[^>]*>/.exec(svg);
  if (!open) return svg;
  const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(open[0]);
  if (!vb) return svg;
  const W = Number(vb[1]);
  const H = Number(vb[2]);
  const { m, w, h } = rotationMatrix(rot, W, H);
  const head = open[0].replace(vb[0], `viewBox="0 0 ${w} ${h}" data-rot="${rot}" data-board-w="${W}" data-board-h="${H}"`);
  const end = svg.lastIndexOf('</svg>');
  let body = svg.slice(open.index + open[0].length, end);
  // the HUD caption: outside the turned group (the view's top-left corner, upright as before)
  let hud = '';
  const hm = /<text class="hud"[^>]*>[^<]*<\/text>/.exec(body);
  if (hm) {
    hud = hm[0];
    body = body.slice(0, hm.index) + body.slice(hm.index + hm[0].length);
  }
  return `${svg.slice(0, open.index)}${head}<style>${ROTATION_CSS}</style><g class="w40k-rot" data-rot="${rot}" transform="matrix(${m.join(' ')})">${body}</g>${hud}${svg.slice(end)}`;
}

