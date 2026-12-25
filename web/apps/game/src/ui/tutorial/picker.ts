// The lesson picker (Godot TutorialPickerPanel.gd): "Basic Training", a Full Course row, then one row per lesson
// with a completion tick, title over subtitle, "≈N min" and Start; Close (and Escape) goes back.
import { field, loadProgress, type Dict, type KvStorage, type Lesson, type Voice } from '@w40k/tutorial';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface PickerOptions {
  lessons: Lesson[];
  kv: KvStorage;
  voice: Voice;
  onStart(lessonId: string, course: boolean): void;
  onClose(): void;
  /** Extra controls above the Close button (the voice toggle). */
  extraHtml?: string;
}

/** The picker's HTML (the App puts it in its screen). */
export function pickerHtml(o: PickerOptions): string {
  const orky = o.voice === 'orky';
  const done = loadProgress(o.kv).completed;
  const row = (id: string, tick: string, title: string, sub: string, min: number, course: boolean): string =>
    `<li class="tut-row" data-tutorial-lesson="${esc(id)}">
      <span class="tut-tick${tick === '✓' ? ' done' : ''}">${tick}</span>
      <span class="tut-text"><b>${esc(title)}</b><small>${esc(sub)}</small></span>
      <span class="tut-min">≈${min} min</span>
      <button class="primary tut-start" data-start="${esc(id)}" data-course="${course ? '1' : ''}">Start</button>
    </li>`;
  const total = o.lessons.reduce((n, l) => n + Number(l.est_minutes ?? 5), 0);
  const rows = o.lessons.length === 0
    ? '<p>No lessons installed.</p>'
    : `<ul class="tut-lessons">${o.lessons.length > 1 ? row(o.lessons[0].id, '★', orky ? 'Da Full Course' : 'Full Course', orky ? 'All da lessons back-to-back, one battle' : 'All lessons back-to-back, one battle', total, true) : ''}${o.lessons
      .map((l) => row(l.id, done[l.id] ? '✓' : '—', field(l as unknown as Dict, 'title', o.voice), field(l as unknown as Dict, 'subtitle', o.voice), Number(l.est_minutes ?? 5), false))
      .join('')}</ul>`;
  return `<div class="tut-picker" data-tutorial="picker">
    <h2>${orky ? "Basic Trainin'" : 'Basic Training'}</h2>
    <p class="tut-sub">You know the rules — learn the controls. Short lessons, replay any time.</p>
    ${rows}
    ${o.extraHtml ?? ''}
    <div class="buttons"><button id="tut-close">Close</button></div>
  </div>`;
}

/** Wires the picker's buttons inside `root` (after pickerHtml was rendered there). */
export function wirePicker(root: HTMLElement, o: PickerOptions): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') o.onClose();
  };
  root.querySelectorAll<HTMLButtonElement>('[data-start]').forEach((b) => b.addEventListener('click', () => o.onStart(b.dataset.start!, b.dataset.course === '1')));
  root.querySelector('#tut-close')?.addEventListener('click', () => o.onClose());
  document.addEventListener('keydown', onKey);
  (root.querySelector<HTMLButtonElement>('.tut-start'))?.focus();
  return () => document.removeEventListener('keydown', onKey);
}
