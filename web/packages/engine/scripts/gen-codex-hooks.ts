// Generates src/codex/hook-sites.generated.ts: every place where Godot's
// engine code (autoloads, phases, scripts/rules) calls into the codex layer
// (scripts/codex/**, scripts/stratagems/ork_codex/**), grouped by the codex
// function it calls. Each such function becomes one typed hook in
// src/codex/hooks.ts (port-inventory C8, checklist 1.4, stratagems R1).
//
//   node scripts/gen-codex-hooks.ts            # rewrite the generated file
//   node scripts/gen-codex-hooks.ts --check    # exit 1 if it is out of date
//
// What it reads (GDScript, by regex: the code base follows a few fixed shapes):
//   * codex functions: `[static] func name(params) [-> T]:` with their params'
//     declared types and the FIRST `return` of the body. In this code base the
//     first return is the "not my faction / nothing applies" guard, so it gives
//     the hook's neutral value (what Godot computes for a codex-free army).
//   * call sites in engine files, through every binding shape in use:
//       load("res://scripts/codex/X.gd").m(...)          direct (also _codex_script("...").m)
//       const X = preload("...codex...") ... X.m(...)     file constant
//       static func _x(): ... load("...codex...") ... _x().m(...), RulesEngine._x().m(...)
//       var c = codex_for(strat) ... c.m(...)             accessor result in a local
//       X.call("m", ...)                                  dynamic call by name
// AI files (AIDecisionMaker/AIPlayer: Phase 4) and UI scripts are not engine
// callers and are skipped.

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../../../../40k/', import.meta.url).pathname;
const OUT = new URL('../src/codex/hook-sites.generated.ts', import.meta.url).pathname;

const CODEX_DIRS = ['scripts/codex', 'scripts/stratagems/ork_codex'];
const ENGINE_DIRS = ['autoloads', 'phases', 'scripts/rules'];
const ENGINE_SKIP = new Set([
  'autoloads/AIPlayer.gd', // Phase 4 (AI driver)
  'autoloads/AIBenchmarkRunner.gd',
  'autoloads/ScenarioRunner.gd', // test harness
  'autoloads/SaveLoadManager.gd', // file IO; the serializer port covers its logic
  'autoloads/NetworkManager.gd', // Phase 6
  'autoloads/PlanSimulator.gd',
]);
const NOT_HOOKS = new Set(['new', 'call', 'callv', 'has_method', 'get_script', 'get', 'set', 'duplicate', 'resource_path']);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir)).sort()) {
    const rel = `${dir}/${name}`;
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) out.push(...walk(rel));
    else if (name.endsWith('.gd')) out.push(rel);
  }
  return out;
}

