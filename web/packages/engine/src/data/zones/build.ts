// Build-time export of 40k/deployment_zones/*.json as DeploymentZoneData parses them.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseGodotJsonText } from '../../state/godot-json.ts';

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const dir = join(repoRoot, '40k/deployment_zones');
  const files: { [type: string]: unknown } = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const parsed = parseGodotJsonText(readFileSync(join(dir, f), 'utf8'));
    // A file that does not parse to a Dictionary behaves as missing ({}).
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) files[f.slice(0, -5)] = parsed;
  }
  return { 'zones-deployment.json': files };
}
