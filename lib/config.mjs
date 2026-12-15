import fs from "node:fs";
import * as nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { die } from "./args.mjs";
import { budgetRules } from "./budgets.mjs";
import { reportFile } from "./reports.mjs";
import { cliSweep, expandCase } from "./sweep.mjs";

async function maybeRegisterTsx(file) {
  if (!/\.(c|m)?ts$/.test(file)) return;
  for (const base of [path.dirname(file), process.cwd()]) {
    try {
      const api = nodeModule.createRequire(path.join(base, "x.js")).resolve("tsx/esm/api");
      const mod = await import(pathToFileURL(api).href);
      (mod.register ?? mod.default?.register)?.();
      return;
    } catch {}
  }
  // No tsx: Node's built-in type stripping handles erasable TS with real .ts import paths.
}

export const configFiles = ["bench.config.mjs", "bench.config.js", "bench.config.ts", "bench.config.mts", ".bench/config.mjs"];

export async function loadConfig(opt) {
  // Profiles map back to original sources only if maps are tracked from the first module load.
  if (opt.profile) {
    try {
      nodeModule.setSourceMapsSupport?.(true) ?? process.setSourceMapsEnabled?.(true);
    } catch {}
  }
  const cands = opt.config ? [opt.config] : configFiles;
  for (const c of cands) {
    const p = path.resolve(c);
    if (!fs.existsSync(p)) continue;
    await maybeRegisterTsx(p);
    const mod = await import(pathToFileURL(p).href);
    let cfg = mod.default ?? mod;
    // CJS-compiled TS configs arrive double-wrapped: { default: { default: cfg } }.
    while (cfg && typeof cfg === "object" && !cfg.cases && cfg.default) cfg = cfg.default;
    if (typeof cfg === "function") cfg = await cfg();
    return { ...cfg, file: p, dir: path.dirname(p) };
  }
  if (opt.config) die(`config not found: ${opt.config}`);
  return { cases: [], file: null, dir: process.cwd() };
}

const CASE_KEYS = new Set(
  ("name kind fn cmd http browser electron webview samples serve setup teardown before after check budget concurrency cold warmup " +
    "min max precision time timeout hash cwd env allowFail markOn until profile batch target sweep params sweepName").split(" "),
);
const warnedKeys = new Set();
function validateNumber(key, value, { integer = false, zero = false } = {}) {
  if (!Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) || value < 0 || (!zero && !value))
    throw new Error(`${key} must be a ${zero ? "nonnegative" : "positive"} ${integer ? "integer" : "number"}`);
  return value;
}
const drivers = ["fn", "cmd", "http", "browser", "electron", "webview", "samples"];
export function normCases(cfg) {
  let cases = cfg.cases ?? [];
  if (!Array.isArray(cases)) {
    cases = Object.entries(cases).map(([name, c]) =>
      typeof c === "function" ? { name, fn: c } : typeof c === "string" ? { name, cmd: c } : { name, ...c },
    );
  }
  const names = new Set();
  return cases.flatMap(expandCase).map(c => {
    const { name } = c;
    if (typeof name !== "string" || !name.trim() || name !== name.trim() || /[\x00-\x1f]/.test(name) || names.has(name))
      throw new Error(`invalid or duplicate case name: ${name}`);
    names.add(name);
    const selected = drivers.filter(k => c[k] != null);
    const [kind] = selected;
    if (selected.length !== 1 || !c[kind] || (c.kind != null && c.kind !== kind))
      throw new Error(`case ${name}: needs exactly one of ${drivers.join(", ")}`);
    if (kind === "fn" && typeof c.fn !== "function") throw new Error(`${name}: fn must be a function`);
    if (kind === "cmd" && !(typeof c.cmd === "string" ? c.cmd.trim() : Array.isArray(c.cmd) && c.cmd[0] && c.cmd.every(v => typeof v === "string")))
      throw new Error(`${name}: cmd must be a command or argv array`);
    if (c.target != null && (typeof c.target !== "string" || !c.target.trim())) throw new Error(`${name}: target must be a nonempty string`);
    if (c.check != null && typeof c.check !== "function") throw new Error(`${name}: check must be a function`);
    for (const key of ["min", "max", "warmup", "concurrency", "batch", "timeout", "time", "precision"]) {
      if (c[key] != null) validateNumber(`${name}: ${key}`, c[key], { integer: !["time", "precision"].includes(key), zero: key === "warmup" });
    }
    if (c.min > c.max) throw new Error(`${name}: min exceeds max`);
    if (c.batch > 1 && (kind !== "fn" || c.fn.length || c.hash !== false || c.check || c.before || c.setup || c.teardown || c.batch > 1e6))
      throw new Error(`${name}: batch requires a pure zero-argument fn, hash:false, no hooks or check, and at most 1000000 calls`);
    for (const k of Object.keys(c)) {
      if (CASE_KEYS.has(k) || warnedKeys.has(`${name}\0${k}`)) continue;
      warnedKeys.add(`${name}\0${k}`);
      process.stderr.write(`bench: case ${name}: unknown key "${k}" (ignored; typo?)\n`);
    }
    return { ...c, name, kind };
  });
}

