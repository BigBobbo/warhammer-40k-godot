// Godot's DiceLogFormatter (40k/scripts/DiceLogFormatter.gd): one `dice_rolled` block from the shooting / fight
// phases rendered as a structured, step-based sequence instead of free text: a ⚔ attack header ("Bolt rifle →
// Termagants"), a ▸ weapon sub-header, numbered steps ("1· HIT 3+", "2· WOUND 4+", "3· SAVE 5+", "4· DAMAGE D6",
// "5· FNP 5+") with the bold result beside them ("7/9 hit (3 crit)", "2 saved, 3 failed") and the dice grouped by
// value (one die per distinct value, an "xN" count), dim notes for modifiers / keywords, and ✔ / ✘ outcome bands.
// The rows are data (format_roll_block's calls); log.ts draws them (the Dice tab, and the dice inside a Game Log
// entry). Step numbering resets at each header, as Godot's _reset_steps.

import { ledger as ModifierLedger } from '@w40k/engine/rules';

type Dict = { [key: string]: unknown };

/** DiceLogFormatter.CHIP_STYLES' kinds. */
export type DiceStepKind = 'attacks' | 'hit' | 'wound' | 'save' | 'fnp' | 'damage' | 'charge' | 'advance' | 'generic';

/** CHIP_STYLES labels. */
export const DICE_STEP_LABEL: { readonly [k in DiceStepKind]: string } = {
  attacks: 'ATTACKS',
  hit: 'HIT',
  wound: 'WOUND',
  save: 'SAVE',
  fnp: 'FNP',
  damage: 'DAMAGE',
  charge: 'CHARGE',
  advance: 'ADVANCE',
  generic: 'ROLL',
};

/** One die face drawn per distinct value (append_dice): the value, how many rolled it, its colour (_die_color). */
export interface DieGroup {
  value: number;
  count: number;
  tone: 'crit' | 'pass' | 'fail' | 'neutral';
}

export type DiceRow =
  | { kind: 'header'; text: string }
  | { kind: 'weapon'; text: string }
  | { kind: 'step'; step: DiceStepKind; /** "2· WOUND 4+" */ chip: string; summary: string; dice: DieGroup[] }
  | { kind: 'note'; text: string }
  | { kind: 'outcome'; text: string; tone: 'good' | 'bad' | 'neutral' };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map((x) => (isDict(x) ? Number(x.value) : Number(x))).filter((x) => Number.isFinite(x)) : []);
const int = (v: unknown, d = 0): number => {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : d;
};
const capitalize = (s: string): string => s.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** _die_color: crit gold (>= crit threshold), pass / fail against the threshold (the MODIFIED value), else neutral. */
function dieTone(raw: number, mod: number, thr: number, crit: number, failBand = 1): DieGroup['tone'] {
  if (raw >= crit) return 'crit';
  if (thr > 0 && failBand > 1 && raw <= failBand) return 'fail';
  if (thr > 0) return mod >= thr ? 'pass' : 'fail';
  return 'neutral';
}

/** append_dice: one group per distinct value, ascending, with its count. */
export function groupDice(rolls: readonly number[], thr: number, crit = 7, modified: readonly number[] = [], failBand = 1): DieGroup[] {
  const counts = new Map<number, number>();
  const modFor = new Map<number, number>();
  rolls.forEach((v, i) => {
    counts.set(v, (counts.get(v) ?? 0) + 1);
    if (!modFor.has(v)) modFor.set(v, i < modified.length ? modified[i] : v);
  });
  return [...counts.keys()].sort((a, b) => a - b).map((v) => ({ value: v, count: counts.get(v)!, tone: dieTone(v, modFor.get(v)!, thr, crit, failBand) }));
}

/** A formatter over one sequence (Godot: the RichTextLabel with its step counter). */
export class DiceFormatter {
  readonly rows: DiceRow[] = [];
  #step = 0;

  header(text: string): void {
    this.#step = 0;
    this.rows.push({ kind: 'header', text });
  }

  weapon(text: string): void {
    this.#step = 0;
    this.rows.push({ kind: 'weapon', text });
  }

  step(kind: DiceStepKind, threshold: string, rolls: readonly number[], thr: number, crit: number, summary: string, modified: readonly number[] = [], numbered = true, failBand = 1): void {
    let chip = DICE_STEP_LABEL[kind];
    if (numbered) chip = `${++this.#step}· ${chip}`;
    if (threshold !== '') chip += ` ${threshold}`;
    this.rows.push({ kind: 'step', step: kind, chip, summary, dice: groupDice(rolls, thr, crit, modified, failBand) });
  }

  note(text: string): void {
    this.rows.push({ kind: 'note', text });
  }

