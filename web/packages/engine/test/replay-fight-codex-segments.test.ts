// Fight parity audit (.llm/fight-parity-audit.md): every FIGHT segment of the 14 recorded
// Orks / Custodes codex games (test/fixtures/replay/g*.json.gz: Ork and Custodes armies with
// their army rules, detachments, enhancements, stratagems and Fight On Death, as Godot played
// them), replayed through the ENGINE from Godot's state at its entry (src/replay/segments.ts,
// default segmentContext: recorded window decisions, Godot's seed counter), matches Godot at
// every hash point up to the exit. The faction fight rules that occurred in these games are
// the ones this pins; the audit lists which rules that covers.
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
const FILES = readdirSync(DIR).filter((f) => /^g\d+_.*\.json\.gz$/.test(f)).sort();

test('Orks / Custodes codex games: every FIGHT segment is exact to the exit', () => {
  assert.equal(FILES.length, 14, FILES.join(' '));
  let exact = 0;
  let total = 0;
  const notExact: string[] = [];
  for (const f of FILES) {
    const src = toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL(f, DIR))).toString('utf8')) as never, f);
    for (const r of replaySegments(src, Phase.FIGHT, { ctxFor: segmentContext, beforeAction: (s) => applyTokenLoadoutStamping(s) })) {
      total++;
      if (r.status === 'exact') exact++;
      else notExact.push(formatSegment(r));
    }
  }
  assert.equal(total, 140);
  assert.equal(exact, 140, notExact.join('\n'));
});
