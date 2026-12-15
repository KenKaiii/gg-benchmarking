import { browserDriver, prepareBrowser } from "./drivers/browser.mjs";
import { cmdDriver } from "./drivers/command.mjs";
import { electronDriver } from "./drivers/electron.mjs";
import { fnDriver } from "./drivers/function.mjs";
import { httpDriver } from "./drivers/http.mjs";
import { makeCheck } from "./drivers/shared.mjs";
import { webviewDriver } from "./drivers/webview.mjs";
import { getNativeTool, nativeSampler } from "./profile/native.mjs";
import { fetchWebMaps } from "./profile/sources.mjs";
import { summarizeProfiles, summarizePy } from "./profile/summary.mjs";
import { clockCalibration, startProgress } from "./measurement.mjs";
import { now, trace } from "./runtime.mjs";
import { startServe } from "./serve.mjs";
import { MIN_OBSERVATIONS, aggregate, medianCiRel, sortedF64, summarize } from "./stats.mjs";

// Profile a driver without its own profiler (http) by repeating samples while a server profile runs.
async function loopRuns(driver, budgetMs) {
  const end = now() + budgetMs;
  let runs = 0;
  do {
    await driver.run(-1, {});
    runs++;
  } while (now() < end || runs < 3);
  return { profiles: [], runs };
}

export async function makeDriver(c, cfg, plan = {}) {
  if (c.kind === "fn") return fnDriver(c);
  if (c.kind === "cmd") return cmdDriver(c);
  if (c.kind === "http") return httpDriver(c);
  if (c.kind === "electron") return electronDriver(c, cfg, plan);
  if (c.kind === "webview") return webviewDriver(c, cfg);
  return browserDriver(c);
}

export async function warmup(driver, c, budgetMs, res) {
  const want = c.warmup ?? (c.cold ? 1 : null);
  const t0 = now();
  res.warmup = 0;
  while (want == null || res.warmup < want) {
    const s = await driver.run(-1 - res.warmup, { resources: true });
    res.warmup++;
    if (s.resources) res.resources = s.resources;
    if (want != null) continue;
    const el = now() - t0;
    if (driver.kind === "fn") {
      if (s.ms >= 50 || (res.warmup >= 3 && el >= 15) || el > budgetMs * 0.15 || res.warmup >= 1e5) break;
    } else if (res.warmup >= 2 || el > budgetMs * 0.1) break;
  }
}

export function stopRule(plan, cases, budgetMs, target, warmups) {
  const start = now();
  const max = plan.runs ?? Math.min(...cases.map(c => c.max ?? 1e5));
  const min = Math.max(MIN_OBSERVATIONS, ...cases.map(c => c.min ?? 1));
  const bounded = cases.some(c => c.max != null || c.min != null);
  let next = min;
  return {
    max,
    reason(times, precision) {
      const n = times.length;
      if (n >= max) return plan.runs ? "fixed" : "max";
      if (plan.runs) return null;
      const elapsed = now() - start;
      if (elapsed >= budgetMs || elapsed + elapsed / n > budgetMs) return "time";
      if (!bounded && n + warmups >= 3 && elapsed / n >= 250) return "slow (set an explicit count)";
      if (n >= next) {
        const ci = precision();
        if (Number.isFinite(ci) && ci <= target) return "precision";
        next = elapsed / n >= 1 ? n + 1 : Math.ceil(n * 1.2) + 1;
      }
      return null;
    },
  };
}

export function sampleFlags(c) {
  return { hash: c.hash !== false, resources: c.budget?.cpu != null || c.budget?.rss != null };
}

