// ModifierLedger (40k/scripts/ModifierLedger.gd): provenance for hit / wound
// roll modifiers ("WHY is this a 2+?"). A ledger is a plain array of
// {source, kind, effect, detail[, cancelled]} entries; it rides along in
// hit_context / wound_context, dice blocks and pause payloads, and the attack
// goldens record it (`modifier_ledger`), so its shape and key order are
// Godot's exactly.

import { str } from '../compat/format.ts';

export interface LedgerEntry {
  source: string;
  kind: string;
  effect: string;
  detail: string;
  cancelled?: boolean;
  [key: string]: unknown;
}

/** A ledger, or null/undefined where a path collects no provenance (every call is then a no-op). */
export type Ledger = LedgerEntry[] | null | undefined;

// effect kinds
export const PLUS_ONE = 'plus_one';
export const MINUS_ONE = 'minus_one';
export const REROLL_ONES = 'reroll_ones';
export const REROLL_FAILED = 'reroll_failed';
/** A rule that STRIPS other modifiers (Captain-General, [PSYCHIC]). */
export const IGNORED = 'ignored';
/** 11e worsens/improves the BS/WS characteristic (cover 13.08, plunging fire 22.05). */
export const WORSEN_BS = 'worsen_bs';
export const IMPROVE_BS = 'improve_bs';

export const KIND_HIT = 'hit';
export const KIND_WOUND = 'wound';

export const COLOR_BONUS = '#9FE09F';
export const COLOR_PENALTY = '#E89090';
export const COLOR_REROLL = '#7FC8E8';
export const COLOR_IGNORED = '#C0A0E0';
export const COLOR_CANCELLED = '#808088';

function entries(ledger: unknown): LedgerEntry[] {
  return Array.isArray(ledger) ? (ledger as LedgerEntry[]) : [];
}

function field(e: LedgerEntry, key: string, dflt: unknown): unknown {
  return Object.hasOwn(e, key) ? e[key] : dflt;
}

/** ModifierLedger.note: record one modifier and where it came from. No-op when `ledger` is not an array. */
export function note(ledger: unknown, source: string, kind: string, effect: string, detail = ''): void {
  if (!Array.isArray(ledger)) return;
  ledger.push({ source, kind, effect, detail });
}

/** ModifierLedger.note_stack: one entry per ModifierStack source id, named for players. */
export function noteStack(ledger: unknown, sources: readonly unknown[], kind: string, effect: string): void {
  for (const s of sources) note(ledger, prettifySource(str(s)), kind, effect, '');
}

/** ModifierLedger.mark_ignored: flag already-recorded entries a suppression rule stripped. */
export function markIgnored(ledger: unknown, kind: string, effects: readonly string[]): void {
  for (const e of entries(ledger)) {
    if (str(field(e, 'kind', '')) !== kind) continue;
    if (effects.includes(str(field(e, 'effect', '')))) e.cancelled = true;
  }
}

/** ModifierLedger.prettify_source: snake_case stack source id -> display name. */
export function prettifySource(id: string): string {
  switch (id) {
    case 'benefit_of_cover':
      return 'Benefit of cover';
    case 'plunging_fire':
      return 'Plunging fire';
    case 'heavy':
      return '[HEAVY]';
    case 'close_quarters_monster_vehicle':
      return 'Shooting while engaged';
    case 'engaged_monster_vehicle_target':
      return 'Target is engaged';
  }
  return gdCapitalize(id.replaceAll('_', ' '));
}

/** ModifierLedger.effect_text: "+1 to hit" / "re-roll failed wound rolls" / … */
export function effectText(kind: string, effect: string): string {
  const noun = kind === KIND_HIT ? 'hit' : 'wound';
  switch (effect) {
    case PLUS_ONE:
      return `+1 to ${noun}`;
    case MINUS_ONE:
      return `-1 to ${noun}`;
    case REROLL_ONES:
      return `re-roll ${noun} rolls of 1`;
    case REROLL_FAILED:
      return `re-roll failed ${noun} rolls`;
    case IGNORED:
      return `${gdCapitalize(noun)} roll modifiers ignored`;
    case WORSEN_BS:
      return 'worsens the to-hit characteristic by 1';
    case IMPROVE_BS:
      return 'improves the to-hit characteristic by 1';
  }
  return effect;
}

/** ModifierLedger.color_for */
export function colorFor(effect: string): string {
  switch (effect) {
    case PLUS_ONE:
    case IMPROVE_BS:
      return COLOR_BONUS;
    case MINUS_ONE:
    case WORSEN_BS:
      return COLOR_PENALTY;
    case IGNORED:
      return COLOR_IGNORED;
  }
  return COLOR_REROLL;
}

