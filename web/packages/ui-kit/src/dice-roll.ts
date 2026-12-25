// The animated dice tray (Godot's DiceRollVisual.gd, T5-V1: ShootingController / FightController / ChargeController /
// MovementController / CommandController show it on each dice_rolled signal). Each die is drawn on its own (up to 7 a row):
// for ANIM_DURATION * 0.5 + i * SETTLE_STAGGER seconds it cycles random faces every ANIM_CYCLE_INTERVAL, then settles on
// its value, coloured gold for a 6, red for a 1, green when it meets the threshold, grey when it does not (blue for 2-5
// with no threshold, e.g. a charge roll); the label names the roll ("Hit Rolls (need 3+)", "Charge Roll (2D6)",
// "— re-rolled 1→4"). Shown DISPLAY_DURATION after the last die settles, then it fades out over 1s.
// prefers-reduced-motion: the dice show their results at once (no cycling) and the tray goes without the fade.
import { esc } from './model.ts';
import type { Dict } from './model.ts';

export const DICE_ANIM_DURATION = 0.6;
export const DICE_ANIM_CYCLE_INTERVAL = 0.06;
export const DICE_SETTLE_STAGGER = 0.04;
export const DICE_DISPLAY_DURATION = 4.0;
export const DICE_FADE_DURATION = 1.0;
export const DICE_MAX_PER_ROW = 7;

export type DieTone = 'crit' | 'fumble' | 'success' | 'fail' | 'neutral';

export interface DiceRollView {
  context: string;
  label: string;
  threshold: number;
  dice: Array<{ value: number; tone: DieTone; rerolled: boolean }>;
}

/** Godot's String.capitalize for a snake_case context ("hit_roll" -> "Hit Roll"). */
const capitalize = (s: string): string =>
  s
    .split(/[_\s]+/)
    .filter((w) => w !== '')
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');

/** DiceRollVisual._get_die_color. */
export function dieTone(value: number, threshold: number): DieTone {
  if (value === 6) return 'crit';
  if (value === 1) return 'fumble';
  if (threshold <= 0) return 'neutral';
  return value >= threshold ? 'success' : 'fail';
}

/** DiceRollVisual.show_dice_roll's model for one dice block (null for the contexts it skips or a block without dice). */
export function diceRollView(block: Dict): DiceRollView | null {
  const context = String(block.context ?? '');
  if (['resolution_start', 'weapon_progress', 'variable_damage', 'auto_hit'].includes(context)) return null;
  // ChargeController._on_dice_rolled (:4200-4220) / _show_heroic_intervention_roll (:5017): a charge roll's dice are
  // its `rolls`, shown with no threshold
  const charge = context === 'charge_roll' || context === 'heroic_intervention_charge_roll';
  const src = Array.isArray(block.rolls_raw) && block.rolls_raw.length > 0 ? block.rolls_raw : charge && Array.isArray(block.rolls) ? block.rolls : [];
  const raw = (src as unknown[]).map((v) => Math.trunc(Number(v)));
  if (raw.length === 0) return null;
  const thresholdStr = charge ? '' : String(block.threshold ?? '');
  let threshold = thresholdStr === '' ? 0 : Math.trunc(Number(thresholdStr.replace('+', ''))) || 0;
  let label: string;
  switch (context) {
    case 'to_hit':
      label = `Hit Rolls (need ${thresholdStr})`;
      break;
    case 'to_wound': {
      label = `Wound Rolls (need ${thresholdStr})`;
      const net = Math.trunc(Number(block.wound_modifier_net ?? 0));
      if (net !== 0) label = `Wound Rolls (need ${thresholdStr}, ${net > 0 ? '+' : ''}${net} to wound)`;
      break;
    }
    case 'save_roll':
      label = `Save Rolls (need ${thresholdStr})`;
      break;
    case 'feel_no_pain': {
      const fnp = Math.trunc(Number(block.fnp_value ?? 0));
      label = `Feel No Pain (${fnp}+)`;
      threshold = fnp;
      break;
    }
    case 'charge_roll':
      label = 'Charge Roll (2D6)';
      break;
    case 'heroic_intervention_charge_roll':
      label = 'Heroic Intervention Charge (2D6)';
      break;
    default:
      label = thresholdStr === '' ? capitalize(context) : `${capitalize(context)} (need ${thresholdStr})`;
  }
  const dice = raw.map((value) => ({ value, rerolled: false, tone: 'neutral' as DieTone }));
  // rolls_raw keeps an automatically re-rolled die's original value: settle it on its re-rolled face, outlined
  let rerolls = (Array.isArray(block.rerolls) ? block.rerolls : []) as Dict[];
  if (rerolls.length === 0 && context === 'to_wound') rerolls = (Array.isArray(block.wound_rerolls) ? block.wound_rerolls : []) as Dict[];
  const parts: string[] = [];
  for (const rr of rerolls) {
    const from = Math.trunc(Number(rr.original ?? 0));
    const to = Math.trunc(Number(rr.rerolled_to ?? rr.new ?? 0));
    parts.push(`${from}→${to}`);
    const d = dice.find((x) => !x.rerolled && x.value === from);
    if (d) {
      d.value = to;
      d.rerolled = true;
    }
  }
  if (parts.length > 0) label += ` — re-rolled ${parts.join(', ')}`;
  // a Command Re-roll of a charge (P3-118: Godot draws the old dice, an arrow, the new ones): the old dice named
  const original = Array.isArray(block.original_rolls) ? (block.original_rolls as unknown[]).map((v) => Math.trunc(Number(v))) : [];
  if (block.command_reroll === true && original.length > 0) label += ` — re-rolled from ${original.join(', ')}`;
  for (const d of dice) d.tone = dieTone(d.value, threshold);
  return { context, label, threshold, dice };
}

