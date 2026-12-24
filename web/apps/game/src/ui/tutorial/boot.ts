// A lesson's game (TutorialManager._boot_and_arm): the fixture save, or for a config boot (T2) a new game built
// like the menu's, marked as a tutorial (meta.tutorial / tutorial_lesson: the engine then opens no stratagem
// windows and the Ork free re-roll / War Cry stay off, as in Godot). Voice and device for the card.
import { buildNewGame } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import type { Device, Dict, Lesson, Voice } from '@w40k/tutorial';
import { fixtureState } from './lessons.ts';

export const VOICE_KEY = 'w40k.tutorial.voice';

/** SettingsService.tutorial_language (standard / orky), kept beside the tutorial progress. */
export function tutorialVoice(kv: Pick<Storage, 'getItem'>): Voice {
  return kv.getItem(VOICE_KEY) === 'orky' ? 'orky' : 'standard';
}

/** The input device the card words its text for: touch on a coarse pointer, else keyboard + mouse (no pad on the web). */
export function tutorialDevice(): Device {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 'touch' : 'kbm';
}

export async function bootLessonState(lesson: Lesson, tables: SetupTables, armyText: (name: string) => Promise<string>): Promise<Dict> {
  const boot = lesson.boot;
  let state: Dict;
  if (boot.fixture) {
    state = structuredClone(await fixtureState(boot.fixture));
  } else {
    const c = (boot.config ?? {}) as Dict;
    const a1 = String(c.player1_army ?? 'tutorial_orks');
    const a2 = String(c.player2_army ?? 'tutorial_custodes');
    const [t1, t2] = await Promise.all([armyText(a1), armyText(a2)]);
    const built = buildNewGame(tables, {
      armies: { 1: { name: a1, text: t1 }, 2: { name: a2, text: t2 } },
      dispositions: { 1: String(c.player1_disposition ?? 'take_and_hold'), 2: String(c.player2_disposition ?? 'take_and_hold') },
      terrain: String(c.terrain ?? ''),
      deployment: String(c.deployment ?? ''),
      seed: Number(boot.rng_seed ?? 4242),
      gameId: `tutorial-${lesson.id}`,
      createdAt: Date.now(),
      playerTypes: { 1: 'HUMAN', 2: 'AI' },
    });
    state = built.state as unknown as Dict;
  }
  const meta = (state.meta ??= {}) as Dict;
  meta.tutorial = true;
  meta.tutorial_lesson = lesson.id;
  return state;
}
