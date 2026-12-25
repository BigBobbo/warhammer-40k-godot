// Player-facing text, as TutorialScript.gd picks and renders it (:230-344): the voice (standard / orky) per
// field, the prompt body per device (keyboard+mouse, pad, touch), mouse wording reworded for fingers, glyph /
// key / hint tokens, and the BBCode the lessons use turned into HTML for the web card.
import type { ChecklistItem, Dict, Step } from './lesson.ts';

export type Voice = 'standard' | 'orky';
export type Device = 'kbm' | 'pad' | 'touch';

/** TutorialScript.field_lang: the wanted voice first, the other as the fallback. */
export function field(d: Dict | undefined, key: string, voice: Voice, dflt = ''): string {
  if (!d) return dflt;
  const keys = voice === 'orky' ? [`${key}_orky`, key] : [key, `${key}_orky`];
  for (const k of keys) if (Object.hasOwn(d, k)) return String(d[k]);
  return dflt;
}

const DEVICE_KEYS: { [d in Device]: string[] } = { pad: ['pad', 'text', 'kbm'], kbm: ['kbm', 'text', 'pad'], touch: ['touch', 'kbm', 'text', 'pad'] };

/** TutorialScript.body_for_device_lang: device keys in priority order, the voice resolved per key (device beats voice). */
export function promptBody(step: Pick<Step, 'prompt'>, device: Device, voice: Voice): string {
  const p = step.prompt ?? {};
  for (const k of DEVICE_KEYS[device]) {
    if (Object.hasOwn(p, k) || Object.hasOwn(p, `${k}_orky`)) {
      const body = field(p, k, voice);
      return device === 'touch' && k !== 'touch' ? touchify(body) : body;
    }
  }
  return '';
}

/** A hint / blocked_hint: a per-device dict (same pick as bodies) or a string with an `_orky` twin on the step. */
export function deviceText(step: Step, key: 'hint' | 'blocked_hint', device: Device, voice: Voice): string {
  const v = step[key];
  if (v === undefined) return '';
  if (typeof v === 'string') return field(step as unknown as Dict, key, voice);
  return promptBody({ prompt: v as Dict }, device, voice);
}

const TOUCH_PAIRS: [RegExp, string][] = [
  [/\bRight-click(s|ed|ing)?\b/g, 'Long-press'], [/\bright-click(s|ed|ing)?\b/g, 'long-press'],
  [/\bClicking\b/g, 'Tapping'], [/\bclicking\b/g, 'tapping'],
  [/\bClicked\b/g, 'Tapped'], [/\bclicked\b/g, 'tapped'],
  [/\bClicks\b/g, 'Taps'], [/\bclicks\b/g, 'taps'],
  [/\bClick\b/g, 'Tap'], [/\bclick\b/g, 'tap'],
  [/\byour mouse\b/g, 'your finger'], [/\bthe mouse\b/g, 'your finger'],
  [/\bmouse\b/g, 'finger'],
];

/** TutorialScript.touchify: mouse wording to finger wording; "Click to Select" is on-screen text and stays. */
export function touchify(text: string): string {
  let out = text.replaceAll('Click to Select', '\u0001');
  for (const [re, to] of TOUCH_PAIRS) out = out.replace(re, to);
  return out.replaceAll('\u0001', 'Click to Select');
}

/** GlyphDB.GLYPHS (the canonical pad layout). */
export const GLYPHS: { [id: string]: string } = {
  a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', ls: 'LS', rs: 'RS', l3: 'L3', r3: 'R3', l4: 'L4', r4: 'R4', dpad: '✚', menu: '☰', view: '⧉',
};

export interface TokenContext {
  device: Device;
  /** {key:<binding>}: the key's display name (KeybindingManager), or on touch the toolbar label (TouchInputAdapter). */
  keyName?: (binding: string) => string;
  touchLabel?: (binding: string) => string;
  /** {hint:<glyph>}: the pad hint bar's live label. */
  hintLabel?: (glyph: string) => string;
}

/** TutorialScript.render_text: tokens to bold chips; unknown tokens stay visible ("{x}"). BBCode passes through. */
export function renderTokens(text: string, tc: TokenContext): string {
  return text.replace(/\{([a-zA-Z0-9_]+?)(?::([a-zA-Z0-9_]+))?\}/g, (_m, kind: string, arg: string | undefined) => {
    const a = arg ?? '';
    if (kind === 'key') {
      if (tc.device === 'touch') {
        const tl = tc.touchLabel?.(a) ?? '';
        if (tl !== '') return `[b][${tl}][/b]`;
      }
      return `[b][${tc.keyName?.(a) ?? a}][/b]`;
    }
    if (kind === 'hint') {
      const glyph = GLYPHS[a] ?? a.toUpperCase();
      const label = tc.hintLabel?.(a) || glyph;
      return `[b][${glyph}][/b] ${label}`;
    }
    if (Object.hasOwn(GLYPHS, kind)) return `[b][${GLYPHS[kind]}][/b]`;
    return `{${arg === undefined ? kind : `${kind}:${a}`}}`;
  });
}

/**
 * TutorialManager._plain_glyphs: toasts are plain text, so {glyph} tokens become bare glyph text on a pad and are
 * stripped (with the whitespace leading up to them) on keyboard / touch.
 */
export function plainGlyphs(text: string, device: Device): string {
  return text.replace(/(\s*)\{([a-zA-Z0-9_]+)\}/g, (_m, ws: string, g: string) => (device === 'pad' ? ws + (GLYPHS[g] ?? g.toUpperCase()) : ''));
}

const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The lessons' BBCode ([b] [i] [u] [color=x] [url]) as safe HTML; everything else is escaped text. */
export function bbcodeToHtml(text: string): string {
  let out = escHtml(text);
  out = out.replace(/\[(\/?)(b|i|u)\]/g, (_m, close: string, tag: string) => `<${close}${tag === 'b' ? 'strong' : tag === 'i' ? 'em' : 'u'}>`);
  out = out.replace(/\[color=(#?[a-zA-Z0-9]+)\]/g, (_m, c: string) => `<span style="color:${c}">`).replace(/\[\/color\]/g, '</span>');
  out = out.replace(/\[\/?url[^\]]*\]/g, '');
  return out.replace(/\n/g, '<br>');
}

/** Checklist item label per device (TutorialManager._build_checklist): pad_label on pad, touch_label (or touchified) on touch. */
export function checklistLabel(item: ChecklistItem, device: Device, voice: Voice): string {
  const d = item as unknown as Dict;
  if (device === 'pad' && (Object.hasOwn(d, 'pad_label') || Object.hasOwn(d, 'pad_label_orky'))) return field(d, 'pad_label', voice);
  if (device === 'touch') {
    if (Object.hasOwn(d, 'touch_label') || Object.hasOwn(d, 'touch_label_orky')) return field(d, 'touch_label', voice);
    return touchify(field(d, 'label', voice));
  }
  return field(d, 'label', voice);
}

/** A checklist item applies to this device (item.device: any / pad / kbm / touch). */
export function itemForDevice(item: ChecklistItem, device: Device): boolean {
  const d = String(item.device ?? 'any');
  return d === 'any' || d === device || (d === 'kbm' && device === 'touch');
}
