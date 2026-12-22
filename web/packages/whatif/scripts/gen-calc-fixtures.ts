// Generates test/fixtures/calc-live-*.json.gz: live tables as the Combat Calc
// itself builds them, for the calc live-table -> engine state adapter tests
// (src/calc-table.ts). The calc's own code runs unmodified in Chromium, served
// over HTTP from the legacy tree (no import crosses a package boundary):
//   list text (the calc's test fixtures) -> importArmy + suggested attachments
//   -> armyToGame (the Godot army JSON the engine loads)
//   -> the roster-index -> game-unit-id map (rosterToGame keys units in roster order)
//   -> boardUnit + coherentFormation (models as the board draws them)
//   -> the arena's autoDeploy on the layout (token x, y, rot)
// and records, per side, exactly the CalcLiveTable input of src/calc-table.ts.
//
//   node scripts/gen-calc-fixtures.ts      (rewrites the fixtures; commit them)

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '../../../..');
const legacy = join(repo, 'server', 'public');
const lists = join(repo, 'server', 'tests', 'fixtures');
const out = resolve(here, '../test/fixtures');

const CASES = [
  { name: 'orks-vs-custodes', A: 'gw-orks-1000.txt', B: 'nr-custodes-1995.txt', layout: 'take_and_hold_mirror_1', seed: 7, round: 1, active: 'A' },
  { name: 'ironhands-vs-wolves', A: 'bcp-iron-hands-2000.txt', B: 'gw-space-wolves-2000.txt', layout: 'disruption_vs_disruption_1', seed: 3, round: 2, active: 'B' },
];

const TYPES: Record<string, string> = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  if (path === '/__gen.html') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><meta charset="utf-8"><title>gen</title>');
    return;
  }
  const file = join(legacy, path);
  if (!file.startsWith(legacy) || !existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as { port: number }).port;

interface Page {
  goto(u: string): Promise<unknown>;
  evaluate<T>(f: (a: unknown) => Promise<T>, a: unknown): Promise<T>;
  on(e: string, f: (m: { text(): string }) => void): void;
}
const { chromium } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => process.stdout.write(`[page error] ${e.text?.() ?? String(e)}\n`));
  await page.goto(`http://127.0.0.1:${port}/__gen.html`);
  for (const c of CASES) {
    const input = { ...c, textA: readFileSync(join(lists, c.A), 'utf8'), textB: readFileSync(join(lists, c.B), 'utf8') };
    const table = await page.evaluate(async (arg) => {
      const a = arg as typeof input;
      const A = await import('/calc/adapter.mjs' as string);
      const B = await import('/calc/board.mjs' as string);
      const AR = await import('/calc/arena.mjs' as string);
      const day = new Date(2026, 0, 1);
      const load = (text: string) => {
        const army = A.importArmy(text);
        A.setAttachments(army, A.suggestAttachments(army));
        return army;
      };
      // rosterToGame keys units in roster order and skips the ones it cannot resolve: replay it on growing prefixes.
      const gameIds = (army: { roster: { units: unknown[] } }) => {
        const ids: Record<number, string> = {};
        let prev = new Set<string>();
        for (let i = 0; i < army.roster.units.length; i++) {
          const g = A.armyToGame({ ...army, roster: { ...army.roster, units: army.roster.units.slice(0, i + 1) } }, day).game;
          const keys = Object.keys(g.units);
          const fresh = keys.filter((k) => !prev.has(k));
          if (fresh.length === 1) ids[i] = fresh[0];
          prev = new Set(keys);
        }
        return ids;
      };
      const layout = B.LAYOUTS.find((l: { id: string }) => l.id === a.layout);
      const dep = B.DEPLOYMENTS[layout.deployment];
      const zoneA = 1;
      const pick = (list: Array<{ player: number; poly: unknown }>, X: string) => list?.find((z) => z.player === (X === 'A' ? zoneA : 3 - zoneA))?.poly ?? null;
      const geo = { zones: { A: pick(dep.zones, 'A'), B: pick(dep.zones, 'B') }, pieces: layout.pieces, objectives: layout.objectives };
      const sides = new Map(B.objectiveSides(layout, dep, zoneA).map((o: { id: string }) => [o.id, o]));
      const objs = layout.objectives.map((o: { id: string }) => ({ ...o, ...(sides.get(o.id) ?? {}) }));
      let s = a.seed >>> 0;
      const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
      const out: Record<string, unknown> = { layout: a.layout, deployment: layout.deployment, round: a.round, active: a.active, tokens: {}, sides: {} };
      for (const [X, text] of [['A', a.textA], ['B', a.textB]] as const) {
        const army = load(text);
        const ids = gameIds(army);
        const game = A.armyToGame(army, day).game;
        const units = army.units.map((cu: { key: string; members: Array<{ index: number; role: string; dcUnit: { name: string }; ru: { model_count?: number } }> }) => ({
          key: cu.key,
          members: cu.members.map((m) => ({ gameId: ids[m.index] ?? null, name: m.dcUnit.name, leader: m.role === 'leader', models: m.ru.model_count ?? 1 })),
        }));
        const tableUnits = army.units.map((cu: { key: string; points?: number }) => {
          const bu = A.boardUnit(cu, army);
          return { key: `${X}:${cu.key}`, models: B.coherentFormation(bu.members), points: cu.points ?? 0, oc: bu.members.reduce((n: number, m: { oc?: number; count: number }) => n + (m.oc || 0) * m.count, 0) };
        });
        const placed = AR.autoDeploy(tableUnits, X, { geo, objs }, rnd);
        for (const p of placed) {
          (out.tokens as Record<string, unknown>)[p.key] = {
            x: p.x,
            y: p.y,
            rot: p.rot ?? 0,
            models: p.models.map((m: { dx: number; dy: number; label: string; leader: boolean; rot?: number }) => ({ dx: m.dx, dy: m.dy, label: m.label, leader: !!m.leader, rot: m.rot ?? 0 })),
          };
        }
        (out.sides as Record<string, unknown>)[X] = { player: X === 'A' ? 1 : 2, army: game, units, zone: geo.zones[X as 'A' | 'B'] };
      }
      return out;
    }, input);
    const file = join(out, `calc-live-${c.name}.json.gz`);
    writeFileSync(file, gzipSync(JSON.stringify(table)));
    const t = table as { tokens: object; sides: Record<string, { units: unknown[] }> };
    process.stdout.write(`${file}: ${Object.keys(t.tokens).length} tokens, units A ${t.sides.A.units.length} B ${t.sides.B.units.length}\n`);
  }
} finally {
  await browser.close();
  server.close();
}
