// Port of the parsing half of 40k/autoloads/FactionStratagemLoader.gd
// (class FactionStratagemLoaderData): faction codes from Factions.csv and one
// Stratagems.csv row -> the stratagem dictionary StratagemManager stores.
// Key order, string values and int/float kinds match Godot's dictionaries
// (checked by test/data-stratagems.test.ts against
// 40k/tools/parity/datagoldens/stratagems.gd).
import type { CsvRow } from '../csv.ts';
import { stripEdges, toLower } from '../godot-string.ts';
import { parseGodotJsonText } from '../../state/godot-json.ts';

export type Obj = { [k: string]: any };

/** FactionStratagemLoaderData.SM_CHAPTER_CODES */
export const SM_CHAPTER_CODES: readonly string[] = ['BT', 'BA', 'CF', 'DA', 'DW', 'IF', 'IH', 'RG', 'SAL', 'SW', 'UM', 'WS'];

/** Godot Dictionary.get(key, default): the stored value when the key exists (even null). */
const get = (o: Obj, k: string, d: any): any => (o != null && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : d);

// ---------------------------------------------------------------- faction codes

export interface FactionCodes {
  name_to_code: { [name: string]: string };
  code_to_name: { [code: string]: string };
}

const ALIASES: ReadonlyArray<[string, string]> = [
  ['space marines', 'SM'], ['Space Marines', 'SM'], ['adeptus astartes', 'SM'], ['Adeptus Astartes', 'SM'],
  ['imperial agents', 'AoI'], ['Imperial Agents', 'AoI'], ['adeptus custodes', 'AC'], ['Adeptus Custodes', 'AC'],
  ['orks', 'ORK'], ['Orks', 'ORK'], ['chaos space marines', 'CSM'], ['Chaos Space Marines', 'CSM'],
  ['aeldari', 'AE'], ['Aeldari', 'AE'], ['necrons', 'NEC'], ['Necrons', 'NEC'], ['tyranids', 'TYR'], ['Tyranids', 'TYR'],
  ["t'au empire", 'TAU'], ["T'au Empire", 'TAU'], ['astra militarum', 'AM'], ['Astra Militarum', 'AM'],
  ['death guard', 'DG'], ['Death Guard', 'DG'], ['drukhari', 'DRU'], ['Drukhari', 'DRU'],
  ['black templars', 'BT'], ['Black Templars', 'BT'], ['blood angels', 'BA'], ['Blood Angels', 'BA'],
  ['crimson fists', 'CF'], ['Crimson Fists', 'CF'], ['dark angels', 'DA'], ['Dark Angels', 'DA'],
  ['deathwatch', 'DW'], ['Deathwatch', 'DW'], ['imperial fists', 'IF'], ['Imperial Fists', 'IF'],
  ['iron hands', 'IH'], ['Iron Hands', 'IH'], ['raven guard', 'RG'], ['Raven Guard', 'RG'],
  ['salamanders', 'SAL'], ['Salamanders', 'SAL'], ['space wolves', 'SW'], ['Space Wolves', 'SW'],
  ['ultramarines', 'UM'], ['Ultramarines', 'UM'], ['white scars', 'WS'], ['White Scars', 'WS'],
];

/** load_faction_codes() over parsed Factions.csv rows. */
export function buildFactionCodes(factionRows: CsvRow[]): FactionCodes {
  const name_to_code: { [k: string]: string } = {};
  const code_to_name: { [k: string]: string } = {};
  for (const row of factionRows) {
    const code = stripEdges(get(row, 'id', ''));
    const name = stripEdges(get(row, 'name', ''));
    if (code !== '' && name !== '') {
      name_to_code[name] = code;
      name_to_code[toLower(name)] = code;
      code_to_name[code] = name;
    }
  }
  for (const [n, c] of ALIASES) name_to_code[n] = c;
  return { name_to_code, code_to_name };
}

