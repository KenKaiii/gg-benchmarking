import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { die } from "./args.mjs";
import { checkBudgets } from "./budgets.mjs";
import { fmtCmp, printReport } from "./format.mjs";
import { createHash, now } from "./runtime.mjs";
import { MIN_OBSERVATIONS, comparePaired, compareTimes, inconclusive, summarize, verdict } from "./stats.mjs";

const REPORT_VERSION = 2;

const BENCH_DIR = path.resolve(".bench");
export function reportFile(name) {
  if (typeof name !== "string" || !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) throw new Error(`invalid report name: ${name}`);
  return path.join(BENCH_DIR, `${name}.json`);
}
function readReport(name) {
  const file = reportFile(name);
  let report;
  try {
    report = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new Error(`cannot read ${file}: ${e.message}`);
  }
  const names = new Set();
  if (!Array.isArray(report?.cases) || !report.env) throw new Error(`invalid report: ${file}`);
  for (const c of report.cases) {
    if (typeof c?.name !== "string" || (names.has(c.name) && report.mode !== "ab") || (!c.error &&
      (!Array.isArray(c.times) || !c.times.length || !c.times.every(Number.isFinite) || c.stats?.n !== c.times.length)))
      throw new Error(`invalid case in ${file}`);
    names.add(c.name);
  }
  return report;
}
function writeReport(name, report, merge = false, onlyNew = false) {
  const file = reportFile(name);
  fs.mkdirSync(BENCH_DIR, { recursive: true });
  try { fs.writeFileSync(path.join(BENCH_DIR, ".gitignore"), "*\n", {flag: "wx"}); }
  catch (e) { if (e.code !== "EEXIST") throw e; }
  // Serialize the whole read-merge-rename, not just the final write.
  const lock = `${file}.lock`;
  const tmp = `${file}.${process.pid}.tmp`;
  if (merge) fs.writeFileSync(lock, String(process.pid), {flag: "wx"});
  try {
    const prev = merge && readReport(name);
    if (prev) {
      const names = new Set(report.cases.map(c => c.name));
      if (onlyNew && prev.cases.some(c => names.has(c.name))) throw new Error(`${name} changed during run; not replacing it`);
      const keep = prev.cases.filter(c => !names.has(c.name)).map(c => c.env ? c : {...c, env:prev.env});
      report = { ...report, cases: [...keep, ...report.cases] };
    }
    fs.writeFileSync(tmp, JSON.stringify(report, null, 1), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    if (merge) fs.unlinkSync(lock);
  }
  return path.relative(process.cwd(), file);
}
const strip = ({times, ...rest}) => rest;

async function runCheck(cfg) {
  const cmds = [cfg.check].flat().filter(Boolean);
  if (!cmds.length) return null;
  const t0 = now();
  for (const cmd of cmds) {
    const r = spawnSync(cmd, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 ** 2, windowsHide: true });
    if (r.status !== 0) return { ok: false, cmd, ms: now() - t0, tail: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n") };
  }
  return { ok: true, cmd: cmds.join(" && "), ms: now() - t0 };
}

function failed(r) {
  return !!(r.error || r.unstableOutput || r.outChanged || (r.check && r.check.pass !== r.check.total) || r.budgets?.some(b => b.breach || b.missing));
}

export function uncertainty(r, stats = r.stats) {
  if (r.quick) return "quick run: exploratory only";
  if (r.warmCounted) return "legacy run includes warmup";
  if (r.noFrames) return "no frames observed";
  if (r.times.length < MIN_OBSERVATIONS) return `need at least ${MIN_OBSERVATIONS} observations per side`;
  if (r.budgets?.some(b => r.stats.sparseTails?.includes(b.key))) return "sparse tail budget";
  if (r.timer?.limited) return "too close to the timer resolution; measure a larger unit of work";
  if (stats.cv > 15) return "noisy observations (CV exceeds 15%)";
  if (!Number.isFinite(stats.ci) || stats.ci > 10) return "noisy median (interval exceeds ±10%)";
  if (stats.min <= 0) return "nonpositive observation: relative change unavailable";
}

function compareResult(r, b, base, report, floor, paired) {
  if (!b) return inconclusive("no matching baseline");
  if (b.error || base?.error || base?.status === "failed") return inconclusive("baseline failed");
  if (r.hash !== false && b.hash !== false && (b.outHash ?? null) !== (r.outHash ?? null)) r.outChanged = b.outHash ?? "(no output)";
  const be = b.env ?? base?.env;
  if (r.kind === "samples") {
    if (!b.primary || b.primary.name !== r.primary.name || b.primary.unit !== r.primary.unit || b.primary.direction !== r.primary.direction)
      return inconclusive("incompatible metric, unit or direction");
  } else if (be && (be.cpu !== r.env.cpu || be.platform !== r.env.platform || be.runtime !== r.env.runtime)) r.envChanged = `${be.cpu} (${be.platform}, ${be.runtime})`;
  else if (be?.load != null && r.env.load != null && Math.abs(be.load - r.env.load) > r.env.cores * 0.25) r.loadChanged = `${be.load} → ${r.env.load}`;
  if (r.kind !== b.kind || JSON.stringify(r.params) !== JSON.stringify(b.params) || r.envChanged || r.loadChanged || (r.kind !== "samples" && (!be || be.os !== r.env.os)) ||
      (r.concurrency ?? 1) !== (b.concurrency ?? 1) || (r.batch ?? 1) !== (b.batch ?? 1) ||
      !!r.wrapped !== !!b.wrapped || !!r.cold !== !!b.cold || r.target !== b.target) return inconclusive("incompatible runs");
  const baseline = paired ? b.stats : summarize(b.times);
  const medians = {
    before: baseline.p50, after: r.stats.p50, unit: r.primary?.unit ?? "ms",
    beforeN: baseline.n, afterN: r.stats.n, direction: r.primary?.direction ?? "lower",
  };
  const invalid = failed(r) || failed(b) || report.check?.ok === false || base?.check?.ok === false;
  const reason = uncertainty(b, baseline);
  if (invalid || r.uncertainty || reason) {
    const message = invalid ? "failed validation" : r.uncertainty ?? `reference: ${reason}`;
    return { ...medians, ...inconclusive(message) };
  }
  r.baseMetrics = b.metrics;
  const change = paired ? comparePaired(b.times, r.times) : compareTimes(b.times, r.times);
  return { ...medians, ...verdict(change, paired ? 0 : floor, r.primary) };
}

export async function finishReport(opt, cfg, cases, results, env, t0, {shared, paired = false} = {}) {
  const budgetsOnly = !!opt["budgets-only"];
  const proof = !!(opt.check || opt.ci || opt.save || budgetsOnly);
  // Keep automatic references separate from users' baselines and other workloads.
  const automatic = opt.agent && !paired && !opt.vs && !opt.save && !opt["no-compare"] && !budgetsOnly;
  const identity = automatic && JSON.stringify([cfg.file, opt.until, opt.before,
    cases.map(c => [c.kind, c.name, c.target, c.cmd, c.warmup, c.hash])]);
  const reference = automatic ? `agent-${createHash("sha256").update(identity).digest("hex").slice(0,16)}` : "base";
  const vs = budgetsOnly ? null : paired ? "A" : opt["no-compare"] || (opt.agent && opt.save && !opt.vs) ? null : opt.vs ?? reference;
  const regress = opt.ci ? Number(opt.regress ?? cfg.regress ?? 5) : null;
  const report = { version: REPORT_VERSION, mode: paired ? "ab" : "run", env, wallMs: Math.round(now() - t0), vs, regress, budgetsOnly, config: cfg.file, cases: results };
  if (shared) report.serve = { cmd: shared.cmd, readyMs: shared.readyMs };
  const saved = [];
  try {
    if (proof) report.check = await runCheck(cfg);
    for (const [i, r] of results.entries()) {
      r.env = env;
      if (cases[i].params) r.params = cases[i].params;
      r.quick = !!opt.quick;
      r.cold = !!cases[i].cold;
      r.target ??= cases[i].target;
      r.hash = cases[i].hash !== false;
      if (r.error) continue;
      r.budgets = checkBudgets(r, cases[i].rules);
      r.uncertainty = uncertainty(r);
    }
    const base = !paired && vs ? readReport(vs) : null;
    for (const [i, r] of results.entries()) {
      if (!vs || r.error || (paired && i % 2 === 0)) continue;
      const b = paired ? results[i - 1] : base?.cases.find(x => x.name === r.name);
      if (b || paired || opt.ci || opt.vs) r.compare = compareResult(r, b, base, report, Number(opt.floor ?? cfg.floor ?? 3), paired);
      if (regress != null && ["slower", "worse"].includes(r.compare?.verdict)) {
        const loss = r.primary?.direction === "higher" ? -r.compare.hi : r.compare.lo;
        if (loss > regress + 1e-10) r.regression = true;
      }
    }
    const invalid = results.some(failed) || report.check?.ok === false;
    const uncertain = results.some(r => r.compare?.verdict === "inconclusive");
    const sufficient = results.every(r => !r.error && !r.uncertainty);
    if (results.some(r => r.error)) report.status = "error";
    else if (invalid || results.some(r => r.regression)) report.status = "failed";
    else if (!budgetsOnly && (uncertain || !sufficient)) report.status = "inconclusive";
    else report.status = "passed";
    if (report.status === "error") report.exitCode = 2;
    else if (report.status === "failed") report.exitCode = proof || results.some(r => r.unstableOutput || r.outChanged || (r.check && r.check.pass !== r.check.total)) ? 1 : 0;
    else report.exitCode = (opt.ci && report.status !== "passed") || (opt.save && !sufficient) ? 1 : 0;
    const maySave = sufficient && !invalid && !report.exitCode && !paired && !budgetsOnly && (!cfg.check || report.check?.ok);
    if (maySave && opt.save) saved.push(writeReport(opt.save, report, true));
    else if (maySave && automatic && !opt.ci && !base) saved.push(writeReport(reference, report, true, true));
    else if (maySave && !opt.agent && !opt.ci && !opt.cmd && vs === "base") {
      const fresh = results.filter(r => !base?.cases.some(b => b.name === r.name));
      if (fresh.length) saved.push(writeReport("base", { ...report, cases: fresh }, true, true));
    }
  } catch (e) {
    report.error = e.message;
    report.status = "error";
    report.exitCode = 2;
  }
  saved.unshift(writeReport(paired ? "last-ab" : "last", report));
  report.saved = saved;
  if (opt.json) process.stdout.write(JSON.stringify({ ...report, cases: results.map(strip) }, null, 1) + "\n");
  else if (opt.agent) {
    const { brief } = await import("./brief.mjs");
    process.stdout.write(brief(report, cases, opt.agentFunction) + "\n");
  } else {
    let out = printReport(report);
    if (paired && results[1].compare) out += `\nB vs A: ${fmtCmp(results[1].compare)} (interleaved, ${results[1].stats.n} pairs; A = ${results[0].name}, B = ${results[1].name})`;
    process.stdout.write(out + "\n");
  }
  process.exitCode = report.exitCode;
}

export function cmdShow(opt, name = "last") {
  const r = readReport(name);
  if (!r) die(`no report .bench/${name}.json`);
  if (r.version < REPORT_VERSION) {
    for (const c of r.cases) {
      if (c.error) continue;
      c.stats = summarize(c.times);
      c.uncertainty = uncertainty(c);
      if (c.compare) c.compare = inconclusive("legacy comparison; rerun both sides");
    }
  }
  console.log(opt.json ? JSON.stringify({ ...r, cases: r.cases.map(strip) }, null, 1) : printReport(r));
}
