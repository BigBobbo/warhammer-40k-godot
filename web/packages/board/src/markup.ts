/**
 * Import-free leaf helpers shared by svg.ts, view.ts and layers.ts, so that
 * `@w40k/board/layers` does not pull view.ts's engine value imports
 * (geometry / missions / state) into a consumer's bundle (C1, one-board S4).
 */

export const PX_PER_INCH = 40;

/** XML text / attribute escape. */
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
