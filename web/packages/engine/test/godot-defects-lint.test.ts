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
  'AI3-RI1': 'claude/w40k-ai3-movement (ai/src/driver/reactive.ts human-active Rapid Ingress guard)',
  'Y3-4': 'claude/w40k-y3-movement (movement validate during the Advance re-roll pause)',
  'Y3-5': 'claude/w40k-y3-movement (Rapid Ingress decline after a refused set-up)',
  'Z1-M1': 'claude/w40k-z1-orks (movement end.ts completeMovementPhase sync window diffs)',
  'Y6-7': 'claude/w40k-y6-fight (fight flow.ts forcedFightsPending)',
  'Y6-8': 'claude/w40k-y6-fight (fight flow.ts on_unit_has_attacked erase)',
  'Y6-9': 'claude/w40k-y6-fight (fight validate.ts validateAssignAttacks)',
  'Y6-10': 'claude/w40k-y6-fight (stratagems/core/charge-fight.ts counterOffensiveEligibleUnits)',
  'AI4-REROLL-DOUBLE': 'claude/w40k-ai4-driver (ai/src/driver/movement.ts retry decline)',
  'AI4-AIRCRAFT-MOVE': 'claude/w40k-ai4-driver (entry and site pending from AI4)',
  'Z3-4': 'claude/w40k-z3b-space-wolves dab8cb01f (codex/custodes/abilities.ts phaseStartEntries, engine/windows/phase-end.ts)',
  'Y6-12': 'claude/w40k-y6-fight (phases/fight/index.ts processUseStratagem)',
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
  // The id still waiting for its text (AI4-AIRCRAFT-MOVE) is allowed without an entry.
  const allowed = new Set(['AI4-AIRCRAFT-MOVE']);
  assert.deepEqual(missing.filter((id) => !allowed.has(id)), [], 'switch ids without a plan entry');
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