  outcome(text: string, tone: 'good' | 'bad' | 'neutral' = 'neutral'): void {
    this.rows.push({ kind: 'outcome', text, tone });
  }

  /** format_roll_block: one dice block of any context the phases emit. */
  block(d: Dict): void {
    const context = String(d.context ?? '');
    switch (context) {
      case 'resolution_start':
        return this.header(String(d.message ?? 'Attack resolution'));
      case 'weapon_progress':
        return this.weapon(String(d.message ?? ''));
      case 'reroll_note':
        return this.note(`↻ ${String(d.message ?? 'Re-roll')}`);
      case 'mathhammer_prediction':
        return this.note(String(d.message ?? ''));
      case 'damage_modifier':
        return this.note(`⛨ ${String(d.message ?? '')}`);
      case 'feel_no_pain':
        return this.#fnp(d);
      case 'variable_damage':
        return this.#variableDamage(d);
      case 'auto_hit':
        return this.#autoHit(d);
      // charge_roll / advance_roll (the charge and movement phases' own blocks)
      case 'charge_roll':
        this.header(`Charge — ${String(d.unit_name ?? d.unit_id ?? '')}`);
        this.step('charge', '2D6', nums(d.rolls), 0, 7, `= ${int(d.total)}"`, [], false);
        if (d.charge_failed === true) this.outcome('Charge failed', 'bad');
        return;
      case 'advance': {
        const r = nums(d.rolls)[0] ?? 0;
        if (d.unit_name !== undefined || d.unit_id !== undefined) this.weapon(`Advance — ${String(d.unit_name ?? d.unit_id)}`);
        return this.step('advance', 'D6', [r], 0, 7, `= +${r}" move`, [], false);
      }
    }
    this.#generic(d, context);
  }

