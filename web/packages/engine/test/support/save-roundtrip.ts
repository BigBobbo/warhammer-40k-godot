// Godot-loads-TS-saves check (save parity oracle, round-trip half).
//
// The TS serializer loads a sample of the real fixtures and saves them again
// (serializeGameState, fixed timestamp). Godot then loads those files through
// SaveLoadManager._load_game_from_path; its verdicts are committed as
// test/fixtures/godot-save-roundtrip.json. save-parity.test.ts re-creates the
// same TS saves, checks that their JSON text still has the recorded sha256
// (so the recorded Godot verdict is about these exact bytes) and that Godot's
// state hash for each equals Godot's hash for the original fixture.
//
//   node web/packages/engine/test/support/save-roundtrip.ts write /abs/dir
//   godot --headless --path 40k -s tools/parity/export_save_goldens.gd -- \
//       --manifest=/abs/dir/manifest.json --out=/abs/dir/godot.json
//   node web/packages/engine/test/support/save-roundtrip.ts merge /abs/dir \
//       web/packages/engine/test/fixtures/godot-save-roundtrip.json

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSave, serializeGameState } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';

export const REPO_40K = new URL('../../../../../40k/', import.meta.url);
export const ROUNDTRIP_TIMESTAMP = 1792000000.5;

/** The sampled fixture ids: every 15th golden fixture plus every fixture written before format 1.3.0. */
export function roundtripSample(goldenFiles: Array<{ id: string }>, versionOf: (id: string) => string): string[] {
  const ids: string[] = [];
  goldenFiles.forEach((f, i) => {
    if (i % 15 === 0 || versionOf(f.id) !== '1.3.0') ids.push(f.id);
  });
  return ids;
}

/** TS load -> TS save of one fixture. Returns the saved text (compressed when >= 50 KB, as Godot) and the sha256 of its JSON. */
export function tsResave(id: string): { text: string; jsonSha256: string } {
  const r = loadSave(readFileSync(new URL(id, REPO_40K)), { codec: nodeGzipCodec, godotTypes: true });
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  const json = serializeGameState(r.state, { timestamp: ROUNDTRIP_TIMESTAMP, compression: false });
  const text = serializeGameState(r.state, { timestamp: ROUNDTRIP_TIMESTAMP, codec: nodeGzipCodec });
  return { text, jsonSha256: sha256(json) };
}

export function sha256(s: string | Uint8Array): string {
  return createHash('sha256').update(s).digest('hex');
}

/** The JSON inside a saved text (gunzipped when it is base64 gzip). */
export function jsonOfSavedText(text: string): string {
  return /^[A-Za-z0-9+/]+=*$/.test(text) ? gunzipSync(Buffer.from(text, 'base64')).toString('utf8') : text;
}

function fileVersion(id: string): string {
  const text = jsonOfSavedText(readFileSync(new URL(id, REPO_40K), 'utf8'));
  return JSON.parse(text)._serialization?.version ?? '';
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, dir, out] = process.argv.slice(2);
  if (mode === 'write' && dir !== undefined) {
    const goldens = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/godot-save-goldens.json.gz', import.meta.url))).toString('utf8'));
    const ids = roundtripSample(goldens.files, fileVersion);
    mkdirSync(dir, { recursive: true });
    const files: Array<{ id: string; path: string }> = [];
    const shas: { [id: string]: string } = {};
    ids.forEach((id, i) => {
      const { text, jsonSha256 } = tsResave(id);
      const path = join(dir, `rt_${String(i).padStart(4, '0')}.w40ksave`);
      writeFileSync(path, text);
      files.push({ id, path });
      shas[id] = jsonSha256;
    });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ files }, null, 1));
    writeFileSync(join(dir, 'json-sha256.json'), JSON.stringify(shas, null, 1));
    console.log(`wrote ${files.length} TS re-saves to ${dir}`);
  } else if (mode === 'merge' && dir !== undefined && out !== undefined) {
    const godot = JSON.parse(readFileSync(join(dir, 'godot.json'), 'utf8'));
    const shas = JSON.parse(readFileSync(join(dir, 'json-sha256.json'), 'utf8'));
    const merged = {
      format: 'w40k-save-roundtrip',
      version: 1,
      timestamp: ROUNDTRIP_TIMESTAMP,
      godot_version: godot.godot_version,
      git_commit: godot.git_commit,
      counts: godot.counts,
      files: godot.files.map((f: { id: string; [k: string]: unknown }) => ({ ...f, json_sha256: shas[f.id] })),
    };
    writeFileSync(out, JSON.stringify(merged));
    console.log(`merged ${merged.files.length} Godot verdicts into ${out}`);
  } else {
    console.error('usage: save-roundtrip.ts write <dir> | merge <dir> <out.json>');
    process.exit(2);
  }
}
