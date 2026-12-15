import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { captureEnv, registerCleanup, tmpDir } from '../lib/runtime.mjs';
import { mulberry32 } from '../lib/stats.mjs';
import { seed, openOrders, perMonth } from './orders.mjs';
import { workload } from './apps.mjs';
import { summary } from './summary.mjs';

registerCleanup();
const targets = process.argv.slice(2);
if (!targets.length) targets.push('api', 'cli', 'web');
const file = join(tmpDir('sales-'), 'orders.db');
const source = new DatabaseSync(file);
const reference = seed(source);
source.close();
const db = openOrders(file);
const runs = 40, warmups = 3;
const results = {};
const env = await captureEnv();
for (const target of targets) {
  if (Object.hasOwn(results, target)) throw Error(`Repeated target: ${target}`);
  const app = await workload(target, db, file, reference);
  try {
    const random = mulberry32(42);
    const pairs = [];
    for (let i = -warmups; i < runs; i++) {
      const first = random() < 0.5 ? 'before' : 'after';
      const second = first === 'before' ? 'after' : 'before';
      const pair = {first, [first]:await app.measure(first), [second]:await app.measure(second)};
      if (i >= 0) pairs.push(pair);
    }
    results[target] = {summary:summary(pairs), pairs};
    console.error(target, results[target].summary);
  } finally {
    await app.close?.();
  }
}
db.close();
console.log(JSON.stringify({env, perMonth, warmups, runs, reference, results}, null, 2));