export function summarizeSamples(r, samples, times = samples.map(s => s.ms), elapsedMs) {
  r.times = times;
  const timer = r.kind === "fn" ? clockCalibration() : null;
  const batch = r.batch ?? 1;
  r.stats = summarize(times, (timer?.resolutionMs ?? 0) / batch);
  if (timer) {
    const limited = r.stats.p50 * batch <= 2 * Math.max(timer.overheadMs, timer.resolutionMs);
    r.timer = { ...timer, limited };
  }
  if (r.kind !== "samples" && !r.timer?.limited && r.stats.min > 0) {
    // Serial durations are already per operation. Overlapping requests need elapsed wall time.
    const rate = r.concurrency > 1 ? samples.length * batch * 1000 / elapsedMs : 1000 / r.stats.mean;
    if (Number.isFinite(rate) && rate > 0) r.opsPerSec = rate;
  }
  for (const key of ["marks", "spans", "metrics"]) r[key] = aggregate(samples, key);
  r.outHash = samples[0]?.outHash;
  if (samples.some(s => s.outHash !== r.outHash)) r.unstableOutput = true;
  const fails = samples.filter(s => s.fail != null);
  if (samples.some(s => "fail" in s)) r.check = { pass: samples.length - fails.length, total: samples.length, first: fails[0]?.fail ?? null };
  if (samples.some(s => s.noFrames)) r.noFrames = true;
  if (samples.some(s => s.wrapped)) {
    const {cpuMs, rss} = aggregate(samples, "resources");
    r.wrapped = true;
    r.resources = { cpuMs: cpuMs?.n === samples.length ? cpuMs.mean : null, rss: rss?.n === samples.length ? rss.max : null };
  }
}

async function measureExternal(c, r) {
  const { loadSamples } = await import("../samples.mjs");
  const {values, metric, unit, direction, target, checks} = await loadSamples(c.samples, c);
  const check = makeCheck(c);
  const rows = [];
  r.primary = { name:metric, unit, direction };
  r.target = target;
  r.stopReason = "imported";
  r.warmup = 0;
  for (const [i, value] of values.entries()) {
    const row = {ms:value};
    const passed = Array.isArray(checks) ? checks[i] : checks;
    if (passed !== undefined || check) row.fail = passed === false ? "harness check failed" : await check?.(value, {i, metric, unit, target});
    rows.push(row);
  }
  summarizeSamples(r, rows);
  return r;
}

