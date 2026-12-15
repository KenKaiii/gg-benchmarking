import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { toRe } from "./drivers/shared.mjs";
import { fmtMs } from "./format.mjs";
import { nodeInspectors } from "./profile/inspector.mjs";
import { profEnv, pyWindow } from "./profile/subprocess.mjs";
import { IS_WIN, killTree, live, now, sleep, tmpDir } from "./runtime.mjs";

// Starts a server (or any long-running helper), waits until it is ready, and returns a handle to stop it.
export async function startServe(spec, { profile = false, dir = process.cwd() } = {}) {
  const s = typeof spec === "string" ? { cmd: spec } : spec;
  const ready = s.ready ?? s.url;
  if (!s.cmd || ready == null) throw new Error("serve needs cmd plus ready (a regex for its output) or url (polled until it answers 2xx)");
  const isUrl = typeof ready === "string" && /^https?:\/\//.test(ready);
  const re = isUrl ? null : toRe(ready);
  const insp = profile ? nodeInspectors() : null;
  const pdir = profile ? tmpDir("bench-serve-") : null;
  const env = { ...process.env, ...s.env, BENCH: "1", ...(pdir ? { ...profEnv(pdir, { node: false }), BENCH_PYPROF_MODE: "window" } : {}) };
  delete env.BUN_OPTIONS;
  if (process.env.BUN_OPTIONS) env.BUN_OPTIONS = process.env.BUN_OPTIONS;
  if (insp) env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} ${insp.flag}`.trim();
  const t0 = now();
  const child = spawn(s.cmd, { cwd: s.cwd ? path.resolve(dir, s.cwd) : dir, env, shell: true, detached: !IS_WIN, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  live.add(child);
  let tail = "";
  let settled = false;
  const timeout = s.timeout ?? 60_000;
  const readyMs = await new Promise((resolve, reject) => {
    const ok = () => !settled && ((settled = true), clearTimeout(timer), resolve(now() - t0));
    const fail = (m) => !settled && ((settled = true), clearTimeout(timer), reject(new Error(`serve ${s.cmd}: ${m}${tail.trim() ? `\n${tail.trim().slice(-600)}` : ""}`)));
    const timer = setTimeout(() => {
      const hint = isUrl && /127\.0\.0\.1/.test(ready) && /localhost|\[::1\]/.test(tail) ? " (it may listen on ::1 only: use localhost in url, or bind 127.0.0.1)" : "";
      fail(`not ready after ${fmtMs(timeout)}${hint}`);
    }, timeout);
    const onLine = (line) => {
      if (insp?.onLine(line)) return;
      tail = (tail + line + "\n").slice(-4000);
      if (re && re.test(line)) ok();
    };
    for (const stream of [child.stdout, child.stderr]) {
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          onLine(buf.slice(0, nl).replace(/\r$/, ""));
          buf = buf.slice(nl + 1);
        }
        if (re && !settled && re.test(buf)) ok();
      });
    }
    child.once("error", (e) => fail(e.message));
    child.once("exit", (code, sig) => fail(`exited (${code ?? sig}) before it was ready`));
    if (isUrl) {
      (async () => {
        while (!settled) {
          try {
            const r = await fetch(ready, { signal: AbortSignal.timeout(2000), redirect: "manual" });
            await r.arrayBuffer().catch(() => {});
            if (r.status < 400) return ok();
          } catch {}
          await sleep(50);
        }
      })();
    }
  }).catch(async (e) => {
    killTree(child, "SIGKILL");
    live.delete(child);
    insp?.close();
    throw e;
  });
  return {
    cmd: s.cmd,
    readyMs,
    insp,
    py: pdir ? pyWindow(pdir) : null,
    pid: child.pid,
    cwd: s.cwd ? path.resolve(dir, s.cwd) : dir,
    async stop() {
      insp?.close();
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((r) => child.once("exit", r));
        killTree(child, "SIGTERM");
        await Promise.race([exited, sleep(3000)]);
        killTree(child, "SIGKILL");
      }
      live.delete(child);
      if (pdir) fs.rmSync(pdir, { recursive: true, force: true });
    },
  };
}
