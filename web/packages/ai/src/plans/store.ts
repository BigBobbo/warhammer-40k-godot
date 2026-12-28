// PlanManager.gd's plan files (:52-250): listing, save, rename, delete, slugify. Godot keeps player
// plans as files in user://ai_plans/ and shipped ones in res://data/ai_plans/; here the user
// directory is an injected PlanFiles store (the web game backs it with localStorage, tests with a
// Map) and the shipped plans are AiData.plans. Paths keep Godot's shape ("user://ai_plans/<slug>.json",
// "res://data/ai_plans/<file>"), and a saved plan's text is Godot's: JSON.stringify(plan, "\t")
// (planFileText: byte-identical to the shipped files Godot's editor wrote), so a file exported from
// either app loads in the other.

import { str } from '@w40k/engine/compat';
import { compareCodePoints, godotJsonEscape, godotJsonFloat } from '@w40k/engine/state';
import type { AiData } from '../data.ts';
import { get, type Dict } from '../gd.ts';
import { SHIPPED_PLANS_DIR, USER_PLANS_DIR, armyUnitsForFile } from './match.ts';
import { validatePlan } from './validate.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);

/** The user://ai_plans/ directory: file name ("<slug>.json") -> text. */
export interface PlanFiles {
  list(): string[];
  read(file: string): string | null;
  write(file: string, text: string): void;
  remove(file: string): boolean;
}

/** A PlanFiles over a key-value store (localStorage): one key per file under `prefix`. */
export function kvPlanFiles(kv: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; key(i: number): string | null; readonly length: number }, prefix = 'w40k.ai_plans/'): PlanFiles {
  return {
    list(): string[] {
      const out: string[] = [];
      for (let i = 0; i < kv.length; i++) {
        const k = kv.key(i);
        if (k !== null && k.startsWith(prefix)) out.push(k.slice(prefix.length));
      }
      return out;
    },
    read: (file) => kv.getItem(prefix + file),
    write: (file, text) => kv.setItem(prefix + file, text),
    remove(file): boolean {
      if (kv.getItem(prefix + file) === null) return false;
      kv.removeItem(prefix + file);
      return true;
    },
  };
}

/** An in-memory PlanFiles (tests, a session without storage). */
export function memoryPlanFiles(init: Record<string, string> = {}): PlanFiles {
  const m = new Map(Object.entries(init));
  return {
    list: () => [...m.keys()],
    read: (file) => m.get(file) ?? null,
    write: (file, text) => void m.set(file, text),
    remove: (file) => m.delete(file),
  };
}

/** slugify: lowercase; every non-alphanumeric run becomes one "_"; "plan" when nothing is left. */
export function slugify(planName: string): string {
  let out = '';
  let lastWasSep = false;
  for (const ch of planName) {
    const c = ch.toLowerCase();
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
      out += c;
      lastWasSep = false;
    } else if (!lastWasSep) {
      out += '_';
      lastWasSep = true;
    }
  }
  out = out.trim().replace(/^_+/, '').replace(/_+$/, '');
  return out === '' ? 'plan' : out;
}

