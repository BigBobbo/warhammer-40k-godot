// Generates src/phases/state.generated.ts: a TypeScript interface and a JSON
// default for the member variables of every Godot phase (40k/phases/*.gd),
// i.e. the phase-local state that Godot keeps on Node instances and never
// saves (port-inventory §5.2, phases.md §3). In the web engine it lives in
// state.phase_state and is written only through diffs (plan §2.3 rule 1).
//
//   node scripts/gen-phase-state.ts            # rewrite the generated file
//   node scripts/gen-phase-state.ts --check    # exit 1 if it is out of date
//
// Every `var` declared at the top level of a phase file becomes a field with
// the SAME name (scenarios assert these names, phases.md §3), its GDScript
// type mapped to TS and its initializer as the default — unless EXCLUDED below
// says why it does not belong in state.

import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';

const ROOT = new URL('../../../../40k/', import.meta.url).pathname;
const OUT = new URL('../src/phases/state.generated.ts', import.meta.url).pathname;

/** phase file -> phase_state section (GameStateData.Phase values handled in state.ts). */
const PHASES: Array<[string, string, string]> = [
  ['BasePhase', 'base', 'BasePhaseLocal'],
  ['FormationsPhase', 'formations', 'FormationsLocal'],
  ['DeploymentPhase', 'deployment', 'DeploymentLocal'],
  ['RedeploymentPhase', 'redeploy', 'RedeployLocal'],
  ['RollOffPhase', 'roll_off', 'RollOffLocal'],
  ['FirstTurnRollOffPhase', 'first_turn_roll_off', 'FirstTurnRollOffLocal'],
  ['ScoutPhase', 'scout', 'ScoutLocal'],
  ['CommandPhase', 'command', 'CommandLocal'],
  ['MovementPhase', 'movement', 'MovementLocal'],
  ['ShootingPhase', 'shooting', 'ShootingLocal'],
  ['ChargePhase', 'charge', 'ChargeLocal'],
  ['FightPhase', 'fight', 'FightLocal'],
  ['ScoringPhase', 'scoring', 'ScoringLocal'],
];

/** "<Phase>.<var>" -> why it is not phase_state (port-inventory §5, phases.md §3). */
const EXCLUDED: Record<string, string> = {
  'BasePhase.game_state_snapshot': 'a property that reads the live GameState (state itself)',
  'BasePhase.phase_type': 'the phase enum = state.meta.phase',
  'BasePhase._window_sync_diffs': 'per-action scratch: diffs merged into the running action result (a local in TS)',
  'BasePhase._window_result_extra': 'per-action scratch merged into the running action result (a local in TS)',
  'BasePhase._ev_baseline': 'per-action scratch: alive/shocked snapshot for event detection, rebuilt from state',
  'BasePhase._ev_depth': 'per-action scratch: execute_action nesting depth',
  'BasePhase._t09_acted_units': 'derivable from unit flags at check time (phases.md §3)',
  'DeploymentPhase.deployment_controller': 'UI node (the deployment controller), view state',
  'ShootingPhase._eligible_targets_cache': 'memo cache -> per-context memo Map (port-inventory §5.1)',
  'ShootingPhase._has_targets_cache': 'memo cache -> per-context memo Map (port-inventory §5.1)',
  'ShootingPhase._eligible_targets_cache_snapshot': 'memo cache key -> per-context memo Map (port-inventory §5.1)',
  'ShootingPhase._eligibility_cache_fingerprint': 'Godot hash() cache key (§6 N20): dropped',
  'ShootingPhase._save_broadcast_counter': 'static network message counter: transport concern (Phase 6)',
};

/** Field types that the GDScript declaration cannot express. */
const TYPE_OVERRIDES: Record<string, { type: string; def?: unknown; note: string }> = {
  'CommandPhase._rng': { type: 'RngState | null', def: null, note: 'RulesEngine.RNGService: PCG32 state as decimal strings (null until created)' },
  'RollOffPhase._rng': { type: 'RngState | null', def: null, note: 'RulesEngine.RNGService built in _init: ticks the test-seed counter at the transition' },
  'FirstTurnRollOffPhase._rng': { type: 'RngState | null', def: null, note: 'RulesEngine.RNGService built in _init: ticks the test-seed counter at the transition' },
  'ShootingPhase._rng': { type: 'RngState | null', def: null, note: 'RulesEngine.make_rng() field initializer: persists across actions (Throat Slittas, Swift as the Eagle)' },
  'FightPhase.sequencer_11e': { type: 'FightSequencerState | null', def: null, note: 'FightSequencer (RefCounted): its six fields' },
  'ChargePhase.current_charging_unit': { type: 'string | null', def: null, note: 'unit id of the unit actively charging' },
  'ChargePhase.pending_charges': { type: 'Dict', def: {}, note: "unit_id -> charge data; Godot's wall-clock declared_at key becomes a declaration counter" },
};

