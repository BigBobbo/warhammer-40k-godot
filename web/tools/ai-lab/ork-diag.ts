// Where a seat's units are, turn by turn: reserve / dead / on an objective / off it, and the OC balance per objective.
// node ork-diag.ts <orkSeat 1|2> <seed> <disposition,disposition> <layout> [rules profile]   (prints one JSON object; the game plays as in the bench)
import { parseBenchArgs, playBenchGame } from './bench.ts';
import { getLevelOfControl } from '../../packages/engine/src/missions/oc.ts';
import { stateTerrainPieces } from '../../packages/engine/src/missions/util.ts'; import { stateObjectives } from '../../packages/engine/src/missions/objectives.ts';
type D={[k:string]:any}; // eslint-disable-line @typescript-eslint/no-explicit-any -- game state JSON
const [seat,seed,disp,layout,rules]=process.argv.slice(2) as string[];
const ork=Number(seat); const fx=ork===1?'asym_orks_custodes_2000_predeploy':'asym_2000_predeploy';
const a=parseBenchArgs(['--ai-benchmark',`--bench-fixture=${fx}`,`--bench-seed=${seed}`,'--bench-11e',`--bench-dispositions=${disp}`,`--bench-layout=${layout}`,`--bench-rules-profile=${rules??'fixed'}`]);
let last='';const rows:D[]=[];let prev:D|null=null;
const snap=(s:D,drv:D)=>{const f=stateTerrainPieces(s),objs=stateObjectives(s) as D[];const eng=drv.c?.engine??drv.engine??drv.opts?.engine;
 const o:D={};for(const ob of objs)o[ob.id]=getLevelOfControl(ob,s,eng,f);
 const us:D={};for(const u of Object.values<D>(s.units)){const al=u.models.filter((m:D)=>m.alive!==false);
  let near=1e9;for(const m of al)if(m.position)for(const ob of objs){const p=ob.position;near=Math.min(near,Math.hypot(m.position.x-p.x,m.position.y-p.y)/40);}
  let on='';if(al.length)for(const ob of objs){const L=getLevelOfControl(ob,s,eng,f,{[u.id]:u});if((L as D)[u.owner]>0)on=ob.id;}
  us[u.id]={n:u.meta.name,ow:u.owner,al:al.length,st:u.status,near:Math.round(near),on,pts:u.meta.points,sh:!!u.flags?.battle_shocked,att:u.attached_to??null,emb:u.embarked_in??null};}
 return {r:s.meta.battle_round,p:s.meta.active_player,o,us};};
const g=playBenchGame(a,{log:()=>{},beforeStep:(s:D,d:D)=>{const k=`${s.meta.battle_round}/${s.meta.active_player}`;const ph=s.meta.phase;
 if(k!==last){if(prev)rows.push(prev);last=k;} if(ph>=6||true)prev=snap(s,d);}} as any); // eslint-disable-line @typescript-eslint/no-explicit-any -- log-only hooks
if(prev)rows.push(prev);
console.log(JSON.stringify({seat:ork,seed,disp,layout,status:g.result.status,note:g.result.note,vp:g.result.vp,rows}));
