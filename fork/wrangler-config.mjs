// Writes wrangler.fork.jsonc: upstream's wrangler.jsonc with this fork's Worker entry and database.
import { readFileSync, writeFileSync } from 'node:fs';

const DATABASE_ID = '7ffd71a6-efba-4b08-a222-dbf4172c7d94';

let config = readFileSync('wrangler.jsonc', 'utf8');
/** Replaces exactly one match, or stops: deploying a half-changed config could hit the wrong Worker or database. */
function swap(pattern, value) {
  const n = config.match(new RegExp(pattern, 'g'))?.length ?? 0;
  if (n !== 1) throw new Error(`wrangler.jsonc: expected one ${pattern}, found ${n}. Update fork/wrangler-config.mjs.`);
  config = config.replace(pattern, value);
}
swap(/"name": "minilytics"/, '"name": "minilytics"'); // a rename upstream would create a second Worker
swap(/"main": "src\/worker\/index\.ts"/, '"main": "src/worker/fork/index.ts"');
swap(/"database_id": "[^"]*"/, `"database_id": "${DATABASE_ID}"`);
writeFileSync('wrangler.fork.jsonc', config);
