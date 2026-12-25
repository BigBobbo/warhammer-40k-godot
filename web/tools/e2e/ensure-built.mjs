#!/usr/bin/env node
// Build web/dist if it is stale, then return (Phase 0, .llm/phase0-workspace-design.md §3.2, §5.5).
//
// An ENTRY POINT: run it (`node tools/e2e/ensure-built.mjs && node apps/…/e2e/x.mjs`, the npm e2e scripts) or
// import it (`await import('../../web/tools/e2e/ensure-built.mjs')`, the Godot-run builder e2e stubs); importing it
// builds. Library code (harness.mjs, startRelay) must import build-stamp.mjs instead, which builds nothing by itself.
// Builtins only (A17). `--force` rebuilds even when the stamp is current. `--record` builds nothing and records
// the current inputs as built (CI's build job, right after its own `npm run build` and release fixture, so the e2e
// jobs that download its web/dist do not rebuild).
import { ensureBuilt, recordStamp } from './build-stamp.mjs';

try {
  if (process.argv.includes('--record')) recordStamp();
  else ensureBuilt({ force: process.argv.includes('--force') });
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
