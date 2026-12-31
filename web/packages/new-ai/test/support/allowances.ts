// What army rules, detachments, enhancements and stratagems allow beyond the core rules, for the referee. Every line was read on
// Wahapedia (wh40k11ed, Orks, Adeptus Custodes, Space Marines, 2026-12-31); the quote is the published effect.

/** What a unit may do that the core rules forbid, until the end of the turn. */
export interface Gives {
  /** "Your unit has MOBILE": through dense terrain (13.06). */
  mobile?: boolean;
  /** An advance move does not prevent a charge. */
  rush?: boolean;
  /** Its ranged attacks have [ASSAULT]. */
  assault?: boolean;
  /** A fall-back move does not prevent shooting. */
  backShoot?: boolean;
  /** A fall-back move does not prevent a charge. */
  backCharge?: boolean;
  /** Inches on M for this move. */
  plus?: number;
  /** On advance rolls. */
  advance?: number;
  /** On charge rolls. */
  charge?: number;
  /** The advance roll may be changed to a 6. */
  six?: boolean;
  /** Inches on the range of its ranged weapons. */
  range?: number;
  /** Its guns (excluding [BLAST]) have [CLOSE-QUARTERS]. */
  close?: boolean;
  /** Longest pile-in, longest consolidation move. */
  pile?: number;
  consolidate?: number;
}
interface Rule extends Gives { readonly in: string; /** One of these keywords; none: everyone. */ readonly who?: readonly string[] }
export interface Play extends Rule { readonly id: RegExp }

/** Stratagems (id as the game knows it), for the unit they are used on. */
export const PLAYS: readonly Play[] = [
  { id: /fungus.fuel/, in: 'War Horde', who: ['MOUNTED', 'VEHICLE'], plus: 2 }, // "Your unit has +2" M."
  { id: /ere_we_go/, in: 'Green Tide', who: ['BOYZ', 'BEAST SNAGGA BOYZ'], advance: 2 }, // "Your unit has +2 to advance rolls."
  { id: /stomping_juggernaut/, in: 'Dread Mob', who: ['WALKER'], mobile: true }, // "Your unit has MOBILE."
  { id: /dread_power/, in: 'Dread Mob', who: ['WALKER'] },
  { id: /unlimited_endurance/, in: 'Guardians of the Throne', rush: true }, // "That advance move does not prevent your unit from being eligible to declare a charge."
  { id: /preternatural_rapidity/, in: 'Dread Host', rush: true }, // the same
  { id: /unceasing_onslaught/, in: 'Might of the Moritoi', who: ['DREADNOUGHT'], rush: true, assault: true }, // the same, and ranged attacks have [ASSAULT]
  { id: /unstoppable_momentum/, in: 'Might of the Moritoi', who: ['DREADNOUGHT'], mobile: true }, // "Your unit has MOBILE."
  { id: /manoeuvre_and_fire/, in: 'Aquilan Shield', backShoot: true, backCharge: true }, // "That move does not prevent your unit from being eligible to shoot/declare a charge."
  { id: /spears_length/, in: 'Solar Watch', backShoot: true }, // "That fall-back move does not prevent your unit from being eligible to shoot."
  { id: /advanced_stabilisers/, in: 'Grav-Assault Force', assault: true }, // "Your unit's ranged attacks have [Assault]."
  { id: /lightning_wrath/, in: 'Dread Host', pile: 6 }, // "When making that pile-in move, your unit can move up to D3+3"."
  { id: /fury_of_the_emperor/, in: 'Lions of the Emperor', who: ['TERMINATOR'], charge: 2 }, // "Your unit has +2 to charge rolls."
  { id: /tactical_focus/, in: 'Tacticus Attack Force', who: ['TACTICUS'], consolidate: 6 }, // "When making that consolidation move, your unit can move up to D3+3""
  { id: /sudden_onslaught/, in: 'Stormlance Task Force', who: ['MOUNTED', 'SPEEDER'], six: true }, // "Your unit can change its advance rolls to a 6."
  { id: /upstoppable_advance/, in: 'Ironclad Champions', who: ['DREADNOUGHT'], mobile: true }, // "Your unit has MOBILE."
  { id: /ancient_fury/, in: "Medusa's Wrath", who: ['DREADNOUGHT'], plus: 1 }, // "+1" M."
  { id: /mobile_lethality/, in: 'Spearpoint Task Force', assault: true, backShoot: true }, // "Your unit's ranged attacks have [ASSAULT]."
  { id: /flawless_riders/, in: 'Spearpoint Task Force', who: ['MOUNTED'], mobile: true },
  { id: /no_barrier/, in: 'Wrath of the Doomed', who: ['DREADNOUGHT'], mobile: true },
  { id: /knights_of_iron/, in: 'Wrath of the Rock', who: ['RAVENWING'], mobile: true },
  { id: /fenrisian_ferocity/, in: 'Saga of the Great Wolf', who: ['MOUNTED', 'WALKER'], mobile: true },
  { id: /kraken_rounds/, in: 'Black Spear Task Force', who: ['KILL TEAM'], range: 6 }, // "Have +6" R."
  { id: /kraken_rounds/, in: 'Deathwatch Support', who: ['KILL TEAM'], range: 6 },
  { id: /point.blank_brutality/, in: 'Tacticus Firestorm Force', who: ['TACTICUS'], close: true }, // "Your unit's ranged attacks (excluding [Blast] attacks) have [Close-Quarters]"
  { id: /forged_in_fire/, in: "Forgefather's Seekers", close: true }, // "Your unit's Torrent weapons: Do not have [Blast]. Have [Close-Quarters]."
  { id: /devout_push/, in: 'Vow-sworn Crusaders', who: ['INFANTRY'], pile: 6, consolidate: 6 },
];

