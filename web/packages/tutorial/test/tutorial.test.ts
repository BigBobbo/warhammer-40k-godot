// Ports of Godot's tutorial unit tests (40k/tests/unit/test_tutorial_engine.gd, test_tutorial_language.gd,
// tests/test_tutorial_checklist.gd, test_tutorial_confirm_prompt.gd) over the real lessons in
// 40k/data/tutorials/lessons, plus the runner's gate / condition / rewind / summary behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  bbcodeToHtml, field, lessonScriptKeys, loadProgress, markCompleted, markStarted, noteNudgeShown, parseLesson, plainGlyphs,
  promptBody, renderTokens, shouldShowNudge, sortLessons, touchify, TutorialRunner, GESTURE_GRACE_MS,
  type Device, type Dict, type Lesson, type Probe, type Voice,
} from '../src/index.ts';

const DIR = fileURLToPath(new URL('../../../../40k/data/tutorials/lessons/', import.meta.url));
const RAW = (readdirSync(DIR) as string[]).filter((f: string) => f.endsWith('.json')).sort().map((f: string) => JSON.parse(readFileSync(DIR + f, 'utf8')) as Dict);
const ok = (raw: unknown): Lesson => { const p = parseLesson(raw); if (!p.ok) throw new Error(p.errors.join('; ')); return p.lesson; };
const LESSONS = sortLessons(RAW.map((r: Dict) => ok(r)));
const byId = (id: string): Lesson => LESSONS.find((l) => l.id === id)!;

class FakeProbe implements Probe {
  st: Dict = { meta: { phase: 7, active_player: 1 }, units: {} };
  dev: Device = 'kbm';
  vo: Voice = 'standard';
  scripts = new Map<string, unknown>();
  visible = new Set<string>();
  state(): Dict { return this.st; }
  device(): Device { return this.dev; }
  voice(): Voice { return this.vo; }
  script(key: string): unknown { return this.scripts.get(key); }
  nodeVisible(path: string): boolean { return this.visible.has(path); }
}

test('the 7 lessons load, validate and sort; the first is t1_basics', () => {
  assert.deepEqual(LESSONS.map((l) => l.id), ['t1_basics', 't2_musterin', 't3_get_movin', 't4_dakka', 't5_ere_we_go', 't6_krumpin', 't7_runnin_da_show']);
  assert.deepEqual(LESSONS.map((l) => l.steps.length), [13, 11, 10, 8, 7, 8, 6]);
});

test('validation refuses a lesson with no id / steps, or duplicate step ids', () => {
  assert.equal(parseLesson({ title: 'x', boot: { fixture: 'f' }, steps: [] }).ok, false);
  assert.equal(parseLesson({ id: 'x', title: 'x', boot: { fixture: 'f' } }).ok, false);
  const dup = parseLesson({ id: 'x', title: 'x', boot: { fixture: 'f' }, steps: [{ id: 'a', prompt: {}, done: { ack: true } }, { id: 'a', prompt: {}, done: { ack: true } }] });
  assert.equal(dup.ok, false);
  assert.match(JSON.stringify(!dup.ok && dup.errors), /duplicate step id/);
  const rw = parseLesson({ id: 'x', title: 'x', boot: { fixture: 'f' }, steps: [{ id: 'a', prompt: {}, done: { ack: true }, rewind_when: { step: 'b', phase: 1 } }, { id: 'b', prompt: {}, done: { ack: true } }] });
  assert.equal(rw.ok, false, 'rewind_when must point back');
});

test('voice: field falls back both ways; T1 title per voice', () => {
  assert.equal(field({ a: 'x' }, 'a', 'orky'), 'x');
  assert.equal(field({ a_orky: 'y' }, 'a', 'standard'), 'y');
  assert.equal(field(byId('t1_basics') as unknown as Dict, 'title', 'standard'), 'Scouting the Field');
  assert.equal(field(byId('t1_basics') as unknown as Dict, 'title', 'orky'), "Scoutin' da Field");
});

