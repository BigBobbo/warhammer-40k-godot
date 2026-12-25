// The tutorial's lessons and their boot fixtures, read from Godot's own files (40k/data/tutorials), as
// ../data.ts reads the armies from 40k/armies: the lesson JSON is bundled, the fixture saves are fetched.
import { parseLesson, sortLessons, type Lesson } from '@w40k/tutorial';
import { base64ToBytes, decodeSaveBytes, isCompressed, loadSave } from '@w40k/engine/state';

const RAW = import.meta.glob('../../../../../../40k/data/tutorials/lessons/*.json', { eager: true, import: 'default' }) as { [path: string]: unknown };
const FIXTURE_URLS = import.meta.glob('../../../../../../40k/data/tutorials/fixtures/*.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string };

let cache: Lesson[] | null = null;

/** Every valid lesson, by order (TutorialManager discovery); invalid ones are logged and left out. */
export function lessons(log: (line: string) => void = () => {}): Lesson[] {
  if (cache) return cache;
  const out: Lesson[] = [];
  for (const [path, raw] of Object.entries(RAW)) {
    const p = parseLesson(raw);
    if (p.ok) out.push(p.lesson);
    else log(`TutorialManager: lesson ${path.split('/').pop()} refused: ${p.errors.join('; ')}`);
  }
  return (cache = sortLessons(out));
}

/** The lesson after `id` by order (Next Lesson), or null. */
export function nextLesson(id: string): Lesson | null {
  const ls = lessons();
  const i = ls.findIndex((l) => l.id === id);
  return i >= 0 && i + 1 < ls.length ? ls[i + 1] : null;
}

async function gunzipBrowser(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A boot fixture's state (TutorialManager._boot_and_arm: refuses a missing fixture or one with no units). */
export async function fixtureState(name: string): Promise<{ [key: string]: unknown }> {
  const url = Object.entries(FIXTURE_URLS).find(([p]) => p.endsWith(`/${name}.w40ksave`))?.[1];
  if (!url) throw new Error(`tutorial fixture "${name}" is missing`);
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const text = decodeSaveBytes(bytes);
  let inflated: Uint8Array | null = null;
  if (isCompressed(text)) {
    const raw = base64ToBytes(text);
    if (raw === null) throw new Error(`tutorial fixture "${name}": bad base64`);
    inflated = await gunzipBrowser(raw);
  }
  const r = loadSave(bytes, { codec: { gzip: () => { throw new Error('load only'); }, gunzip: () => { if (inflated === null) throw new Error('not compressed'); return inflated; } } }) as { ok: boolean; error?: string; state?: { [key: string]: unknown } };
  if (!r.ok || !r.state) throw new Error(`tutorial fixture "${name}": ${r.error ?? 'did not load'}`);
  const units = (r.state.units ?? {}) as object;
  if (Object.keys(units).length === 0) throw new Error(`tutorial fixture "${name}" has no units`);
  return r.state;
}
