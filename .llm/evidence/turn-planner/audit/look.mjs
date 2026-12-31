import {readFileSync} from 'node:fs';import {deserialize} from 'node:v8';
const s=deserialize(readFileSync('../head/root_new_9009.bin'));
console.log(Object.keys(s));console.log(JSON.stringify(s.meta).slice(0,1500));
console.log(JSON.stringify(s.secondary_missions).slice(0,3000));
const walk=(o,p)=>{if(!o||typeof o!=='object')return;for(const k of Object.keys(o)){if(/deck|seed|rng|draw|shuffle|dice/i.test(k))console.log(p+'.'+k,JSON.stringify(o[k])?.slice(0,120));if(!Array.isArray(o)||o.length<60)walk(o[k],p+'.'+k)}};walk(s,'');
for(const [id,u] of Object.entries(s.units))console.log(id,u.owner,u.meta.name,u.models.length,'M'+u.meta.stats?.move,u.status,u.attached_to??'',JSON.stringify(u.models[0].position));
console.log(JSON.stringify(s.phase_state)?.slice(0,600));
