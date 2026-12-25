// The game app's tutorial (Phase 5 row 9): what app.ts uses.
export { lessons, nextLesson } from './lessons.ts';
export { applyOverrides, OVERRIDES } from './overrides.ts';
export { pickerHtml, wirePicker } from './picker.ts';
export { bootLessonState, tutorialDevice, tutorialVoice, VOICE_KEY } from './boot.ts';
export { TutorialController } from './controller.ts';
export { markStarted } from '@w40k/tutorial';
import { VOICE_KEY } from './boot.ts';

/** The voice toggle under the picker (SettingsService.tutorial_language). */
export function voiceToggleHtml(voice: string): string {
  return `<p class="tut-voice">Instructor voice: <select id="tut-voice"><option value="standard"${voice === 'standard' ? ' selected' : ''}>Standard</option><option value="orky"${voice === 'orky' ? ' selected' : ''}>Orky</option></select></p>`;
}

export function wireVoiceToggle(root: HTMLElement, kv: Pick<Storage, 'setItem'>, onChange: () => void): void {
  root.querySelector<HTMLSelectElement>('#tut-voice')?.addEventListener('change', (e) => {
    kv.setItem(VOICE_KEY, (e.target as HTMLSelectElement).value);
    onChange();
  });
}
