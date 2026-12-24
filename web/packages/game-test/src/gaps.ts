// The stable ids of the app e2e's GAPs (scripts/app-turn.ts; the GAP list of .llm/phase7-test-hook.md §4), so a
// run's list diffs against the last checkpoint's and --strict can gate on them.

/**
 * The stable id of a GAP (the GAP list of .llm/phase7-test-hook.md §4): the same stall gets the same id from run to
 * run, so a checkpoint's list diffs against the last one. HELD-*: the phase was held by another gap (a consequence).
 */
export function gapId(g: { phase: string; waiting_on: string; viewport: string; player: number }): string {
  const w = g.waiting_on;
  if (/^page hang/.test(w)) return 'G13-page-hang';
  if (/coherency_removal/.test(w)) return 'G1-coherency-removal-prompt';
  const win = /^window (\S+) \(P(\d)\)/.exec(w);
  if (win) return Number(win[2]) !== g.player ? 'G3-hotseat-opponent-window' : `GX-window-no-prompt-${win[1]}`;
  if (/no post-roll target choice|No charge targets selected/.test(w)) return 'G4-charge-post-roll-targets';
  if (/^Snap to Contact refused|charge move refused/.test(w)) return 'G5-snap-to-contact-invalid';
  if (/awaiting_heroic_intervention/.test(w)) return 'G6-heroic-intervention-prompt';
  if (/^decision saves/.test(w) && g.phase === 'FIGHT') return 'G8-melee-saves-prompt';
  if (/^decision /.test(w)) return `GX-decision-${(/^decision (\S+)/.exec(w) ?? [])[1] ?? 'x'}`;
  if (/Pile in prompt needs a drag|"Pile in: .*" pressed/.test(w)) return 'G11-overrun-pile-in-drag';
  if (/ROLL_DICE/.test(w) && (g.viewport === 'phone' || /covered/.test(w))) return 'G10-phone-roll-dice-covered';
  if (g.phase === 'FIGHT' && /"Confirm" pressed|ROLL_DICE: Roll dice" pressed/.test(w)) return 'G9-attack-prompt-stays';
  if (g.phase === 'SHOOTING' && /(Next weapon|CONTINUE_SEQUENCE).*pressed without effect/.test(w)) return 'G12-next-weapon-no-effect';
  if (/^END_\S+ refused: .*SeedSource: no seed available/.test(w)) return 'G7-seed-heroic-intervention';
  if (/no End button in the phase bar|": nothing happened|the phase cannot end/.test(w)) return `HELD-${g.phase.toLowerCase()}`;
  const slug = w.replace(/U_[A-Z0-9_-]+/g, 'U').replace(/\d+/g, 'N').replace(/[^A-Za-z]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 48);
  return `GX-${slug}`;
}
/** Page errors and refused offers, as ids. */
export const pageErrorId = (msg: string): string => (/SeedSource: no seed available/.test(msg) ? 'G7-seed-heroic-intervention' : `PE-${msg.replace(/[^A-Za-z]+/g, '-').toLowerCase().slice(0, 40)}`);
export const refusedOfferId = (r: { action?: unknown; error?: unknown }): string => (/AIRCRAFT/.test(String(r.error)) ? 'G2-aircraft-normal-move' : `RO-${String(r.action).toLowerCase()}`);
