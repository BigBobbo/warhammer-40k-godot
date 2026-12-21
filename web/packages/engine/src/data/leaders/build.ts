// Build-time export of LeaderPairingsLoader's tables (see ../build.ts).
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseLeaderPairings } from './pairings.ts';

const read = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf8') : null);

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const data = join(repoRoot, '40k/data');
  return {
    'leaders-pairings.json': parseLeaderPairings(read(join(data, 'Datasheets.csv')), read(join(data, 'Datasheets_leader.csv'))),
  };
}
