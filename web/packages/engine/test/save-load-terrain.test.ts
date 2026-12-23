// loadSave hands the engine its plain-JSON state: a save's PackedVector2Array
// terrain polygons (and Vector2 positions) come back as {x, y} dicts, the same
// form sanitizeForJson gives the replay bundles. Before, the Godot wrapper
// objects reached the rules and polyToPx read them as [] — terrain invisible
// (no hidden, no cover, no LoS blocking) for any host playing a .w40ksave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave, sanitizeForJson } from '../src/state/serializer.ts';
import { GodotPackedVector2Array, GodotVector2, GodotVector3 } from '../src/state/schema.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { hasLosToTargetUnit, isModelHidden } from '../src/rules/visibility.ts';
import { checkModelHasCover } from '../src/attack/save-data.ts';
import { targetingDeps } from './support/targeting-deps.ts';

type Obj = { [k: string]: any };
const SAVE = new URL('../../../../40k/tests/saves/asym_2000_postdeploy.w40ksave', import.meta.url);

function godotTyped(v: unknown, path = ''): string | null {
  if (v instanceof GodotPackedVector2Array || v instanceof GodotVector2 || v instanceof GodotVector3) return path;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) { const p = godotTyped(v[i], `${path}.${i}`); if (p) return p; }
  } else if (v !== null && typeof v === 'object') {
    for (const k of Object.keys(v)) { const p = godotTyped((v as Obj)[k], `${path}.${k}`); if (p) return p; }
  }
  return null;
}

/** LoS, cover and hidden for every (shooter, target) pair of deployed enemy units. */
function sightTable(state: Obj): string[] {
  const deps = targetingDeps();
  const ids = Object.keys(state.units).filter((id) => (state.units[id].models ?? []).some((m: Obj) => m.alive !== false && m.position));
  const out: string[] = [];
  for (const a of ids) {
    for (const b of ids) {
      if (state.units[a].owner === state.units[b].owner) continue;
      const m = (state.units[b].models as Obj[]).find((x) => x.alive !== false && x.position)!;
      out.push(`${a}>${b} los=${hasLosToTargetUnit(a, b, state, deps)} cover=${checkModelHasCover(m, a, state.board)} hidden=${isModelHidden(m, state.units[b], state, deps)}`);
    }
  }
  return out;
}

test('loadSave returns the plain-JSON state: no Godot wrapper objects, equal to sanitizeForJson of the typed load', () => {
  const plain = loadSave(readFileSync(SAVE), { codec: nodeGzipCodec });
  const typed = loadSave(readFileSync(SAVE), { codec: nodeGzipCodec, godotTypes: true });
  assert.ok(plain.ok && typed.ok);
  assert.equal(godotTyped(plain.state), null);
  assert.ok(godotTyped(typed.state) !== null, 'the typed load does carry Godot types (the oracle option)');
  assert.ok(typed.state.board.terrain_features!.some((f: Obj) => f.polygon instanceof GodotPackedVector2Array), 'the save has PackedVector2Array terrain');
  assert.deepEqual(plain.state, sanitizeForJson(typed.state));
});

test("a loaded save's terrain gives the same LoS / cover / hidden as the sanitized state (and the typed wrapper now does too)", () => {
  const plain = loadSave(readFileSync(SAVE), { codec: nodeGzipCodec });
  const typed = loadSave(readFileSync(SAVE), { codec: nodeGzipCodec, godotTypes: true });
  assert.ok(plain.ok && typed.ok);
  const fromLoad = sightTable(plain.state as Obj);
  const fromSanitized = sightTable(sanitizeForJson(typed.state) as Obj);
  assert.ok(fromLoad.length > 20, `${fromLoad.length} pairs`);
  assert.deepEqual(fromLoad, fromSanitized);
  // The terrain matters on this board, and the old wrapper form lost it.
  let blocked = 0;
  for (const r of fromLoad) if (r.includes('los=false') || r.includes('cover=true') || r.includes('hidden=true')) blocked++;
  assert.ok(blocked > 0, 'some pair is blocked / in cover / hidden');
  let wrapped: string[] = [];
  try { wrapped = sightTable(typed.state as Obj); } catch { wrapped = ['threw']; }
  // Since ad045ff8b (rules/targeting-geometry.ts terrainPieceInches reads GodotPackedVector2Array
  // polygons and their cloned {data} form) the Godot-typed state no longer loses the terrain
  // either: it reads the same LoS / cover / hidden as the plain-JSON load.
  assert.deepEqual(wrapped, fromLoad, 'the Godot-typed state reads the terrain the same way');
});
