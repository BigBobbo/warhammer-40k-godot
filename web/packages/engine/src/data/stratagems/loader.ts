// Runtime half of FactionStratagemLoaderData (40k/autoloads/FactionStratagemLoader.gd)
// and the stratagem tables of StratagemManager (40k/autoloads/StratagemManager.gd),
// over the build-time data in src/data/generated/stratagems-*.json (see build.ts).
// No CSV parsing here: every Stratagems.csv row is parsed once at build time.
//
// Every call returns fresh dictionaries, as Godot's loader does (it re-parses
// the CSV on each call), so callers may mutate what they get.
import type { FactionCodes, Obj } from './parse.ts';
import { factionCodeOf, normaliseDetachmentName, SM_CHAPTER_CODES } from './parse.ts';
import { stripEdges, toUpper } from '../godot-string.ts';

/** One Stratagems.csv row, parsed (null = the row has no name). */
export interface StratagemRowData {
  /** faction_id column, strip_edges()d */
  f: string;
  /** detachment column, strip_edges()d */
  d: string;
  /** _parse_stratagem_row(row, f), or null for a nameless row */
  s: Obj | null;
  /** true when the type column contains "Boarding Actions" (skipped except by the SM chapter fallback, as in Godot) */
  b?: true;
}

/** src/data/generated/stratagems-faction.json */
export interface FactionStratagemData extends FactionCodes {
  rows: StratagemRowData[];
}

export interface CodexRegistry {
  marker: string;
  /** csv_id -> is_implemented, for every registered id */
  ids: { [csvId: string]: boolean };
}

/** src/data/generated/stratagems-core.json (a dump of Godot's code-built tables). */
export interface CoreStratagemData {
  /** StratagemManager.stratagems after _ready (10e + 11e core entries), insertion-ordered */
  core: { [id: string]: Obj };
  /** dispatchers consulted by _mark_custom_implemented_stratagems, in its order */
  codex_registries: { ork: CodexRegistry; custodes: CodexRegistry; space_wolves: CodexRegistry; space_marines: CodexRegistry };
  /** StratagemManager._CUSTOM_IMPLEMENTED_NAMES */
  custom_implemented_names: string[];
}

const clone = <T>(v: T): T => structuredClone(v);
const get = (o: Obj, k: string, d: any): any => (o != null && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : d);

export class FactionStratagemLoader {
  readonly data: FactionStratagemData;
  constructor(data: FactionStratagemData) {
    this.data = data;
  }

  /** get_faction_code(): "" when unknown. */
  getFactionCode(factionName: string): string {
    return factionCodeOf(this.data, factionName);
  }

  /** get_faction_name() */
  getFactionName(code: string): string {
    return get(this.data.code_to_name, code, '');
  }

  /**
   * load_faction_stratagems(faction_name, detachment_name): one detachment name, or
   * (11e multi-detachment armies) an array of them; "" loads every row of the faction.
   */
  loadFactionStratagems(factionName: string, detachment: unknown): Obj[] {
    if (Array.isArray(detachment)) {
      const names = detachment.filter((n) => stripEdges(godotStr(n)) !== '');
      if (names.length === 0) return this.loadFactionStratagems(factionName, '');
      const merged: Obj[] = [];
      const seen = new Set<string>();
      for (const n of names) {
        for (const s of this.loadFactionStratagems(factionName, godotStr(n))) {
          const sid = godotStr(get(s, 'id', ''));
          if (sid === '' || seen.has(sid)) continue;
          seen.add(sid);
          merged.push(s);
        }
      }
      return merged;
    }
    const det = godotStr(detachment);
    const code = this.getFactionCode(factionName);
    if (code === '') return [];
    const nd = normaliseDetachmentName(det);
    const out: Obj[] = [];
    for (const r of this.data.rows) {
      if (r.f !== code) continue;
      if (det !== '' && r.d !== '' && normaliseDetachmentName(r.d) !== nd) continue;
      if (r.b) continue;
      if (r.s) out.push(clone(r.s));
    }
    if (out.length === 0 && det !== '' && SM_CHAPTER_CODES.includes(code)) {
      for (const r of this.data.rows) {
        if (r.f !== 'SM') continue;
        if (r.d === '' || normaliseDetachmentName(r.d) !== nd) continue;
        if (r.s) out.push(clone(r.s));
      }
    }
    return out;
  }

  /** load_all_faction_stratagems(): { detachment: [stratagems] } in row order ({} for an unknown faction). */
  loadAllFactionStratagems(factionName: string): { [detachment: string]: Obj[] } {
    const code = this.getFactionCode(factionName);
    const by: { [d: string]: Obj[] } = {};
    if (code === '') return by;
    for (const r of this.data.rows) {
      if (r.f !== code || r.b) continue;
      if (!Object.prototype.hasOwnProperty.call(by, r.d)) by[r.d] = [];
      if (r.s) by[r.d].push(clone(r.s));
    }
    return by;
  }
}

/** str(v) for the values a detachment list holds (strings; anything else via String()). */
function godotStr(v: unknown): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? (v === null ? '<null>' : '') : String(v);
}

// ---------------------------------------------------------------- core table

/** StratagemManager.stratagems as _ready leaves it (fresh copy). */
export function coreStratagems(core: CoreStratagemData): { [id: string]: Obj } {
  return clone(core.core);
}

// ---------------------------------------------------------------- implemented marking