test('every _orky key has a base twin, and base strings carry no orky markers', () => {
  const MARKERS = [' da ', ' dat ', ' dis ', ' dey ', ' wiv ', ' ya ', ' yer ', " an' ", 'nuffin', "somefin'"];
  const bad: string[] = [];
  const walk = (v: unknown, where: string): void => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${where}[${i}]`));
    if (typeof v !== 'object' || v === null) return;
    const d = v as Dict;
    for (const [k, x] of Object.entries(d)) {
      if (k.endsWith('_orky') && !Object.hasOwn(d, k.slice(0, -5))) bad.push(`${where}.${k}: no base twin`);
      if (!k.endsWith('_orky') && !k.startsWith('_') && k !== 'comment' && k !== 'script' && typeof x === 'string') {
        const low = ` ${x.toLowerCase()} `;
        for (const m of MARKERS) if (low.includes(m) && !x.includes('CALL DA WAAAGH!')) bad.push(`${where}.${k}: "${m.trim()}"`);
      }
      walk(x, `${where}.${k}`);
    }
  };
  for (const r of RAW) walk(r, String(r.id));
  assert.deepEqual(bad, []);
});

test('prompt body: device keys in priority order, the voice resolved per key (device beats voice); touch rewords', () => {
  const step = { prompt: { kbm: 'Click it', pad_orky: 'Press {a} ya git', text: 'plain' } };
  assert.equal(promptBody(step, 'pad', 'standard'), 'Press {a} ya git', 'pad body even if only orky');
  assert.equal(promptBody(step, 'kbm', 'orky'), 'Click it');
  assert.equal(promptBody(step, 'touch', 'standard'), 'Tap it');
  assert.equal(promptBody({ prompt: { touch: 'Click here', kbm: 'x' } }, 'touch', 'standard'), 'Click here', 'a hand-written touch body is not reworded');
  assert.equal(touchify('Right-click the unit, then Click to Select with your mouse'), 'Long-press the unit, then Click to Select with your finger');
});

test('tokens: glyphs become chips, {key:} uses the display name, unknown tokens stay visible', () => {
  assert.equal(renderTokens('{rb}', { device: 'pad' }), '[b][RB][/b]');
  assert.equal(renderTokens('{key:end_phase}', { device: 'kbm', keyName: () => 'Space' }), '[b][Space][/b]');
  assert.equal(renderTokens('{key:end_phase}', { device: 'touch', keyName: () => 'Space', touchLabel: () => 'End' }), '[b][End][/b]');
  assert.equal(renderTokens('{wat} {foo:bar}', { device: 'kbm' }), '{wat} {foo:bar}');
  assert.equal(plainGlyphs('press {a} now', 'pad'), 'press A now');
  assert.equal(plainGlyphs('press {a} now', 'kbm'), 'press now');
  assert.equal(bbcodeToHtml('[b]x[/b] <y> [i]z[/i]\n[color=#ff0]w[/color]'), '<strong>x</strong> &lt;y&gt; <em>z</em><br><span style="color:#ff0">w</span>');
});

test('gate: inactive allows all; unlisted blocked; listed or * passes; DECLINE_/CANCEL_ always; opponent and other seats free', () => {
  const p = new FakeProbe();
  const l = { lesson: ok({ id: 'x', title: 'x', boot: { fixture: 'f' }, steps: [{ id: 'a', prompt: { bark: 'DO IT' }, allow: ['END_MOVEMENT'], done: { ack: true } }, { id: 'b', prompt: {}, allow: '*', done: { ack: true } }] }) };
  const r = new TutorialRunner(l.lesson, p);
  const own = () => 1;
  assert.equal(r.allowed({ type: 'X' }, 1, own), true, 'inactive');
  r.start();
  assert.equal(r.allowed({ type: 'BEGIN_NORMAL_MOVE', player: 1 }, 1, own), false);
  assert.equal(r.allowed({ type: 'END_MOVEMENT', player: 1 }, 1, own), true);
  assert.equal(r.allowed({ type: 'DECLINE_COMMAND_REROLL', player: 1 }, 1, own), true);
  assert.equal(r.allowed({ type: 'CANCEL_FIGHTER_SELECTION', player: 1 }, 1, own), true);
  assert.equal(r.allowed({ type: 'BEGIN_NORMAL_MOVE', player: 2 }, 1, own), true, "the action's own player");
  assert.equal(r.allowed({ type: 'BEGIN_NORMAL_MOVE', player: 1 }, 2, own), true, "the opponent's turn");
  assert.equal(r.allowed({ type: 'PILE_IN', player: 1, unit_id: 'E' }, 1, () => 2), true, 'an enemy actor');
  assert.equal(r.blockedText(), 'Not that one — finish the step on the card first — DO IT');
  r.ack();
  assert.equal(r.allowed({ type: 'ANYTHING', player: 1 }, 1, own), true, 'allow *');
});

test('blocked text: blocked_hint first, then a closed ack step names Continue (pad: press A), orky wording', () => {
  const p = new FakeProbe();
  const l = { lesson: ok({ id: 'x', title: 'x', boot: { fixture: 'f' }, steps: [{ id: 'a', prompt: { bark: 'B' }, allow: [], done: { ack: true } }, { id: 'b', prompt: { bark: 'B' }, blocked_hint: { kbm: 'use the list', pad: 'press {a} on the list' }, allow: [], done: { phase: 9 } }] }) };
  const r = new TutorialRunner(l.lesson, p);
  r.start();
  assert.equal(r.blockedText(), 'Not that one — this step only wants [Continue] on the tutorial card.');
  p.dev = 'pad';
  assert.equal(r.blockedText(), 'Not that one — this step only wants [Continue] on the tutorial card — press A.');
  p.vo = 'orky';
  assert.match(r.blockedText(), /^Oi! Not dat one, ya git — dis step only wants \[Continue\] on da tutorial card/);
  r.ack();
  assert.equal(r.blockedText(), 'Oi! Not dat one, ya git — press A on the list');
  p.dev = 'kbm';
  assert.equal(r.blockedText(), 'Oi! Not dat one, ya git — use the list');
});

test('done: action leaves latch on a matching successful action (type + filters); phase / state / node leaves; any / all', () => {
  const p = new FakeProbe();
  const l = { lesson: ok({ id: 'x', title: 'x', boot: { fixture: 'f' }, steps: [
    { id: 'a', prompt: {}, done: { any: [{ action: { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_A' } }, { state: 'units.U_A.flags.moved', equals: true }] } },
    { id: 'b', prompt: {}, done: { all: [{ phase: 8 }, { node_hidden: '/root/Main/DatasheetModal' }] } },
    { id: 'c', prompt: {}, done: { ack: true } },
  ] }) };
  const r = new TutorialRunner(l.lesson, p);
  r.start();
  r.observe({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_B' }, true);
  r.observe({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_A' }, false);
  assert.equal(r.step?.id, 'a', 'wrong actor / failed action');
  r.observe({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_A', player: 1 }, true);
  assert.equal(r.step?.id, 'b');
  p.visible.add('/root/Main/DatasheetModal');
  p.st = { meta: { phase: 8 } };
  r.poll();
  assert.equal(r.step?.id, 'b', 'the modal is still open');
  p.visible.clear();
  r.poll();
  assert.equal(r.step?.id, 'c');
  r.ack();
  assert.equal(r.completed, true);
  const v = r.view();
  assert.equal(v?.kind, 'summary');
});

test('gesture grace: the rest of a web gesture passes the step it finished, for GESTURE_GRACE_MS, and only its allow-list', () => {
  const p = new FakeProbe();
  let t = 1000;
  const l = ok({ id: 'x', title: 'x', boot: { fixture: 'f' }, steps: [
    { id: 'move_in', prompt: {}, allow: ['APPLY_CHARGE_MOVE', 'COMPLETE_UNIT_CHARGE'], done: { action: { type: 'APPLY_CHARGE_MOVE' } } },
    { id: 'end_phase', prompt: {}, allow: ['END_CHARGE'], done: { action: { type: 'END_CHARGE' } } },
  ] });
  const r = new TutorialRunner(l, p, { now: () => t });
  const own = (): number => 1;
  r.start();
  assert.equal(r.allowed({ type: 'COMPLETE_UNIT_CHARGE', player: 1 }, 1, own), true);
  r.observe({ type: 'APPLY_CHARGE_MOVE', player: 1 }, true); // Snap to Contact's first action finishes move_in
  assert.equal(r.step?.id, 'end_phase');
  t += 50;
  assert.equal(r.allowed({ type: 'COMPLETE_UNIT_CHARGE', player: 1 }, 1, own), true, "the gesture's second action");
  assert.equal(r.allowed({ type: 'SELECT_SHOOTER', player: 1 }, 1, own), false, 'not in either allow-list');
  assert.equal(r.allowed({ type: 'END_CHARGE', player: 1 }, 1, own), true, 'the new step');
  t += GESTURE_GRACE_MS;
  assert.equal(r.allowed({ type: 'COMPLETE_UNIT_CHARGE', player: 1 }, 1, own), false, 'grace over');
  r.observe({ type: 'END_CHARGE', player: 1 }, true);
  assert.equal(r.completed, true);
  assert.equal(r.allowed({ type: 'END_CHARGE', player: 1 }, 1, own), true, 'the last step\'s gesture, into the summary');
  t += GESTURE_GRACE_MS + 1;
  assert.equal(r.allowed({ type: 'END_CHARGE', player: 1 }, 1, own), false, 'the summary keeps the board frozen');
});

test('checklist: waits for every item, latches ticks, keeps them across a device rebuild', () => {
  const p = new FakeProbe();
  const t1 = byId('t1_basics');
  const r = new TutorialRunner(t1, p);
  r.start();
  while (r.step?.id !== 'camera') r.skip(() => {});
  const v0 = r.view();
  assert.equal(v0?.kind === 'step' && v0.checklist?.items.length, 6, 'T1 camera keeps all six items');
  p.scripts.set('t1_basics/camera/checklist:pan_up', true);
  r.poll();
  p.scripts.delete('t1_basics/camera/checklist:pan_up');
  r.poll();
  const v1 = r.view();
  assert.equal(v1?.kind === 'step' && v1.checklist?.items.find((i) => i.id === 'pan_up')?.done, true, 'latched');
  p.dev = 'pad';
  r.refresh();
  const v2 = r.view();
  assert.equal(v2?.kind === 'step' && v2.checklist?.items.find((i) => i.id === 'pan_up')?.done, true, 'kept across the rebuild');
  assert.match(v2?.kind === 'step' ? v2.checklist?.items[0].label ?? '' : '', /Up \{rs\}/, 'pad label');
  for (const id of ['pan_down', 'pan_left', 'pan_right', 'zoom_in', 'zoom_out']) p.scripts.set(`t1_basics/camera/checklist:${id}`, true);
  r.poll();
  assert.notEqual(r.step?.id, 'camera', 'all six ticked: the step is done');
});

test('device-filtered steps are skipped silently (T1 hint_bar is pad only)', () => {
  const p = new FakeProbe();
  const r = new TutorialRunner(byId('t1_basics'), p);
  r.start();
  const seen: string[] = [];
  while (!r.completed) { seen.push(r.step!.id); r.skip(() => {}); }
  assert.ok(!seen.includes('hint_bar'));
  const p2 = new FakeProbe();
  p2.dev = 'pad';
  const r2 = new TutorialRunner(byId('t1_basics'), p2);
  r2.start();
  const seen2: string[] = [];
  while (!r2.completed) { seen2.push(r2.step!.id); r2.skip(() => {}); }
  assert.ok(seen2.includes('hint_bar'));
});

test('skip_fallback dispatches its action with the gate bypassed (T3 keep_da_roll declines the re-roll)', () => {
  const p = new FakeProbe();
  const r = new TutorialRunner(byId('t3_get_movin'), p);
  r.start();
  while (r.step?.id !== 'keep_da_roll') r.skip(() => {});
  const sent: Dict[] = [];
  r.skip((a) => { sent.push(a); assert.equal(r.allowed({ type: 'ANY', player: 1 }, 1, () => 1), true, 'bypassed while dispatching'); });
  assert.deepEqual(sent.map((a) => a.type), ['DECLINE_COMMAND_REROLL']);
});

test('rewind: T6 assign_attacks walks back to pick_fighter when its rewind script holds; completing beats rewinding', () => {
  const p = new FakeProbe();
  const r = new TutorialRunner(byId('t6_krumpin'), p);
  r.start();
  while (r.step?.id !== 'assign_attacks') r.skip(() => {});
  p.scripts.set('t6_krumpin/assign_attacks/rewind', true);
  r.poll();
  assert.equal(r.step?.id, 'pick_fighter');
  while (r.step?.id !== 'assign_attacks') r.skip(() => {});
  r.observe({ type: 'BATCH_FIGHT_ACTIONS', player: 1 }, true);
  assert.notEqual(r.step?.id, 'pick_fighter', 'done wins');
});

test('T3 boyz_move_after_disembark exits through its any tree, not the checklist (Remain Stationary cannot soft-lock)', () => {
  const p = new FakeProbe();
  const r = new TutorialRunner(byId('t3_get_movin'), p);
  r.start();
  while (r.step?.id !== 'boyz_move_after_disembark') r.skip(() => {});
  const v = r.view();
  assert.match(v?.kind === 'step' ? v.body : '', /End This Unit's Move/);
  r.observe({ type: 'REMAIN_STATIONARY', actor_unit_id: 'U_BOYZ_T', player: 1 }, true);
  assert.notEqual(r.step?.id, 'boyz_move_after_disembark');
});

test('anchor_when: the first live entry owns the ring, else the step anchor', () => {
  const p = new FakeProbe();
  const r = new TutorialRunner(byId('t6_krumpin'), p);
  r.start();
  while (r.step?.id !== 'pile_in_move') r.skip(() => {});
  const before = r.view();
  p.scripts.set('t6_krumpin/pile_in_move/anchor_when:0', true);
  const after = r.view();
  assert.ok(before?.kind === 'step' && after?.kind === 'step');
  assert.notDeepEqual(before.anchor, after.anchor);
});

test('progress round-trips; the first-launch nudge only before any lesson or real game', () => {
  const m = new Map<string, string>();
  const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  assert.equal(shouldShowNudge(loadProgress(kv), 7), true);
  markStarted(kv, 't1_basics');
  markStarted(kv, 't1_basics');
  assert.equal(loadProgress(kv).started.t1_basics, 2);
  markCompleted(kv, 't1_basics');
  assert.equal(loadProgress(kv).completed.t1_basics, true);
  assert.equal(shouldShowNudge(loadProgress(kv), 7), false);
  m.clear();
  noteNudgeShown(kv);
  assert.equal(shouldShowNudge(loadProgress(kv), 7), false);
});

test('script keys: every snippet in the lessons is addressable (the game answers each by name)', () => {
  const keys = LESSONS.flatMap(lessonScriptKeys);
  assert.ok(keys.length >= 30, `${keys.length}`);
  assert.equal(new Set(keys).size, keys.length, 'unique');
  assert.ok(keys.includes('t3_get_movin/wagon_turn/capture:rot0'));
  assert.ok(keys.includes('t6_krumpin/assign_attacks/rewind'));
});
