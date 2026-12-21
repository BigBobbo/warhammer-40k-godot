// Crafted diff cases for the applier's edge semantics (GameState.apply_state_changes).
// Godot runs every case through its real applier
// (40k/tools/parity/export_diff_semantics.gd); the verdicts are committed as
// test/fixtures/godot-diff-semantics.json and checked by test/diff-goldens.test.ts.
//
// Regenerate (repo root, PATH="$HOME/bin:$PATH"):
//   node web/packages/engine/test/support/diff-semantics-cases.ts > /abs/cases.json
//   (cd 40k && godot --headless --path . -s tools/parity/export_diff_semantics.gd -- --cases=/abs/cases.json \
//       --out=$PWD/../web/packages/engine/test/fixtures/godot-diff-semantics.json)
//
// Values use the .w40ksave encoding for Godot types ({"_type": "Vector2", ...}).

export interface DiffCase {
  name: string;
  state: { [key: string]: unknown };
  changes: unknown[];
}

const v2 = (x: number, y: number) => ({ _type: 'Vector2', x, y });

function base(): { [key: string]: unknown } {
  return {
    meta: { phase: 7, active_player: 1, battle_round: 1, tags: ['a', 'b'] },
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 2, vp: 0 } },
    units: {
      U_A: {
        owner: 1,
        flags: { moved: true, '7': 'seven' },
        models: [
          { id: 'm1', position: { x: 10, y: 20 }, alive: true },
          { id: 'm2', position: v2(30.5, 40.25), alive: true },
        ],
      },
    },
    board: { objectives: [{ id: 'o1', position: v2(1, 2) }], label: 'txt', poly: { _type: 'PackedVector2Array', data: [v2(0, 0), v2(1, 1)] } },
    list: [[1, 2], [3]],
  };
}

export function buildDiffCases(): DiffCase[] {
  const c = (name: string, changes: unknown[], state = base()): DiffCase => ({ name, state, changes });
  return [
    c('set_existing_key', [{ op: 'set', path: 'meta.phase', value: 8 }]),
    c('set_creates_parents', [{ op: 'set', path: 'units.U_B.flags.x', value: 1 }]),
    c('set_int_like_dict_key', [{ op: 'set', path: 'players.2.cp', value: 9 }]),
    c('set_int_like_missing_dict_key_creates', [{ op: 'set', path: 'players.3.cp', value: 1 }]),
    c('set_array_index', [{ op: 'set', path: 'units.U_A.models.1.alive', value: false }]),
    c('set_array_final_index', [{ op: 'set', path: 'meta.tags.1', value: 'z' }]),
    c('set_array_out_of_range_intermediate', [{ op: 'set', path: 'units.U_A.models.5.alive', value: false }, { op: 'set', path: 'meta.phase', value: 9 }]),
    c('set_array_out_of_range_final', [{ op: 'set', path: 'meta.tags.2', value: 'c' }]),
    c('set_array_negative_index', [{ op: 'set', path: 'meta.tags.-1', value: 'c' }]),
    c('set_array_signed_and_padded_indices', [{ op: 'set', path: 'meta.tags.+1', value: 'p' }, { op: 'set', path: 'meta.tags.-0', value: 'n' }, { op: 'set', path: 'list.00.01', value: 7 }]),
    c('set_array_non_int_key', [{ op: 'set', path: 'meta.tags.x', value: 1 }]),
    c('set_through_string', [{ op: 'set', path: 'board.label.x', value: 1 }]),
    c('set_through_vector2', [{ op: 'set', path: 'units.U_A.models.1.position.x', value: 5 }]),
    c('set_through_packed_array', [{ op: 'set', path: 'board.poly.0', value: v2(9, 9) }]),
    c('set_vector2_value', [{ op: 'set', path: 'units.U_A.models.0.position', value: v2(0.1, 0.2) }]),
    c('set_dict_value', [{ op: 'set', path: 'units.U_A.flags', value: { a: [1, { b: 2 }] } }]),
    c('set_null_value', [{ op: 'set', path: 'units.U_A.flags.moved', value: null }]),
    c('set_empty_path', [{ op: 'set', path: '', value: 1 }]),
    c('set_trailing_dot', [{ op: 'set', path: 'meta.', value: 1 }]),
    c('set_top_level_new', [{ op: 'set', path: 'phase_state', value: { x: 1 } }]),
    c('add_append', [{ op: 'add', path: 'meta.tags', value: 'c' }]),
    c('add_nested_array', [{ op: 'add', path: 'list.1', value: 4 }]),
    c('add_through_int_like_dict_key_is_noop', [{ op: 'add', path: 'units.U_A.flags.7', value: 1 }, { op: 'add', path: 'players.1.cp', value: 1 }]),
    c('add_missing_path_is_noop', [{ op: 'add', path: 'meta.nope', value: 1 }]),
    c('add_to_dict_is_noop', [{ op: 'add', path: 'meta', value: 1 }]),
    c('remove_property', [{ op: 'remove', path: 'units.U_A.flags.moved' }]),
    c('remove_int_like_final_dict_key', [{ op: 'remove', path: 'units.U_A.flags.7' }]),
    c('remove_through_int_like_dict_key_is_noop', [{ op: 'remove', path: 'players.1.cp' }]),
    c('remove_missing_is_noop', [{ op: 'remove', path: 'units.U_A.flags.nope' }, { op: 'remove', path: 'nope.x' }]),
    c('remove_array_element_by_path_is_noop', [{ op: 'remove', path: 'meta.tags.0' }]),
    c('remove_index', [{ op: 'remove', path: 'meta.tags', index: 0 }]),
    c('remove_index_float', [{ op: 'remove', path: 'meta.tags', index: 1.0 }]),
    c('remove_index_out_of_range', [{ op: 'remove', path: 'meta.tags', index: 2 }, { op: 'remove', path: 'meta.tags', index: -1 }]),
    c('remove_index_nested', [{ op: 'remove', path: 'units.U_A.models', index: 0 }]),
    c('remove_index_on_dict_is_noop', [{ op: 'remove', path: 'meta', index: 0 }]),
    c('unknown_op_skipped', [{ op: 'append', path: 'meta.tags', value: 'x' }, { op: 'set', path: 'meta.phase', value: 10 }]),
    c('order_matters', [{ op: 'set', path: 'meta.x', value: 1 }, { op: 'remove', path: 'meta.x' }, { op: 'set', path: 'meta.y', value: 2 }]),
    c('key_order_after_remove_and_set', [{ op: 'remove', path: 'meta.phase' }, { op: 'set', path: 'meta.phase', value: 7 }]),
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stdout.write(JSON.stringify({ format: 'w40k-diff-semantics-cases', cases: buildDiffCases() }));
}