/** get_faction_code(): "" when unknown. */
export function factionCodeOf(codes: FactionCodes, factionName: string): string {
  const m = codes.name_to_code;
  if (Object.prototype.hasOwnProperty.call(m, factionName)) return m[factionName];
  const lower = toLower(factionName);
  if (Object.prototype.hasOwnProperty.call(m, lower)) return m[lower];
  for (const key of Object.keys(m)) if (toLower(key) === lower) return m[key];
  return '';
}

// ---------------------------------------------------------------- helpers

/** _normalise_detachment_name: NBSP -> space, typographic apostrophes -> ', strip, lower. */
export function normaliseDetachmentName(s: string): string {
  if (s === '') return '';
  return toLower(stripEdges(s.replaceAll('\u00a0', ' ').replaceAll('\u2019', "'").replaceAll('\u2018', "'")));
}

/** String.is_valid_int(): optional sign (only when length > 1), then digits. */
export function isValidInt(s: string): boolean {
  if (s.length === 0) return false;
  let from = 0;
  if (s.length !== 1 && (s[0] === '+' || s[0] === '-')) from = 1;
  for (let i = from; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/** _parse_window_column */
export function parseWindowColumn(raw: unknown): string[] {
  const out: string[] = [];
  if (raw === null || raw === undefined) return out;
  for (const part of String(raw).split(',')) {
    const w = stripEdges(part);
    if (w !== '' && !out.includes(w)) out.push(w);
  }
  return out;
}

/** _generate_stratagem_id */
export function generateStratagemId(factionCode: string, detachment: string, name: string): string {
  const cleanName = toLower(name).replaceAll(' ', '_').replaceAll("'", '').replaceAll('-', '_').replaceAll('!', '').replaceAll(',', '');
  const cleanDet = toLower(detachment).replaceAll(' ', '_').replaceAll("'", '').replaceAll('-', '_');
  if (cleanDet !== '') return `faction_${toLower(factionCode)}_${cleanDet}_${cleanName}`;
  return `faction_${toLower(factionCode)}_${cleanName}`;
}

// ---------------------------------------------------------------- timing

/** _normalize_phase */
export function normalizePhase(csvPhase: string): string {
  const p = stripEdges(toLower(csvPhase));
  if (p.includes('any')) return 'any';
  if (p.includes('command')) return 'command';
  if (p.includes('movement')) return p.includes('charge') ? 'movement_or_charge' : 'movement';
  if (p.includes('shooting')) return p.includes('fight') ? 'shooting_or_fight' : 'shooting';
  if (p.includes('charge')) return 'charge';
  if (p.includes('fight')) return 'fight';
  return 'any';
}

/** _infer_trigger */
export function inferTrigger(description: string, phase: string, turn: string): string {
  const d = toLower(description);
  const has = (s: string): boolean => d.includes(s);
  if (has('just after an enemy unit has selected its targets')) return 'after_target_selected';
  if (has('just after an enemy unit has fought')) return 'after_enemy_fought';
  if (has('just after an enemy unit ends a charge move')) return 'after_enemy_charge_move';
  if (has('just after') && has('from your army ends a charge move')) return 'after_charge_move';
  if (has('just after an enemy unit ends a normal')) return 'after_enemy_move';
  if (has('before you take a battle-shock test')) return 'before_battle_shock_test';
  if (has('just after you have failed a battle-shock test')) return 'after_failed_battle_shock_test';
  if (has('just after you make') || has('just after you have made')) return 'after_roll';
  if (has('just after a mortal wound')) return 'after_mortal_wound';
  if (has('has not been selected to shoot')) return 'shooter_selected';
  if (has('has not been selected to fight')) return 'fighter_selected';
  if (has('start of')) {
    if (has('fight')) return 'fight_phase_start';
    if (has('movement')) return 'movement_phase_start';
    if (has('shooting')) return 'shooting_phase_start';
  }
  if (has('end of')) {
    if (has('fight')) return 'fight_phase_end';
    if (has('command')) return 'end_of_command_phase';
  }
  if (has('fell back this phase')) return 'after_fall_back';
  if (has('made a charge move this turn')) return 'after_charge_move';
  if (has('just after') && has('destroyed')) return 'after_unit_destroyed';

  if (phase === 'shooting' && turn === 'your') return 'shooting_phase_active';
  if (phase === 'fight') return turn === 'opponent' ? 'after_target_selected' : 'fight_phase_active';
  if (phase === 'charge' && turn === 'your') return 'charge_phase_active';
  if (phase === 'command') return 'command_phase_active';
  if (phase === 'movement') return turn === 'opponent' ? 'after_enemy_move' : 'movement_phase_active';
  return 'phase_active';
}

/** _parse_timing */
export function parseTiming(csvTurn: string, csvPhase: string, description: string): Obj {
  let turn = 'either';
  switch (toLower(csvTurn)) {
    case 'your turn':
      turn = 'your';
      break;
    case "opponent's turn":
      turn = 'opponent';
      break;
    case "either player's turn":
      turn = 'either';
      break;
  }
  const phase = normalizePhase(csvPhase);
  return { turn, phase, trigger: inferTrigger(description, phase, turn) };
}

// ---------------------------------------------------------------- description

/** _strip_html */
export function stripHtml(html: string): string {
  let r = html.replace(/<[^>]+>/g, '');
  r = r.replaceAll('\n', ' ').replaceAll('\r', ' ');
  while (r.includes('  ')) r = r.replaceAll('  ', ' ');
  return stripEdges(r);
}

/** _extract_section */
export function extractSection(text: string, startMarker: string, endMarkers: readonly string[]): string {
  const startIdx = text.indexOf(startMarker);
  if (startIdx === -1) return '';
  const contentStart = startIdx + startMarker.length;
  let endIdx = text.length;
  for (const m of endMarkers) {
    const idx = text.indexOf(m, contentStart);
    if (idx !== -1 && idx < endIdx) endIdx = idx;
  }
  return text.slice(contentStart, endIdx);
}

/** _parse_description */
export function parseDescription(html: string): Obj {
  const result = { when_text: '', target_text: '', effect_text: '', restriction_text: '' };
  if (html === '') return result;
  const text = stripHtml(html);
  const when = extractSection(text, 'WHEN:', ['TARGET:', 'EFFECT:', 'RESTRICTIONS:', 'RESTRICTION:']);
  const target = extractSection(text, 'TARGET:', ['EFFECT:', 'RESTRICTIONS:', 'RESTRICTION:']);
  const effect = extractSection(text, 'EFFECT:', ['RESTRICTIONS:', 'RESTRICTION:']);
  let restrict = extractSection(text, 'RESTRICTIONS:', []);
  if (restrict === '') restrict = extractSection(text, 'RESTRICTION:', []);
  result.when_text = stripEdges(when);
  result.target_text = stripEdges(target);
  result.effect_text = stripEdges(effect);
  result.restriction_text = stripEdges(restrict);
  return result;
}

// ---------------------------------------------------------------- target

const EXCL_PATTERNS: ReadonlyArray<[string, string]> = [
  ['infantry', 'INFANTRY'], ['vehicle', 'VEHICLE'], ['monster', 'MONSTER'], ['character', 'CHARACTER'],
  ['battleline', 'BATTLELINE'], ['terminator', 'TERMINATOR'], ['mounted', 'MOUNTED'], ['grots', 'GROTS'],
  ['gretchin', 'GRETCHIN'], ['killa kans', 'KILLA KANS'], ['titanic', 'TITANIC'],
  ['adeptus astartes', 'ADEPTUS ASTARTES'], ['adeptus custodes', 'ADEPTUS CUSTODES'], ['orks', 'ORKS'],
  ['anathema psykana', 'ANATHEMA PSYKANA'],
];

/** _strip_excluding_clauses */
export function stripExcludingClauses(t: string): { stripped: string; excluded_keywords: string[] } {
  let stripped = t;
  const excluded: string[] = [];
  for (const marker of ['excluding', 'except']) {
    for (;;) {
      const idx = stripped.indexOf(marker);
      if (idx < 0) break;
      let endIdx = stripped.length;
      const paren = stripped.indexOf(')', idx);
      const period = stripped.indexOf('.', idx);
      const thatAfter = stripped.indexOf(' that ', idx);
      for (const cand of [paren, period, thatAfter]) if (cand > idx && cand < endIdx) endIdx = cand;
      const clause = stripped.slice(idx, endIdx);
      for (const [pat, kw] of EXCL_PATTERNS) {
        if (clause.includes(pat)) {
          const cond = `not_keyword:${kw}`;
          if (!excluded.includes(cond)) excluded.push(cond);
        }
      }
      let stripStart = idx;
      let probe = idx - 1;
      while (probe >= 0 && stripped[probe] === ' ') probe--;
      if (probe >= 0 && stripped[probe] === '(') stripStart = probe;
      let stripEnd = endIdx;
      if (endIdx < stripped.length && stripped[endIdx] === ')') stripEnd = endIdx + 1;
      stripped = stripped.slice(0, stripStart) + stripped.slice(stripEnd);
    }
  }
  return { stripped, excluded_keywords: excluded };
}

const KEYWORD_PATTERNS: ReadonlyArray<[string, string]> = [
  ['infantry', 'keyword:INFANTRY'], ['vehicle', 'keyword:VEHICLE'], ['monster', 'keyword:MONSTER'],
  ['character', 'keyword:CHARACTER'], ['battleline', 'keyword:BATTLELINE'], ['terminator', 'keyword:TERMINATOR'],
  ['mounted', 'keyword:MOUNTED'], ['vigilators', 'keyword:VIGILATORS'], ['prosecutors', 'keyword:PROSECUTORS'],
  ['witchseekers', 'keyword:WITCHSEEKERS'], ['anathema psykana', 'keyword:ANATHEMA PSYKANA'],
  ['kommandos', 'keyword:KOMMANDOS'], ['stormboyz', 'keyword:STORMBOYZ'], ['meganobz', 'keyword:MEGANOBZ'],
  [' boyz', 'keyword:BOYZ'], [' nobz', 'keyword:NOBZ'], ['gretchin', 'keyword:GRETCHIN'],
  ['beast snagga', 'keyword:BEAST SNAGGA'], ['speed freeks', 'keyword:SPEED FREEKS'], ['trukk', 'keyword:TRUKK'],
  ['walker', 'keyword:WALKER'],
];

const ALT_TERMS = 'infantry|mounted|vehicle|monster|kommandos|stormboyz|meganobz|nobz|speed freeks|trukk';
const ALT_RE = new RegExp(`(${ALT_TERMS}) or (orks |beast snagga )?(${ALT_TERMS})`);

/** _parse_target */
export function parseTarget(targetText: string): Obj {
  const result: Obj = { type: 'unit', owner: 'friendly', conditions: [] as string[] };
  if (targetText === '') return result;
  const t = toLower(targetText);
  const split = stripExcludingClauses(t);
  const inc = split.stripped;
  for (const ek of split.excluded_keywords) result.conditions.push(ek);

  if (inc.includes('from your army')) result.owner = 'friendly';
  else if (inc.includes('enemy')) result.owner = 'enemy';

  let alternated: string[] = [];
  let skipOrks = false;
  const alt = ALT_RE.exec(inc);
  if (alt) {
    const a = alt[1] ?? '';
    const b = alt[3] ?? '';
    result.conditions.push(`keyword_any:${a.toUpperCase()},${b.toUpperCase()}`);
    alternated = [a, b];
  }
  if (inc.includes('mek, orks walker or grots vehicle')) {
    result.conditions.push('keyword_any:MEK,WALKER');
    alternated = ['vehicle', 'walker'];
    skipOrks = true;
  } else if (inc.includes('orks walker or grots vehicle')) {
    result.conditions.push('keyword:WALKER');
    alternated = ['vehicle', 'walker'];
    skipOrks = true;
  }
  if (inc.includes('battlewagon, kill rig or hunta rig') || inc.includes('battlewagon, hunta rig or kill rig')) {
    result.conditions.push('keyword_any:BATTLEWAGON,KILL RIG,HUNTA RIG');
    alternated = ['monster', 'vehicle'];
  }
  for (const [pat, cond] of KEYWORD_PATTERNS) {
    if (alternated.includes(stripEdges(pat))) continue;
    if (inc.includes(pat)) result.conditions.push(cond);
  }
  if (inc.includes('adeptus astartes')) result.conditions.push('keyword:ADEPTUS ASTARTES');
  if (inc.includes('adeptus custodes')) result.conditions.push('keyword:ADEPTUS CUSTODES');
  if (inc.includes('orks') && !skipOrks) result.conditions.push('keyword:ORKS');

  if (inc.includes('was selected as the target')) result.conditions.push('is_target_of_attack');
  if (inc.includes('not been selected to shoot')) result.conditions.push('not_shot');
  if (inc.includes('not been selected to fight')) result.conditions.push('not_fought');
  if (inc.includes('below half-strength') || inc.includes('below its starting strength')) result.conditions.push('below_starting_strength');
  if (inc.includes('fell back this phase')) result.conditions.push('fell_back_this_phase');
  if (inc.includes('made a charge move this turn')) result.conditions.push('charged_this_turn');
  if (inc.includes('not within engagement range')) result.conditions.push('not_in_engagement_range');
  else if (inc.includes('within engagement range') && !inc.includes('at the start of the phase')) result.conditions.push('in_engagement_range');
  if (inc.includes('within range of an objective')) result.conditions.push('on_objective');
  return result;
}

// ---------------------------------------------------------------- effects

/** _parse_effects_json: the generator-compiled column, or [] (absent / invalid). */
export function parseEffectsJson(cell: string): Obj[] {
  if (cell === '') return [];
  let parsed: unknown;
  try {
    parsed = parseGodotJsonText(cell);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const effects: Obj[] = [];
  for (const e of parsed) {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return [];
    const ty = get(e, 'type', '');
    if (ty === '') return [];
    // Godot turns an integral float "value" into an int; a JS number already is one.
    effects.push(e as Obj);
  }
  return effects;
}

/** _extract_numeric_value: first digit after the first occurrence of `afterWord`; 0 if absent, 1 if no digit. */
export function extractNumericValue(text: string, afterWord: string): number {
  const idx = text.indexOf(afterWord);
  if (idx === -1) return 0;
  const after = stripEdges(text.slice(idx + afterWord.length));
  for (let i = 0; i < after.length; i++) {
    const c = after.charCodeAt(i);
    if (c >= 48 && c <= 57) return c - 48;
  }
  return 1;
}

// PCRE2 (no UCP) \s is ASCII whitespace; JS \s also matches NBSP etc.
const WS = '[ \\t\\n\\v\\f\\r]';
const PLUS_ATTACKS_RE = /add (\d) to the attacks characteristic/g;
const INVULN_RE = new RegExp(`(\\d)\\+${WS}*invulnerable save`);
const FNP_RE = /feel no pain (\d)\+/;
const CRIT_HIT_RE = /(?:unmodified )?hit roll of (\d)\+ scores a critical hit/;
const CRIT_WOUND_RE = /(?:unmodified )?wound roll of (\d)\+ scores a critical wound/;
const CHARGE_RE = /(?:add (\d) to (?:the |its |that )?(?:advance and )?charge rolls?|\+(\d) to (?:the )?charge)/;

/** _map_effects: legacy effect-text regexes -> EffectPrimitives dicts. */
export function mapEffects(effectText: string): Obj[] {
  if (effectText === '') return [{ type: 'custom:unknown', description: 'No effect text' }];
  const effects: Obj[] = [];
  const t = toLower(effectText);
  const has = (s: string): boolean => t.includes(s);

  if (has('worsen the armour penetration') || has('worsen the ap')) {
    const v = extractNumericValue(t, 'by');
    effects.push({ type: 'worsen_ap', value: v > 0 ? v : 1 });
  }
  if (has('improve the armour penetration') || has('improve the ap')) {
    const v = extractNumericValue(t, 'by');
    effects.push({ type: 'improve_ap', value: v > 0 ? v : 1 });
  }
  if (has('add 1 to the hit roll')) effects.push({ type: 'plus_one_hit' });
  if (has('subtract 1 from the hit roll')) effects.push({ type: 'minus_one_hit' });
  if (has('add 1 to the wound roll')) effects.push({ type: 'plus_one_wound' });
  if (has('subtract 1 from the wound roll')) effects.push({ type: 'minus_one_wound' });
  if (has('subtract 1 from the damage') || has('subtract 1 from the damage characteristic')) effects.push({ type: 'minus_damage', value: 1 });

  const pa = [...t.matchAll(PLUS_ATTACKS_RE)];
  if (pa.length > 0) {
    const values = pa.map((m) => Number(m[1]));
    const belowHalf = has('below half-strength') || has('below half strength');
    if (values.length === 1) {
      effects.push({ type: 'plus_attacks', value: values[0], scope: 'melee' });
    } else if (belowHalf) {
      values.sort((a, b) => a - b);
      effects.push({ type: 'plus_attacks', value: values[0], scope: 'melee' });
      effects.push({ type: 'plus_attacks_below_half', value: values[values.length - 1], scope: 'melee' });
    } else {
      let max = 0;
      for (const v of values) if (v > max) max = v;
      if (max > 0) effects.push({ type: 'plus_attacks', value: max, scope: 'melee' });
    }
  }

  const eitherOr = has('either') && has('or ');
  if (has('[ignores cover]')) effects.push({ type: 'grant_ignores_cover' });
  let lethal = false;
  if (has('[lethal hits]')) {
    effects.push({ type: 'grant_lethal_hits' });
    lethal = true;
  }
  if (has('[sustained hits') && !(eitherOr && lethal)) effects.push({ type: 'grant_sustained_hits' });
  if (has('[devastating wounds]')) effects.push({ type: 'grant_devastating_wounds' });
  if (has('[lance]')) effects.push({ type: 'grant_lance' });
  if (has('[precision]')) effects.push({ type: 'grant_precision', scope: has('melee') ? 'melee' : has('ranged') ? 'ranged' : 'all' });
  if (has('[twin-linked]')) effects.push({ type: 'grant_twin_linked' });

  const inv = INVULN_RE.exec(t);
  if (inv) effects.push({ type: 'grant_invuln', value: Number(inv[1]) });
  if (has('benefit of cover')) effects.push({ type: 'grant_cover' });
  if (has('stealth') && has('ability')) effects.push({ type: 'grant_stealth' });
  const fnp = FNP_RE.exec(t);
  if (fnp) effects.push({ type: 'grant_fnp', value: Number(fnp[1]) });

  const ch = CRIT_HIT_RE.exec(t);
  if (ch) effects.push({ type: 'crit_hit_on', value: Number(ch[1]) });
  const cw = CRIT_WOUND_RE.exec(t);
  if (cw) effects.push({ type: 'crit_wound_on', value: Number(cw[1]) });

  if (has('re-roll the hit roll') || has('re-roll hit rolls')) effects.push({ type: 'reroll_hits', scope: 'all' });
  else if (has('re-roll hit rolls of 1')) effects.push({ type: 'reroll_hits', scope: 'ones' });
  if (has('re-roll the wound roll') || has('re-roll wound rolls')) effects.push({ type: 'reroll_wounds', scope: 'all' });
  else if (has('re-roll wound rolls of 1')) effects.push({ type: 'reroll_wounds', scope: 'ones' });
  if (has('re-roll the saving throw') || has('re-roll saving throws')) effects.push({ type: 'reroll_saves', scope: 'all' });
  if (has('re-roll the charge roll') || has('re-roll charge rolls') || has('re-roll its charge roll')) effects.push({ type: 'reroll_charge' });

  const cm = CHARGE_RE.exec(t);
  if (cm) {
    let raw = cm[1] ?? '';
    if (raw === '') raw = cm[2] ?? '';
    const bonus = raw !== '' ? Number(raw) : 1;
    if (bonus > 0) effects.push({ type: 'plus_charge', value: bonus });
  }

  if (has('eligible to shoot') && has('fell back')) effects.push({ type: 'fall_back_and_shoot' });
  if (has('eligible to') && has('charge') && has('fell back')) effects.push({ type: 'fall_back_and_charge' });
  if (has('is no longer battle-shocked')) effects.push({ type: 'remove_battle_shock' });
  if (has('objective marker remains under your control')) effects.push({ type: 'sticky_objective_control' });
  if (has('normal or fall back move') && has('deadly demise')) effects.push({ type: 'deadly_demise_move' });
  if (has('do not remove it from play') && has('can fight after')) effects.push({ type: 'swing_back_before_remove' });

  if (effects.length === 0) effects.push({ type: 'custom:unmapped', description: effectText });
  return effects;
}

// ---------------------------------------------------------------- restrictions

/** _parse_restrictions */
export function parseRestrictions(restrictionText: string, stratType: string): Obj {
  const result: Obj = { once_per: 'phase' };
  const t = toLower(restrictionText);
  if (t.includes('once per battle')) result.once_per = 'battle';
  else if (t.includes('once per turn')) result.once_per = 'turn';
  else if (t.includes('once per phase')) result.once_per = 'phase';
  if (stratType.includes('Epic Deed') && !t.includes('once per')) result.once_per = 'battle';
  return result;
}

/** _apply_timing_column (in place) */
export function applyTimingColumn(restrictions: Obj, csvTiming: string): void {
  switch (csvTiming) {
    case 'once-per-phase':
      restrictions.once_per = 'phase';
      break;
    case 'once-per-turn':
      restrictions.once_per = 'turn';
      break;
    case 'once-per-battle':
      restrictions.once_per = 'battle';
      break;
    case 'unlimited':
      restrictions.once_per = null;
      break;
  }
}

// ---------------------------------------------------------------- row

/** _parse_stratagem_row: {} when the row has no name. */
export function parseStratagemRow(row: CsvRow, factionCode: string): Obj {
  const f = (k: string, d = ''): string => stripEdges(String(get(row, k, d)));
  const csvName = f('name');
  const csvId = f('id');
  const csvType = f('type');
  const csvCp = f('cp_cost', '1');
  const csvTurn = f('turn');
  const csvPhase = f('phase');
  const csvDet = f('detachment');
  const csvDesc = f('description');
  const csvTiming = f('timing');
  const csvEffectsJson = f('effects_json');
  const windows = parseWindowColumn(get(row, 'window', ''));
  if (csvName === '') return {};

  const id = generateStratagemId(factionCode, csvDet, csvName);
  const timing = parseTiming(csvTurn, csvPhase, csvDesc);
  if (windows.length > 0) {
    timing.windows = windows;
    timing.trigger = windows[0];
  }
  const desc = parseDescription(csvDesc);
  const target = parseTarget(desc.target_text);
  let effects = parseEffectsJson(csvEffectsJson);
  if (effects.length === 0) effects = mapEffects(desc.effect_text);
  const restrictions = parseRestrictions(desc.restriction_text, csvType);
  applyTimingColumn(restrictions, csvTiming);
  const t0 = effects.length > 0 ? get(effects[0], 'type', '') : '';
  const implemented = effects.length > 0 && !(typeof t0 === 'string' && t0.startsWith('custom:'));

  return {
    id,
    csv_id: csvId,
    name: csvName,
    type: csvType,
    cp_cost: isValidInt(csvCp) ? godotStringToInt(csvCp) : 1,
    timing,
    target,
    effects,
    restrictions,
    description: desc.effect_text,
    when_text: desc.when_text,
    target_text: desc.target_text,
    effect_text: desc.effect_text,
    restriction_text: desc.restriction_text,
    faction_id: factionCode,
    detachment: csvDet,
    implemented,
  };
}

/** int(String) for a string that is_valid_int (Godot wraps on 64-bit overflow; cp costs never get there). */
function godotStringToInt(s: string): number {
  return Number.parseInt(s, 10);
}
