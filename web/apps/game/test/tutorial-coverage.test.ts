// The tutorial's web side covers Godot's lessons: every GDScript snippet a lesson runs (with the web overrides
// applied) has a web answer in probes.ts SNIPPETS, every override names a real lesson step, and every override
// that stands in for a missing feature names a row of .llm/tutorial-parity-gaps.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lessonScriptKeys, parseLesson, type Lesson } from '@w40k/tutorial';
import { applyOverrides, OVERRIDES } from '../src/ui/tutorial/overrides.ts';
import { SNIPPETS } from '../src/ui/tutorial/probes.ts';

const ROOT = new URL('../../../../', import.meta.url);
const DIR = fileURLToPath(new URL('40k/data/tutorials/lessons/', ROOT));
const LESSONS: Lesson[] = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => {
  const p = parseLesson(JSON.parse(readFileSync(DIR + f, 'utf8')));
  if (!p.ok) throw new Error(`${f}: ${p.errors.join('; ')}`);
  return p.lesson;
});

test('every snippet a lesson runs on the web has an answer (SNIPPETS), overrides applied', () => {
  const missing = LESSONS.flatMap((l) => lessonScriptKeys(applyOverrides(l)).filter((k) => !Object.hasOwn(SNIPPETS, k)));
  assert.deepEqual(missing, []);
});

test('every override names a lesson step that exists', () => {
  const steps = new Set(LESSONS.flatMap((l) => l.steps.map((s) => `${l.id}/${s.id}`)));
  assert.deepEqual(Object.keys(OVERRIDES).filter((k) => !steps.has(k)), []);
});

test('every override for a missing feature names a row of the parity-gap list', () => {
  const md = readFileSync(fileURLToPath(new URL('.llm/tutorial-parity-gaps.md', ROOT)), 'utf8');
  const rows = new Set([...md.matchAll(/^\| (\d+) \|/gm)].map((m) => Number(m[1])));
  const bad = Object.entries(OVERRIDES).filter(([, o]) => o.gap !== null && !rows.has(o.gap)).map(([k, o]) => `${k} -> ${o.gap}`);
  assert.deepEqual(bad, []);
  for (const [k, o] of Object.entries(OVERRIDES)) assert.ok(o.why.length > 10, `${k}: says why`);
});

test('T1 camera: zoom in comes first (the web board does not pan at the whole-table view), every item kept', () => {
  const t1 = LESSONS.find((l) => l.id === 't1_basics')!;
  const items = (l: Lesson): string[] => l.steps.find((s) => s.id === 'camera')!.checklist!.items.map((i) => i.id);
  assert.deepEqual(items(applyOverrides(t1)), ['zoom_in', 'pan_up', 'pan_down', 'pan_left', 'pan_right', 'zoom_out']);
  assert.deepEqual([...items(applyOverrides(t1))].sort(), [...items(t1)].sort());
});
