import { spawnSync } from "node:child_process";
import fs from "node:fs";
import * as nodeModule from "node:module";
import path from "node:path";
import { die } from "./args.mjs";
import { adhocCase, loadConfig, normCases, planFor, selectCases } from "./config.mjs";
import { closeChromes, findChrome, prepareBrowser } from "./drivers/browser.mjs";
import { getTimeFlag } from "./drivers/command.mjs";
import { pad } from "./format.mjs";
import { startProgress } from "./measurement.mjs";
import { getNativeTool } from "./profile/native.mjs";
import { finishReport } from "./reports.mjs";
import { makeDriver, measureCase, sampleFlags, stopRule, summarizeSamples, warmup } from "./runner.mjs";
import { IS_BUN, IS_WIN, RUNTIME, captureEnv, now, trace } from "./runtime.mjs";
import { startServe } from "./serve.mjs";
import { medianCiRel, mulberry32, pairedRatios } from "./stats.mjs";

export async function cmdRun(opt, filters, supplied) {
  const envP = captureEnv();
  const cfg = supplied ?? await loadConfig(opt);
  trace("config");
  const cases = selectCases(opt, cfg, filters);
  const plan = planFor(opt, cfg, cases);
  const browser = prepareBrowser(cases[0]);
  const env = await envP;
  trace("env");
  const t0 = now();
  const results = [];
  let shared = null;
  let serveErr = null;
  try {
    if (cfg.serve && cases.some(c => c.kind !== "samples")) shared = await startServe(cfg.serve, { profile: plan.profile, dir: cfg.dir });
  } catch (e) {
    serveErr = e.message;
  }
  trace("serve");
  try {
    for (let i = 0; i < cases.length; i++) {
      if (serveErr && cases[i].kind !== "samples") {
        results.push({ name: cases[i].name, kind: cases[i].kind, error: serveErr });
        continue;
      }
      // Share what's left: cases that converge early donate time to later ones.
      const left = plan.timeMs - (now() - t0);
      const budgetMs = cases[i].time != null ? cases[i].time * 1000 : Math.max(plan.timeMs * 0.05, left / (cases.length - i));
      results.push(await measureCase(cases[i], cfg, { ...plan, budgetMs }, shared, i === 0 ? browser : undefined));
      trace(`case_${i}`);
    }
  } finally {
    await Promise.all([shared?.stop(), closeChromes()]);
  }
  await finishReport(opt, cfg, cases, results, env, t0, { shared });
}

export async function cmdAB(opt, specs) {
  if (specs.length !== 2) die("ab needs exactly two arguments: case names or shell commands");
  const envP = captureEnv();
  const cfg = await loadConfig(opt);
  const all = normCases(cfg);
  const cases = specs.map(s => {
    const match = all.find(c => c.name === s);
    if (match) return match;
    if (all.some(c => c.params && (s === c.sweepName || s.startsWith(`${c.sweepName} [`))))
      die(`choose a specific sweep case from bench list: ${s}`);
    return normCases({ cases: [adhocCase(opt, s)] })[0];
  });
  return runPairs(opt, cfg, cases, envP);
}

export async function runPairs(opt, cfg, cases, envP = captureEnv()) {
  const pairs = [];
  for (let i = 0; i < cases.length; i += 2) {
    const sides = cases.slice(i, i + 2);
    pairs.push({ sides, plan: planFor(opt, cfg, sides, true) });
  }
  const browser = prepareBrowser(cases[0]);
  const env = await envP;
  const t0 = now();
  const results = [];
  for (const [i, { sides, plan }] of pairs.entries()) {
    const rows = await measurePair(cfg, sides, plan, i === 0 ? browser : undefined);
    results.push(...rows);
  }
  await finishReport(opt, cfg, cases, results, env, t0, {paired:true});
}

