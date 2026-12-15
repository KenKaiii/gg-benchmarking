import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

// node:crypto loads lazily and node:util not at all: startup is paid on every bench run.
const require = createRequire(import.meta.url);
let cryptoMod;
export const createHash = (alg) => (cryptoMod ??= require("node:crypto")).createHash(alg);

export const IS_WIN = process.platform === "win32";
export const IS_BUN = !!process.versions.bun;
export const RUNTIME = IS_BUN ? `bun ${process.versions.bun}` : `node ${process.version}`;
export const now = () => performance.now();
// Self-benchmarking: phase marks for an outer bench run (BENCH_TRACE=1).
export const trace = process.env.BENCH_TRACE ? (n) => process.stderr.write(`BENCH:mark ${n}\n`) : () => {};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── environment ────────────────────────────────────────────────────────────
// Async so the git/pmset spawns overlap config loading instead of adding to it.
export async function captureEnv() {
  const run = (cmd, args) =>
    new Promise((resolve) => {
      try {
        execFile(cmd, args, { encoding: "utf8", timeout: 3000, windowsHide: true }, (err, out) => resolve(err ? null : out.trim()));
      } catch {
        resolve(null);
      }
    });
  const [sha, status, pm] = await Promise.all([
    run("git", ["rev-parse", "--short", "HEAD"]),
    run("git", ["status", "--porcelain", "--untracked-files=no"]),
    process.platform === "darwin" ? run("pmset", ["-g", "batt"]) : null,
  ]);
  const dirty = sha ? !!status : false;
  let power = null;
  if (process.platform === "darwin") {
    const p = pm;
    if (p) power = /AC Power/.test(p) ? "AC" : /Battery Power/.test(p) ? "battery" : null;
  } else if (process.platform === "linux") {
    try {
      const dir = "/sys/class/power_supply";
      for (const d of fs.readdirSync(dir)) {
        const f = path.join(dir, d, "online");
        if (fs.existsSync(f)) power = fs.readFileSync(f, "utf8").trim() === "1" ? "AC" : "battery";
      }
    } catch {}
  }
  const cpus = os.cpus();
  return {
    platform: `${process.platform}-${process.arch}`,
    os: os.release(),
    cpu: cpus[0]?.model?.trim() ?? "unknown",
    cores: cpus.length,
    memBytes: os.totalmem(),
    node: process.version,
    runtime: RUNTIME,
    git: sha ? `${sha}${dirty ? "*" : ""}` : null,
    power,
    load: IS_WIN ? null : Number(os.loadavg()[0].toFixed(2)),
    date: new Date().toISOString(),
  };
}

export const live = new Set();
export function killTree(child, signal = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (IS_WIN) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}
// Any exit path (errors included) takes the processes we started with it: no orphaned browsers or servers.
export const tempDirs = new Set();
export function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.add(d);
  return d;
}

export function registerCleanup() {
  process.on("exit", () => {
    for (const c of live) killTree(c, "SIGKILL");
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
  });
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      for (const c of live) killTree(c, "SIGKILL");
      process.exit(130);
    });
  }
}
