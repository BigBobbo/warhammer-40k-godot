// The player-side shooting e2e's coverage table (e2e/shooting.ts writes web/test-results/game-shooting/<device>/<scenario>/run.json):
// every Orks / Custodes faction stratagem whose timing is a shooting trigger, plus every card the runs were offered
// (ability cards, ka'tah, core), with where it was offered, whether it was used and its CP — per device.
//   node apps/game/e2e/shooting-report.ts [--md PATH]   (from web/)
/* eslint-disable @typescript-eslint/no-explicit-any -- run.json and the stratagem tables are untyped JSON */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const OUT = join(web, 'test-results', 'game-shooting');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const SHOOT_TRIGGERS = /shoot|enemy_unit_has_attacked|has_shot|targets_unit/;
const rows = (JSON.parse(readFileSync(join(web, 'packages/engine/src/data/generated/stratagems-faction.json'), 'utf8')).rows as any[])
  .filter((r) => (r.f === 'ORK' || r.f === 'AC') && SHOOT_TRIGGERS.test(String(r.s?.timing?.trigger ?? '')));
type Seen = { name: string; player: number; window: string; scenarios: Set<string>; used: Array<{ device: string; scenario: string; cp: [number, number]; unit: string }> };
const cards = new Map<string, Seen>();
const devices = existsSync(OUT) ? readdirSync(OUT).filter((d) => statSync(join(OUT, d)).isDirectory()) : [];
const extras: string[] = [];
for (const dev of devices) {
  for (const sc of readdirSync(join(OUT, dev))) {
    const f = join(OUT, dev, sc, 'run.json');
    if (!existsSync(f)) continue;
    const run = JSON.parse(readFileSync(f, 'utf8'));
    for (const [id, o] of run.offered as Array<[string, any]>) {
      const c = cards.get(id) ?? { name: o.name, player: o.player, window: o.window, scenarios: new Set(), used: [] };
      c.scenarios.add(sc);
      cards.set(id, c);
    }
    for (const u of run.used) cards.get(u.id)?.used.push({ device: dev, scenario: sc, cp: u.cp, unit: u.unit });
    extras.push(`| ${dev} | ${sc} | ${(run.dialogs as Array<[string, number]>).filter(([k]) => !k.startsWith('rm-') && k !== 'staged-seen').map(([k, n]) => `${k} ×${n}`).join(', ')} | ${(run.notes as string[]).filter((n) => !/left phase/.test(n)).join('; ').replace(/\|/g, '/') || '-'} |`);
  }
}
const lines: string[] = ['# Player-side shooting e2e (apps/game, hot-seat, Orks vs Custodes) — coverage', '', `devices: ${devices.join(', ')}`, '', '## Cards (offered in a prompt -> used by a real click -> CP spent)', '', '| card | player / window | scenarios | desktop | phone |', '|---|---|---|---|---|'];
const fmt = (c: Seen, dev: string): string => {
  if (!devices.includes(dev)) return 'not run';
  const u = c.used.filter((x) => x.device === dev);
  return u.length ? u.map((x) => `used (${x.unit}; CP ${x.cp[0]}→${x.cp[1]})`).join('; ') : c.scenarios.size ? 'offered' : '-';
};
for (const [id, c] of [...cards].sort((a, b) => a[1].name.localeCompare(b[1].name))) lines.push(`| ${c.name} \`${id}\` | P${c.player} ${c.window} | ${[...c.scenarios].join(', ')} | ${fmt(c, 'desktop')} | ${fmt(c, 'phone')} |`);
lines.push('', '## Orks / Custodes faction shooting stratagems never offered in these runs', '', '| card | detachment | trigger |', '|---|---|---|');
for (const r of rows) if (!cards.has(r.s.id)) lines.push(`| ${r.s.name} \`${r.s.id}\` | ${r.d} | ${r.s.timing?.trigger} (${r.s.timing?.turn}) |`);
lines.push('', '## Dialogs and notes per run', '', '| device | scenario | dialogs answered | notes |', '|---|---|---|---|', ...extras);
const md = arg('md', join(OUT, 'report.md'));
writeFileSync(md, lines.join('\n') + '\n');
process.stdout.write(`${md}\n`);