async function measurePair(cfg, cases, plan, browser) {
  const res = cases.map((c) => ({ name: c.name, kind: c.kind }));
  const drivers = [];
  const servers = [];
  const times = [[], []];
  const samples = [[], []];
  const cpuMs = [0, 0];
  const budget = Math.min(plan.timeMs, ...cases.map(c => (c.time ?? Infinity) * 1000));
  const progress = startProgress(plan, cases.map(c => c.name).join(" vs "), times[0], budget, true);
  try {
    if (cfg.serve) servers.push(await startServe(cfg.serve, { dir: cfg.dir }));
    for (const c of cases) if (c.serve) servers.push(await startServe(c.serve, { dir: cfg.dir }));
    drivers.push(await (browser ?? makeDriver(cases[0], cfg)));
    drivers.push(await makeDriver(cases[1], cfg));
    for (let k = 0; k < 2; k++) await warmup(drivers[k], cases[k], plan.timeMs / 2, res[k]);
    const rand = mulberry32(42);
    const target = Math.min(...cases.map(c => c.precision ?? plan.prec));
    progress?.measuring();
    const stop = stopRule(plan, cases, budget, target, Math.max(...res.map(r => r.warmup)));
    for (let i = 0; ; i++) {
      // Interleave in random order so drift (thermal, caches, background load) hits both sides equally.
      const order = rand() < 0.5 ? [0, 1] : [1, 0];
      for (const k of order) {
        const startCpu = process.cpuUsage();
        const s = await drivers[k].run(i, sampleFlags(cases[k]));
        const cpu = process.cpuUsage(startCpu);
        cpuMs[k] += (cpu.user + cpu.system) / 1000;
        samples[k].push(s);
        times[k].push(s.ms);
      }
      progress?.tick();
      const reason = stop.reason(times[0], () => medianCiRel(pairedRatios(...times)));
      if (reason) {
        for (const r of res) r.stopReason = reason;
        res[1].pairedPrecision = medianCiRel(pairedRatios(...times));
        res[1].pairedTarget = target;
        break;
      }
    }
    for (let k = 0; k < 2; k++) {
      if (drivers[k].calls) res[k].batch = drivers[k].calls();
      summarizeSamples(res[k], samples[k], times[k]);
      if (drivers[k].calls) {
        res[k].resources = { cpuMs: cpuMs[k] / samples[k].length / res[k].batch, rss: samples[k].reduce((m,s) => Math.max(m, s.rss), 0) };
      }
    }
  } catch (e) {
    for (const [k,r] of res.entries()) {
      if (!r.stats && samples[k].length) summarizeSamples(r, samples[k]);
      r.error = e?.message ?? String(e);
    }
  } finally {
    progress?.close();
    for (const [k, d] of drivers.entries()) {
      try { await d.close?.(); } catch (e) { res[k].error ??= `teardown: ${e.message}`; }
    }
    await closeChromes();
    for (const sv of servers) await sv.stop();
  }
  return res;
}

export async function cmdList(opt) {
  const cfg = await loadConfig(opt);
  const cases = opt.cmd ? selectCases(opt, cfg, []) : normCases(cfg);
  if (!cases.length) return console.log("no cases (no bench.config.* here)");
  for (const c of cases) {
    const what = c.kind === "samples" ? (typeof c.samples === "string" ? c.samples : "(external)") : c.cmd ? (Array.isArray(c.cmd) ? c.cmd.join(" ") : c.cmd) : c.http ? (c.http.url ?? c.http) : c.browser ? (c.browser.url ?? "(action)") : c.electron ? (c.electron.exe ?? c.electron.app ?? ".") : c.webview ? (c.webview.cmd ?? "(attach)") : "fn";
    console.log(`${pad(c.name, 28)} ${pad(c.kind, 8)} ${what}${c.budget ? `  budget ${JSON.stringify(c.budget)}` : ""}`);
  }
}

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() ? file : null;
  } catch { return null; }
}
function onPath(name) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const found = executable(path.join(dir, IS_WIN ? `${name}.exe` : name));
    if (found) return found;
  }
}
export function cmdDoctor(opt) {
  const tools = {};
  const add = (key, value, hint) => { tools[key] = {available: !!value, detail: value || hint}; };
  add("runtime", IS_BUN || Number(process.versions.node.split(".")[0]) >= 20 ? RUNTIME : null, "Use Node 20+ for the runner");
  add("WebSocket", typeof WebSocket === "function" && "built in", "Use Node 22+ for browser, electron and webview");
  let browser;
  try { browser = executable(findChrome()); } catch {}
  add("browser", browser, "Set BENCH_CHROME to an executable Chrome, Chromium, Edge or Brave");
  add("V8 profiler", nodeModule.isBuiltin("node:inspector/promises") && "node:inspector/promises", "Use a Node build with inspector support for fn -P");
  add("native profiler", getNativeTool(), "Use macOS sample or Linux perf with profiling permissions, or import samples");
  add("Python profiler", onPath("python3") || onPath("python"), "Put a Python with cProfile on PATH; avoid -E/-I");
  add("process resources", getTimeFlag() && `/usr/bin/time ${getTimeFlag()}`, "Use a cmd emitting BENCH:metric for CPU and memory");
  add("adb", onPath("adb"), "Put Android SDK platform-tools on PATH for launches, or import AndroidX JSON");
  const schema = process.platform === "darwin" && spawnSync("xcrun", ["xcresulttool", "get", "test-results", "metrics", "--schema"], {encoding:"utf8",timeout:10000});
  add("xcresulttool", schema?.status === 0 && schema.stdout.includes("measurements") && "XCTest metrics schema available", "Select Xcode with xcresulttool test-results metrics support, or import exported metrics JSON");
  if (opt.json) console.log(JSON.stringify(tools, null, 2));
  else for (const [key, tool] of Object.entries(tools)) console.log(`${tool.available ? "ok" : "missing"}  ${key}: ${tool.detail}`);
}