/** The legacy name-keyed custom handlers in _mark_custom_implemented_stratagems, in order. */
export const LEGACY_CUSTOM_HANDLER_NAMES: readonly string[] = [
  'GRAB AND BASH', 'BASH AND GRAB', "BOARDIN' RUSH", 'ROLLING LOOT-HEAP', 'DECK FRAGGERS', 'KRUMP AND RUN',
  'DEFIANT TO THE LAST', 'SWIFT AS THE EAGLE', 'UNLEASH THE LIONS', 'GILDED CHAMPION', 'SPESHUL AMMO',
  'DED KILLY CONSTRUCTION', 'MOBILE DAKKASTORM', 'EVASIVE MANOOVA', 'FIGHT PROPPA', "KRUNCHIN' DESCENT",
  'ON TO DA NEXT', 'DED SNEAKY',
];

function handles(strat: Obj, marker: string): boolean {
  const effects = get(strat, 'effects', []);
  if (!Array.isArray(effects) || effects.length === 0) return false;
  const first = effects[0];
  return first !== null && typeof first === 'object' && !Array.isArray(first) && godotStr(get(first, 'type', '')) === marker;
}

/**
 * StratagemManager._mark_custom_implemented_stratagems for one faction
 * stratagem, in place: the codex registries (Ork, Custodes, Space Wolves,
 * Space Marines 11e, keyed by csv_id) decide for their marker rows; otherwise
 * the legacy name lists can only switch "implemented" on.
 */
export function markCustomImplemented(strat: Obj, core: CoreStratagemData): void {
  const r = core.codex_registries;
  for (const reg of [r.ork, r.custodes, r.space_wolves, r.space_marines]) {
    if (handles(strat, reg.marker)) {
      strat.implemented = get(reg.ids, godotStr(get(strat, 'csv_id', '')), false) === true;
      return;
    }
  }
  const nameUpper = toUpper(godotStr(get(strat, 'name', '')).replaceAll('\u2019', "'"));
  if (LEGACY_CUSTOM_HANDLER_NAMES.includes(nameUpper) || core.custom_implemented_names.includes(nameUpper)) strat.implemented = true;
}

// ---------------------------------------------------------------- queries

/** FactionStratagemLoaderData.unit_matches_target */
export function unitMatchesTarget(unit: Obj, target: Obj, context: Obj = {}): boolean {
  const conditions: string[] = get(target, 'conditions', []);
  const keywords: string[] = get(get(unit, 'meta', {}), 'keywords', []);
  const flags: Obj = get(unit, 'flags', {});
  const hasKw = (want: string): boolean => {
    const w = toUpper(want);
    for (const kw of keywords) if (toUpper(kw) === w) return true;
    return false;
  };
  const flag = (k: string): boolean => !!get(flags, k, false);
  const ctx = (k: string): boolean => !!get(context, k, false);
  for (const c of conditions) {
    if (c.startsWith('keyword:')) {
      if (!hasKw(c.slice(8))) return false;
    } else if (c.startsWith('not_keyword:')) {
      if (hasKw(c.slice(12))) return false;
    } else if (c.startsWith('keyword_any:')) {
      let any = false;
      for (const k of c.slice(12).split(',')) {
        if (hasKw(stripEdges(k))) {
          any = true;
          break;
        }
      }
      if (!any) return false;
    } else if (c === 'is_target_of_attack') {
      if (!ctx('is_target_of_attack')) return false;
    } else if (c === 'not_shot') {
      if (flag('has_shot')) return false;
    } else if (c === 'not_fought') {
      if (flag('has_fought')) return false;
    } else if (c === 'below_starting_strength') {
      const models: Obj[] = get(unit, 'models', []);
      let alive = 0;
      for (const m of models) if (get(m, 'alive', true)) alive++;
      if (alive >= models.length) return false;
    } else if (c === 'fell_back_this_phase') {
      if (!flag('fell_back')) return false;
    } else if (c === 'charged_this_turn') {
      if (!flag('charged_this_turn')) return false;
    } else if (c === 'in_engagement_range') {
      if (!flag('in_engagement') && !ctx('in_engagement_range')) return false;
    } else if (c === 'not_in_engagement_range') {
      if (flag('in_engagement') || ctx('in_engagement_range')) return false;
    } else if (c === 'on_objective') {
      if (!ctx('on_objective')) return false;
    }
  }
  return true;
}

/** FactionStratagemLoaderData.get_faction_stratagems_for_trigger (player and context are unused, as in Godot). */
export function getFactionStratagemsForTrigger(
  all: { [id: string]: Obj },
  _player: number,
  trigger: string,
  phaseName: string,
  isYourTurn: boolean,
  _context: Obj = {},
): Obj[] {
  const out: Obj[] = [];
  for (const id of Object.keys(all)) {
    const s = all[id];
    if (get(s, 'faction_id', '') === '') continue;
    if (!get(s, 'implemented', false)) continue;
    if (s.timing.trigger !== trigger) continue;
    if (s.timing.turn === 'your' && !isYourTurn) continue;
    if (s.timing.turn === 'opponent' && isYourTurn) continue;
    const ph: string = s.timing.phase;
    if (ph !== 'any' && ph !== phaseName) {
      if (ph.includes('_or_')) {
        if (!ph.split('_or_').includes(phaseName)) continue;
      } else continue;
    }
    out.push(s);
  }
  return out;
}
