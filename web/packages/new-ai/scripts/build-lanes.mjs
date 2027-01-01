// Turns src/cards/lanes.wat into the bytes in src/cards/lanes-bytes.ts. Needs the npm package wabt, which is not a dependency of the game:
//   npm i --prefix /tmp/wabt wabt && node scripts/build-lanes.mjs /tmp/wabt/node_modules/wabt/index.js
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const wabt = await (await import(pathToFileURL(process.argv[2]).href)).default();
const here = new URL('../src/cards/', import.meta.url);
const m = wabt.parseWat('lanes.wat', readFileSync(new URL('lanes.wat', here), 'utf8'), { simd: true });
m.validate();
const { buffer } = m.toBinary({});
writeFileSync(new URL('lanes-bytes.ts', here), `// Made from lanes.wat by scripts/build-lanes.mjs; do not edit.\nexport const LANES = '${Buffer.from(buffer).toString('base64')}';\n`);
console.log(buffer.length, 'bytes');
