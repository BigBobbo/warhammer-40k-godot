// Mission card data (11e): PrimaryMissionData11e (40k/scripts/data/
// PrimaryMissionData11e.gd), SecondaryMissionData (SecondaryMissionData.gd, the
// 11e tactical deck) and MissionData (MissionData.gd, the base mission that
// MissionManager.initialize_mission reads), with their query APIs.
//
// Godot builds these tables in GDScript, so the shipped data
// (generated/missions-cards.json) is Godot's own post-load dump, exported by
// 40k/tools/parity/datagoldens/missions.gd. Edition 11 only: the 10e secondary
// deck (get_mission_ids_for_deck) and the 10e scoring/when_drawn blocks are
// not reachable through this API (decision 1). The UI text helpers
// (describe_rule, get_scoring_lines, get_mission_instructions, ...) are not
// ported: they produce panel text, not rules.

type Obj = { [k: string]: any };

/**
 * The card data the primaries come from (decision 8, .llm/web-migration-plan.md
 * §10): PrimaryMissionData11e cites 40kdc-data 1.0.19 (launch, effective
 * 2026-06-20). Meant for state `meta.card_data_version`.
 */
export const CARD_DATA_VERSION = '40kdc-1.0.19';

export interface MissionCardsData {
  primary: {
    MAX_PRIMARY_VP_11E: number;
    MAX_PRIMARY_VP_PER_TURN_11E: number;
    DISPOSITIONS: string[];
    DISPOSITION_NAMES: { [k: string]: string };
    /** "<deck>|<played_vs>" -> card, in Godot's insertion order */
    cards: { [key: string]: Obj };
  };
  secondary: {
    missions: { [id: string]: Obj };
    deck_11e: string[];
    fixed_eligible_11e: string[];
  };
  base: {
    MAX_PRIMARY_VP: number;
    MAX_COMBINED_VP: number;
    MISSION_TYPES: string[];
    missions: { [id: string]: Obj };
    implemented: string[];
  };
}

const deepCopy = <T>(v: T): T => structuredClone(v);
const has = (o: object, k: string): boolean => Object.hasOwn(o, k);

/** PrimaryMissionData11e public API. Returned cards are deep copies (duplicate(true)). */
export class PrimaryMissions {
  readonly d: MissionCardsData['primary'];
  constructor(data: MissionCardsData) {
    this.d = data.primary;
  }
  get DISPOSITIONS(): readonly string[] {
    return this.d.DISPOSITIONS;
  }
  /** get_card: own deck vs the opponent's disposition, or {}. */
  getCard(own: string, opponent: string): Obj {
    const k = `${own}|${opponent}`;
    return has(this.d.cards, k) ? deepCopy(this.d.cards[k]) : {};
  }
  getCardById(id: string): Obj {
    for (const k in this.d.cards) if (this.d.cards[k].id === id) return deepCopy(this.d.cards[k]);
    return {};
  }
  getAllCards(): Obj[] {
    return Object.values(this.d.cards).map(deepCopy);
  }
  isValidDisposition(d: string): boolean {
    return this.d.DISPOSITIONS.includes(d);
  }
  getDispositionName(d: string): string {
    return has(this.d.DISPOSITION_NAMES, d) ? this.d.DISPOSITION_NAMES[d] : d;
  }
  /** get_card_text */
  static cardText(card: Obj): string {
    return has(card, 'text') ? String(card.text) : '';
  }
}

/** SecondaryMissionData public API (11e). Like Godot, lookups return the stored dict (no copy). */
export class SecondaryMissions {
  readonly d: MissionCardsData['secondary'];
  constructor(data: MissionCardsData) {
    this.d = data.secondary;
  }
  getMissionById(id: string): Obj {
    return has(this.d.missions, id) ? this.d.missions[id] : {};
  }
  getMissionIdsForDeck11e(): string[] {
    return [...this.d.deck_11e];
  }
  getFixedEligible11e(): string[] {
    return [...this.d.fixed_eligible_11e];
  }
  /** get_scoring at edition 11: scoring_11e when present. */
  static getScoring(m: Obj): Obj {
    if (has(m, 'scoring_11e')) return m.scoring_11e;
    return has(m, 'scoring') ? m.scoring : {};
  }
  /** get_when_drawn at edition 11: when_drawn_11e when present. */
  static getWhenDrawn(m: Obj): Obj {
    if (has(m, 'when_drawn_11e')) return m.when_drawn_11e;
    return has(m, 'when_drawn') ? m.when_drawn : {};
  }
  getAllMissions(): { [id: string]: Obj } {
    return deepCopy(this.d.missions);
  }
  getMissionsByCategory(category: string): Obj[] {
    return Object.values(this.d.missions).filter((m) => m.category === category);
  }
}

/** MissionData public API (base missions). */
export class BaseMissions {
  readonly d: MissionCardsData['base'];
  constructor(data: MissionCardsData) {
    this.d = data.base;
  }
  /** get_mission: unknown ids fall back to take_and_hold (stored dict, no copy). */
  getMission(id: string): Obj {
    if (!has(this.d.missions, id)) return has(this.d.missions, 'take_and_hold') ? this.d.missions.take_and_hold : {};
    return this.d.missions[id];
  }
  getDisplayName(id: string): string {
    const m = has(this.d.missions, id) ? this.d.missions[id] : {};
    return has(m, 'name') ? m.name : id;
  }
  getAllMissionIds(): string[] {
    return Object.keys(this.d.missions);
  }
  getAllMissions(): { [id: string]: Obj } {
    return deepCopy(this.d.missions);
  }
  /** get_simple_missions: hold_objectives scoring and no special rules. */
  getSimpleMissions(): string[] {
    return Object.keys(this.d.missions).filter((id) => {
      const m = this.d.missions[id];
      return m.scoring_type === 'hold_objectives' && m.special_rules.length === 0;
    });
  }
  getImplementedMissionIds(): string[] {
    return [...this.d.implemented];
  }
  getDescription(id: string): string {
    const m = has(this.d.missions, id) ? this.d.missions[id] : {};
    return has(m, 'description') ? m.description : '';
  }
  hasSpecialRule(id: string, rule: string): boolean {
    const m = has(this.d.missions, id) ? this.d.missions[id] : {};
    return (has(m, 'special_rules') ? m.special_rules : []).includes(rule);
  }
  getMaxVp(id: string): number {
    const m = has(this.d.missions, id) ? this.d.missions[id] : {};
    return has(m, 'max_vp') ? m.max_vp : this.d.MAX_PRIMARY_VP;
  }
}
