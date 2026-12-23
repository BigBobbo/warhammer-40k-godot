// SCORING segments of the exporter 2.1.0 codex-free bundles (cf_*): every one
// enters by completing FIGHT from Godot's state, so the FIGHT members must be
// rebuilt first (segments.ts leaving-phase rebuild: FIGHT re-entered from
// Godot's state after its entry step). In 2.1.0 the action that completed
// CHARGE (e.g. a Heroic Intervention with its charge roll) is recorded after
// FIGHT's entry step, though Godot ran it, and its draws, before the entry: the
// re-entry starts at Godot's counter after the entry step minus the engine
// entry's own draws. Pinned: every FIGHT rebuild succeeds; every segment is
// exact except the stops other items own (listed with their owner).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { formatSegment, replaySegments, segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { Phase } from '../src/state/schema.ts';

const DIR = new URL('./fixtures/replay/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.startsWith('cf_') && f.endsWith('.json.gz')).sort();

/** Stops owned by other items: `${file prefix}#${segment}` -> the stop detail they must keep. */
const OTHERS: { [key: string]: RegExp } = {};
const AI4 = /AIPlayer\._on_secondary_requires_interaction/; // 4 AI (session AI4): the AI's secondary-mission interaction
const Y1_EXT = /extended hash \(board, managers\) after the action/; // END_SCORING extended hash (Y1 scoring)

test('cf 2.1.0 SCORING segments: the FIGHT members are rebuilt for every entry, and every other stop is another item\'s', () => {
  assert.ok(FILES.length >= 4, FILES.join(' '));
  let exact = 0;
  let total = 0;
  const other: string[] = [];
  for (const f of FILES) {
    const src = toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL(f, DIR))).toString('utf8')) as never, f);
    assert.equal(src.recordsPhaseCompletions, true, `${f}: an exporter 2.1.0 bundle`);
    for (const r of replaySegments(src, Phase.SCORING, { ctxFor: segmentContext, beforeAction: (s) => applyTokenLoadoutStamping(s) })) {
      total++;
      if (r.entry.fromPhase === Phase.FIGHT) assert.equal(r.leavingLocal, 'rebuilt', `${formatSegment(r)}: ${JSON.stringify(r.leavingLocalStop)}`);
      if (r.status === 'exact') {
        exact++;
        continue;
      }
      const detail = String(r.stop?.detail ?? '');
      const known = OTHERS[`${f}#${r.segment}`] ?? (AI4.test(detail) ? AI4 : Y1_EXT.test(detail) && r.stop?.actionType === 'END_SCORING' ? Y1_EXT : null);
      assert.ok(known !== null, formatSegment(r));
      other.push(formatSegment(r));
    }
  }
  // 24 / 40 before the 2.1.0 leading-completion counter (2026-12-22), 33 with it, 35 with
  // epic-bell cp3 (withGodotUnitOrder) + Y3's entry-window revert; the rest are AI4 stops.
  assert.ok(exact >= 35, `${exact} / ${total} exact; others:\n${other.join('\n')}`);
});
