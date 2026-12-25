// Edge-case .w40ksave files for the save parity oracle. The 828 real fixtures
// in 40k/ all load, so they never exercise the failure paths, the SAVE-18
// repairs, most migration branches or the odd value types. These cases do.
//
// They are generated (deterministically) from one small real fixture rather
// than committed. The Godot verdict for each one is in
// test/fixtures/godot-save-edge-goldens.json together with the sha256 of the
// exact bytes Godot loaded; save-parity.test.ts regenerates the bytes, checks
// the sha256, then compares the TS load with Godot's.
//
// Regenerate the Godot side (writes the files + manifest, then runs Godot):
//   node web/packages/engine/test/support/save-edge-cases.ts /abs/out/dir
//   godot --headless --path 40k -s tools/parity/export_save_goldens.gd -- \
//       --manifest=/abs/out/dir/manifest.json --out=/abs/out/edge.json

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Obj = { [key: string]: any };

export const EDGE_BASE = new URL('../../../../../40k/tests/saves/deployment_start.w40ksave', import.meta.url);

export interface EdgeCase {
  name: string;
  bytes: Uint8Array;
}

const enc = new TextEncoder();
const text = (s: string): Uint8Array => enc.encode(s);
const pretty = (o: unknown): string => JSON.stringify(o, null, '\t');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * gzip with stored (uncompressed) deflate blocks, mtime 0, OS 3: the same
 * bytes on every platform and zlib version, so the sha256 Godot recorded stays valid.
 */
export function storedGzip(data: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(10 + data.length + blocks * 5 + 8);
  out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3], 0);
  let o = 10;
  for (let b = 0; b < blocks; b++) {
    const start = b * 65535;
    const len = Math.min(65535, data.length - start);
    out[o++] = b === blocks - 1 ? 1 : 0;
    out[o++] = len & 0xff;
    out[o++] = len >>> 8;
    out[o++] = ~len & 0xff;
    out[o++] = (~len >>> 8) & 0xff;
    out.set(data.subarray(start, start + len), o);
    o += len;
  }
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  crc = (crc ^ 0xffffffff) >>> 0;
  const dv = new DataView(out.buffer);
  dv.setUint32(o, crc, true);
  dv.setUint32(o + 4, data.length >>> 0, true);
  return out;
}

function b64gzip(s: string): string {
  return Buffer.from(storedGzip(enc.encode(s))).toString('base64');
}

