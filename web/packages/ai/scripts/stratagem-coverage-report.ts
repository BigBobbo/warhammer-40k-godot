// Orks / Custodes detachment stratagems vs the AI (session AI1): for every detachment stratagem of
// both codexes, how often Godot's AI was offered it and used it in the coverage goldens
// (test/fixtures/godot-ai-stratagem-coverage.json.gz: recorded Command / Movement / Charge / Fight
// windows + proactive passes; godot-ai-stratagem-coverage-synth.json.gz: synthesized windows; test/fixtures/godot-ai-shooting-windows.json.gz: the Shooting phase), and whether
// the TS AI answered every one of those calls as Godot did. Markdown on stdout.
//
//   node scripts/stratagem-coverage-report.ts [--no-ts]   (--no-ts: Godot tallies only, no TS re-run)
import { applyStateChanges, cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import { loadFactionStratagems } from '@w40k/engine/stratagems';
import { coverageBundles, loadGz, runCoverageGoldens, STRATAGEM_COVERAGE_GOLDENS, STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS, STRATAGEM_COVERAGE_SYNTH_GOLDENS } from '../test/support/stratagem-coverage-goldens.ts';
import { loadShootingWindowGoldens, runShootingWindowGoldens } from '../test/support/shooting-window-goldens.ts';
import { engineDataTables } from '../test/support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const withTs = !process.argv.includes('--no-ts');

interface Tally { offered: number; alone: number; used: number; usedAlone: number; proactiveUsed: number; tsMismatch: number; windows: Set<string> }
const tallies = new Map<string, Tally>();
const tally = (id: string): Tally => {
  let t = tallies.get(id);
  if (t === undefined) tallies.set(id, (t = { offered: 0, alone: 0, used: 0, usedAlone: 0, proactiveUsed: 0, tsMismatch: 0, windows: new Set() }));
  return t;
};

function countGodot(samples: Obj[], reactiveWindow: string): void {
  for (const s of samples) {
    for (const c of s.calls as Obj[]) {
      if (c.kind === 'proactive') {
        const id = String(c.decision?.stratagem_id ?? '');
        if (id !== '') tally(id).proactiveUsed++;
        continue;
      }
      const ids: string[] = c.kind === 'window' ? (c.offers as Obj[]).map((o) => String(o.stratagem_id)) : (c.available as Obj[]).map((e) => String(e.stratagem?.id ?? ''));
      const used = c.kind === 'window' ? (c.decision?.use ? String(c.decision.stratagem_id ?? '') : '') : String(c.decision?.stratagem_id ?? '');
      const w = c.kind === 'window' ? String(c.window_id) : reactiveWindow;
      for (const id of ids) {
        const t = tally(id);
        t.offered++;
        t.windows.add(w);
        if (ids.length === 1) t.alone++;
      }
      if (used !== '') {
        tally(used).used++;
        if (ids.length === 1) tally(used).usedAlone++;
      }
    }
  }
}

const cov = loadGz(STRATAGEM_COVERAGE_GOLDENS);
if (cov === null) throw new Error(`no ${STRATAGEM_COVERAGE_GOLDENS}`);
const synth = loadGz(STRATAGEM_COVERAGE_SYNTH_GOLDENS);
if (synth === null) throw new Error(`no ${STRATAGEM_COVERAGE_SYNTH_GOLDENS}`);
const entry = loadGz(STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS);
if (entry === null) throw new Error(`no ${STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS}`);
const shoot = loadShootingWindowGoldens();
if (shoot === null) throw new Error('no shooting-window goldens');
countGodot(cov.samples, '');
countGodot(synth.samples, '');
countGodot(entry.samples, '');
countGodot(shoot.samples, 'enemy_targets_unit_shooting');

let tsCalls = 0;
if (withTs) {
  for (const g of [cov, synth, entry]) for (const b of coverageBundles(g)) {
    for (const c of runCoverageGoldens(g, b)) {
      tsCalls++;
      if (!c.ok || c.offersDetail !== '') for (const id of new Set([...c.offered, c.godotUsed].filter((x) => x !== ''))) tally(id).tsMismatch++;
    }
  }
  for (const f of shoot.bundles as string[]) {
    for (const c of runShootingWindowGoldens(shoot, f)) {
      tsCalls++;
      if (!c.ok) for (const id of c.offered) tally(id).tsMismatch++;
    }
  }
}

// Every detachment stratagem of both codexes (the TS registry, = Godot's loader), by detachment.
const anyBundle = coverageBundles(cov)[0];
const b0 = loadGz(new URL(`../../engine/test/fixtures/${anyBundle}`, import.meta.url).pathname)!;
const ctx = engineContextFor(fromBundle(b0, anyBundle.split('/').pop()!), { data: engineDataTables() as never });
const lines: string[] = [];
lines.push('| faction | detachment | stratagem | id | IMPL | Godot offered (alone) | Godot used (alone / proactive) | TS == Godot | verdict |');
lines.push('|---|---|---|---|---|---|---|---|---|');
const verdicts = new Map<string, number>();
for (const [faction, dets] of Object.entries(cov.detachments as { [f: string]: string[] })) {
  for (const det of dets) {
    const st = cloneValue(b0.initial_snapshot) as State;
    applyStateChanges(st, [{ op: 'set', path: 'factions.1', value: { name: faction, detachment: det } }] as never);
    for (const s of loadFactionStratagems(ctx, st, 1)) {
      const id = String(s.id);
      const impl = Boolean(s.implemented);
      const t = tallies.get(id) ?? tally(id);
      const godotUsed = t.used + t.proactiveUsed;
      const ts = !withTs ? '(not run)' : t.offered + t.proactiveUsed === 0 ? '-' : t.tsMismatch === 0 ? 'yes' : `NO (${t.tsMismatch})`;
      const tsOk = withTs ? '; TS matches' : '';
      const verdict = !impl ? 'not implemented in Godot (40kdc only)'
        : withTs && t.tsMismatch > 0 ? 'PORT GAP'
          : godotUsed > 0 ? `Godot AI uses it${tsOk}`
            : t.offered > 0 ? `Godot AI never uses it (offered, always declined)${tsOk}`
              : 'never offered on these states';
      verdicts.set(verdict, (verdicts.get(verdict) ?? 0) + 1);
      lines.push(`| ${faction} | ${det} | ${String(s.name ?? '')} | \`${id}\` | ${impl ? 'yes' : 'no'} | ${t.offered} (${t.alone}) | ${godotUsed} (${t.usedAlone} / ${t.proactiveUsed}) | ${ts} | ${verdict} |`);
    }
  }
}
console.log(lines.join('\n'));
console.log('');
for (const [v, n] of verdicts) console.log(`- ${v}: ${n}`);
if (withTs) console.log(`- TS calls re-run: ${tsCalls}`);
