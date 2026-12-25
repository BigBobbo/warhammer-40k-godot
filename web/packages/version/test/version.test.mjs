// @w40k/version reads the changelog head; the Vite plugin stubs the changelog to that one string in bundles
// (.llm/phase0-workspace-design.md §2.3, D5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '@w40k/version';
import { versionPlugin, buildVersion, VERSION_HISTORY } from '../../../tools/vite/version-plugin.mjs';

const head = JSON.parse(readFileSync(new URL('../../../../40k/data/version_history.json', import.meta.url), 'utf8')).releases[0].version;

test('APP_VERSION is the newest release in 40k/data/version_history.json', () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_VERSION, head);
});

test('versionPlugin replaces the changelog with {releases:[{version}]} and nothing else', () => {
  const p = versionPlugin();
  assert.equal(p.enforce, 'pre');
  assert.deepEqual(JSON.parse(p.load(VERSION_HISTORY)), { releases: [{ version: head }] });
  assert.deepEqual(JSON.parse(p.load(VERSION_HISTORY + '?import')), { releases: [{ version: head }] });
  assert.equal(p.load('/somewhere/else/version_history.json'), undefined);
});

test('W40K_VERSION_OVERRIDE sets the build version (release fixture only)', () => {
  const was = process.env.W40K_VERSION_OVERRIDE;
  process.env.W40K_VERSION_OVERRIDE = '9.9.9';
  try {
    assert.equal(buildVersion(), '9.9.9');
    assert.deepEqual(JSON.parse(versionPlugin().load(VERSION_HISTORY)), { releases: [{ version: '9.9.9' }] });
  } finally {
    if (was === undefined) delete process.env.W40K_VERSION_OVERRIDE; else process.env.W40K_VERSION_OVERRIDE = was;
  }
});