export interface LedgerLine {
  text: string;
  color: string;
}

function dedupeKey(e: LedgerEntry): string {
  return `${str(field(e, 'source', ''))}|${str(field(e, 'kind', ''))}|${str(field(e, 'effect', ''))}`;
}

/** ModifierLedger.lines: one display line per (source, kind, effect), first-seen order. */
export function lines(ledger: unknown, kind = ''): LedgerLine[] {
  const out: LedgerLine[] = [];
  const seen = new Set<string>();
  for (const e of entries(ledger)) {
    if (kind !== '' && str(field(e, 'kind', '')) !== kind) continue;
    const key = dedupeKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    let line = `${str(field(e, 'source', '?'))}: ${effectText(str(field(e, 'kind', '')), str(field(e, 'effect', '')))}`;
    const detail = str(field(e, 'detail', ''));
    if (detail !== '') line += ` — ${detail}`;
    let col = colorFor(str(field(e, 'effect', '')));
    if (truthyVariant(field(e, 'cancelled', false))) {
      line += '  (cancelled)';
      col = COLOR_CANCELLED;
    }
    out.push({ text: line, color: col });
  }
  return out;
}

/** ModifierLedger.compact: "Against All Odds +1, Cover -1". */
export function compact(ledger: unknown, kind = ''): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const e of entries(ledger)) {
    if (kind !== '' && str(field(e, 'kind', '')) !== kind) continue;
    const key = dedupeKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    let sym = '';
    switch (str(field(e, 'effect', ''))) {
      case PLUS_ONE:
        sym = '+1';
        break;
      case MINUS_ONE:
        sym = '-1';
        break;
      case REROLL_ONES:
        sym = 'rr1';
        break;
      case REROLL_FAILED:
        sym = 'rr';
        break;
      case IGNORED:
        sym = 'ignores mods';
        break;
      case WORSEN_BS:
        sym = 'worsens BS';
        break;
      case IMPROVE_BS:
        sym = 'improves BS';
        break;
    }
    parts.push(`${str(field(e, 'source', '?'))} ${sym}`);
  }
  return parts.join(', ');
}

/** ModifierLedger.has_source */
export function hasSource(ledger: unknown, source: string): boolean {
  for (const e of entries(ledger)) if (str(field(e, 'source', '')) === source) return true;
  return false;
}

function truthyVariant(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

// ── Godot String.capitalize() (core/string/ustring.cpp, 4.4) ──────────────────

const isUpper = (c: string): boolean => c !== c.toLowerCase() && c === c.toUpperCase();
const isLower = (c: string): boolean => c !== c.toUpperCase() && c === c.toLowerCase();
const isDigit = (c: string): boolean => c >= '0' && c <= '9';

/** String._camelcase_to_underscore(): split camelCase / letter-digit boundaries with "_", then lower-case. */
export function gdCamelcaseToUnderscore(s: string): string {
  const cs = Array.from(s);
  let out = '';
  let start = 0;
  for (let i = 1; i < cs.length; i++) {
    const p = cs[i - 1];
    const c = cs[i];
    const prevUpper = isUpper(p);
    const prevLower = isLower(p);
    const prevDigit = isDigit(p);
    const curUpper = isUpper(c);
    const curLower = isLower(c);
    const curDigit = isDigit(c);
    const nextLower = i + 1 < cs.length ? isLower(cs[i + 1]) : false;
    const condA = prevLower && curUpper;
    const condB = (prevUpper || prevDigit) && curUpper && nextLower;
    const condC = prevDigit && curLower && nextLower;
    const condD = (prevUpper || prevLower) && curDigit;
    if (condA || condB || condC || condD) {
      out += cs.slice(start, i).join('') + '_';
      start = i;
    }
  }
  out += cs.slice(start).join('');
  return out.toLowerCase();
}

/** String.strip_edges(): drops leading/trailing characters <= U+0020. */
function stripEdges(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) <= 32) a++;
  while (b > a && s.charCodeAt(b - 1) <= 32) b--;
  return s.slice(a, b);
}

/** Godot String.capitalize(): "snake_case" / "camelCase" / "two words" -> "Two Words". */
export function gdCapitalize(s: string): string {
  const aux = stripEdges(gdCamelcaseToUnderscore(s).replaceAll('_', ' '));
  let cap = '';
  const slices = aux.split(' ');
  for (let i = 0; i < slices.length; i++) {
    const slice = Array.from(slices[i]);
    if (slice.length > 0) {
      slice[0] = slice[0].toUpperCase();
      for (let j = 1; j < slice.length; j++) slice[j] = slice[j].toLowerCase();
      if (i > 0) cap += ' ';
      cap += slice.join('');
    }
  }
  return cap;
}
