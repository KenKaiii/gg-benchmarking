const MAX_CASES = 100;

function values(spec) {
  if (Array.isArray(spec)) return spec;
  if (typeof spec !== "string") throw new Error("sweep needs a list or integer range");
  const range = spec.match(/^(\d+)\.\.(\d+)(?:\.\.(\d+))?$/);
  if (!range) return spec.split(",").map(s => /^\d+$/.test(s) ? Number(s) : NaN);
  const start = Number(range[1]), end = Number(range[2]), step = Number(range[3] ?? 1);
  if (![start, end, step].every(Number.isSafeInteger) || start > end || !step) throw new Error("invalid sweep range");
  const size = Math.floor((end - start) / step) + 1;
  if (size > MAX_CASES) throw new Error(`sweep limit is ${MAX_CASES} cases`);
  return Array.from({ length: size }, (_, i) => start + i * step);
}

export function sweepValues(spec) {
  const list = values(spec);
  if (list.length > MAX_CASES) throw new Error(`sweep limit is ${MAX_CASES} cases`);
  if (!list.length || !list.every(n => Number.isSafeInteger(n) && n >= 0) || new Set(list).size !== list.length)
    throw new Error("sweep requires distinct nonnegative integers");
  return list;
}

export function cliSweep(specs) {
  const sweep = Object.create(null);
  for (const spec of specs) {
    const parts = spec.split("=");
    if (parts.length !== 2 || Object.hasOwn(sweep, parts[0])) throw new Error("use --sweep name=10,100,1000 once per name");
    sweep[parts[0]] = parts[1];
  }
  return sweep;
}

export function expandCase(c, index) {
  const name = c.name === undefined ? `case${index + 1}` : c.name;
  if (Object.hasOwn(c, "params")) throw new Error("params is reserved for expanded sweep values");
  if (c.sweep === undefined) return { ...c, name };
  if (!c.sweep || typeof c.sweep !== "object" || Array.isArray(c.sweep) || !Object.keys(c.sweep).length)
    throw new Error("sweep must map names to lists or ranges");
  if (!(c.fn || c.cmd) || c.batch > 1) throw new Error("sweep requires an unbatched fn or cmd");
  if (typeof name !== "string" || !name.trim() || name !== name.trim()) throw new Error("invalid sweep case name");
  const keys = Object.keys(c.sweep).sort();
  let rows = [{}];
  for (const key of keys) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) throw new Error(`invalid sweep parameter: ${key}`);
    const list = sweepValues(c.sweep[key]);
    if (rows.length * list.length > MAX_CASES) throw new Error(`sweep limit is ${MAX_CASES} cases`);
    if (c.cmd && ![c.cmd].flat().some(arg => typeof arg === "string" && arg.includes(`{${key}}`)))
      throw new Error(`sweep: command needs {${key}}`);
    rows = rows.flatMap(row => list.map(value => ({ ...row, [key]: value })));
  }
  return rows.map(params => {
    const suffix = keys.map(k => `${k}=${params[k]}`).join(",");
    const item = { ...c, name: `${name} [${suffix}]`, params: Object.freeze(params), sweepName: name };
    if (c.cmd) {
      const fill = arg => keys.reduce((s, k) => s.replaceAll(`{${k}}`, String(params[k])), arg);
      item.cmd = Array.isArray(c.cmd) ? c.cmd.map(fill) : fill(c.cmd);
    }
    return item;
  });
}
