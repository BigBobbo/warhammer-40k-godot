// The copied-Godot-defect switch stays tied to its documentation (defect fix plan wave 0, §1):
//   * every switch id (src/engine/defects.ts GODOT_DEFECT_IDS) has an entry in .llm/defect-fix-plan.md;
//   * every switch id is marked at its site: a source line under web/packages/*/src with
//     `GODOT DEFECT` and the id — except the ids in MARKER_ON_OWNER_BRANCH, whose code is still on the
//     owner's unmerged branch (the marker lands with that branch; remove the id here when it does);
//   * every godotDefect(ctx, '<id>') / godotDefectOn(board, '<id>') call has a `GODOT DEFECT <id>` marker within 6 lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GODOT_DEFECT_IDS } from '../src/engine/defects.ts';

const PACKAGES = fileURLToPath(new URL('../../', import.meta.url));
const PLAN = fileURLToPath(new URL('../../../../.llm/defect-fix-plan.md', import.meta.url));

/** id -> the owner branch that carries its site (and will carry its marker). */
const MARKER_ON_OWNER_BRANCH: Record<string, string> = {
  'AI2-C1': 'claude/w40k-ai2-charge-fight 9f05aa1de (ai/src/move/charge-move.ts computeChargeMove)',
  'AI4-REROLL-DOUBLE': 'claude/w40k-ai4-driver (ai/src/driver/movement.ts retry decline)',
  'AI4-AIRCRAFT-MOVE': 'claude/w40k-y3-movement 5b3c720ab (phases/movement/available.ts BEGIN_* offers)',
  'AI4-SUPREME': 'claude/w40k-ai3-movement 4bdb7b5bf (ai/src/phases/formations.ts chooseWarlord)',
  'Y6-13': 'claude/w40k-y6-fight 9373a7169 (phases/fight/validate.ts validateRollDice)',
  'Z1-KR1': 'claude/w40k-y4-shooting (board attack-dialog.ts, Y4-20)',
  'Z1-GEL-1': 'claude/w40k-z1-orks (phases/fight/flow.ts, staged.ts melee log)',
  'Z4-5': 'claude/w40k-z4-custodes-stratagems (board/src/engagement.ts pathSvg)',
  'Z4-6': 'claude/w40k-z4-custodes-stratagems d3238ce3f (board/src/toggles.ts gridSvg)',
  'Z4-7': 'claude/w40k-z4-custodes-stratagems d3238ce3f (board/src/toggles.ts losProbe)',
  'Z3-5': 'claude/w40k-z3b-space-wolves 48e082259 (board/src/infiltrator-line.ts label)',
  'Z3-4': 'claude/w40k-z3b-space-wolves dab8cb01f (codex/custodes/abilities.ts phaseStartEntries, engine/windows/phase-end.ts)',
  'Z3-6': 'claude/w40k-z3b-space-wolves 8258b7fe6 (phases/movement/reserves.ts validatePlaceReinforcement)',
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'generated') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (name.endsWith('.ts')) out.push(p);
  }
  return out;
}

const SRC_FILES = readdirSync(PACKAGES)
  .map((pkg) => join(PACKAGES, pkg, 'src'))
  .filter((d) => {
    try {
      return statSync(d).isDirectory();
    } catch {
      return false;
    }
  })
  .flatMap((d) => sources(d));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The id as a whole token ("R1" does not match inside "R1-5", "Y4-1" not inside "Y4-10"). */
const idRx = (id: string) => new RegExp(`(?<![A-Za-z0-9#-])${escape(id)}(?![A-Za-z0-9]|-[A-Za-z0-9])`);

test('every switch id has an entry in .llm/defect-fix-plan.md', () => {
  const headings = readFileSync(PLAN, 'utf8').split('\n').filter((l) => l.startsWith('#### '));
  const missing = GODOT_DEFECT_IDS.filter((id) => !headings.some((h) => idRx(id).test(h)));
  assert.deepEqual(missing, [], 'switch ids without a plan entry');
});

test('every switch id is marked `GODOT DEFECT <id>` at its site (or listed with its owner branch)', () => {
  const markerLines: string[] = [];
  for (const f of SRC_FILES) for (const l of readFileSync(f, 'utf8').split('\n')) if (l.includes('GODOT DEFECT')) markerLines.push(l);
  assert.ok(markerLines.length > 100, `marker lines found: ${markerLines.length}`);
  const unmarked = GODOT_DEFECT_IDS.filter((id) => !markerLines.some((l) => idRx(id).test(l)));
  assert.deepEqual(unmarked.filter((id) => !(id in MARKER_ON_OWNER_BRANCH)), [], 'switch ids without a GODOT DEFECT marker');
  // An owner-branch id that is now marked here must leave the list (it would hide a later regression).
  const nowMarked = Object.keys(MARKER_ON_OWNER_BRANCH).filter((id) => !unmarked.includes(id as never));
  assert.deepEqual(nowMarked, [], 'ids marked in this tree: remove them from MARKER_ON_OWNER_BRANCH');
  for (const id of Object.keys(MARKER_ON_OWNER_BRANCH)) assert.ok((GODOT_DEFECT_IDS as readonly string[]).includes(id), `${id} is a switch id`);
});

test('every godotDefect(ctx, id) call sits next to its GODOT DEFECT marker', () => {
  const call = /godotDefect(?:On)?\([^,]+,\s*'([^']+)'\)/g;
  const bad: string[] = [];
  let calls = 0;
  for (const f of SRC_FILES) {
    if (f.endsWith(join('engine', 'defects.ts'))) continue;
    const lines = readFileSync(f, 'utf8').split('\n');
    lines.forEach((l, i) => {
      for (const m of l.matchAll(call)) {
        calls++;
        const id = m[1];
        const near = lines.slice(Math.max(0, i - 6), i + 7);
        if (!near.some((n) => n.includes('GODOT DEFECT') && idRx(id).test(n))) bad.push(`${f}:${i + 1} ${id}`);
      }
    });
  }
  assert.deepEqual(bad, [], `godotDefect calls without a nearby marker (${calls} calls)`);
});