/** Detachment rules, for every unit of the kind, all game. */
export const ALWAYS: readonly Rule[] = [
  { in: 'Stormlance Task Force', who: ['MOUNTED', 'SPEEDER'], plus: 2 }, // Lightning-fast Strike: "Friendly ADEPTUS ASTARTES MOUNTED/SPEEDER units have +2" M."
  { in: 'Spearpoint Task Force', who: ['MOUNTED', 'SPEEDER'], advance: 1 }, // Storm-swift Onslaught: "+1 to advance rolls"
  { in: 'Terminator Storm Force', who: ['TERMINATOR'], charge: 1 }, // Death Blow: "+1 to charge rolls"
  { in: 'Kult of Speed', who: ['SPEED FREEKS'], rush: true, backCharge: true }, // Adrenaline Junkies: "That move does not prevent that unit from being eligible to declare a charge."
  { in: 'Taktikal Brigade', who: ['BOYZ', 'KOMMANDOS', 'STORMBOYZ'], backCharge: true }, // Suspiciously Well Organised
  { in: 'Solar Watch', who: ['ADEPTUS CUSTODES'], backCharge: true }, // Talon Sortie: "that fall-back move does not prevent that unit from being eligible to charge"
  { in: 'Blitz Brigade', who: ['WAGON'], six: true }, // "when selected to advance they can change advance rolls to a 6"
];

/** Enhancements that work for the whole unit of the model that has one. */
export const UPGRADES: readonly (Gives & { readonly name: RegExp })[] = [
  { name: /^follow me ladz$/i, plus: 2 }, // War Horde: "This unit has +2" M."
  { name: /^glory hog$/i, backCharge: true }, // Da Big Hunt
  { name: /^auric eagle$/i, advance: 1, charge: 1 }, // Solar Watch: "This unit has +1 to advance rolls and charge rolls."
  { name: /^anti-gravitic mobility$/i, backShoot: true }, // Grav-Assault Force
  { name: /^fervent exemplars$/i, charge: 1 }, // Marshal's Household
  { name: /^targetin.? squigs$/i, range: 3 }, // Shoota Boyz: "This unit's ranged attacks (excluding [Torrent] attacks) have +3\" R."
  { name: /^singular will$/i, consolidate: 6 }, // Inner Circle Task Force: "this unit can move up to D3+3""
  { name: /^unstoppable destroyer$/i, pile: 4, consolidate: 4 }, // Shadowkeepers: "This unit can move up to 4""
];

/** Enhancements with "In your first Movement phase, this unit can make an ingress move." */
export const EARLY = /^(impulsive recon|lightning descent|corporeum reliquary|hunter's instincts|thundercowl turbines|deathwing assault)$/i;
/** Enhancements on one model, for its own M: "This model has +2" M." */
export const OWN_LEGS = /^(cybork boosta|wolf-touched)$/i;
/** "one additional time per battle", for one doctrine or for any one of them. */
export const DOCTRINES: readonly { readonly in: string; readonly key?: string; readonly each?: boolean }[] = [
  { in: 'Gladius Task Force' }, // Codex Discipline: "You can select one combat doctrine one additional time per battle."
  { in: 'Assault Brethren', key: 'assault' },
  { in: 'Devastator Brethren', key: 'devastator' },
  { in: 'Tactical Brethren', key: 'tactical' },
  { in: 'Blade of Ultramar', each: true }, // Mastered Doctrines: "each one additional time per battle"
];
/** Enhancements that keep the tactical doctrine active for the unit ("in addition to any other combat doctrine"). */
export const ALWAYS_TACTICAL = /^(adept of the codex|tactical insight)$/i;

/** What the text of a unit's own datasheet abilities allows. "If ..." is not checked here: the result is the most it can be. */
export function printed(name: string, text: string): Gives & { early?: boolean; through?: boolean } {
  // army rules have conditions the referee follows itself
  if (/^(waaagh!|combat doctrines|martial ka'tah|leader|support)/i.test(name)) return {};
  const number = (re: RegExp): number | undefined => { const m = re.exec(text); return m ? Number(m[1]) : undefined; };
  const none = /advance(?: *(?:\/|or) *fall-back)? move does not prevent (?:this|that|your) unit from being eligible to ([^.]*)/i.exec(text)?.[1] ?? '';
  const back = /(?:advance *(?:\/|or) *)?fall-back move does not prevent (?:this|that|your) unit from being eligible to ([^.]*)/i.exec(text)?.[1] ?? '';
  return {
    plus: number(/(?:unit|model)[^.•]* has:?\s*(?:• *)?\+(\d+)" M\b/i),
    advance: number(/\+(\d+) to (?:charge rolls and )?advance rolls/i),
    charge: number(/\+(\d+) to (?:advance rolls and )?charge rolls/i),
    range: number(/ranged attacks have \+(\d+)" R\b/i),
    six: /change (?:that|its|this unit's|the|those) advance rolls? to a 6/i.test(text),
    rush: /charge/i.test(none),
    assault: /shoot/i.test(none) || /ranged attacks have[^.]*\[assault\]/i.test(text),
    backShoot: /shoot/i.test(back),
    backCharge: /charge/i.test(back),
    mobile: /\bMOBILE\b/.test(text),
    early: /first Movement phase, this unit can make an ingress move/i.test(text),
    through: /move through all types of model/i.test(text),
  };
}
