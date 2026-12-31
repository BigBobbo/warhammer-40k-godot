import { readFileSync } from 'node:fs';
import { deserialize } from 'node:v8';
import { runPlayout } from '@w40k/sim';
import { nodeGameData } from '@w40k/sim/game-node';
import { createAiGameScenarioFrom } from '@w40k/sim/ai-game-core';
import { DRIVER } from '@w40k/sim/ai-game-browser';
import { aiDataFrom } from '@w40k/ai/data';
const W=new URL('../../../../web/packages/', import.meta.url).pathname;
const sc=createAiGameScenarioFrom({data:nodeGameData(),aiData:aiDataFrom(JSON.parse(readFileSync(W+'ai/src/data/generated/ai-data.json','utf8'))),driver:DRIVER,stamp:null} as any);
const root:any=deserialize(readFileSync('../probe/root_usr_9001.bin'));
runPlayout(sc,root,null,3,0,undefined,{});runPlayout(sc,root,null,4,0,undefined,{});
const caps:any[]=[];let cl=0,n=0;let slot='',inSlot=0;const cnt:any={};
let t=performance.now();
const r0=runPlayout(sc,root,null,1,0,undefined,{onAction:(s:any)=>{const k=`${s.meta.battle_round}|${s.meta.active_player}|${s.meta.phase}`;if(k!==slot){slot=k;inSlot=0;}inSlot++;cnt[k]=(cnt[k]??0)+1;
 if(inSlot===1||inSlot===4){const a=performance.now();const c=structuredClone(s);cl+=performance.now()-a;n++;caps.push({k,inSlot,c});}}});
console.log('full game',Math.round(performance.now()-t),'ms incl clones',r0.actions,'actions',r0.vp,'clone ms',(cl/n).toFixed(2),'json KB',Math.round(JSON.stringify(root).length/1024));
console.log(JSON.stringify(cnt));
const res:any={};
for(const c of caps.slice(0,44)){const a=performance.now();const rd=Number(c.c.meta.battle_round);const r=runPlayout(sc,c.c,null,1,0,undefined,{untilRound:rd});const ms=performance.now()-a;const kk=(c.inSlot===1?'entry':'mid');(res[kk]??=[]).push([c.k,r.stop,Math.round(ms),r.error?.slice(0,120)]);}
for(const k in res){const b=res[k].filter((x:any)=>!['horizon','game_end'].includes(x[1]));console.log(k,res[k].length,'bad',b.length,JSON.stringify(b.slice(0,6)));console.log(' ms to end of round',res[k].map((x:any)=>x[0]+':'+x[2]).join(' '));}
