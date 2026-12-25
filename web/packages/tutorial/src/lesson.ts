// Lesson data: Godot's own lesson JSON (40k/data/tutorials/lessons/*.json), typed and validated as
// TutorialScript.validate_lesson does (TutorialScript.gd:50-160). The JSON is used as is: player-facing
// strings may carry an `_orky` twin (text.ts), `done` / `rewind_when` are condition trees (conditions.ts)
// and every GDScript `script` snippet is answered by the game through a named probe (scriptKey).

export type Dict = { [key: string]: unknown };

/** A condition tree (TutorialManager._eval_condition). */
export interface Condition {
  any?: Condition[];
  all?: Condition[];
  ack?: boolean;
  checklist?: boolean;
  action?: Dict;
  phase?: number;
  node_visible?: string;
  node_hidden?: string;
  state?: string;
  script?: string;
  equals?: unknown;
  not_equals?: unknown;
  exists?: boolean;
  expect_min?: number;
  expect_max?: number;
  [key: string]: unknown;
}

export interface Anchor { node?: string; button_text?: string; unit?: string; board?: [number, number] }

export interface ChecklistItem { id: string; label?: string; label_orky?: string; pad_label?: string; pad_label_orky?: string; touch_label?: string; touch_label_orky?: string; device?: string; script?: string; [key: string]: unknown }

export interface Step {
  id: string;
  prompt: Dict;
  spotlight?: 'none' | 'soft' | 'strict';
  allow?: string[] | '*';
  done: Condition;
  on_enter?: { script?: string };
  capture?: { [key: string]: { script?: string } };
  checklist?: { label?: string; label_orky?: string; items: ChecklistItem[] };
  hint?: Dict | string;
  hint_orky?: string;
  hint_after_s?: number;
  anchor?: Anchor;
  anchor_when?: { script: string; anchor?: Anchor; spotlight?: 'none' | 'soft' | 'strict' }[];
  blocked_hint?: Dict | string;
  blocked_hint_orky?: string;
  skip_fallback?: { dispatch?: Dict };
  rewind_when?: Condition & { step: string };
  device?: 'any' | 'pad' | 'kbm';
  [key: string]: unknown;
}

export interface Boot { fixture?: string; config?: Dict; phase?: number; rng_seed?: number; auto_assign_single_target?: boolean }

export interface Summary { bark?: string; bark_orky?: string; bullets?: string[]; bullets_orky?: string[]; bullets_touch?: string[]; bullets_touch_orky?: string[] }

export interface Lesson {
  id: string;
  order: number;
  title: string;
  title_orky?: string;
  subtitle?: string;
  subtitle_orky?: string;
  est_minutes: number;
  boot: Boot;
  summary?: Summary;
  steps: Step[];
}

export type ParsedLesson = { ok: true; lesson: Lesson; warnings: string[] } | { ok: false; errors: string[] };

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A condition leaf kind (the keys _eval_condition reads). */
const LEAF_KEYS = ['any', 'all', 'ack', 'checklist', 'action', 'phase', 'node_visible', 'node_hidden', 'state', 'script'];

function hasPredicate(c: Dict): boolean {
  return LEAF_KEYS.some((k) => Object.hasOwn(c, k));
}

