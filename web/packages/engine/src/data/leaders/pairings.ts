// LeaderPairingsLoader (40k/autoloads/LeaderPairingsLoader.gd, issue #378):
// Wahapedia's canonical leader -> bodyguard pairings, keyed by datasheet id and
// translated to unit names with Datasheets.csv.
import { fileLines, stripEdges, toLower, toUpper } from '../godot-string.ts';

/** What LeaderPairingsLoader holds after _ready (its three maps and _loaded). */
export interface LeaderPairingsData {
  /** datasheet_id -> name */
  id_to_name: { [id: string]: string };
  /** lower-cased name -> datasheet_id (last row wins, first position kept) */
  name_to_id: { [name: string]: string };
  /** leader_id -> attached datasheet ids (no duplicates, file order) */
  leader_to_attached: { [id: string]: string[] };
  loaded: boolean;
}

/** LeaderPairingsLoader._load_csvs over the two files' text (null = file missing). */
export function parseLeaderPairings(datasheetsCsv: string | null, leaderCsv: string | null): LeaderPairingsData {
  const d: LeaderPairingsData = { id_to_name: {}, name_to_id: {}, leader_to_attached: {}, loaded: false };
  if (datasheetsCsv === null) return d;
  const rows = (text: string, f: (a: string, b: string) => void): void => {
    let headerSkipped = false;
    for (const line of fileLines(text)) {
      if (!headerSkipped) {
        headerSkipped = true;
        continue;
      }
      if (line === '') continue;
      const parts = line.split('|');
      if (parts.length < 2) continue;
      const a = stripEdges(parts[0]);
      const b = stripEdges(parts[1]);
      if (a === '' || b === '') continue;
      f(a, b);
    }
  };
  rows(datasheetsCsv, (id, name) => {
    d.id_to_name[id] = name;
    d.name_to_id[toLower(name)] = id;
  });
  if (leaderCsv === null) return d;
  rows(leaderCsv, (leader, attached) => {
    const list = (d.leader_to_attached[leader] ??= []);
    if (!list.includes(attached)) list.push(attached);
  });
  d.loaded = true;
  return d;
}

/** Query side of LeaderPairingsLoader over loaded data. */
export class LeaderPairings {
  readonly data: LeaderPairingsData;
  constructor(data: LeaderPairingsData) {
    this.data = data;
  }

  totalPairings(): number {
    let t = 0;
    for (const k in this.data.leader_to_attached) t += this.data.leader_to_attached[k].length;
    return t;
  }

  /** get_canonical_attached_names: bodyguard datasheet names for a leader name. */
  getCanonicalAttachedNames(leaderName: string): string[] {
    if (!this.data.loaded || leaderName === '') return [];
    const id = Object.hasOwn(this.data.name_to_id, toLower(leaderName)) ? this.data.name_to_id[toLower(leaderName)] : '';
    if (id === '') return [];
    const out: string[] = [];
    for (const aid of this.data.leader_to_attached[id] ?? []) {
      const n = Object.hasOwn(this.data.id_to_name, aid) ? this.data.id_to_name[aid] : '';
      if (n !== '') out.push(n);
    }
    return out;
  }

  /** get_canonical_can_lead_keywords: the same names upper-cased. */
  getCanonicalCanLeadKeywords(leaderName: string): string[] {
    return this.getCanonicalAttachedNames(leaderName).map(toUpper);
  }

  /** can_lead_canonical (case-insensitive name match). */
  canLeadCanonical(leaderName: string, bodyguardName: string): boolean {
    const b = toLower(bodyguardName);
    return this.getCanonicalAttachedNames(leaderName).some((n) => toLower(n) === b);
  }
}
