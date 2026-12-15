import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { registerCleanup, tmpDir } from '../lib/runtime.mjs';
import { checkExport, checkReport, workload } from './apps.mjs';
import { exportOrders, sales, seed } from './orders.mjs';
import { summary } from './summary.mjs';

registerCleanup();
const dir = tmpDir('sales-test-');

test('settled orders only, integer cents, partial and full refunds, sorted months and CSV IDs', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  seed(db, 0);
  db.exec(`INSERT INTO orders VALUES (5, 12, 1, 501, 39), (3, 12, 0, 10000, 0),
    (1, 12, 1, 101, 101), (2, 1, 1, 800, 0), (4, 4, 0, 210, 0)`);
  for (const side of ['before', 'after']) {
    assert.deepEqual(sales(db, side), [[1, 1, 800, 0, 800], [12, 2, 602, 140, 462]]);
    const dest = join(dir, side);
    exportOrders(db, dest, side);
    assert.equal(readFileSync(dest, 'utf8'), 'order_id,gross_cents,refund_cents,net_cents\n1,101,101,0\n5,501,39,462\n');
  }
});

test('both reports and exports match the input stream, including empty and multi-buffer exports', () => {
  for (const size of [0, 1, 2, 5, 17, 99, 211, 1234, 4096, 8081]) {
    const db = new DatabaseSync(':memory:');
    const reference = seed(db, size);
    for (const version of ['before', 'after']) {
      assert.deepEqual(sales(db, version), reference.report);
      const file = join(dir, `${size}-${version}`);
      exportOrders(db, file, version);
      checkExport(file, reference.csv);
    }
    db.close();
  }
});

test('reject stale, missing, mispriced or untimed rows and truncated files', () => {
  const expected = [[12, 2, 602, 140, 462]];
  const result = {ms:42, version:'after', rows:[['12', '2', '6.02', '1.40', '4.62']]};
  checkReport(result, 'after', expected);
  for (const bad of [{version:'before'}, {rows:[]}, {ms:NaN}, {rows:[['12', '2', '6.02', '1.40', '4.61']]}]) {
    assert.throws(() => checkReport({...result, ...bad}, 'after', expected));
  }
  const db = new DatabaseSync(':memory:');
  const {csv} = seed(db, 10);
  const file = join(dir, 'truncated.csv');
  writeFileSync(file, 'order_id,gross_cents,refund_cents,net_cents\n');
  assert.throws(() => checkExport(file, csv), /CSV differs/);
  db.close();
});

test('HTTP and command drivers enforce checks on every timed run', async t => {
  const file = join(dir, 'sales.db');
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const reference = seed(db, 101);
  for (const target of ['api', 'cli']) {
    const app = await workload(target, db, file, reference);
    try {
      for (const version of ['before', 'after']) assert.ok(await app.measure(version) > 0);
      const saved = {...reference};
      Object.assign(reference, {report:[], csv:'wrong'});
      await assert.rejects(app.measure('after'), /CSV differs|deep-equal/);
      Object.assign(reference, saved);
    } finally {
      await app.close?.();
    }
  }
});

test('paired conclusions fail closed on sparse, invalid, noisy or directionally ambiguous results', () => {
  const pairs = Array.from({length:40}, () => ({before:100, after:80}));
  assert.equal(summary(pairs).verdict, 'faster');
  assert.equal(summary(pairs.slice(0, 9)).verdict, 'inconclusive');
  assert.throws(() => summary([...pairs, {before:42}]), /Invalid after/);
  assert.equal(summary([...pairs, {before:800, after:90}]).verdict, 'inconclusive');
  assert.equal(summary(pairs.map((p, i) => ({...p, after:i % 2 ? 98 : 102}))).verdict, 'inconclusive');
});

test('every published app result can be recomputed from all 40 raw pairs', () => {
  const capture = JSON.parse(readFileSync(new URL('./results.json', import.meta.url), 'utf8'));
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const targets = ['web', 'playwright', 'electron', 'tauri', 'electrobun', 'api', 'cli'];
  assert.equal(capture.runs, 40);
  for (const target of targets) {
    const result = capture.results[target];
    assert.equal(result.pairs.length, capture.runs);
    const measured = summary(result.pairs);
    assert.deepEqual(measured, result.summary);
    const row = `| ${Math.round(measured.before)} ms | ${Math.round(measured.after)} ms | ${Math.round(-measured.pct)}% |`;
    assert.ok(readme.includes(row), `README does not match ${target}: ${row}`);
  }
});
