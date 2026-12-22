// A rule the engine reached that belongs to a checklist item not ported yet
// (attachments/transports 2.5, movement 2.7, stratagem/event windows 2.8, a
// codex manager). Thrown instead of guessing, so a replay stops with a clear
// reason (replay/replayer.ts reports it as `unported_rule`) and a game that
// never needs the rule is unaffected.

export class UnportedRuleError extends Error {
  /** Checklist item that owns the rule, e.g. "2.5 attachments". */
  readonly item: string;
  /** The Godot function that would run here. */
  readonly site: string;

  constructor(item: string, site: string, detail = '') {
    super(`unported rule (${item}): ${site}${detail ? ` — ${detail}` : ''}`);
    this.name = 'UnportedRuleError';
    this.item = item;
    this.site = site;
  }
}

export function unported(item: string, site: string, detail = ''): never {
  throw new UnportedRuleError(item, site, detail);
}