/** Drop a trailing `# comment` that is outside string literals. */
function stripComment(line: string): string {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

const CODEX_PATH = /(?:pre)?load\("res:\/\/(scripts\/(?:codex|stratagems\/ork_codex)\/[\w/]+\.gd)"\)/;
const CODEX_PATH_G = new RegExp(CODEX_PATH.source, 'g');

// ---------------------------------------------------------------- codex functions

interface Param {
  name: string;
  type: string;
  optional: boolean;
}

interface CodexFunc {
  module: string; // file path relative to 40k/
  name: string;
  line: number;
  params: Param[];
  returns: string; // declared GDScript return type or ''
  firstReturn: string | null; // expression of the first return
  firstReturnLine: number;
  returnExprs: string[]; // every return expression in the body
  /** The first return that sits under a negative guard (`if not x: return y`, `== null`, `is_empty()`, `edition < 11`). */
  guardReturn: { expr: string; line: number } | null;
}

const NEGATIVE_GUARD = /^\s*(?:el)?if\s+(?:not\s|!|.*(?:==\s*null|\.is_empty\(\)|edition\s*<|==\s*""|\bnot in\b|<=\s*0\b))/;

function splitParams(src: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let q: string | null = null;
  for (const c of src) {
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") q = c;
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim() !== '') out.push(cur);
  return out.map((s) => s.trim()).filter((s) => s !== '');
}

function parseParam(p: string): Param {
  const m = /^(\w+)\s*(?::\s*([\w.[\]]+))?\s*(?::?=\s*(.*))?$/.exec(p);
  if (!m) return { name: p.replace(/\W/g, '_'), type: '', optional: false };
  return { name: m[1], type: m[2] ?? '', optional: m[3] !== undefined };
}

function parseCodexFile(rel: string): CodexFunc[] {
  const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n');
  const out: CodexFunc[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:static\s+)?func\s+(\w+)\s*\(/.exec(lines[i]);
    if (!m) continue;
    // join until the parameter list closes
    let head = lines[i];
    let j = i;
    const balance = (s: string): number => (s.match(/\(/g)?.length ?? 0) - (s.match(/\)/g)?.length ?? 0);
    while (balance(stripComment(head)) > 0 && j + 1 < lines.length) head += ` ${lines[++j].trim()}`;
    head = stripComment(head);
    const open = head.indexOf('(');
    let depth = 0;
    let close = -1;
    for (let k = open; k < head.length; k++) {
      if (head[k] === '(') depth++;
      if (head[k] === ')' && --depth === 0) {
        close = k;
        break;
      }
    }
    const params = splitParams(head.slice(open + 1, close)).map(parseParam);
    const rm = /\)\s*->\s*([\w.[\]]+)\s*:/.exec(head.slice(close));
    // body: following lines that are indented (or blank) until the next top-level line
    let firstReturn: string | null = null;
    let firstReturnLine = 0;
    const returnExprs: string[] = [];
    let guardReturn: { expr: string; line: number } | null = null;
    let prev = '';
    for (let k = j + 1; k < lines.length; k++) {
      const l = lines[k];
      if (l.trim() !== '' && !/^\s/.test(l)) break;
      const code = stripComment(l);
      const r = /^\s*(?:(?:el)?if .*:\s*)?return\b\s*(.*)$/.exec(code);
      if (r) {
        const guarded = /^\s*(?:el)?if .*:\s*return\b/.test(code) ? NEGATIVE_GUARD.test(code) : NEGATIVE_GUARD.test(prev) && /:\s*$/.test(prev);
        if (guarded && guardReturn === null) guardReturn = { expr: r[1].trim(), line: k + 1 };
        returnExprs.push(r[1].trim());
        if (firstReturn === null) {
          firstReturn = r[1].trim();
          firstReturnLine = k + 1;
        }
      }
      if (code.trim() !== '') prev = code;
    }
    out.push({ module: rel, name: m[1], line: i + 1, params, returns: rm ? rm[1] : '', firstReturn, firstReturnLine, returnExprs, guardReturn });
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- engine call sites

interface Site {
  module: string; // codex file, or several joined by '|'
  method: string;
  file: string;
  line: number;
  caller: string;
}

function scanEngine(files: string[], accessors: Map<string, Set<string>>): Site[] {
  const sites: Site[] = [];
  for (const rel of files) {
    const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n');
    const bound = new Map<string, Set<string>>(); // identifier -> codex modules
    // file-level bindings first (const/var = preload(...)), so use-before-declaration still resolves
    for (const raw of lines) {
      const l = stripComment(raw);
      const b = /^\s*(?:@onready\s+)?(?:static\s+)?(?:const|var)\s+(\w+)\s*(?::\s*[\w.]+)?\s*:?=\s*(.*)$/.exec(l);
      if (b && /^\S/.test(raw.replace(/^(?:static\s+)?/, '')) ) {
        const p = CODEX_PATH.exec(b[2]);
        if (p && b[2].trim().startsWith(p[0]) && b[2].trim() === p[0]) bound.set(b[1], new Set([p[1]]));
      }
    }
    let caller = '';
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const fm = /^(?:static\s+)?func\s+(\w+)/.exec(raw);
      if (fm) caller = fm[1];
      const l = stripComment(raw);
      if (l.trim() === '') continue;
      // local bindings: var x = <codex expr>
      const b = /^\s*var\s+(\w+)\s*(?::\s*[\w.]+)?\s*:?=\s*(.*)$/.exec(l);
      if (b) {
        const rhs = b[2].trim();
        const p = CODEX_PATH.exec(rhs);
        let mods: Set<string> | undefined;
        if (p && rhs === p[0]) mods = new Set([p[1]]);
        const am = /^(?:\w+\.)?(\w+)\((.*)\)$/.exec(rhs);
        if (!mods && am && accessors.has(am[1]) && !rhs.includes(').')) mods = accessors.get(am[1]);
        if (!mods && bound.has(rhs)) mods = bound.get(rhs);
        if (mods) bound.set(b[1], mods);
      }
      const add = (mods: Set<string>, method: string): void => {
        if (NOT_HOOKS.has(method)) return;
        sites.push({ module: [...mods].sort().join('|'), method, file: rel, line: i + 1, caller });
      };
      // 1. load("...codex...").m(  /  .call("m"  (also path-taking loaders: _codex_script("...").m()
      for (const mm of l.matchAll(new RegExp(`\\b\\w+\\("res:\\/\\/(scripts\\/(?:codex|stratagems\\/ork_codex)\\/[\\w/]+\\.gd)"\\)\\.(?:(\\w+)\\(|call\\(\\s*"(\\w+)")`, 'g'))) {
        add(new Set([mm[1]]), mm[2] ?? mm[3]);
      }
      // 2. accessor().m(  (optionally Owner.accessor().m)
      for (const mm of l.matchAll(/\b(\w+)\(([^()]*)\)\.(?:(\w+)\(|call\(\s*"(\w+)")/g)) {
        const mods = accessors.get(mm[1]);
        if (mods) add(mods, mm[3] ?? mm[4]);
      }
      // 3. bound identifier .m(
      for (const mm of l.matchAll(/(?<![\w.)\]"])(\w+)\.(?:(\w+)\(|call\(\s*"(\w+)")/g)) {
        const mods = bound.get(mm[1]);
        if (mods) add(mods, mm[2] ?? mm[3]);
      }
      // 4. class_name OrkCodex11e
      for (const mm of l.matchAll(/(?<![\w.])OrkCodex11e\.(\w+)\(/g)) {
        if (!bound.has('OrkCodex11e')) add(new Set(['scripts/stratagems/ork_codex/OrkCodex11e.gd']), mm[1]);
      }
    }
  }
  return sites;
}

/** Functions in engine files that return a codex module (accessors), by name. */
function findAccessors(files: string[]): Map<string, Set<string>> {
  const acc = new Map<string, Set<string>>();
  for (const rel of files) {
    const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n');
    const fileConsts = new Map<string, string>();
    const staticVars = new Map<string, string>();
    for (const raw of lines) {
      const l = stripComment(raw);
      const c = /^(?:static\s+)?(?:const|var)\s+(\w+)\s*(?::\s*[\w.]+)?\s*:?=\s*(.*)$/.exec(l);
      if (c) {
        const p = CODEX_PATH.exec(c[2]);
        if (p) fileConsts.set(c[1], p[1]);
      }
    }
    for (let i = 0; i < lines.length; i++) {
      const fm = /^(?:static\s+)?func\s+(\w+)\s*\(/.exec(lines[i]);
      if (!fm) continue;
      const mods = new Set<string>();
      let returnsModule = false;
      for (let k = i + 1; k < lines.length; k++) {
        const l = lines[k];
        if (l.trim() !== '' && !/^\s/.test(l)) break;
        const s = stripComment(l);
        const asg = /^\s*(\w+)\s*=\s*(?:pre)?load\("res:\/\/(scripts\/(?:codex|stratagems\/ork_codex)\/[\w/]+\.gd)"\)\s*$/.exec(s);
        if (asg) staticVars.set(asg[1], asg[2]);
        const r = /^\s*return\s+(.*)$/.exec(s);
        if (r) {
          const e = r[1].trim();
          const p = CODEX_PATH.exec(e);
          if (p && e === p[0]) {
            mods.add(p[1]);
            returnsModule = true;
          } else if (fileConsts.has(e)) {
            mods.add(fileConsts.get(e)!);
            returnsModule = true;
          } else if (staticVars.has(e)) {
            mods.add(staticVars.get(e)!);
            returnsModule = true;
          }
        }
      }
      if (returnsModule) acc.set(fm[1], mods);
    }
  }
  return acc;
}

// ---------------------------------------------------------------- hook specs

type Kind = 'each' | 'any' | 'all' | 'fold' | 'sum' | 'concat' | 'first' | 'min_positive' | 'pipe' | 'accumulate';

const TS_TYPE: Record<string, string> = {
  int: 'number',
  float: 'number',
  bool: 'boolean',
  String: 'string',
  StringName: 'string',
  Dictionary: 'Dict',
  Array: 'unknown[]',
  PackedStringArray: 'string[]',
  PackedInt32Array: 'number[]',
  PackedVector2Array: 'V[]',
  Vector2: 'V',
  Variant: 'unknown',
};

function tsType(t: string): string {
  if (t === '') return 'unknown';
  if (t.startsWith('Array[')) {
    const inner = t.slice(6, -1);
    return `${TS_TYPE[inner] ?? 'unknown'}[]`;
  }
  return TS_TYPE[t] ?? 'unknown';
}

function literalOf(e: string): { ok: boolean; value: unknown } {
  if (e === 'false') return { ok: true, value: false };
  if (e === 'true') return { ok: true, value: true };
  if (e === 'null' || e === '') return { ok: true, value: null };
  if (/^-?\d+$/.test(e)) return { ok: true, value: Number(e) };
  if (/^-?\d+\.\d*$/.test(e)) return { ok: true, value: Number(e) };
  if (e === '""' || e === "''") return { ok: true, value: '' };
  if (e === '[]') return { ok: true, value: [] };
  if (e === '{}') return { ok: true, value: {} };
  if (/^"[^"\\]*"$/.test(e)) return { ok: true, value: e.slice(1, -1) };
  // GDScript dictionary / array literals of plain constants ({"bonus": 0, "source": ""})
  if (/^[[{]/.test(e)) {
    try {
      const v = JSON.parse(e.replace(/\bnull\b/g, 'null'));
      return { ok: true, value: v };
    } catch {
      return { ok: false, value: undefined };
    }
  }
  return { ok: false, value: undefined };
}

interface HookSpec {
  name: string;
  section: string;
  kind: Kind;
  /** fold: index of the argument that is threaded through the implementations. */
  foldArg?: number;
  /** pipe: the result field threaded into args[foldArg], and the field that must be non-empty for it to be. */
  pipe?: { value: string; when: string };
  neutral: unknown;
  /** Where the neutral value comes from (file:line of the guard return), or why it is inferred. */
  neutralFrom: string;
  params: Array<{ name: string; type: string; optional: boolean }>;
  returns: string;
  impls: string[];
  sites: string[];
  /** The Godot function name when it differs from the hook name (SPLITS). */
  godotName?: string;
}

function sectionOf(sites: Site[]): string {
  const count = new Map<string, number>();
  for (const s of sites) {
    let sec: string;
    const f = s.file;
    if (f === 'autoloads/RulesEngine.gd' || f.startsWith('scripts/rules/shootingtypes/') || f === 'autoloads/EffectPrimitives.gd') sec = 'rules';
    else if (f.startsWith('scripts/rules/movetypes/')) sec = 'movement';
    else if (f === 'autoloads/StratagemManager.gd') sec = 'stratagems';
    else if (f === 'phases/BasePhase.gd') sec = 'windows';
    else if (f === 'autoloads/PhaseManager.gd' || f === 'autoloads/TurnManager.gd') sec = 'lifecycle';
    else if (f.startsWith('phases/')) sec = f.slice('phases/'.length, -'Phase.gd'.length).toLowerCase();
    else if (f === 'autoloads/ArmyListManager.gd' || f === 'autoloads/CharacterAttachmentManager.gd' || f === 'autoloads/TransportManager.gd') sec = 'army';
    else if (f === 'autoloads/MissionManager.gd' || f === 'autoloads/SecondaryMissionManager.gd' || f === 'scripts/rules/ActionsManager.gd' || f === 'autoloads/TerrainManager.gd') sec = 'missions';
    else if (f === 'autoloads/UnitAbilityManager.gd' || f === 'autoloads/FactionAbilityManager.gd') sec = 'abilities';
    else if (f === 'autoloads/GameState.gd') sec = 'state';
    else if (f.startsWith('scripts/rules/')) sec = 'rules';
    else sec = 'other';
    count.set(sec, (count.get(sec) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
}

function baseName(module: string): string {
  return module.split('/').pop()!.replace(/\.gd$/, '');
}

/**
 * Corrections the regex reading cannot make, each with its Godot evidence
 * (task rule: a wrong generated value is fixed here, never by hand in the
 * generated file). Applied after buildSpecs; `note` is appended to neutralFrom.
 */
interface SpecOverride {
  params?: HookSpec['params'];
  kind?: Kind;
  foldArg?: number;
  pipe?: { value: string; when: string };
  neutral?: unknown;
  note: string;
}

export const OVERRIDES: { readonly [hook: string]: SpecOverride } = {
  // Two Godot functions share the name with different parameter TYPES, and both
  // are reached: BasePhase.gd:119 exit_phase calls CustodesDetachments.on_phase_end(int(phase_type))
  // (CustodesDetachments.gd:1202 `phase: int`), while FightPhase.gd:257 / ShootingPhase.gd:250
  // _on_phase_exit call OrkDetachments11e.on_phase_end("fight" / "shooting")
  // (OrkDetachments11e.gd:1320 `phase_name: String`). The first-called signature (int) was
  // taken; each implementation must ignore the other's argument type (codex/orks, codex/custodes).
  on_phase_end: {
    params: [{ name: 'phase', type: 'number | string', optional: false }],
    note: 'OVERRIDE params: int phase from BasePhase.exit_phase (CustodesDetachments.gd:1202), String phase name from Fight/ShootingPhase._on_phase_exit (OrkDetachments11e.gd:1320)',
  },
  // A filter chain, not a list: FightSequencer.gd:189-191 passes eligible_units(...) through
  // CustodesCodex11e.restrict_fight_candidates (:404, returns `candidates` unchanged unless
  // INDOMITABLE GUARDIANS forces one) and its result through SMCodex11e.restrict_fight_candidates
  // (:438, itself a chain over its consumers). Read as Array -> concat / [] (session R, R6).
  restrict_fight_candidates: {
    kind: 'fold',
    foldArg: 1,
    neutral: undefined,
    note: 'OVERRIDE kind fold(candidates): FightSequencer.gd:189-191 threads the candidates through CustodesCodex11e:404 then SMCodex11e:438',
  },
  // Godot never adds FNP values: each codex value is combined with RulesEngine._better_fnp
  // (RulesEngine.gd:16766: the lower positive value; 0 = none), e.g. :16715-16716 unit_fnp,
  // :16755 / :16763 fnp_vs, :16758 / :16760 fnp_vs_mortal (session Q).
  unit_fnp: { kind: 'min_positive', neutral: 0, note: 'OVERRIDE kind min_positive: combined with RulesEngine._better_fnp (RulesEngine.gd:16715-16716, :16766)' },
  fnp_vs: { kind: 'min_positive', neutral: 0, note: 'OVERRIDE kind min_positive: combined with RulesEngine._better_fnp (RulesEngine.gd:16755, :16763, :16766)' },
  fnp_vs_mortal: { kind: 'min_positive', neutral: 0, note: 'OVERRIDE kind min_positive: combined with RulesEngine._better_fnp (RulesEngine.gd:16758, :16760, :16766)' },
  // Sequential, not first-wins: RulesEngine.gd:3740-3747 (and :2044-2051) calls
  // CustodesAbilities.allocated_damage (:584, Praesidium Shield) and, with the damage it
  // returned when its note is non-empty, SMAbilitiesB.allocated_damage (:750, Refuse to Yield).
  // Each returns {damage, note}; neutral = {damage: <input>, note: ""} (session Q).
  allocated_damage: {
    kind: 'pipe',
    foldArg: 0,
    pipe: { value: 'damage', when: 'note' },
    neutral: undefined,
    note: 'OVERRIDE kind pipe(damage): RulesEngine.gd:3740-3747 / :2044-2051 apply CustodesAbilities:584 then SMAbilitiesB:750, threading result.damage when result.note != ""',
  },
  // R5 (GODOT DEFECT, kept per site): ChargeMove11e.gd:48 consults only CustodesAbilities.blocks_charge,
  // RulesEngine.gd:12077-12081 and ChargePhase.gd:2016-2020 consult Custodes and SMAbilitiesC.
  // The kind stays `any`; a site that consults a subset uses CodexHooks.anyOf(name, scripts, ...).
  // One owner, not a list: StratagemManager.gd:1898 calls codex_for(strat).apply(...) on the
  // single dispatcher whose marker the row carries, and its result is an Array of diffs OR a
  // Dictionary {diffs, followup} (SMCodex11e.gd:197-203, SMCodexAMovement / SMCodexB follow-ups).
  // Read as concat, a {diffs, followup} result was dropped. Each implementation answers only
  // for its own rows (undefined otherwise); session Z5.
  apply: {
    kind: 'first',
    neutral: undefined,
    note: 'OVERRIDE kind first: StratagemManager.gd:1898 codex_for(strat).apply returns Array | {diffs, followup} from the one owning dispatcher (SMCodex11e.gd:197-203)',
  },
  // A list built module by module: BasePhase.gd:83-100 appends each module's phase_start_entries to
  // _ev_deferred and passes the list so far (`existing`) to every module after Custodes
  // (SWAbilities11e / SMDetachmentsA / SMDetachmentsB / SMAbilitiesB / SMAbilitiesC / SMAbilitiesA
  // `phase_start_entries(phase, existing)`), which skip a player already queued. Session Z5.
  phase_start_entries: {
    params: [{ name: 'phase', type: 'number', optional: false }, { name: 'existing', type: 'unknown[]', optional: true }],
    kind: 'accumulate',
    foldArg: 1,
    neutral: [],
    note: 'OVERRIDE kind accumulate(existing): BasePhase.gd:83-100 passes the entries queued so far to each module',
  },
  // SMAbilitiesC.gd:664 `var none := {"bonus": 0, "source": ""}` (the reader saw `return none`).
  sm_ability_c_roll_bonus: { neutral: { bonus: 0, source: '' }, note: 'OVERRIDE neutral {bonus: 0, source: ""}: SMAbilitiesC.gd:664-666 returns `none`' },
  // SMDetachmentsB.gd:309 `return ""` after the MASTERY loop (the reader took the in-loop return).
  doctrine_extra_source: { neutral: '', note: 'OVERRIDE neutral "": SMDetachmentsB.gd:309 returns "" when no Mastery detachment applies' },
  // {} is "not this move's business" (SMCodexAMovement.gd:689 `return {}`; FightPhase.gd:564-566
  // returns the gate only when it is non-empty). The reader took the in-move guard at :680
  // ({valid: false, "No move is in progress"}) as the neutral, which would refuse every
  // Fight-phase action for a codex-free army. Session Z5-E.
  fight_move_gate: { neutral: {}, note: 'OVERRIDE neutral {}: SMCodexAMovement.gd:689 returns {} when the action is not the move\'s business; FightPhase.gd:564-566 uses the gate only when non-empty' },
  blocks_charge: { note: 'OVERRIDE note (GODOT DEFECT R5): ChargeMove11e.gd:48 consults CustodesAbilities only; RulesEngine.gd:12077-12081 / ChargePhase.gd:2016-2020 both. Sites keep their own subset (CodexHooks.anyOf)' },
  // Session Z1 (session X's findings, Godot evidence):
  // OrkEnhancements11e.anti_threshold (:744) starts at `best := 6` and the call sites
  // (RulesEngine.gd:1805 / :3194 / :5295) take mini(threshold, it): a codex-free army gets 6,
  // never 0. One implementation; `first` with neutral 6 returns it unchanged.
  anti_threshold: { kind: 'first', neutral: 6, note: 'OVERRIDE kind first, neutral 6: OrkEnhancements11e.gd:744 best := 6; RulesEngine.gd:3194 mini(critical_wound_threshold, anti_threshold(...))' },
  // The three implementations differ: CustodesCodex11e.apply_hit_bits(bits, a, t, is_melee, board, ledger) (:217),
  // SMCodex11e / SWCodex11e.apply_hit_bits(bits, a, t, is_melee, ledger) (:302, :196). The hook takes the SM/SW order
  // plus a trailing `board` (Custodes' extra argument). Each site consults its own subset (CodexHooks.foldOf):
  // ranged RulesEngine.gd:2822-2824 / :5009-5011 Custodes then SM; melee :14537-14541 Custodes, SW, SM.
  apply_hit_bits: {
    params: [
      { name: 'bits', type: 'number', optional: false },
      { name: 'attacker_unit', type: 'Dict', optional: false },
      { name: 'target_unit', type: 'Dict', optional: false },
      { name: 'is_melee', type: 'boolean', optional: false },
      { name: 'ledger', type: 'unknown[]', optional: false },
      { name: 'board', type: 'Dict', optional: true },
    ],
    note: 'OVERRIDE params: SM/SW order (SMCodex11e.gd:302) + trailing board for CustodesCodex11e.gd:217 (bits, a, t, is_melee, board, ledger); sites consult their own subset: ranged RulesEngine.gd:2822-2824 Custodes+SM, melee :14537-14541 Custodes+SW+SM (CodexHooks.foldOf)',
  },
  // CustodesCodex11e.apply_wound_bits(bits, a, t, is_melee, strength, toughness, ledger) (:241) vs SM / SW
  // (bits, a, t, is_melee, ledger) (:315, :209). Ranged RulesEngine.gd:3328-3330 / :5424-5426 consult SW then SM
  // only (Custodes' ranged wound effects are cus11e_apply_wound_effects); melee :14843-14847 Custodes, SW, SM.
  apply_wound_bits: {
    params: [
      { name: 'bits', type: 'number', optional: false },
      { name: 'attacker_unit', type: 'Dict', optional: false },
      { name: 'target_unit', type: 'Dict', optional: false },
      { name: 'is_melee', type: 'boolean', optional: false },
      { name: 'ledger', type: 'unknown[]', optional: false },
      { name: 'strength', type: 'number', optional: true },
      { name: 'toughness', type: 'number', optional: true },
    ],
    note: 'OVERRIDE params: SM/SW order (SMCodex11e.gd:315) + trailing strength, toughness for CustodesCodex11e.gd:241; ranged RulesEngine.gd:3328-3330 SW+SM only, melee :14843-14847 Custodes+SW+SM (CodexHooks.foldOf)',
  },
  // CustodesDetachments.magna_pick_index (:597-605) returns an INDEX (-1 = no die to re-roll); the call sites
  // (RulesEngine.gd:10312 / :10349 / :10383 / :10413) test `i < 0`. Never summed.
  magna_pick_index: { kind: 'first', neutral: -1, note: 'OVERRIDE kind first, neutral -1: CustodesDetachments.gd:597-605 returns an index or -1; RulesEngine.gd:10312 `if i < 0: return`' },
  // OrkEnhancements11e.apply_list_build(unit_id, unit, detachment) (:369) takes a third argument that
  // ArmyListManager.gd:301 / :794 pass (ArmyDetachments11e.names_from_army(army_data)); the first-seen
  // implementation (SWAbilities11e.gd:959) has two. Optional trailing parameter; the other codexes ignore it.
  apply_list_build: {
    params: [
      { name: 'unit_id', type: 'string', optional: false },
      { name: 'unit', type: 'Dict', optional: false },
      { name: 'detachment', type: 'unknown', optional: true },
    ],
    note: 'OVERRIDE params: + optional detachment, OrkEnhancements11e.gd:369 apply_list_build(unit_id, unit, detachment) as ArmyListManager.gd:301 / :794 call it',
  },
  // Not one answer: each ArmyListManager site asks ONE codex and merges its dict (ArmyListManager.gd:1829-1837:
  // EnhancementRules11e's warnings + errors, then OrkEnhancements11e's warnings when it owns the army;
  // :1862-1863 the two SW modules). Kind stays `first`; a site consults its script with CodexHooks.firstOf.
  validate_army: { note: 'OVERRIDE note: per-script sites (ArmyListManager.gd:1829 EnhancementRules11e, :1837 OrkEnhancements11e, :1862-1863 SW): use CodexHooks.firstOf(name, [script]) and merge as the site does' },
  // RulesEngine.gd:2341 / :4545 take maxi(weapon rapid fire, OrkEnhancements11e.rapid_fire_grant(...)) (:809,
  // 0 = none); one implementation, so `sum` (neutral 0) returns it unchanged; the site applies the maxi.
  rapid_fire_grant: { note: 'OVERRIDE note: the sites take maxi(weapon value, hook) (RulesEngine.gd:2341, :4545); one implementation, sum = its value' },
  // Per-codex sites (session Z1, OrkAbilities11e port). Each Godot site calls ONE module with its own
  // argument shape and log line; a site ports with CodexHooks.results / firstOf / concatOf, never the whole sum.
  advance_roll_bonus: { note: 'OVERRIDE note: one site per module (MovementPhase.gd:1505 Custodes, :1513 SW, :1521 OrkAbilities11e(unit_id) only when is_roll); the Ork impl accepts a unit id or dict' },
  charge_roll_bonus: { note: 'OVERRIDE note: one site per module (ChargePhase.gd:809 Custodes, :814 SW, :819 SMDetachmentsB, :826 OrkAbilities11e(unit_id) -> {bonus, sources}, logged); the registered Ork impl returns the bonus, codex/orks chargeRollBonus gives the sources' },
  stratagem_cp_discount: { note: 'OVERRIDE note: per-module sites with different shapes (StratagemManager.gd:1010 OrkAbilities11e(strat_name, target_unit_id) -> int; :1013 SWAbilities11e(player, target); :1024-1028 SM modules); the Ork impl takes (strat_name, target_unit_id), as :1010, and answers undefined when no discount' },
  window_offers: { note: 'OVERRIDE note: one name, three sites: StratagemManager.gd:1734-1743 get_window_offers PREPENDS each detachment module (Ork, Custodes, SW, SM A, SM B); :1756-1768 get_all_window_offers APPENDS the ability modules (Ork, Custodes, SW, SM B, SM C, SM A); CustodesKatah separately. Sites use CodexHooks.concatOf (src/stratagems/offers.ts)' },
  defence_mods_now: { note: 'OVERRIDE note: EffectPrimitives.gd:619-623 / 749-750 / 799-800 read the Ork and Custodes answers field by field (lowest positive invuln, maxi of ap_worsen / damage_minus): src/effects/query.ts combines CodexHooks.results' },
  // C1-1 (session O finding, checked against Godot by C1): EffectPrimitives.gd:855-859 has_effect_advance_and_shoot
  // ORs all four implementations (the `any` kind is right there); AssaultShooting.gd:54 _sw11e_assault consults
  // SWArmyRules11e only. Kind stays `any`; the AssaultShooting site uses CodexHooks.anyOf(name, ['SWArmyRules11e'], ...).
  ranged_attacks_have_assault: { note: 'OVERRIDE note (GODOT DEFECT C1-1): EffectPrimitives.gd:855-859 ORs all four; AssaultShooting.gd:54 consults SWArmyRules11e only (CodexHooks.anyOf at that site)' },
};

/**
 * Codex -> codex calls that cross a module boundary the ports keep apart (a
 * preload cycle in Godot's dependency graph): each becomes a hook so the
 * caller never imports the callee. Hand-listed, because the scanner reads
 * only engine files. port-inventory §3 / C6: `astartes/doctrines` <->
 * `space-marines/detachments-b` (SWArmyRules11e.gd:132 / :407 load
 * SMDetachmentsB at run time) — the doctrineExtraSource hook pair.
 */
export const INTERNAL_SITES: readonly Site[] = [
  { module: 'scripts/codex/space_marines/SMDetachmentsB.gd', method: 'doctrine_extra_selections', file: 'scripts/codex/space_wolves/SWArmyRules11e.gd', line: 133, caller: 'doctrine_limit' },
  { module: 'scripts/codex/space_marines/SMDetachmentsB.gd', method: 'doctrine_extra_selections', file: 'scripts/codex/space_wolves/SWArmyRules11e.gd', line: 138, caller: 'doctrine_limit' },
  { module: 'scripts/codex/space_marines/SMDetachmentsB.gd', method: 'doctrine_extra_source', file: 'scripts/codex/space_wolves/SWArmyRules11e.gd', line: 407, caller: 'build_command_ui' },
];

/**
 * One Godot function name, two hooks: the listed modules' implementation (and
 * every call of it) becomes hook `to`, because the engine calls it at a
 * different place than the other modules' (evidence per entry).
 */
export const SPLITS: ReadonlyArray<{ from: string; to: string; modules: readonly string[]; note: string }> = [
  // MissionManager.gd:670-678 add CustodesDetachments / SMDetachmentsB / SMCodexB oc_bonus inside
  // `if oc > 0:`; :685 adds SWArmyRules11e.oc_bonus (Curse of the Wulfen) OUTSIDE that gate and only
  // when effect_oc_override == 0 (the Wulfen print OC 0). missions/oc.ts OC_BONUS_NOTE; session Z5.
  { from: 'oc_bonus', to: 'oc_bonus_ungated', modules: ['scripts/codex/space_wolves/SWArmyRules11e.gd'], note: 'MissionManager.gd:685 (outside the oc > 0 gate of :667)' },
  // StratagemManager.gd calls each module's stratagem_cp_discount / record_cp_discount at its OWN
  // site (can_use_stratagem :1010-1028, use_stratagem :1366-1408, preview_cp_cost :115-117,
  // _sw11e_cp_discount :104), each with its own signature, result shape and effect on the cost;
  // one `first` hook could not tell them apart (stratagems/README "Notes for Phase 3"). Orks keep
  // the base name (OrkAbilities11e.gd:1061). Session Z5.
  { from: 'stratagem_cp_discount', to: 'sw_ability_cp_discount', modules: ['scripts/codex/space_wolves/SWAbilities11e.gd'], note: 'ANCIENT TACTICIAN, StratagemManager.gd:1013 / :1371' },
  { from: 'stratagem_cp_discount', to: 'sw_detachment_cp_discount', modules: ['scripts/codex/space_wolves/SWDetachments11e.gd'], note: 'Countercharge, StratagemManager.gd:104 _sw11e_cp_discount' },
  { from: 'stratagem_cp_discount', to: 'sm_detachment_cp_discount', modules: ['scripts/codex/space_marines/SMDetachmentsB.gd'], note: 'Laurels of Vigilance, StratagemManager.gd:115 / :1024 / :1402' },
  { from: 'stratagem_cp_discount', to: 'sm_ability_c_cp_discount', modules: ['scripts/codex/space_marines/SMAbilitiesC.gd'], note: 'Honour or Death, StratagemManager.gd:116 / :1026 / :1408' },
  { from: 'stratagem_cp_discount', to: 'sm_ability_a_cp_discount', modules: ['scripts/codex/space_marines/SMAbilitiesA.gd'], note: 'Teleport Homer, StratagemManager.gd:117 / :1028 / :1375' },
  { from: 'record_cp_discount', to: 'sw_ability_record_cp_discount', modules: ['scripts/codex/space_wolves/SWAbilities11e.gd'], note: 'StratagemManager.gd:1373' },
  { from: 'record_cp_discount', to: 'sm_ability_a_record_cp_discount', modules: ['scripts/codex/space_marines/SMAbilitiesA.gd'], note: 'StratagemManager.gd:1377' },
  { from: 'record_cp_discount', to: 'sw_detachment_record_cp_discount', modules: ['scripts/codex/space_wolves/SWDetachments11e.gd'], note: 'StratagemManager.gd:1399' },
  { from: 'record_cp_discount', to: 'sm_detachment_record_cp_discount', modules: ['scripts/codex/space_marines/SMDetachmentsB.gd'], note: 'StratagemManager.gd:1405' },
  // MovementPhase.gd:1537-1551 (advance) and ChargePhase.gd:838-847 (charge) call SMAbilitiesC.roll_bonus
  // (SPEAR OF CHOGORIS) and SMAbilitiesA.roll_bonus (ANGEL'S WRATH) one after the other and ADD both;
  // one `first` hook could not. Session Z5.
  { from: 'roll_bonus', to: 'sm_ability_c_roll_bonus', modules: ['scripts/codex/space_marines/SMAbilitiesC.gd'], note: 'SPEAR OF CHOGORIS, MovementPhase.gd:1537 / ChargePhase.gd:838' },
  { from: 'roll_bonus', to: 'sm_ability_a_roll_bonus', modules: ['scripts/codex/space_marines/SMAbilitiesA.gd'], note: "ANGEL'S WRATH, MovementPhase.gd:1545 / ChargePhase.gd:843" },
];

function applySplits(funcs: CodexFunc[], sites: Site[]): { funcs: CodexFunc[]; sites: Site[] } {
  const f2 = funcs.map((f) => {
    const sp = SPLITS.find((x) => x.from === f.name && x.modules.includes(f.module));
    return sp ? { ...f, name: sp.to } : f;
  });
  const s2 = sites.map((s) => {
    const sp = SPLITS.find((x) => x.from === s.method && s.module.split('|').every((m) => x.modules.includes(m)));
    return sp ? { ...s, method: sp.to } : s;
  });
  return { funcs: f2, sites: s2 };
}

function applyOverrides(specs: HookSpec[]): HookSpec[] {
  for (const s of specs) {
    const o = OVERRIDES[s.name];
    if (o === undefined) continue;
    if (o.params !== undefined) s.params = o.params;
    if (o.kind !== undefined) {
      s.kind = o.kind;
      s.foldArg = o.foldArg;
      s.pipe = o.pipe;
      s.returns = o.kind === 'fold' ? s.params[o.foldArg!]?.type ?? 'unknown' : o.kind === 'min_positive' ? 'number' : o.kind === 'pipe' ? 'Dict' : s.returns;
    }
    if (Object.prototype.hasOwnProperty.call(o, 'neutral')) s.neutral = o.neutral;
    s.neutralFrom = `${s.neutralFrom}; ${o.note}`;
  }
  for (const name of Object.keys(OVERRIDES)) if (!specs.some((s) => s.name === name)) throw new Error(`override for unknown hook ${name}`);
  return specs;
}

function buildSpecs(funcs: CodexFunc[], sites: Site[]): HookSpec[] {
  const byMethod = new Map<string, Site[]>();
  for (const s of sites) {
    const list = byMethod.get(s.method) ?? [];
    list.push(s);
    byMethod.set(s.method, list);
  }
  const funcsByName = new Map<string, CodexFunc[]>();
  for (const f of funcs) {
    const list = funcsByName.get(f.name) ?? [];
    list.push(f);
    funcsByName.set(f.name, list);
  }
  const specs: HookSpec[] = [];
  for (const method of [...byMethod.keys()].sort()) {
    const split = SPLITS.find((x) => x.to === method);
    const ss = byMethod.get(method)!;
    // modules in the order Godot first calls them (registration order for Phase 3)
    const order: string[] = [];
    for (const s of ss) for (const m of s.module.split('|')) if (!order.includes(m)) order.push(m);
    const all = funcsByName.get(method) ?? [];
    const defs = order.map((m) => all.find((f) => f.module === m)).filter((f): f is CodexFunc => f !== undefined);
    if (defs.length === 0) continue; // a property access or a helper on a non-codex object
    const ret = defs.map((f) => f.returns).find((r) => r !== '') ?? '';
    let kind: Kind;
    let neutral: unknown = null;
    let neutralFrom = '';
    let foldArg: number | undefined;
    // fold: some implementation returns one of its parameters unchanged (the value threaded through)
    let fold: { f: CodexFunc; idx: number } | null = null;
    for (const f of defs) {
      const idx = f.params.findIndex((p) => f.returnExprs.includes(p.name));
      if (idx >= 0 && f.params[idx].type !== 'Dictionary' && f.params[idx].type !== 'Array' && f.params[idx].type !== '') {
        fold = { f, idx };
        break;
      }
    }
    const d = fold ? fold.f : defs[0]; // the signature: the folding implementation's, else the first called
    const params = d.params.map((p) => ({ name: p.name, type: tsType(p.type), optional: p.optional }));
    // neutral: a constant under a negative guard (the "nothing applies" exit), else the first constant return
    let litFrom = '';
    let lit: { ok: boolean; value: unknown } | null = null;
    for (const f of defs) {
      if (f.guardReturn && f.guardReturn.expr !== '' && literalOf(f.guardReturn.expr).ok) {
        lit = literalOf(f.guardReturn.expr);
        litFrom = `${f.module}:${f.guardReturn.line} (guard return)`;
        break;
      }
    }
    if (!lit) {
      // without a guard, only an "empty" constant is trusted as the nothing-applies value
      const empty = (v: unknown): boolean => v === false || v === 0 || v === '' || v === null || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v !== null && Object.keys(v).length === 0);
      const f = defs.find((x) => x.firstReturn !== null && x.firstReturn !== '' && literalOf(x.firstReturn).ok && empty(literalOf(x.firstReturn).value));
      if (f) {
        lit = literalOf(f.firstReturn!);
        litFrom = `${f.module}:${f.firstReturnLine} (first return; no negative guard found)`;
      }
    }
    const isVoid = ret === 'void' || defs.every((f) => f.returnExprs.every((e) => e === ''));
    if (isVoid) {
      kind = 'each';
      neutralFrom = `${d.module}:${d.line} (void)`;
    } else if (fold) {
      kind = 'fold';
      foldArg = fold.idx;
      neutral = undefined;
      neutralFrom = `${fold.f.module}:${fold.f.line} (returns argument "${fold.f.params[fold.idx].name}" unchanged when no rule applies)`;
    } else if (lit) {
      neutral = lit.value;
      neutralFrom = litFrom;
      if (typeof neutral === 'boolean') kind = neutral ? 'all' : 'any';
      else if (Array.isArray(neutral) && neutral.length === 0) kind = 'concat';
      else if (neutral === 0 && (ret === 'int' || ret === 'float' || ret === '')) kind = 'sum';
      else kind = 'first';
    } else if (ret === 'bool') {
      kind = 'any';
      neutral = false;
      neutralFrom = `${d.module}:${d.line} (bool, no constant return: neutral false ASSUMED)`;
    } else if (ret === 'Array' || ret.startsWith('Array[')) {
      kind = 'concat';
      neutral = [];
      neutralFrom = `${d.module}:${d.line} (Array, no constant return: neutral [] ASSUMED)`;
    } else if (ret === 'int' || ret === 'float') {
      kind = 'sum';
      neutral = 0;
      neutralFrom = `${d.module}:${d.line} (${ret}, no constant return: neutral 0 ASSUMED)`;
    } else {
      kind = 'first';
      neutral = undefined;
      neutralFrom = `${d.module}:${d.firstReturnLine || d.line} (NOT DERIVED: first return "${(d.firstReturn ?? '').slice(0, 50)}"; the Phase 2 call site supplies the codex-free value)`;
    }
    specs.push({
      name: method,
      section: sectionOf(ss),
      kind,
      foldArg,
      neutral,
      neutralFrom,
      params,
      returns: kind === 'each' ? 'void' : kind === 'fold' ? params[foldArg!]?.type ?? 'unknown' : tsType(ret) !== 'unknown' ? tsType(ret) : jsTypeOf(neutral),
      impls: defs.map((f) => `${f.module}:${f.line}`),
      sites: ss.map((s) => `${s.file}:${s.line} ${s.caller} -> ${s.module.split('|').map(baseName).join('|')}`),
      ...(split ? { godotName: split.from } : {}),
    });
  }
  return specs;
}

function jsTypeOf(v: unknown): string {
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string') return 'string';
  if (Array.isArray(v)) return 'unknown[]';
  if (v !== null && typeof v === 'object') return 'Dict';
  return 'unknown';
}

// ---------------------------------------------------------------- output

function render(specs: HookSpec[], siteCount: number): string {
  const out: string[] = [];
  out.push('// GENERATED by scripts/gen-codex-hooks.ts from the Godot sources in 40k/. Do not edit.');
  out.push('// Every engine -> codex call site in Godot (autoloads, phases, scripts/rules), grouped');
  out.push('// by the codex function called. Each entry is one hook of src/codex/hooks.ts:');
  out.push('//   kind     how implementations combine (each/any/fold/sum/concat/first)');
  out.push('//   neutral  the value with no implementation registered (codex-free army), taken');
  out.push("//            from the codex function's guard return (neutralFrom)");
  out.push('//   impls    the Godot codex functions (file:line) a Phase 3 port registers');
  out.push('//   sites    the Godot call sites (file:line caller) a Phase 2 port calls the hook from');
  out.push(`// ${specs.length} hooks, ${siteCount} call sites.`);
  out.push('');
  out.push("import type { V } from '../compat/f32.ts';");
  out.push('');
  out.push('/** A Godot Dictionary in state (units, models, weapon profiles, actions). */');
  out.push('export type Dict = { [key: string]: any };');
  out.push('');
  out.push('/** Parameters of each hook (the Godot codex function\'s, with GDScript types mapped to TS). */');
  out.push('export interface HookArgs {');
  for (const s of specs) {
    const ps = s.params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
    out.push(`  ${s.name}: [${ps}];`);
  }
  out.push('}');
  out.push('');
  out.push('/** What one implementation returns. */');
  out.push('export interface HookResult {');
  for (const s of specs) out.push(`  ${s.name}: ${s.returns};`);
  out.push('}');
  out.push('');
  out.push("export type HookKind = 'each' | 'any' | 'all' | 'fold' | 'sum' | 'concat' | 'first' | 'min_positive' | 'pipe' | 'accumulate';");
  out.push('');
  out.push('/** How the implementations of each hook combine. */');
  out.push('export interface HookKinds {');
  for (const s of specs) out.push(`  ${s.name}: '${s.kind}';`);
  out.push('}');
  out.push('');
  out.push('export interface HookSpec {');
  out.push('  readonly section: string;');
  out.push('  readonly kind: HookKind;');
  out.push('  readonly foldArg?: number;');
  out.push('  /** pipe: result[value] is threaded into args[foldArg] when result[when] is non-empty. */');
  out.push('  readonly pipe?: { readonly value: string; readonly when: string };');
  out.push('  /** Absent when it could not be derived from the Godot source (see neutralFrom). */');
  out.push('  readonly neutral?: unknown;');
  out.push('  readonly neutralFrom: string;');
  out.push('  readonly impls: readonly string[];');
  out.push('  readonly sites: readonly string[];');
  out.push('  /** The Godot function name when it differs from the hook name (gen-codex-hooks SPLITS). */');
  out.push('  readonly godotName?: string;');
  out.push('}');
  out.push('');
  out.push('export const HOOK_SPECS: { readonly [K in keyof HookArgs]: HookSpec & { readonly kind: HookKinds[K] } } = {');
  for (const s of specs) {
    out.push(`  ${s.name}: {`);
    out.push(`    section: ${JSON.stringify(s.section)},`);
    out.push(`    kind: ${JSON.stringify(s.kind)},`);
    if (s.foldArg !== undefined) out.push(`    foldArg: ${s.foldArg},`);
    if (s.pipe !== undefined) out.push(`    pipe: ${JSON.stringify(s.pipe)},`);
    if (s.neutral !== undefined) out.push(`    neutral: ${JSON.stringify(s.neutral)},`);
    out.push(`    neutralFrom: ${JSON.stringify(s.neutralFrom)},`);
    out.push(`    impls: ${JSON.stringify(s.impls)},`);
    out.push(`    sites: [`);
    for (const site of s.sites) out.push(`      ${JSON.stringify(site)},`);
    out.push('    ],');
    if (s.godotName !== undefined) out.push(`    godotName: ${JSON.stringify(s.godotName)},`);
    out.push('  },');
  }
  out.push('};');
  out.push('');
  return out.join('\n');
}

const codexFiles = CODEX_DIRS.flatMap(walk);
const engineFiles = ENGINE_DIRS.flatMap(walk).filter((f) => !ENGINE_SKIP.has(f));
const funcs = codexFiles.flatMap(parseCodexFile);
const accessors = findAccessors(engineFiles);
const sites = [...scanEngine(engineFiles, accessors), ...INTERNAL_SITES];
const split = applySplits(funcs, sites);
const specs = applyOverrides(buildSpecs(split.funcs, split.sites));
const used = specs.reduce((n, s) => n + s.sites.length, 0);
const text = render(specs, used);

const unresolved = split.sites.filter((s) => !specs.some((h) => h.name === s.method));
if (process.argv.includes('--check')) {
  const cur = readFileSync(OUT, 'utf8');
  if (cur !== text) {
    console.error(`${relative(process.cwd(), OUT)} is out of date: run node scripts/gen-codex-hooks.ts`);
    process.exit(1);
  }
  console.log(`up to date: ${specs.length} hooks, ${used} sites`);
} else {
  writeFileSync(OUT, text);
  console.log(`${specs.length} hooks, ${used} sites from ${engineFiles.length} engine files, ${codexFiles.length} codex files, ${accessors.size} accessors`);
  if (unresolved.length > 0) {
    const names = [...new Set(unresolved.map((s) => `${s.module.split('|').map((m) => m.split('/').pop()).join('|')}.${s.method}`))];
    console.log(`skipped ${unresolved.length} calls with no codex definition: ${names.slice(0, 30).join(', ')}${names.length > 30 ? ' ...' : ''}`);
  }
}
