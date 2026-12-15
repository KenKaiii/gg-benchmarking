function parseLimit(v) {
  if (typeof v === "number") return v;
  const m = String(v).trim().match(/^([\d.]+)\s*(ns|µs|us|ms|s|b|kb|mb|gb|%)?$/i);
  if (!m) throw new Error(`bad budget value: ${v}`);
  const n = Number(m[1]);
  const mult = { ns: 1e-6, µs: 1e-3, us: 1e-3, ms: 1, s: 1000, b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, "%": 1 };
  return n * (mult[(m[2] ?? "").toLowerCase()] ?? 1);
}

function lookupValue(r, key) {
  if (Object.hasOwn(r.stats, key)) return r.stats[key];
  if (key === r.primary?.name) return r.stats.p50;
  if (key === "cpu") return r.resources?.cpuMs;
  if (key === "rss") return r.resources?.rss;
  for (const field of ["metrics", "marks", "spans"]) {
    const stat = r[field]?.[key];
    if (stat) return stat.n === r.stats.n ? stat[field === "metrics" ? "mean" : "p50"] : undefined;
  }
}
export function budgetRules(budget = {}) {
  if (!budget || typeof budget !== "object" || Array.isArray(budget)) throw new Error("budget must be an object");
  return Object.entries(budget).flatMap(([key, value]) => {
    const bounds = typeof value === "object" && value !== null ? Object.entries(value) : [["max",value]];
    if (!bounds.length || bounds.some(([k]) => !["min","max"].includes(k))) throw new Error(`expected min or max for ${key}`);
    const rules = bounds.map(([bound, raw]) => {
      const limit = parseLimit(raw);
      if (!Number.isFinite(limit)) throw new Error(`bad limit for ${key}`);
      const suffix = typeof raw === "string" && raw.trim().match(/[a-zµ%]+$/i)?.[0];
      const unit = suffix ? /b$/i.test(suffix) ? "bytes" : suffix === "%" ? "%" : "ms" : undefined;
      return {key, bound, limit, unit};
    });
    if (rules.find(b => b.bound === "min")?.limit > rules.find(b => b.bound === "max")?.limit) throw new Error(`inverted limits for ${key}`);
    return rules;
  });
}
export function checkBudgets(r, rules) {
  return rules.map(({key, bound, limit, unit}) => {
    const value = lookupValue(r, key);
    if (unit && r.primary && unit !== r.primary.unit) throw new Error(`${key}: budget unit must match ${r.primary.unit}`);
    if (!Number.isFinite(value)) return { key, bound, limit, value: null, breach: true, missing: true };
    return { key, bound, limit, value, breach: bound === "min" ? value < limit : value > limit };
  });
}