/** TutorialScript.validate_lesson: the errors that refuse a lesson, and authoring warnings. */
export function parseLesson(raw: unknown): ParsedLesson {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isDict(raw)) return { ok: false, errors: ['lesson is not an object'] };
  for (const k of ['id', 'title', 'boot', 'steps']) if (!Object.hasOwn(raw, k)) errors.push(`missing "${k}"`);
  if (errors.length > 0) return { ok: false, errors };
  if (typeof raw.id !== 'string' || raw.id === '') errors.push('"id" must be a non-empty string');
  const boot = raw.boot;
  if (!isDict(boot) || (!Object.hasOwn(boot, 'fixture') && !Object.hasOwn(boot, 'config'))) errors.push('"boot" needs "fixture" or "config"');
  const steps = raw.steps;
  if (!Array.isArray(steps) || steps.length === 0) errors.push('"steps" must be a non-empty array');
  const ids: string[] = [];
  if (Array.isArray(steps)) {
    steps.forEach((s, i) => {
      if (!isDict(s)) return void errors.push(`step ${i} is not an object`);
      const id = s.id;
      if (typeof id !== 'string' || id === '') return void errors.push(`step ${i} has no id`);
      if (ids.includes(id)) errors.push(`duplicate step id "${id}"`);
      ids.push(id);
      if (!isDict(s.prompt)) errors.push(`step "${id}" has no prompt`);
      if (!isDict(s.done)) errors.push(`step "${id}" has no done condition`);
      const rw = s.rewind_when;
      if (rw !== undefined) {
        if (!isDict(rw) || typeof rw.step !== 'string') errors.push(`step "${id}": rewind_when needs a "step"`);
        else if (!ids.slice(0, -1).includes(rw.step)) errors.push(`step "${id}": rewind_when.step "${rw.step}" must be an earlier step`);
        else if (!hasPredicate(rw)) errors.push(`step "${id}": rewind_when has no condition`);
      }
      const aw = s.anchor_when;
      if (aw !== undefined && (!Array.isArray(aw) || aw.some((e) => !isDict(e) || typeof e.script !== 'string'))) errors.push(`step "${id}": anchor_when entries need a "script"`);
      const p = s.prompt;
      if (isDict(p)) for (const [k, v] of Object.entries(p)) if (k !== 'bark' && !k.startsWith('bark') && typeof v === 'string' && v.length > 220) warnings.push(`step "${id}": prompt.${k} is ${v.length} characters (over 220)`);
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  const lesson = { order: 999, est_minutes: 5, ...(raw as object) } as Lesson;
  return { ok: true, lesson, warnings };
}

/** TutorialManager discovery order: by `order`, then id. */
export function sortLessons(lessons: readonly Lesson[]): Lesson[] {
  return lessons.slice().sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
}

/**
 * The key a game uses to answer a lesson's GDScript snippet (the snippets read Godot's scene tree, so the web
 * game re-implements each one by name): "<lesson>/<step>/<where>", where is done (a leaf, by its tree path),
 * on_enter, capture:<key>, checklist:<item>, anchor_when:<i> or rewind.
 */
export function scriptKey(lessonId: string, stepId: string, where: string): string {
  return `${lessonId}/${stepId}/${where}`;
}

/** Every script snippet a lesson holds, by scriptKey (for the game's coverage test). */
export function lessonScriptKeys(lesson: Lesson): string[] {
  const out: string[] = [];
  const walk = (c: Condition | undefined, path: string, where: string, step: Step): void => {
    if (!c) return;
    if (typeof c.script === 'string') out.push(scriptKey(lesson.id, step.id, `${where}${path === '' ? '' : `:${path}`}`));
    (c.any ?? []).forEach((x, i) => walk(x, path === '' ? `any.${i}` : `${path}.any.${i}`, where, step));
    (c.all ?? []).forEach((x, i) => walk(x, path === '' ? `all.${i}` : `${path}.all.${i}`, where, step));
  };
  for (const s of lesson.steps) {
    walk(s.done, '', 'done', s);
    if (s.rewind_when) walk(s.rewind_when, '', 'rewind', s);
    if (s.on_enter?.script) out.push(scriptKey(lesson.id, s.id, 'on_enter'));
    for (const k of Object.keys(s.capture ?? {})) if (s.capture?.[k]?.script) out.push(scriptKey(lesson.id, s.id, `capture:${k}`));
    for (const it of s.checklist?.items ?? []) if (it.script) out.push(scriptKey(lesson.id, s.id, `checklist:${it.id}`));
    (s.anchor_when ?? []).forEach((_, i) => out.push(scriptKey(lesson.id, s.id, `anchor_when:${i}`)));
  }
  return out;
}