export async function measureCase(c, cfg, plan, shared = null, browser) {
  const res = { name: c.name, kind: c.kind, budgetMs: Math.round(plan.budgetMs) };
  let driver;
  let own = null;
  const started = now();
  const samples = [];
  const times = [];
  const progress = c.kind === "samples" ? null : startProgress(plan, c.name, times, plan.budgetMs);
  try {
    if (c.kind === "samples") return await measureExternal(c, res);
    if (c.serve) {
      browser ??= prepareBrowser(c);
      own = await startServe(c.serve, { profile: plan.profile, dir: cfg.dir });
      res.serve = { cmd: own.cmd, readyMs: own.readyMs };
    }
    const srv = own ?? shared;
    driver = await (browser ?? makeDriver(c, cfg, plan));
    await warmup(driver, c, plan.budgetMs, res);
    trace(`warm_${c.name.replace(/\s+/g, "_")}`);
    res.targetPrecision = c.precision ?? plan.prec;
    const stop = stopRule(plan, [c], plan.budgetMs, res.targetPrecision, res.warmup);
    const conc = Math.min(Number(plan.concurrency ?? c.concurrency ?? 1), stop.max);
    res.concurrency = conc;
    if (driver.calls) res.batch = driver.calls();
    const flags = sampleFlags(c);
    const precision = () => medianCiRel(sortedF64(times));
    progress?.measuring();
    const cpu0 = process.cpuUsage();
    const wallStart = conc > 1 ? now() : 0;
    while (!res.stopReason) {
      if (conc === 1) {
        const sample = await driver.run(samples.length, flags);
        samples.push(sample);
        times.push(sample.ms);
      } else {
        const count = Math.min(conc, stop.max - samples.length);
        const wave = await Promise.allSettled(Array.from({ length: count }, (_, k) => driver.run(samples.length + k, flags)));
        for (const item of wave) {
          if (item.status === "rejected") throw item.reason;
          samples.push(item.value);
          times.push(item.value.ms);
        }
      }
      progress?.tick();
      res.stopReason = stop.reason(times, precision);
    }
    const elapsedMs = conc > 1 ? now() - wallStart : undefined;
    const cpu = process.cpuUsage(cpu0);
    trace(`sampled_${c.name.replace(/\s+/g, "_")}`);
    res.wallMs = Math.round(now() - started);
    summarizeSamples(res, samples, times, elapsedMs);
    if (driver.kind === "fn") {
      const calls = samples.length * res.batch;
      res.resources = { cpuMs: (cpu.user + cpu.system) / 1000 / calls };
      const rss = samples.map((s) => s.rss);
      const q = Math.max(1, Math.floor(rss.length / 4));
      const first = rss.slice(0, q).reduce((a, b) => a + b, 0) / q;
      const last = rss.slice(-q).reduce((a, b) => a + b, 0) / q;
      res.resources.rss = rss.reduce((a, b) => Math.max(a, b));
      if (rss.length >= 20 && last - first > Math.max(2 * 1024 ** 2, first * 0.1)) res.rssGrowth = { from: first, to: last, runs: rss.length };
    }
    if (plan.profile) progress?.profiling();
    const sInsp = plan.profile ? srv?.insp : null;
    if (plan.profile && (c.profile === false || c.max != null)) res.profile = { note: "profile disabled by profile:false or case max (would run extra work)" };
    else if (plan.profile && (driver.profile || sInsp)) {
      // 250-600ms is thousands of V8 samples: enough to rank hotspots; more only delays the answer.
      const budget = Math.min(600, Math.max(250, plan.budgetMs * 0.05));
      await sInsp?.start();
      srv?.py?.start();
      // Neither Node nor Python: sample the server's process tree natively during the profile window.
      const sampler = sInsp && !sInsp.count && !srv.py?.count ? nativeSampler(srv.pid, null, srv.cwd) : null;
      let p;
      let sp = [];
      trace("profile_start");
      try {
        p = driver.profile ? await driver.profile(budget) : await loopRuns(driver, budget);
      } finally {
        trace("profile_ran");
        if (sInsp) sp = await sInsp.stop();
        var spy = (await srv?.py?.stop()) ?? [];
        const np = await sampler?.stop();
        if (np && !sp.length) {
          sp = [np];
          srv.nativeNote = `native: ${getNativeTool()} of the serve process tree`;
        }
      }
      if (p.profiles.length && c.kind !== "fn" && c.kind !== "cmd") await fetchWebMaps(p.profiles);
      if (driver.profile) {
        res.profile = p.profiles.length
          ? { ...summarizeProfiles(p.profiles, process.cwd()), runs: p.runs }
          : p.py?.length
            ? { ...summarizePy(p.py, process.cwd()), runs: p.runs }
            : {};
        if (p.note) res.profile.note = res.profile.note ? `${res.profile.note}; ${p.note}` : p.note;
      }
      if (p.main) res.mainProfile = p.main.length ? { ...summarizeProfiles(p.main, process.cwd()), runs: p.runs } : { note: "no main-process profile (inspector disabled, e.g. by the EnableNodeCliInspectArguments fuse)" };
      if (spy.length && !sp.length) res.serverProfile = { ...summarizePy(spy, process.cwd()), runs: p.runs };
      else if (sInsp) {
        res.serverProfile = sp.length ? { ...summarizeProfiles(sp, process.cwd()), runs: p.runs } : { note: "no Node process in serve and no native sampler" };
        if (srv.nativeNote && sp.length) res.serverProfile.note = srv.nativeNote;
        else if (sp.length > 1) res.serverProfile.note = `${sp.length} node processes merged`;
      }
    } else if (plan.profile) res.profile = { note: `no CPU profiler for ${c.kind} cases; time steps with marks` };
  } catch (e) {
    if (!res.stats && samples.length) summarizeSamples(res, samples);
    res.error = e?.stack && !/^Error: (exit|timed out|HTTP|exited|serve |goto |page: |waitFor |no Chrome|BENCH_|cannot connect|electron|webview|browser, )/.test(e.stack) ? e.stack.split("\n").slice(0, 4).join("\n") : (e?.message ?? String(e));
  } finally {
    progress?.close();
    try {
      if (!driver && browser) driver = await browser.catch(() => null);
      await driver?.close?.();
    } catch (e) { res.error ??= `teardown: ${e.message}`; }
    await own?.stop();
  }
  return res;
}