export function adhocCase(opt, cmd) {
  const name = cmd.trim();
  return { name, kind: "cmd", cmd, until: opt.until, before: opt.before, sweep: opt.sweep && cliSweep(opt.sweep) };
}

export function planFor(opt, cfg, cases, paired = false) {
  if (opt.save != null) {
    reportFile(opt.save);
    if (/^last(-ab)?$/i.test(opt.save) || paired) throw new Error("use --save with a named baseline on run, not ab or last");
  }
  if (opt.vs != null) reportFile(opt.vs);
  if (opt.ci && opt["no-compare"] && !opt["budgets-only"]) throw new Error("CI needs comparison data or --budgets-only");
  if (opt["budgets-only"] && (opt.vs || opt.save)) throw new Error("--budgets-only cannot read or save a baseline");
  validateNumber("floor", Number(opt.floor ?? cfg.floor ?? 3), {zero:true});
  validateNumber("regress", Number(opt.regress ?? cfg.regress ?? 5), {zero:true});
  const time = Number(opt.time ?? (opt.quick ? 4 : opt.thorough ? 60 : (cfg.time ?? 10)));
  const prec = Number(opt.precision ?? (opt.quick ? 5 : opt.thorough ? 1 : (cfg.precision ?? 2)));
  const runs = opt.runs == null ? null : validateNumber("runs", Number(opt.runs), { integer: true });
  validateNumber("time", time * 1000);
  validateNumber("precision", prec);
  if (opt.concurrency != null) validateNumber("concurrency", Number(opt.concurrency), { integer: true });
  for (const c of cases) {
    c.rules = budgetRules(c.budget);
    if (opt["budgets-only"] && !c.rules.length) throw new Error(`${c.name}: --budgets-only requires a budget`);
    if (Number(opt.concurrency ?? c.concurrency ?? 1) > 1024) throw new Error(`${c.name}: concurrency exceeds 1024`);
    if (runs > c.max) throw new Error(`${c.name}: --runs exceeds case max`);
    const parallel = Number(opt.concurrency ?? c.concurrency ?? 1) > 1;
    if (c.kind === "samples") {
      if (paired) throw new Error("samples are independent, not interleaved: use --save and --vs");
      if (runs || parallel || c.warmup || c.min || c.max || c.batch || c.serve || c.target)
        throw new Error(`${c.name}: samples supplies its own counts and target; do not replay or override it`);
    }
    if (parallel && (paired || ["browser", "electron", "webview"].includes(c.kind)))
      throw new Error(`${c.name}: UI and interleaved cases require concurrency 1`);
    if (runs || c.max != null) c.warmup ??= 0;
  }
  if (paired && !runs && Math.max(...cases.map(c => c.min ?? 1)) > Math.min(...cases.map(c => c.max ?? Infinity)))
    throw new Error("A/B case min exceeds other case max");
  if (paired && opt.profile) throw new Error("profile each case separately before ab");
  if (paired && cases.every(c => c.kind === "webview")) throw new Error("cannot share one webview collector between A/B cases");
  if (paired && (cases[0].batch ?? 1) !== (cases[1].batch ?? 1)) throw new Error("A/B needs matching batch sizes");
  const progress = opt.progress || (!opt["no-progress"] && !opt.json && !opt.ci && process.stderr.isTTY);
  return { timeMs: time * 1000, prec, runs, concurrency: opt.concurrency, profile: !!opt.profile, progress };
}

export function selectCases(opt, cfg, filters) {
  let cases = normCases(opt.cmd?.length ? { cases: opt.cmd.map((cmd) => adhocCase(opt, cmd)) } : cfg);
  if (!cases.length) die("no cases: add bench.config.mjs (see SKILL.md) or pass -c <command>");
  if (filters.length) {
    // Per filter: an exact name picks just that case, anything else matches as a substring.
    const names = new Set(cases.map((c) => c.name));
    for (const f of filters) if (!f || !cases.some(c => c.name.includes(f))) die(`no case matches ${f}`);
    cases = cases.filter((c) => filters.some((f) => (names.has(f) ? c.name === f : c.name.includes(f))));
    if (!cases.length) die(`no case matches ${filters.join(", ")}`);
  }
  return cases;
}
