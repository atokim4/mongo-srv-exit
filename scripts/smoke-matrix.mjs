// Starts one throwaway mongod and runs smoke-override.cjs against each app dir given.
// Usage (from the project root): node scripts/smoke-matrix.mjs <app dir> [<app dir> ...]
import { MongoMemoryServer } from 'mongodb-memory-server';
import { execFileSync } from 'node:child_process';
const s = await MongoMemoryServer.create();
for (const app of process.argv.slice(2)) {
  console.log(`\n== ${app}`);
  try { console.log(execFileSync('node', ['scripts/smoke-override.cjs', app, s.getUri(app.split('/').pop())], { encoding: 'utf8', timeout: 30000 })); }
  catch (e) { console.log(e.stdout, e.stderr?.slice(0, 300)); }
}
await s.stop();
