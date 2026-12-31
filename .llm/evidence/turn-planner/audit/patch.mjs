import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
globalThis.__patched = 0;
registerHooks({ load(url, ctx, next) { const r = next(url, ctx);
  if (url.endsWith('/ai/src/phases/movement.ts')) { let s = r.source.toString(); const a = "const roPos = objectivePosById(c, snapshot, str(get(roMove, 'objective', '')));"; if (!s.includes(a)) throw new Error('patch target gone');
    globalThis.__patched++; return { ...r, source: s.replace(a, "const roPos = ((get(roMove, 'pos', null) as V | null) ?? objectivePosById(c, snapshot, str(get(roMove, 'objective', ''))));") }; }
  return r; } });
