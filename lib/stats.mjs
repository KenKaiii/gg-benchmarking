export const MIN_OBSERVATIONS = 10;
export const inconclusive = reason => ({verdict: "inconclusive", reason});

export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
// Invert the binomial sign test. Scale the weights from the mode to avoid underflow at large n.
function medianInterval(sorted, alpha = 0.05) {
  const n = sorted.length;
  if (2 ** (1 - n) > alpha) return null;
  const mode = Math.floor(n / 2);
  const weights = [1];
  let total = n % 2 ? 2 : 1;
  for (let i = mode; i > 0; i--) {
    const weight = weights.at(-1) * i / (n - i + 1);
    if (weight < 1e-16) break;
    total += 2 * weight;
    weights.push(weight);
  }
  let tail = 0;
  for (let d = weights.length - 1; d >= 0; d--) {
    tail += weights[d];
    if (tail > total * alpha / 2) {
      const rank = mode - d - 1;
      return rank < 0 ? null : [sorted[rank], sorted[n - 1 - rank]];
    }
  }
  return null;
}
export function medianCiRel(sorted) {
  const interval = medianInterval(sorted);
  if (!interval) return null;
  const med = quantile(sorted, 0.5);
  const width = Math.max(med - interval[0], interval[1] - med);
  return med ? width / Math.abs(med) * 100 : width ? null : 0;
}
export function sortedF64(arr) {
  return Float64Array.from(arr).sort();
}
export function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function summarize(times) {
  const s = sortedF64(times);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const sd = Math.sqrt(times.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, times.length - 1));
  return {
    n: times.length,
    min: s[0],
    p50: quantile(s, 0.5),
    p95: quantile(s, 0.95),
    p99: quantile(s, 0.99),
    max: s[s.length - 1],
    mean,
    cv: mean ? (sd / mean) * 100 : 0,
    medianInterval: medianInterval(s),
    ci: medianCiRel(s),
    sparseTails: ["p95", "p99"].filter(key => times.length < (key === "p95" ? 20 : 100)),
  };
}
export function aggregate(samples, field) {
  const vals = new Map();
  for (const s of samples) for (const [k, v] of Object.entries(s[field] ?? {})) if (Number.isFinite(v)) (vals.get(k) ?? vals.set(k, []).get(k)).push(v);
  const out = Object.create(null);
  for (const [k, v] of vals) {
    const s = sortedF64(v);
    out[k] = { p50: quantile(s, 0.5), p95: quantile(s, 0.95), mean: v.reduce((a, b) => a + b, 0) / v.length, min: s[0], max: s[s.length - 1], n: v.length };
  }
  return out;
}
function percentage(mid, lo, hi) {
  return {pct: (mid - 1) * 100, lo: (lo - 1) * 100, hi: (hi - 1) * 100};
}
// Two 97.5% intervals give joint coverage of at least 95% at a fixed sample size.
export function compareTimes(a, b) {
  const A = sortedF64(a), B = sortedF64(b);
  const [aLo, aHi] = medianInterval(A, 0.025);
  const [bLo, bHi] = medianInterval(B, 0.025);
  return percentage(quantile(B, 0.5) / quantile(A, 0.5), bLo / aHi, bHi / aLo);
}
export function pairedRatios(a, b) {
  return Float64Array.from(a, (v, i) => b[i] / v).sort();
}
export function comparePaired(a, b) {
  const ratios = pairedRatios(a, b);
  return percentage(quantile(ratios, 0.5), ...medianInterval(ratios));
}
export function verdict(cmp, floor, primary) {
  if (![cmp.pct, cmp.lo, cmp.hi].every(Number.isFinite)) return inconclusive("undefined relative change");
  const margin = floor + 1e-10;
  const v = cmp.lo > margin ? "slower" : cmp.hi < -margin ? "faster" :
    cmp.lo >= -margin && cmp.hi <= margin ? "same" : "inconclusive";
  const higher = primary?.direction === "higher";
  const label = primary && (primary.unit !== "ms" || higher) ? { faster: higher ? "worse" : "better", slower: higher ? "better" : "worse" }[v] : null;
  return { ...cmp, floor, verdict: label ?? v };
}
