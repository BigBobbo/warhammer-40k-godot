// The Weapon Range Comparison panel (Main.gd T-103: _toggle_weapon_range_comparison_panel :15644): every distinct ranged
// weapon across both players' units with an alive model, by owner / name / range, each counted once per alive model of
// its unit, longest range first — "Range | Weapon ×count | Owner" (P1 blue, P2 red); "(no ranged weapons in play)" when
// none. Its key (weapon_range_panel) is unbound by default: the hint says so, or names the bound key.
import { esc } from './model.ts';
import type { Dict, State } from './model.ts';

export interface WeaponRangeRow {
  range: number;
  name: string;
  owner: number;
  count: number;
}

/** The panel's rows (Godot aggregates meta.weapons, else the unit's own weapons; skips "-" / Melee / ranges <= 0). */
export function weaponRangeRows(state: State): WeaponRangeRow[] {
  const rows: WeaponRangeRow[] = [];
  const seen = new Map<string, number>();
  for (const u of Object.values((state.units ?? {}) as Dict) as Dict[]) {
    if (u === null || typeof u !== 'object') continue;
    const alive = ((u.models ?? []) as Dict[]).filter((m) => m?.alive !== false).length;
    if (alive === 0) continue;
    const owner = Number(u.owner ?? 1);
    let weapons = (u.meta?.weapons ?? []) as Dict[];
    if (!Array.isArray(weapons) || weapons.length === 0) weapons = (u.weapons ?? []) as Dict[];
    for (const w of Array.isArray(weapons) ? weapons : []) {
      const rangeStr = String(w?.range ?? '-');
      if (rangeStr === '-' || rangeStr.toLowerCase() === 'melee') continue;
      // GDScript int("24") on the quote-stripped text: the leading integer, else 0
      const range = Number.parseInt(rangeStr.replace(/"/g, '').trim(), 10) || 0;
      if (range <= 0) continue;
      const name = String(w?.name ?? '?');
      const key = `${owner}|${name}|${range}`;
      const at = seen.get(key);
      if (at !== undefined) rows[at].count += alive;
      else {
        seen.set(key, rows.length);
        rows.push({ range, name, owner, count: alive });
      }
    }
  }
  // range descending (a stable sort: Godot's sort_custom leaves ties in no set order)
  return rows.map((r, i) => ({ r, i })).sort((a, b) => b.r.range - a.r.range || a.i - b.i).map((x) => x.r);
}

/** The panel (title, header, rows, hint). `key`: the bound key's label, '' when unbound. */
export function weaponRangePanelHtml(rows: readonly WeaponRangeRow[], key: string, phone = false): string {
  const body = rows.length === 0
    ? '<div class="uk-wr-empty">(no ranged weapons in play)</div>'
    : `<ol class="uk-wr-list">${rows.map((r) => `<li class="uk-wr-row" data-uk-wr-owner="${r.owner}"><span class="uk-wr-range">${r.range}"</span><span class="uk-wr-name">${esc(r.name)} ×${r.count}</span><span class="uk-wr-owner uk-vpt-p${r.owner === 1 ? 1 : 2}">P${r.owner}</span></li>`).join('')}</ol>`;
  const hint = phone ? 'Tap to close' : key === '' ? 'Bind a key in Settings › Keybindings to toggle this panel' : `Press ${key} to close`;
  return `<div class="uk-vpt-title uk-wr-title">Weapon Range Comparison</div><div class="uk-vpt-sep"></div><div class="uk-wr-head"><span class="uk-wr-range">Range</span><span class="uk-wr-name">Weapon</span><span class="uk-wr-owner">Owner</span></div><div class="uk-vpt-scroll">${body}</div><button type="button" class="uk-vpt-hint" data-uk-wr-close>${esc(hint)}</button>`;
}
