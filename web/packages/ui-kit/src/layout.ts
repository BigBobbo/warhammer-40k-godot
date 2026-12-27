// Which layout the HUD takes (WEB DEVIATION, .llm/web-deviations.md "Phone layout"): Godot has one for every screen.
// 'phone': the board on the whole width, bars under it. 'landscape': a phone on its side, the board on the left and
// everything else in one column on the right. A large phone on its side is wider than 760 px (a Pixel 7 is 863), so
// width alone does not tell it from a small desktop window: a finger as the pointer and a short screen do.
export type HudLayout = 'desktop' | 'phone' | 'landscape';

/** Below this HUD width: a phone's layout, whatever the pointer. */
export const PHONE_WIDTH = 760;
/** A screen at most this high is a phone on its side. */
export const LANDSCAPE_MAX_HEIGHT = 500;
/** ... and at least this wide: an upright phone with its keyboard open is short too, and must not turn. */
export const LANDSCAPE_MIN_WIDTH = 560;

export function hudLayout(v: { width: number; viewWidth: number; viewHeight: number; coarse: boolean }): HudLayout {
  const onItsSide = v.viewHeight <= LANDSCAPE_MAX_HEIGHT && v.viewWidth >= LANDSCAPE_MIN_WIDTH && v.viewWidth > v.viewHeight;
  if (onItsSide && (v.coarse || v.width < PHONE_WIDTH)) return 'landscape';
  return v.width < PHONE_WIDTH ? 'phone' : 'desktop';
}
