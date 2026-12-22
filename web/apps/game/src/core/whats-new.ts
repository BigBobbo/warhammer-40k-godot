// Version + "What's New" (Godot: VersionInfo.gd + MainMenu._create_version_display):
// the newest release of 40k/data/version_history.json is the build's version; the
// menu shows its summary and changes, and after an update the releases the player
// has not seen yet (Settings.lastSeenVersion).

export interface Release {
  version: string;
  date: string;
  summary: string;
  changes: string[];
}

export interface VersionHistory {
  releases: Release[];
}

/** Semver compare ("1.227.1" vs "1.30.0"); non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The first `n` releases, cleaned (what the app bundles: not the whole 800 KB changelog). */
export function latestReleases(h: VersionHistory, n: number): Release[] {
  return (h.releases ?? []).slice(0, n).map((r) => ({
    version: String(r.version ?? ''),
    date: String(r.date ?? ''),
    summary: String(r.summary ?? ''),
    changes: Array.isArray(r.changes) ? r.changes.map(String) : [],
  }));
}

/** VersionInfo.get_version_badge: "v1.227.1 (2026-12-21)". */
export function versionBadge(releases: readonly Release[]): string {
  const r = releases[0];
  return r ? `v${r.version}${r.date ? ` (${r.date})` : ''}` : 'v?';
}

/** Releases newer than `lastSeen` ('' = first run: only the newest), newest first, at most `max`. */
export function unseenReleases(releases: readonly Release[], lastSeen: string, max = 5): Release[] {
  if (lastSeen === '') return releases.slice(0, 1);
  return releases.filter((r) => compareVersions(r.version, lastSeen) > 0).slice(0, max);
}
