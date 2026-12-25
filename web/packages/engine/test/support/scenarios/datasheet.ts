// (Z4) DatasheetModal (40k/scripts/DatasheetModal.gd) as the scenarios read it: the unit it is open for and the
// plain-text mirrors of its stats row (stats_text, _build_stats_row :282-327) and weapon tables (weapons_text,
// _build_weapons :361-405, one _weapon_line per equipped weapon :557-568). The web game shows the same datasheet in
// the ui-kit unit card (packages/ui-kit/src/unit-card.ts); the harness reads the engine state as Godot's modal does.

import type { LoadoutResolver } from '../../../src/data/loadout/resolver.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine state is untyped JSON
type Dict = { [k: string]: any };
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** DatasheetModal._fmt_num: a whole float prints as an int, others with up to 2 decimals; anything else str(). */
export function fmtNum(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    if (Math.abs(v - Math.round(v)) < 1e-5) return String(Math.round(v));
    return v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }
  return String(v);
}

/** DatasheetModal._to_int */
function toInt(v: unknown): number {
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return /^[+-]?\d+$/.test(v.trim()) ? parseInt(v, 10) : 0;
  return 0;
}

const STAT_DEFS: ReadonlyArray<[string, string, string]> = [
  ['move', 'M', '"'],
  ['toughness', 'T', ''],
  ['save', 'Sv', '+'],
  ['wounds', 'W', ''],
  ['leadership', 'Ld', '+'],
  ['objective_control', 'OC', ''],
];

/** DatasheetModal.stats_text (_build_stats_row): "M 8\"  T 7  Sv 2+  W 5  Ld 5+  OC 3  INV 4+". */
export function datasheetStatsText(unit: Dict): string {
  const meta = isDict(unit.meta) ? unit.meta : {};
  const stats = isDict(meta.stats) ? meta.stats : {};
  const parts: string[] = [];
  for (const [key, label, suffix] of STAT_DEFS) {
    const raw = stats[key];
    const value = raw === null || raw === undefined || String(raw) === '' ? '—' : fmtNum(raw) + suffix;
    parts.push(`${label} ${value}`);
  }
  const invuln = toInt(stats.invuln ?? stats.invulnerable_save ?? 0);
  if (invuln > 0) parts.push(`INV ${invuln}+`);
  const fnp = toInt(stats.fnp ?? stats.feel_no_pain ?? 0);
  if (fnp > 0) parts.push(`FNP ${fnp}+`);
  return parts.join('  ');
}

const statOrDash = (w: Dict, key: string): string => {
  const s = fmtNum(w[key] ?? '');
  return s === '' || s === 'null' ? '—' : s;
};
const skillValue = (w: Dict, key: string): string => {
  const s = fmtNum(w[key] ?? w.bs ?? '');
  if (s === '' || s === 'null') return '—';
  if (s.toUpperCase() === 'N/A') return 'N/A';
  return s.endsWith('+') ? s : `${s}+`;
};
const apValue = (w: Dict): string => {
  const s = fmtNum(w.ap ?? '');
  if (s === '' || s === 'null') return '0';
  if (s.startsWith('-') || s === '0') return s;
  const n = toInt(s);
  return n > 0 ? String(-n) : s;
};

/** DatasheetModal._weapon_line */
function weaponLine(w: Dict, skill: 'BS' | 'WS'): string {
  const key = skill === 'WS' ? 'weapon_skill' : 'ballistic_skill';
  return `  ${String(w.name ?? '?')} — Rng ${skill === 'WS' ? 'Melee' : statOrDash(w, 'range')} · A ${statOrDash(w, 'attacks')} · ${skill} ${skillValue(w, key)} · S ${statOrDash(w, 'strength')} · AP ${apValue(w)} · D ${statOrDash(w, 'damage')}`;
}

/** DatasheetModal.weapons_text (_build_weapons): "WEAPONS:", the equipped ranged weapons, then the melee ones. */
export function datasheetWeaponsText(unit: Dict, resolver: LoadoutResolver | undefined): string {
  const weapons = resolver ? resolver.getEquippedWeapons(unit) : [];
  const ranged: Dict[] = [];
  const melee: Dict[] = [];
  for (const w of weapons) {
    if (!isDict(w)) continue;
    if (String(w.type ?? '').toLowerCase() === 'melee' || String(w.range ?? '').toLowerCase() === 'melee') melee.push(w);
    else ranged.push(w);
  }
  const lines = ['WEAPONS:'];
  if (ranged.length === 0 && melee.length === 0) return [...lines, '  —'].join('\n');
  for (const w of ranged) lines.push(weaponLine(w, 'BS'));
  for (const w of melee) lines.push(weaponLine(w, 'WS'));
  return lines.join('\n');
}
