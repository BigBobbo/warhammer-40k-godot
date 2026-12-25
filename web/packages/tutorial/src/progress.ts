// Tutorial progress (Godot: user://tutorial_progress.cfg): [lessons] <id>_completed / <id>_started and
// [meta] real_games_started / nudge_shown, kept in one key of the app's Storage.
export const PROGRESS_KEY = 'w40k.tutorial.progress';

export interface Progress { completed: { [id: string]: boolean }; started: { [id: string]: number }; realGamesStarted: number; nudgeShown: boolean }

export interface KvStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

const empty = (): Progress => ({ completed: {}, started: {}, realGamesStarted: 0, nudgeShown: false });

export function loadProgress(kv: KvStorage): Progress {
  try {
    const raw = kv.getItem(PROGRESS_KEY);
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Progress>) } : empty();
  } catch {
    return empty();
  }
}

function save(kv: KvStorage, p: Progress): Progress {
  kv.setItem(PROGRESS_KEY, JSON.stringify(p));
  return p;
}

export const markStarted = (kv: KvStorage, id: string): Progress => { const p = loadProgress(kv); p.started[id] = (p.started[id] ?? 0) + 1; return save(kv, p); };
export const markCompleted = (kv: KvStorage, id: string): Progress => { const p = loadProgress(kv); p.completed[id] = true; return save(kv, p); };
export const noteRealGameStarted = (kv: KvStorage): Progress => { const p = loadProgress(kv); p.realGamesStarted += 1; return save(kv, p); };
export const noteNudgeShown = (kv: KvStorage): Progress => { const p = loadProgress(kv); p.nudgeShown = true; return save(kv, p); };
export const resetProgress = (kv: KvStorage): void => kv.removeItem(PROGRESS_KEY);

/** should_show_first_launch_nudge: never shown, no real game, no completed lesson, and lessons exist. */
export function shouldShowNudge(p: Progress, lessonCount: number): boolean {
  return !p.nudgeShown && p.realGamesStarted === 0 && !Object.values(p.completed).some(Boolean) && lessonCount > 0;
}