function gdType(t: string): string {
  switch (t) {
    case 'int':
    case 'float':
      return 'number';
    case 'bool':
      return 'boolean';
    case 'String':
    case 'StringName':
      return 'string';
    case 'Dictionary':
      return 'Dict';
    case 'Array':
      return 'unknown[]';
    case 'Vector2':
      return 'Vec2';
  }
  if (t.startsWith('Array[')) return 'unknown[]';
  if (/^[A-Z]\w*\.\w+$/.test(t)) return 'number'; // enum type
  return 'unknown';
}

/** Refine a Dictionary type from the trailing comment ("unit_id -> true"). */
function refineDict(comment: string): string | null {
  const m = /^\s*"?([\w:<>|]+)"?(?:\(int\))?\s*->\s*(true|bool|\[)/.exec(comment);
  if (!m) return null;
  const key = m[1].replace(/[^\w]/g, '_').replace(/^_+|_+$/g, '') || 'key';
  if (m[2] === 'true') return `{ [${key}: string]: true }`;
  if (m[2] === 'bool') return `{ [${key}: string]: boolean }`;
  return `{ [${key}: string]: unknown[] }`;
}

function parseDefault(expr: string, enums: Map<string, number>): { ok: boolean; value: unknown } {
  const e = expr.trim();
  if (e === '') return { ok: false, value: undefined };
  if (e === 'null') return { ok: true, value: null };
  if (e === 'true' || e === 'false') return { ok: true, value: e === 'true' };
  if (/^-?\d+(\.\d+)?$/.test(e)) return { ok: true, value: Number(e) };
  if (/^"[^"]*"$/.test(e)) return { ok: true, value: e.slice(1, -1) };
  if (e === '[]') return { ok: true, value: [] };
  if (e === '{}') return { ok: true, value: {} };
  if (enums.has(e)) return { ok: true, value: enums.get(e) };
  // {1: [], 2: []}: int keys become the JSON strings "1", "2"
  const dm = /^\{(.*)\}$/.exec(e);
  if (dm) {
    try {
      return { ok: true, value: JSON.parse(`{${dm[1].replace(/(^|,)\s*(-?\d+)\s*:/g, '$1"$2":')}}`) };
    } catch {
      return { ok: false, value: undefined };
    }
  }
  return { ok: false, value: undefined };
}

function zeroOf(ts: string): unknown {
  if (ts === 'number') return 0;
  if (ts === 'boolean') return false;
  if (ts === 'string') return '';
  if (ts.endsWith('[]')) return [];
  if (ts.startsWith('{') || ts === 'Dict') return {};
  return null;
}

interface Field {
  name: string;
  line: number;
  type: string;
  def: unknown;
  doc: string;
}

function parsePhase(file: string): { fields: Field[]; excluded: Array<{ name: string; line: number; reason: string }> } {
  const rel = `phases/${file}.gd`;
  const lines = readFileSync(`${ROOT}${rel}`, 'utf8').split('\n');
  const enums = new Map<string, number>();
  for (const l of lines) {
    const em = /^enum\s+(\w+)\s*\{([^}]*)\}/.exec(l);
    if (em) em[2].split(',').map((s) => s.trim()).filter(Boolean).forEach((n, i) => enums.set(`${em[1]}.${n.split('=')[0].trim()}`, i));
  }
  const fields: Field[] = [];
  const excluded: Array<{ name: string; line: number; reason: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:static\s+)?var\s+(\w+)\s*(?::\s*([\w.[\]]+))?\s*(:?=\s*([^#]*?))?\s*(?:#\s*(.*))?$/.exec(lines[i].replace(/\s*:\s*$/, ''));
    if (!m) continue;
    const name = m[1];
    const key = `${file}.${name}`;
    if (EXCLUDED[key]) {
      excluded.push({ name, line: i + 1, reason: EXCLUDED[key] });
      continue;
    }
    const comment = (m[5] ?? '').trim();
    const ov = TYPE_OVERRIDES[key];
    let type: string;
    let def: unknown;
    let note = comment;
    if (ov) {
      type = ov.type;
      def = ov.def;
      note = ov.note + (comment ? ` (${comment})` : '');
    } else {
      const parsed = parseDefault(m[4] ?? '', enums);
      type = m[2] ? gdType(m[2]) : parsed.ok ? (typeof parsed.value === 'string' ? 'string' : typeof parsed.value === 'number' ? 'number' : typeof parsed.value === 'boolean' ? 'boolean' : Array.isArray(parsed.value) ? 'unknown[]' : 'Dict') : 'unknown';
      if (type === 'Dict') type = refineDict(comment) ?? 'Dict';
      def = parsed.ok ? parsed.value : zeroOf(type);
      if (!parsed.ok && m[4]) note = `${note}${note ? ' ' : ''}(Godot initializer: ${m[4].trim()})`;
    }
    fields.push({ name, line: i + 1, type, def, doc: `${rel}:${i + 1}${note ? ` ${note}` : ''}` });
  }
  return { fields, excluded };
}

function render(): string {
  const out: string[] = [];
  out.push('// GENERATED by scripts/gen-phase-state.ts from 40k/phases/*.gd. Do not edit.');
  out.push('// Phase-local state: one interface per Godot phase, one field per member `var`');
  out.push('// (same names), plus its JSON default. Composed into state.phase_state by');
  out.push('// src/phases/state.ts. PHASE_LOCAL_EXCLUDED lists the vars left out, with why.');
  out.push('');
  const importAt = out.length;
  const sections: string[] = [];
  const sources: string[] = [];
  const excludedAll: string[] = [];
  let total = 0;
  for (const [file, section, iface] of PHASES) {
    const { fields, excluded } = parsePhase(file);
    total += fields.length;
    out.push(`/** phases/${file}.gd (${fields.length} fields). */`);
    out.push(`export interface ${iface} {`);
    for (const f of fields) {
      out.push(`  /** ${f.doc.replace(/\*\//g, '* /')} */`);
      out.push(`  ${f.name}: ${f.type};`);
    }
    out.push('}');
    out.push('');
    out.push(`export const ${section.toUpperCase()}_DEFAULT: ${iface} = {`);
    for (const f of fields) out.push(`  ${f.name}: ${JSON.stringify(f.def)},`);
    out.push('};');
    out.push('');
    sections.push(`  ${section}: ${iface};`);
    sources.push(`  ${section}: ${JSON.stringify(`phases/${file}.gd`)},`);
    for (const e of excluded) excludedAll.push(`  ${JSON.stringify(`phases/${file}.gd:${e.line} ${e.name}`)}: ${JSON.stringify(e.reason)},`);
  }
  out.push('/** Every phase_state section and its interface. */');
  out.push('export interface PhaseLocalSections {');
  out.push(...sections);
  out.push('}');
  out.push('');
  out.push('export const PHASE_LOCAL_DEFAULTS: { readonly [K in keyof PhaseLocalSections]: PhaseLocalSections[K] } = {');
  for (const [, section] of PHASES) out.push(`  ${section}: ${section.toUpperCase()}_DEFAULT,`);
  out.push('};');
  out.push('');
  out.push('export const PHASE_LOCAL_SOURCES: { readonly [K in keyof PhaseLocalSections]: string } = {');
  out.push(...sources);
  out.push('};');
  out.push('');
  out.push('/** Godot phase vars that are deliberately NOT phase_state. */');
  out.push('export const PHASE_LOCAL_EXCLUDED: { readonly [site: string]: string } = {');
  out.push(...excludedAll);
  out.push('};');
  out.push('');
  out.push(`export const PHASE_LOCAL_FIELD_COUNT = ${total};`);
  out.push('');
  const body = out.join('\n');
  const used = ['Dict', 'FightSequencerState', 'RngState', 'Vec2'].filter((t) => new RegExp(`\\b${t}\\b`).test(body));
  out.splice(importAt, 0, `import type { ${used.join(', ')} } from './state-types.ts';`, '');
  return out.join('\n');
}

const text = render();
if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error(`${relative(process.cwd(), OUT)} is out of date: run node scripts/gen-phase-state.ts`);
    process.exit(1);
  }
  console.log('up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${relative(process.cwd(), OUT)}`);
}
