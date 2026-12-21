// DeploymentZoneData (40k/scripts/data/DeploymentZoneData.gd): deployment zones
// and objective markers per deployment type, from 40k/deployment_zones/*.json.
//
// Checklist 1.5 says "JSON only": every supported type has a JSON file, so the
// hardcoded fallbacks are unreachable except the one for an UNKNOWN type, which
// returns the hardcoded Hammer and Anvil (12" zones, not the JSON's 18"). That
// fallback is ported (DeploymentZoneData.gd:188-207, 345-378); the other four
// hardcoded layouts are not.
import { GodotVector2, GodotPackedVector2Array } from '../../state/schema.ts';

/** A deployment_zones/<type>.json file as Godot's JSON.parse returns it (numbers are floats). */
export interface DeploymentZoneFile {
  id?: string;
  name?: string;
  description?: string;
  zones?: Array<{ player: number; poly: Array<{ x: number; y: number }> }>;
  objectives?: Array<{ id: string; position?: number[]; radius_mm?: number; zone?: string }>;
  territories?: Array<{ player: number; poly: Array<{ x: number; y: number }> }>;
  [k: string]: unknown;
}

/** deployment type -> parsed file. A type without a (parseable) file is absent. */
export type DeploymentZoneFiles = { [type: string]: DeploymentZoneFile };

export const BOARD_WIDTH = 44.0;
export const BOARD_HEIGHT = 60.0;
/** Measurement.PX_PER_INCH */
const PX_PER_INCH = 40.0;

export const DEPLOYMENT_TYPES: readonly string[] = [
  'hammer_anvil',
  'dawn_of_war',
  'search_and_destroy',
  'sweeping_engagement',
  'crucible_of_battle',
  'tipping_point',
];

const HAMMER_ANVIL_ZONES = (): Array<{ player: number; poly: Array<{ x: number; y: number }> }> => [
  { player: 1, poly: [{ x: 0.0, y: 0.0 }, { x: 44.0, y: 0.0 }, { x: 44.0, y: 12.0 }, { x: 0.0, y: 12.0 }] },
  { player: 2, poly: [{ x: 0.0, y: 48.0 }, { x: 44.0, y: 48.0 }, { x: 44.0, y: 60.0 }, { x: 0.0, y: 60.0 }] },
];

const HAMMER_ANVIL_OBJECTIVES = (): ObjectiveInches[] => [
  { id: 'obj_center', position_inches: new GodotVector2(22.0, 30.0), radius_mm: 40, zone: 'no_mans_land' },
  { id: 'obj_nml_1', position_inches: new GodotVector2(10.0, 18.0), radius_mm: 40, zone: 'no_mans_land' },
  { id: 'obj_nml_2', position_inches: new GodotVector2(34.0, 42.0), radius_mm: 40, zone: 'no_mans_land' },
  { id: 'obj_home_1', position_inches: new GodotVector2(22.0, 6.0), radius_mm: 40, zone: 'player1' },
  { id: 'obj_home_2', position_inches: new GodotVector2(22.0, 54.0), radius_mm: 40, zone: 'player2' },
];

export interface ObjectiveInches {
  id: string;
  position_inches: GodotVector2;
  radius_mm: number;
  zone: string;
}

export interface ObjectivePx {
  id: string;
  position: GodotVector2;
  radius_mm: number;
  zone: string;
}

/** The static query API of DeploymentZoneData over the loaded files. */
export class DeploymentZones {
  readonly files: DeploymentZoneFiles;
  constructor(files: DeploymentZoneFiles) {
    this.files = files;
  }

  private json(type: string): DeploymentZoneFile {
    return Object.hasOwn(this.files, type) ? this.files[type] : {};
  }

  /** get_zones: the file's `zones` (as parsed), else the fallback. */
  getZones(type: string): Array<{ player: number; poly: Array<{ x: number; y: number }> }> {
    const j = this.json(type);
    if (Object.keys(j).length > 0 && 'zones' in j) return j.zones!;
    // Only the unknown-type fallback is reachable with the shipped files.
    return HAMMER_ANVIL_ZONES();
  }

  /** get_zones_px */
  getZonesPx(type: string): Array<{ player: number; poly: GodotPackedVector2Array }> {
    return this.getZones(type).map((z) => ({
      player: z.player,
      poly: new GodotPackedVector2Array(z.poly.map((p) => new GodotVector2(p.x * PX_PER_INCH, p.y * PX_PER_INCH))),
    }));
  }

  /** get_objectives (position_inches is a float32 Vector2). */
  getObjectives(type: string): ObjectiveInches[] {
    const j = this.json(type);
    if (Object.keys(j).length > 0 && 'objectives' in j) {
      return j.objectives!.map((o) => {
        const pos = 'position' in o ? o.position! : [0, 0];
        return {
          id: o.id,
          position_inches: new GodotVector2(pos[0], pos[1]),
          radius_mm: 'radius_mm' in o ? o.radius_mm! : 40,
          zone: 'zone' in o ? o.zone! : 'no_mans_land',
        };
      });
    }
    return HAMMER_ANVIL_OBJECTIVES();
  }

  /** get_objectives_px */
  getObjectivesPx(type: string): ObjectivePx[] {
    return this.getObjectives(type).map((o) => ({
      id: o.id,
      position: new GodotVector2(o.position_inches.x * PX_PER_INCH, o.position_inches.y * PX_PER_INCH),
      radius_mm: o.radius_mm,
      zone: o.zone,
    }));
  }

  /** get_display_name */
  getDisplayName(type: string): string {
    const j = this.json(type);
    if (Object.keys(j).length > 0 && 'name' in j) return j.name!;
    const names: { [k: string]: string } = {
      hammer_anvil: 'Hammer and Anvil',
      dawn_of_war: 'Dawn of War',
      search_and_destroy: 'Search and Destroy',
      sweeping_engagement: 'Sweeping Engagement',
      crucible_of_battle: 'Crucible of Battle',
    };
    return Object.hasOwn(names, type) ? names[type] : type;
  }
}
