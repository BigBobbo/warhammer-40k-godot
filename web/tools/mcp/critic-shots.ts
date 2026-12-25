// LLM critic screenshots on the web game (critic.py collect --runner node; the port of
// shot_prep.gd + capture_screenshot + the crop in critic.py take_shots, .llm/critic-web-port.md).
//
//   node tools/mcp/critic-shots.ts <run-dir> <user-dir>
//
// For every bundle in <run-dir>/bundles.jsonl whose position critic-collect.ts saved in <user-dir>
// (<id>.w40ksave + <id>.decision.json): the web game app (the w40k-game MCP server's build, with
// window.__game) loads the save as a generated scenario (?scenario=critic_<id>); the K card's board
// overlay for the captured decision (@w40k/board/suggest suggestionOverlaySvg: cyan SUGGESTED rings,
// red TARGET rings + dashed lines, ghost bases on dashed paths, the GOAL marker) is drawn into the
// board; then two screenshots under <run-dir>/shots/:
//   <id>_board.png  the whole board (pixel = board inches x board_px_per_inch, origin top-left)
//   <id>_zoom.png   a close-up of the actor, its targets, the planned destinations and the goal
// and the bundle gets shots: {board, zoom, board_px_per_inch} (paths relative to the run dir), as
// Godot's take_shots returns. SKIP_BUILD=1 reuses the last game build.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { chromium } from 'playwright';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { overlayModel, suggestionOverlaySvg } from '@w40k/board/suggest';
import { chromiumExecutable, startGamePreview } from './game-preview.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped bundle / decision / state JSON
type Dict = { [k: string]: any };

const [runDir, userDir] = process.argv.slice(2);
if (!runDir || !userDir) {
  console.error('usage: critic-shots.ts <run-dir> <user-dir>');
  process.exit(2);
}
const bundlesPath = join(runDir, 'bundles.jsonl');
const bundles = readFileSync(bundlesPath, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Dict);
const shotsDir = join(runDir, 'shots');
const scenDir = join(userDir, 'scenarios');
mkdirSync(shotsDir, { recursive: true });
mkdirSync(scenDir, { recursive: true });
const DSF = 2;
const PAD_IN = 6; // inches around the zoom's points
const MIN_ZOOM_IN = 18;

