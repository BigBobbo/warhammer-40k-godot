/**
 * localStorage: 'pinned' keeps the phone's sheet (hud.ts) open whatever is tapped: a second tap on its tab, a new
 * prompt or a press in it does not close it, and it has its own row under the board instead of lying over it. For the browser scripts that read the panel all the time (testing.ts);
 * the app never writes it.
 */
export const SHEET_PIN_KEY = 'w40k-phone-sheet';