export function buildEdgeCases(baseText: string = readFileSync(EDGE_BASE, 'utf8')): EdgeCase[] {
  const base = (): Obj => JSON.parse(baseText);
  const at130 = (): Obj => {
    const d = base();
    d._serialization.version = '1.3.0';
    d.meta.version = '1.1.0';
    return d;
  };
  const cases: EdgeCase[] = [];
  const add = (name: string, s: string | Uint8Array): void => {
    cases.push({ name, bytes: typeof s === 'string' ? text(s) : s });
  };
  const addObj = (name: string, o: Obj): void => add(name, pretty(o));

  // ---- failures (StateSerializer.deserialize_game_state returns {})
  add('fail_empty_file', '');
  add('fail_not_json', '{ "meta": ');
  add('fail_json_array', '[1, 2, 3]');
  add('fail_corrupt_base64_not_gzip', 'QUJDREVGR0g=');
  add('fail_base64_bad_padding', 'QUJD====');
  add('fail_base64_with_newline', b64gzip(baseText) + '\n');
  {
    const d = base();
    delete d._serialization;
    addObj('fail_missing_serialization', d);
  }
  for (const v of ['0.9.0', '2.0.0', '1.0.5', '1.4.0', '']) {
    const d = base();
    d._serialization.version = v;
    addObj(`fail_version_${v === '' ? 'empty' : v.replaceAll('.', '_')}`, d);
  }
  for (const s of ['units', 'board', 'players', 'meta']) {
    const d = base();
    delete d[s];
    addObj(`fail_missing_${s}`, d);
  }
  {
    const d = base();
    delete d.meta.game_id;
    addObj('fail_missing_meta_game_id', d);
  }
  {
    const d = at130();
    d.units.unit_p1_1.owner = 3;
    addObj('fail_owner_3', d);
  }
  {
    const d = at130();
    d.units.unit_p1_1.owner = '1';
    addObj('fail_owner_string', d);
  }
  {
    const d = at130();
    d.units.unit_p1_1.status = 9;
    addObj('fail_status_9', d);
  }
  {
    const d = at130();
    d.units.unit_p1_1.models = [];
    addObj('fail_empty_models', d);
  }
  {
    const d = at130();
    delete d.units.unit_p1_1.models;
    addObj('fail_missing_models', d);
  }
  {
    const d = at130();
    d.units.unit_p1_1.meta = 'x';
    addObj('fail_meta_not_dict', d);
  }
  {
    const d = at130();
    d.units.unit_p1_1.models[1] = 'm2';
    addObj('fail_model_not_dict', d);
  }

  // ---- loads, plain and compressed
  add('ok_base_as_is', baseText);
  add('ok_base_compressed_small', b64gzip(baseText));
  add('ok_bom_plain', '\uFEFF' + baseText);
  add('ok_compact_json', JSON.stringify(base()));

  // ---- SAVE-18 repairs + int normalisation
  {
    const d = at130();
    const u = d.units.unit_p1_1;
    u.id = 'wrong_id';
    u.owner = 1.0;
    u.status = 2.7;
    u.meta.stats.move = -3;
    u.meta.stats.toughness = -0.5;
    u.meta.keywords = 'INFANTRY';
    u.meta.abilities = null;
    u.models[0].wounds = 0;
    u.models[0].current_wounds = 5;
    u.models[1].current_wounds = -2;
    u.models[1].alive = true;
    u.models[2].current_wounds = 2;
    u.models[2].alive = false;
    u.models[2].base_mm = 0.5;
    u.models[0].status_effects = {};
    delete u.models[1].current_wounds;
    u.embarked_in = 'ghost_transport';
    u.attached_to = 'ghost_bodyguard';
    u.attachment_data = { attached_characters: ['unit_p1_2', 'ghost', 7] };
    u.transport_data = { capacity: 10, capacity_keywords: [], embarked_units: ['unit_p2_1', 'nope'] };
    const u2 = d.units.unit_p1_2;
    u2.meta.model_profiles = { only_profile: { name: 'x' } };
    u2.models[0].model_type = '';
    u2.meta.keywords = ['VEHICLE'];
    u2.meta.weapons = [{ name: '' }, { type: 'Ranged' }];
    d.players['1'].cp = -4;
    d.players['2'].vp = -1.5;
    d.players['2'].secondary_vp = -2;
    d.meta.phase = 7.9;
    d.meta.turn_number = 2.2;
    d.meta.roll_off_winner = 1.0;
    addObj('ok_repairs_and_int_fields', d);
  }
  {
    const d = at130();
    const ids = Object.keys(d.units);
    // ids[0] = transport, ids[1] = bodyguard aboard it, ids[2] = its leader left outside (19.03 repair)
    const [tId, bgId, ldId] = ids;
    d.units[tId].transport_data = { capacity: 10, capacity_keywords: ['INFANTRY'], embarked_units: [bgId] };
    d.units[bgId].embarked_in = tId;
    d.units[ldId].attached_to = bgId;
    d.units[ldId].status = 0;
    d.units[ldId].models[0].position = { x: 100.5, y: 200.25 };
    addObj('ok_attached_leader_rides_with_bodyguard', d);
  }

  // ---- migrations
  {
    const d = base(); // 1.0.0
    delete d.meta.battle_round;
    d.meta.turn_number = 3;
    d.meta.phase = 7;
    delete d.factions;
    delete d.phase_log;
    delete d.history;
    delete d.players['1'].bonus_cp_gained_this_round;
    d.players['2'].primary_vp = 6;
    const u = d.units.unit_p1_1;
    u.meta.stats.invulnerable_save = 5;
    u.meta.stats.invuln = 4;
    u.meta.abilities = [{ name: 'Da Jump (Psychic)', description: 'x' }, { name: 'Ramshackle but Rugged' }, 'plain string ability'];
    const u2 = d.units.unit_p1_2;
    u2.meta.stats.invulnerable_save = 4;
    u2.meta.stats.invuln = 0;
    const u3 = d.units.unit_p2_1;
    u3.meta.stats.invulnerable_save = 0;
    u3.meta.stats.invuln = 5;
    const u4 = d.units.unit_p2_2;
    u4.meta.stats.invulnerable_save = 3;
    delete u4.meta.stats.invuln;
    addObj('ok_migrate_1_0_0_full_chain', d);
  }
  {
    const d = base();
    d.meta.phase = 0;
    delete d.meta.battle_round;
    addObj('ok_migrate_1_0_0_formations_phase', d);
  }
  {
    const d = base();
    d._serialization.version = '1.1.0';
    d.units.unit_p1_1.meta.stats.invulnerable_save = 6;
    d.units.unit_p1_1.meta.stats.invuln = 4;
    addObj('ok_migrate_1_1_0', d);
  }
  {
    const d = base();
    d._serialization.version = '1.2.0';
    d.units.unit_p1_1.meta.abilities = [{ name: 'Da Jump (Psychic)' }];
    d.units.unit_p1_1.meta.stats.invulnerable_save = 6; // not touched from 1.2.0 on
    addObj('ok_migrate_1_2_0', d);
  }

  // ---- load_from_snapshot side effects
  {
    const d = at130();
    d.meta.phase = 6; // COMMAND without command_start_resolved
    delete d.meta.formations_declared;
    d.history = [];
    for (let i = 0; i < 205; i++) {
      d.history.push({ phase: i % 7, actions: [{ type: 'X', _replay_diffs: [1], _ai_thinking_steps: ['s'], keep: i }, 'not a dict'] });
    }
    d.phase_log = [{ type: 'Y', _ai_decision_records: [1], _ai_thinking_context: {}, keep: true }];
    d.faction_ability_manager = {
      loot_objective: { '1': 'obj_alpha', '2': '' },
      bionik_workshop_results: {
        unit_p1_1: { combined_unit_id: 'unit_p1_2', bonus_type: 'plus_one_toughness' },
        ghost: { combined_unit_id: 'no_such_unit', bonus_type: 'x' },
        other: { combined_unit_id: '' },
      },
    };
    addObj('ok_load_from_snapshot_side_effects', d);
  }
  {
    const d = at130();
    d.board.terrain_layout = '';
    d.board.terrain_features = [
      {
        id: 't1',
        type: 'ruins',
        polygon: [{ x: 10.1, y: 20.2 }, { x: 30.3, y: 20.2 }, { x: 30.3, y: 40.4 }],
        position: { x: 20.123456789, y: 30.5 },
        size: { x: 20, y: 20 },
        rotation: 15,
        walls: [{ id: 'w1', start: { x: 0.1, y: 0.2 }, end: { x: 1.3, y: 2.4 }, blocks_los: true }, 'not a wall'],
      },
      { id: 't2', polygon: [], position: 'not a dict' },
      'not a feature',
    ];
    addObj('ok_terrain_dict_restore', d);
  }

  // ---- value types and number parsing
  {
    const d = at130();
    const m = d.units.unit_p1_1.models;
    m[0].position = { x: 0.1, y: 1e-7, _type: 'Vector2' };
    m[1].position = { x: 123.456789012345, y: -0.0, _type: 'Vector2' };
    m[2].position = '(120, 340)';
    d.board.extra_v3 = { x: 0.1, y: 0.2, z: 0.3, _type: 'Vector3' };
    d.board.extra_unknown = { _type: 'Color', r: 1, nested: { x: 1, _type: 'Vector2' } };
    d.board.extra_packed = { _type: 'PackedVector2Array', data: [{ x: 1.1, y: 2.2, _type: 'Vector2' }, { x: 3, y: 4 }] };
    d.board.extra_nested = [[{ x: 5.5, y: 6.6, _type: 'Vector2' }], { deep: { v: { x: 7, y: 8, _type: 'Vector2' } } }];
    d.board.int_like_keys = { '10': 'a', '2': 'b', '1': 'c', b: 'd', A: 'e', é: 'f', '😀': 'g', '': 'h' };
    d.board.strings = ['quote " back \\ slash', 'tab\tnl\ncr\r', 'ctl \u0001\u001f', 'emoji 😀', 'é ü ß', '\u2028'];
    d.board.numbers = '__NUMBERS__';
    d.meta.parity_probe = '__NUMBERS__';
    const numbers = [
      '0.1', '0.30000000000000004', '123.45678901234567', '1.7976931348623157e308', '5e-324', '2.2250738585072014e-308',
      '9007199254740993', '12345678901234567890', '1e23', '8.98846567431158e307', '1.00000000000000011102230246251565404236316680908203125',
      '-0.0', '-0', '0', '1E5', '1e-5', '-123.456e-3', '3.0', '100', '0.000001234567890123456789', '1234567.8901234567',
      '4.35', '2.675', '1.0000000000000002', '0.9999999999999999', '1.5e300', '33.333333333333336', '1792306598.05115',
    ];
    add('ok_value_types_and_numbers', pretty(d).replaceAll('"__NUMBERS__"', `[${numbers.join(', ')}]`));
  }

  return cases;
}

// CLI: write every case + a Godot manifest into the given directory.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outDir = process.argv[2];
  if (outDir === undefined) {
    console.error('usage: node test/support/save-edge-cases.ts /abs/out/dir');
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const files = buildEdgeCases().map((c) => {
    const path = join(outDir, `${c.name}.w40ksave`);
    writeFileSync(path, c.bytes);
    return { id: c.name, path };
  });
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ files }, null, 1));
  console.log(`wrote ${files.length} edge cases + manifest.json to ${outDir}`);
}