/** PlanValidator.load_plan_file on a text: the root Dictionary, or {} (unreadable / not a Dictionary). */
export function parsePlanText(text: string | null): Dict {
  if (text === null) return {};
  try {
    const v = JSON.parse(text);
    return isDict(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * JSON.stringify(plan, "\t") as Godot writes a plan file (sorted keys, 14 significant digits; the
 * engine's stringifyGodotJson rules). A parsed number cannot tell 7 from 7.0, so the format's float
 * fields print as floats: model coordinates (models_inches) and anchors.depth_from_zone_edge_in.
 */
export function planFileText(plan: Dict): string {
  const out: string[] = [];
  writePlanJson(plan, 0, false, out);
  return out.join('');
}

const FLOAT_KEYS = new Set(['depth_from_zone_edge_in']);

function writePlanJson(v: unknown, level: number, asFloat: boolean, out: string[]): void {
  const ind = (n: number): string => '\t'.repeat(n);
  if (v === null || v === undefined) out.push('null');
  else if (typeof v === 'boolean') out.push(v ? 'true' : 'false');
  else if (typeof v === 'number') {
    if (!asFloat && Number.isInteger(v) && Math.abs(v) < 9007199254740992) out.push(String(v));
    else out.push(godotJsonFloat(v));
  } else if (typeof v === 'string') out.push('"', godotJsonEscape(v), '"');
  else if (Array.isArray(v)) {
    if (v.length === 0) {
      out.push('[]');
      return;
    }
    out.push('[\n');
    for (let i = 0; i < v.length; i++) {
      if (i > 0) out.push(',\n');
      out.push(ind(level + 1));
      writePlanJson(v[i], level + 1, asFloat, out);
    }
    out.push('\n', ind(level), ']');
  } else if (typeof v === 'object') {
    const o = v as Dict;
    const keys = Object.keys(o).sort(compareCodePoints);
    if (keys.length === 0) {
      out.push('{\n\n', ind(level), '}');
      return;
    }
    out.push('{\n');
    for (let i = 0; i < keys.length; i++) {
      if (i > 0) out.push(',\n');
      out.push(ind(level + 1), '"', godotJsonEscape(keys[i]), '": ');
      writePlanJson(o[keys[i]], level + 1, keys[i] === 'models_inches' || FLOAT_KEYS.has(keys[i]), out);
    }
    out.push('\n', ind(level), '}');
  } else throw new Error(`planFileText: unsupported value ${typeof v}`);
}

/** The user plans as AiData.userPlans wants them: file name -> parsed plan (unreadable ones skipped). */
export function userPlansOf(files: PlanFiles): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of files.list().filter((x) => x.endsWith('.json')).sort()) {
    const p = parsePlanText(files.read(f));
    if (Object.keys(p).length > 0) out[f] = p;
  }
  return out;
}

export interface PlanListEntry {
  name: string;
  path: string;
  source: 'user' | 'shipped';
  plan: Dict;
  metadata: {
    description: string;
    author: string;
    army_file: string;
    deployment_zone_id: string;
    terrain_layout_id: string;
    valid: boolean;
    errors: string[];
    warnings: string[];
  };
}

/** list_plans: every plan on the search path, user first, each with the browser row and the validator badge. */
export function listPlanEntries(data: AiData, files: PlanFiles): PlanListEntry[] {
  const entries: PlanListEntry[] = [];
  const sources: Array<{ dir: string; tag: 'user' | 'shipped'; plans: Array<[string, Dict]> }> = [
    { dir: USER_PLANS_DIR, tag: 'user', plans: files.list().filter((f) => f.endsWith('.json')).sort().map((f) => [f, parsePlanText(files.read(f))]) },
    { dir: SHIPPED_PLANS_DIR, tag: 'shipped', plans: Object.keys(data.plans).filter((f) => f.endsWith('.json')).sort().map((f) => [f, isDict(data.plans[f]) ? (data.plans[f] as Dict) : {}]) },
  ];
  for (const source of sources) {
    for (const [file, plan] of source.plans) {
      if (Object.keys(plan).length === 0) continue; // unreadable: skipped
      const keys = isDict(plan.keys) ? plan.keys : {};
      // PM-F4: the army named in the plan's own keys, so the coherency check has base sizes.
      const result = validatePlan(data.planEnv, plan, { units: armyUnitsForFile(data, str(get(keys, 'army_file', ''))) }, false); // new games' reserves rule (RES-UNIT-CAP fixed)
      entries.push({
        name: str(get(plan, 'name', file.replace(/\.json$/, ''))),
        path: source.dir + file,
        source: source.tag,
        plan,
        metadata: {
          description: str(get(plan, 'description', '')),
          author: str(get(plan, 'author', '')),
          army_file: str(get(keys, 'army_file', '')),
          deployment_zone_id: str(get(keys, 'deployment_zone_id', '')),
          terrain_layout_id: str(get(keys, 'terrain_layout_id', '')),
          valid: result.valid,
          errors: result.errors,
          warnings: result.warnings,
        },
      });
    }
  }
  return entries;
}

export interface SaveResult { success: boolean; path: string; errors: string[]; warnings: string[] }

/** save_plan: validate, then write user://ai_plans/<slug>.json; an invalid plan is refused. */
export function savePlan(data: AiData, files: PlanFiles, plan: Dict, army: Dict = {}): SaveResult {
  const result = validatePlan(data.planEnv, plan, army, false); // new games' reserves rule (RES-UNIT-CAP fixed)
  if (!result.valid) return { success: false, path: '', errors: result.errors, warnings: result.warnings };
  const file = `${slugify(str(get(plan, 'name', '')))}.json`;
  files.write(file, planFileText(plan));
  return { success: true, path: USER_PLANS_DIR + file, errors: [], warnings: result.warnings };
}

/** rename_plan: rewrite `name` and move the user plan to the new slug (shipped plans cannot be renamed). */
export function renamePlan(files: PlanFiles, path: string, newName: string): { success: boolean; path: string; error: string } {
  const trimmed = newName.trim();
  if (trimmed === '') return { success: false, path, error: 'A plan needs a name.' };
  if (!path.startsWith(USER_PLANS_DIR)) return { success: false, path, error: 'Shipped plans cannot be renamed — save a copy of your own instead.' };
  const oldFile = path.slice(USER_PLANS_DIR.length);
  const plan = parsePlanText(files.read(oldFile));
  if (Object.keys(plan).length === 0) return { success: false, path, error: `Could not read ${path}` };
  const newFile = `${slugify(trimmed)}.json`;
  const newPath = USER_PLANS_DIR + newFile;
  if (newPath !== path && files.read(newFile) !== null) return { success: false, path, error: `A plan called '${trimmed}' already exists.` };
  plan.name = trimmed;
  files.write(newFile, planFileText(plan));
  // The old file goes only once the new one is written: a failed write never loses the plan.
  if (newPath !== path) files.remove(oldFile);
  return { success: true, path: newPath, error: '' };
}

/** delete_plan: user plans only. */
export function deletePlan(files: PlanFiles, path: string): boolean {
  if (!path.startsWith(USER_PLANS_DIR)) return false;
  return files.remove(path.slice(USER_PLANS_DIR.length));
}

/** Import (web only; replaces copying a file into user://): parse, validate, save under its own name. */
export function importPlanText(data: AiData, files: PlanFiles, text: string): SaveResult {
  const plan = parsePlanText(text);
  if (Object.keys(plan).length === 0) return { success: false, path: '', errors: ['Not a plan file (no JSON object at the root)'], warnings: [] };
  return savePlan(data, files, plan, { units: armyUnitsForFile(data, str(get(isDict(plan.keys) ? plan.keys : {}, 'army_file', ''))) });
}
