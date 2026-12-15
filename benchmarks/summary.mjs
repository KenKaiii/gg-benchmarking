import assert from 'node:assert/strict';
import { uncertainty } from '../lib/reports.mjs';
import { comparePaired, inconclusive, summarize, verdict } from '../lib/stats.mjs';

export function summary(pairs) {
  const times = ['before', 'after'].map(key => pairs.map(pair => {
    assert.ok(Number.isFinite(pair[key]) && pair[key] > 0, `Invalid ${key} time`);
    return pair[key];
  }));
  assert.ok(pairs.length, 'No pairs');
  const [before, after] = times.map(values => summarize(values));
  const reason = uncertainty({times:times[0], stats:before}) ?? uncertainty({times:times[1], stats:after});
  const comparison = reason ? inconclusive(reason) : verdict(comparePaired(...times), 0);
  return {before:before.p50, after:after.p50, ...comparison};
}
