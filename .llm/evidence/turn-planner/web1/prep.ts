import { readFileSync, writeFileSync } from 'node:fs'; import { deserialize } from 'node:v8'; import { isDeepStrictEqual } from 'node:util';
const s = deserialize(readFileSync('../head/root_new_9009.bin')); const j = JSON.stringify(s); console.log('json safe', isDeepStrictEqual(JSON.parse(j), s), j.length); writeFileSync('src/public/state.json', j);