/** One tray block: the label and its dice (the faces filled in by the animation; data-uk-die-value is the result). */
export function diceRollHtml(v: DiceRollView, settled: boolean): string {
  const dice = v.dice
    .map((d, i) => `<span class="uk-rdie${settled ? ` uk-rdie-${d.tone}` : ' uk-rdie-rolling'}${d.rerolled ? ' uk-rdie-rerolled' : ''}" data-uk-die="${i}" data-uk-die-value="${d.value}" data-uk-die-tone="${d.tone}">${settled ? d.value : Math.floor(Math.random() * 6) + 1}</span>`)
    .join('');
  return `<div class="uk-droll" data-uk-droll="${esc(v.context)}"><div class="uk-droll-label">${esc(v.label)}</div><div class="uk-droll-dice" style="--uk-dice-cols:${Math.min(DICE_MAX_PER_ROW, v.dice.length)}">${dice}</div></div>`;
}

/**
 * Runs the tray's animation on `host` (already holding diceRollHtml blocks rendered unsettled): faces cycle every
 * DICE_ANIM_CYCLE_INTERVAL, die i settles at DICE_ANIM_DURATION / 2 + i * DICE_SETTLE_STAGGER. Returns a stop
 * function; `done` is called once every die has settled.
 */
export function animateDice(host: HTMLElement, opts: { reduced: boolean; done(): void }): () => void {
  const dice = [...host.querySelectorAll('[data-uk-die]')] as HTMLElement[];
  const settle = (el: HTMLElement): void => {
    el.textContent = String(el.getAttribute('data-uk-die-value'));
    el.classList.remove('uk-rdie-rolling');
    el.classList.add(`uk-rdie-${el.getAttribute('data-uk-die-tone')}`);
    el.setAttribute('data-uk-settled', 'true');
  };
  if (opts.reduced || dice.length === 0) {
    for (const el of dice) settle(el);
    opts.done();
    return () => undefined;
  }
  const t0 = Date.now();
  const timer = setInterval(() => {
    const t = (Date.now() - t0) / 1000;
    let rolling = false;
    dice.forEach((el, i) => {
      if (el.getAttribute('data-uk-settled') === 'true') return;
      if (t >= DICE_ANIM_DURATION * 0.5 + i * DICE_SETTLE_STAGGER) settle(el);
      else {
        el.textContent = String(Math.floor(Math.random() * 6) + 1);
        rolling = true;
      }
    });
    if (!rolling) {
      clearInterval(timer);
      opts.done();
    }
  }, DICE_ANIM_CYCLE_INTERVAL * 1000);
  return () => clearInterval(timer);
}
