// Vite plugin for the what-if demo (dev server and preview): serves
//   /engine-data/<file>          the engine's generated data (src/data/generated), which the
//                                40k scenario's workers load with loadEngineData;
//   /whatif-fixtures/<name>.json the Combat Calc live tables of test/fixtures (gunzipped);
//   /ai-data/ai-data.json        @w40k/ai's generated AI data (the AI policy in the workers).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const generated = resolve(here, '../../engine/src/data/generated');
const fixtures = resolve(here, '../test/fixtures');
const aiGenerated = resolve(here, '../../ai/src/data/generated');

type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };
type Server = { middlewares: { use(fn: (req: Req, res: Res, next: () => void) => void): void } };

function handler(req: Req, res: Res, next: () => void): void {
  const url = (req.url ?? '').split('?')[0];
  let m = /^\/engine-data\/([\w.-]+\.json)$/.exec(url);
  if (m) {
    const file = join(generated, m[1]);
    if (!existsSync(file)) {
      res.statusCode = 404;
      res.end('');
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(readFileSync(file, 'utf8'));
    return;
  }
  if (url === '/ai-data/ai-data.json') {
    const file = join(aiGenerated, 'ai-data.json');
    if (!existsSync(file)) {
      res.statusCode = 404;
      res.end('');
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(readFileSync(file, 'utf8'));
    return;
  }
  m = /^\/whatif-fixtures\/(calc-live-[\w-]+)\.json$/.exec(url);
  if (m) {
    const file = join(fixtures, `${m[1]}.json.gz`);
    if (!existsSync(file)) {
      res.statusCode = 404;
      res.end('');
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(gunzipSync(readFileSync(file)));
    return;
  }
  next();
}

export const demoDataPlugin = {
  name: 'whatif-demo-data',
  configureServer(server: Server) {
    server.middlewares.use(handler);
  },
  configurePreviewServer(server: Server) {
    server.middlewares.use(handler);
  },
};