  #fnp(d: Dict): void {
    const fnp = int(d.fnp_value);
    const prevented = int(d.wounds_prevented);
    const remaining = int(d.wounds_remaining);
    const total = int(d.total_wounds);
    const name = String(d.target_unit_name ?? '');
    let s = name !== '' ? `${name}: ` : '';
    s += `${prevented > 0 ? prevented : 0}/${total} prevented`;
    if (remaining > 0) s += `, ${remaining} through`;
    this.step('fnp', `${fnp}+`, nums(d.rolls_raw ?? d.rolls), fnp, 7, s);
  }

  #variableDamage(d: Dict): void {
    this.step('damage', String(d.notation ?? ''), nums(d.rolls), 0, 7, `= ${int(d.total_damage)} damage`);
  }

  #autoHit(d: Dict): void {
    if (d.variable_attacks === true) this.step('attacks', String(d.attacks_notation ?? ''), nums(d.attacks_rolls), 0, 7, `= ${int(d.base_attacks)} attacks`);
    if (d.blast_weapon === true && int(d.blast_bonus_attacks) > 0) this.note(`[BLAST] +${int(d.blast_bonus_attacks)} attacks (${int(d.target_model_count)} models in target)`);
    this.step('hit', 'auto', [], 0, 7, `${int(d.successes)} automatic hits (Torrent)`);
    if (d.lethal_hits_weapon === true || d.sustained_hits_weapon === true) this.note("Lethal/Sustained Hits don't trigger (no hit roll)");
  }

  #generic(d: Dict, context: string): void {
    const raw = nums(d.rolls_raw ?? d.rolls ?? d.dice_rolls);
    const modified = nums(d.rolls_modified);
    let rerolls = Array.isArray(d.rerolls) ? (d.rerolls as Dict[]) : [];
    if (rerolls.length === 0 && context.includes('wound') && Array.isArray(d.wound_rerolls)) rerolls = d.wound_rerolls as Dict[];
    const successes = d.successes === undefined ? -1 : int(d.successes, -1);
    const threshold = d.threshold === undefined || d.threshold === null ? '' : typeof d.threshold === 'number' ? `${d.threshold}+` : String(d.threshold);
    const thr = threshold !== '' ? int(threshold.replace('+', '')) : 0;
    const crit = int(d.critical_hit_threshold, 6);
    const kind: DiceStepKind = context.includes('hit') ? 'hit' : context.includes('wound') ? 'wound' : context.includes('save') ? 'save' : 'generic';
    if (d.variable_attacks === true) this.step('attacks', String(d.attacks_notation ?? ''), nums(d.attacks_rolls), 0, 7, `= ${int(d.base_attacks)} attacks`);
    // pre-roll notes: keywords and modifiers
    if (d.heavy_bonus_applied === true) this.note('[HEAVY] +1 to hit (unit stationary)');
    if (int(d.rapid_fire_bonus) > 0) this.note(`[RAPID FIRE ${int(d.rapid_fire_value, 1)}] +${int(d.rapid_fire_bonus)} attacks (${int(d.models_in_half_range)} models in half range)`);
    if (d.blast_weapon === true && kind === 'hit') {
      const bonus = int(d.blast_bonus_attacks);
      this.note(bonus > 0 ? `[BLAST] +${bonus} attacks (${int(d.target_model_count)} models in target)` : `[BLAST] no bonus (${int(d.target_model_count)} models in target < 5)`);
    }
    if (d.lethal_hits_weapon === true && kind === 'hit') this.note('[LETHAL HITS] critical hits auto-wound');
    if (d.sustained_hits_weapon === true && kind === 'hit') {
      const v = int(d.sustained_hits_value);
      const disp = d.sustained_hits_is_dice === true ? `D${v}` : String(v);
      this.note(`[SUSTAINED HITS ${disp}] critical hits generate +${disp} hits`);
    }
    // the ModifierLedger lines (where each ±1 / re-roll came from), else the net / bitmask fallbacks
    let named = false;
    if (kind === 'hit' || kind === 'wound') {
      for (const e of ModifierLedger.lines(d.modifier_ledger ?? [], kind)) {
        this.note(String(e.text ?? ''));
        named = true;
      }
    }
    if (kind === 'wound' && !named && int(d.wound_modifier_net) !== 0) {
      const w = int(d.wound_modifier_net);
      this.note(`Wound modifier: ${w > 0 ? `+${w}` : w}`);
    }
    if (kind === 'hit' && !named && int(d.modifiers_applied) !== 0) {
      const m = int(d.modifiers_applied);
      const parts = [m & 2 ? '+1 to hit' : '', m & 4 ? '-1 to hit' : '', m & 1 ? 're-roll 1s' : '', m & 8 ? 're-roll failed' : ''].filter((x) => x !== '');
      if (parts.length) this.note(parts.join(', '));
    }
    if (rerolls.length) this.note(`Re-rolled: ${rerolls.map((r) => `${int(r.original)}→${int(r.rerolled_to)}`).join(' ')}`);
    // the step row
    const total = raw.length;
    let summary = '';
    if (kind === 'hit') {
      if (successes >= 0) summary = `${successes}/${total} hit`;
      if (int(d.critical_hits) > 0) summary += ` (${int(d.critical_hits)} crit)`;
    } else if (kind === 'wound') {
      if (successes >= 0) {
        const lethal = int(d.lethal_hits_auto_wounds);
        summary = lethal > 0 ? `${successes - lethal}/${total} wound +${lethal} Lethal Hits = ${successes}` : `${successes}/${total} wound`;
      }
    } else if (kind === 'save') {
      const failed = int(d.failed);
      const saved = successes >= 0 ? successes : 0;
      summary = failed > 0 ? `${saved} saved, ${failed} failed` : `all ${saved} saved`;
      const name = String(d.target_unit_name ?? '');
      if (name !== '') summary = `${name} — ${summary}`;
    } else if (successes >= 0) summary = `${successes}/${total} passed`;
    let chipThreshold = threshold;
    if (kind === 'save' && d.using_invuln === true) chipThreshold = `${threshold} inv`;
    const failBand = kind === 'hit' ? int(d.hit_fail_band, 1) : 1;
    if (failBand > 1 && threshold !== '') chipThreshold = `${threshold}, unmodified 1-${failBand} fail`;
    if (kind === 'generic' && context !== '') summary = `${capitalize(context)}  ${summary}`.trim();
    const effCrit = kind === 'hit' ? crit : 7;
    const check = modified.length ? modified : raw;
    const show = raw.length ? raw : check;
    this.step(kind, chipThreshold, show, thr, effCrit, summary, check, true, failBand);
    // post-roll notes
    if (kind === 'hit' && int(d.sustained_bonus_hits) > 0) this.note(`[SUSTAINED HITS] +${int(d.sustained_bonus_hits)} bonus hits → ${int(d.total_hits_for_wounds)} total to wound`);
    if (kind === 'wound' && int(d.lethal_hits_auto_wounds) > 0) this.note(`[LETHAL HITS] ${int(d.lethal_hits_auto_wounds)} auto-wounds + ${int(d.wounds_from_rolls)} from rolls`);
    if (kind === 'save' && d.using_invuln !== true) {
      const orig = int(d.original_save);
      const ap = int(d.ap);
      if (orig > 0 && ap !== 0) this.note(`${orig}+ base save, AP-${Math.abs(ap)}`);
    }
  }
}

/** A sequence of dice blocks (one dispatch's `dice`) as rows. */
export function diceRows(blocks: readonly unknown[]): DiceRow[] {
  const f = new DiceFormatter();
  for (const b of blocks) if (isDict(b)) f.block(b);
  return f.rows;
}
