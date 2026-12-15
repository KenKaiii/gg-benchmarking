import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { registerCleanup, tmpDir } from '../lib/runtime.mjs';
import { mulberry32 } from '../lib/stats.mjs';
import { workload } from './apps.mjs';
import { openOrders, seed } from './orders.mjs';
import { summary } from './summary.mjs';

registerCleanup();
// Both drivers must be loaded before starting either clock.
createRequire(import.meta.url)(process.env.PLAYWRIGHT_DIR ?? 'playwright');
const file = join(tmpDir('browser-checks-'), 'orders.db');
const source = new DatabaseSync(file);
const reference = seed(source);
source.close();
const db = openOrders(file);

async function trial(tool, sequence) {
  const start = performance.now();
  const app = await workload(tool, db, file, reference);
  try {
    const pairs = [];
    let ready;
    for (const [first, second] of sequence) {
      const pair = {[first]:await app.measure(first), [second]:await app.measure(second)};
      if (ready === undefined) ready = performance.now();
      else pairs.push(pair);
    }
    const result = summary(pairs);
    const finish = performance.now();
    return {elapsed:finish-start, measured:finish-ready, appBefore:result.before, appAfter:result.after,
      verdict:result.verdict, reason:result.reason};
  } finally {
    await app.close();
  }
}

const order = Array.from({length:16}, (_, i) => i % 2 === 0);
const shuffle = mulberry32(709);
for (let i = order.length - 1; i > 0; i--) {
  const j = Math.floor(shuffle() * (i + 1));
  [order[i], order[j]] = [order[j], order[i]];
}
const runs = [];
for (const [i, ggFirst] of order.entries()) {
  const random = mulberry32(i + 42);
  const sequence = Array.from({length:11}, () => random() < 0.5 ? ['before', 'after'] : ['after', 'before']);
  const run = {trial:i+1, ggFirst};
  for (const tool of ggFirst ? ['web', 'playwright'] : ['playwright', 'web']) {
    run[tool] = await trial(tool, sequence);
  }
  runs.push(run);
}
db.close();
console.log(JSON.stringify(runs));
if (runs.some(run => run.web.verdict !== 'faster' || run.playwright.verdict !== 'faster')) {
  throw Error('Not every trial confirmed the report optimization; inspect the runs before comparing tool times');
}
console.error(summary(runs.map(run => ({before:run.playwright.elapsed, after:run.web.elapsed}))));
