const W=new URL('../../../../web/packages/engine/src/', import.meta.url).pathname;
const g=await import(W+'phases/movement/geometry.ts');
export const {checkDenseTerrainGate,positionOverlapsOtherModels,positionOutsideBoardBounds,overlapsWallAt,isPositionInEngagementRange,terrainRuleKeywords,isUnitEngagedMp:unitIsEngaged}=g;
import {readFileSync} from 'node:fs';
const src=readFileSync(W+'phases/movement/geometry.ts','utf8');
const rel=(n)=>{const m=src.match(new RegExp('import[^;]*\\b'+n+'\\b[^;]*from \'([^\']+)\''));return m[1]};
const res=(p)=>p.startsWith('.')?new URL(p,'file://'+W+'phases/movement/').href:p;
export const {modelsOverlapPx}=await import(res(rel('modelsOverlapPx')));
export const {checkUnitCoherency}=await import(res(rel('checkUnitCoherency')));