const server = await startGamePreview({ port: Number(process.env.W40K_CRITIC_SHOTS_PORT ?? 5186), skipBuild: process.env.SKIP_BUILD === '1', scenarioDirs: [scenDir], fixtureDirs: [userDir], log: (m) => console.log(`[critic-shots] ${m}`) });
const browser = await chromium.launch({ executablePath: chromiumExecutable() ?? undefined });
const context = await browser.newContext({ viewport: { width: 1500, height: 1700 }, deviceScaleFactor: DSF });
let done = 0;
try {
  for (const b of bundles) {
    const id = String(b.id ?? '');
    const savePath = join(userDir, `${id}.w40ksave`);
    const decPath = join(userDir, `${id}.decision.json`);
    if (id === '' || !existsSync(savePath) || !existsSync(decPath)) continue;
    const loaded = loadSave(readFileSync(savePath, 'utf8'), { codec: nodeGzipCodec });
    if (!loaded.ok) {
      console.log(`  ${id}: save did not load: ${String((loaded as Dict).error)}`);
      continue;
    }
    const state = loaded.state as unknown as Dict;
    const decision = (JSON.parse(readFileSync(decPath, 'utf8')) as Dict).decision as Dict;
    const svg = suggestionOverlaySvg(state, decision);
    writeFileSync(join(scenDir, `critic_${id}.json`), JSON.stringify({ id: `critic_${id}`, fixture: id, description: `LLM critic position ${id}`, steps: [] }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(`${server.url}?scenario=critic_${encodeURIComponent(id)}`);
      await page.waitForSelector('#app[data-ready="true"]', { timeout: 60000 });
      // Hot-seat: a position on Player 2's move opens with the "Pass the device" cover.
      const handoff = page.locator('#handoff button[data-act="handoff"]');
      if (await handoff.count() > 0) {
        await handoff.click();
        await page.waitForSelector('#handoff', { state: 'detached', timeout: 10000 });
      }
      const geo = await page.evaluate((overlay: string) => {
        const err = document.getElementById('boot-error');
        if (err && !err.hidden) return { error: err.textContent ?? 'boot failed' };
        const el = document.querySelector('#board-host svg.w40k-board') as SVGSVGElement | null;
        if (!el) return { error: 'no board svg' };
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'llm-critic-overlay');
        g.innerHTML = overlay;
        el.appendChild(g);
        const vb = el.viewBox.baseVal;
        const m = el.getScreenCTM();
        if (!m) return { error: 'no screen CTM' };
        return { x: m.e + vb.x * m.a, y: m.f + vb.y * m.d, w: vb.width * m.a, h: vb.height * m.d, scale: m.a, vbw: vb.width, vbh: vb.height };
      }, svg);
      if ('error' in geo) throw new Error(String(geo.error));
      const shots: Dict = {};
      const boardFile = join(shotsDir, `${id}_board.png`);
      await page.screenshot({ path: boardFile, clip: { x: geo.x, y: geo.y, width: geo.w, height: geo.h } });
      shots.board = relative(runDir, boardFile);
      shots.board_px_per_inch = Number((geo.scale * 40 * DSF).toFixed(3));
      // The zoom: the actor's and targets' models, planned destinations and the goal, padded.
      const om = overlayModel(state, decision);
      const pts: Array<{ x: number; y: number }> = [];
      for (const uid of [...om.actors, ...om.targets]) {
        for (const mm of (state.units?.[uid]?.models ?? []) as Dict[]) {
          const p = mm.position;
          if (mm.alive !== false && p != null) pts.push({ x: Number(p.x ?? p[0]), y: Number(p.y ?? p[1]) });
        }
      }
      for (const mv of om.moves) pts.push(mv.to);
      if (om.goal) pts.push(om.goal.point);
      if (pts.length > 0) {
        const pad = PAD_IN * 40;
        let x0 = Math.min(...pts.map((p) => p.x)) - pad, x1 = Math.max(...pts.map((p) => p.x)) + pad;
        let y0 = Math.min(...pts.map((p) => p.y)) - pad, y1 = Math.max(...pts.map((p) => p.y)) + pad;
        const grow = (a: number, b: number): [number, number] => {
          const need = MIN_ZOOM_IN * 40 - (b - a);
          return need > 0 ? [a - need / 2, b + need / 2] : [a, b];
        };
        [x0, x1] = grow(x0, x1);
        [y0, y1] = grow(y0, y1);
        x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(geo.vbw, x1); y1 = Math.min(geo.vbh, y1);
        if (x1 - x0 < geo.vbw * 0.9 || y1 - y0 < geo.vbh * 0.9) {
          const zoomFile = join(shotsDir, `${id}_zoom.png`);
          await page.screenshot({ path: zoomFile, clip: { x: geo.x + x0 * geo.scale, y: geo.y + y0 * geo.scale, width: (x1 - x0) * geo.scale, height: (y1 - y0) * geo.scale } });
          shots.zoom = relative(runDir, zoomFile);
        }
      }
      if (errors.length > 0) console.log(`  ${id}: page errors: ${errors.join(' | ').slice(0, 300)}`);
      b.shots = shots;
      done += 1;
      console.log(`  shots ${id}: ${Object.keys(shots).filter((k) => k !== 'board_px_per_inch').join(', ')}`);
    } catch (e) {
      console.log(`  screenshot failed (${id}): ${(e as Error).message}`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(bundlesPath, bundles.map((b) => `${JSON.stringify(b)}\n`).join(''));
console.log(`SHOTS ${done}/${bundles.length}`);
