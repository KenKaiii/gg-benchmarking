import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fmtMs } from "../format.mjs";
import { nodeInspectors } from "../profile/inspector.mjs";
import { IS_WIN, killTree, live, now, sleep } from "../runtime.mjs";
import { NO_THROTTLE } from "./browser.mjs";
import { cdpConnect, cdpPage, cdpProfile, readStderrUrl } from "./cdp.mjs";
import { FRAME_SCRIPT, PROFILE_ENOUGH_MS, uiSample } from "./page.mjs";
import { makeCheck, parseBenchLine, stableHash, toRe } from "./shared.mjs";

function resolveElectron(dirs) {
  for (const base of dirs) {
    try {
      const p = createRequire(path.join(base, "x.js"))("electron");
      if (typeof p === "string" && fs.existsSync(p)) return p;
    } catch {}
  }
  throw new Error("electron cases need electron in the project (or electron.exe: the packaged app binary)");
}

export async function electronDriver(c, cfg, plan) {
  const e = c.electron === true ? {} : c.electron;
  const dir = cfg.dir ?? process.cwd();
  const exe = e.exe ?? resolveElectron([process.cwd(), dir]);
  const appArgs = e.exe ? (e.args ?? []) : [e.app ?? ".", ...(e.args ?? [])];
  const cwd = e.cwd ? path.resolve(dir, e.cwd) : c.cwd ? path.resolve(c.cwd) : dir;
  const each = c.cold || e.launch === "each" || (e.launch !== "once" && !e.action);
  const pick = e.window ? toRe(e.window) : null;
  const markOn = Object.entries(c.markOn ?? {}).map(([k, v]) => [k, toRe(v)]);
  const timeout = c.timeout ?? 60_000;
  const check = makeCheck(c);

  // Ready = the `ready` selector/function is true, else the first real document has loaded.
  const waitReady = (page) =>
    typeof e.ready === "function" || typeof e.ready === "string"
      ? page.waitFor(e.ready, { timeout })
      : page.waitFor(() => location.href !== "about:blank" && document.readyState === "complete", { timeout });

  async function launch({ brk = false, inspect = false, renderer = false } = {}) {
    const s = { marks: {}, spans: {}, metrics: {} };
    const insp = brk || inspect ? nodeInspectors({ brk }) : null;
    // Startup profiles run from the first line; interaction profiles only around the action.
    if (brk) await insp.start();
    const flags = ["--remote-debugging-port=0", ...NO_THROTTLE, ...(insp ? [insp.flag.replace("127.0.0.1:", "")] : [])];
    const t0 = now();
    const child = spawn(exe, [...flags, ...appArgs], { cwd, env: { ...process.env, ...c.env, ...e.env, BENCH: "1" }, detached: !IS_WIN, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    live.add(child);
    let tail = "";
    const onLine = (line) => {
      if (line.startsWith("BENCH:")) return parseBenchLine(line, t0, s);
      if (insp?.onLine(line)) return;
      tail = (tail + line + "\n").slice(-2000);
      for (const [k, re] of markOn) if (!(k in s.marks) && re.test(line)) s.marks[k] = now() - t0;
    };
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, nl).replace(/\r$/, ""));
        buf = buf.slice(nl + 1);
      }
    });
    let ebuf = "";
    child.stderr.on("data", (d) => {
      ebuf += d;
      let nl;
      while ((nl = ebuf.indexOf("\n")) >= 0) {
        onLine(ebuf.slice(0, nl).replace(/\r$/, ""));
        ebuf = ebuf.slice(nl + 1);
      }
    });
    const app = { child, insp, conn: null, page: null, s, t0, rendererProfile: null };
    app.close = async () => {
      insp?.close();
      app.conn?.close();
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((r) => child.once("exit", r));
        killTree(child, "SIGTERM");
        await Promise.race([exited, sleep(2000)]);
        killTree(child, "SIGKILL");
      }
      live.delete(child);
    };
    try {
      const url = await readStderrUrl(child, "electron", timeout);
      const conn = (app.conn = await cdpConnect(url));
      // Auto-attach pauses each new window until we resume it, so the frame recorder (and a
      // profile) are in place before the app's first line of renderer code runs.
      const attached = new Promise((resolve) => {
        conn.on("Target.attachedToTarget", async ({ sessionId, targetInfo, waitingForDebugger }) => {
          const send = (m, p) => conn.send(m, p, sessionId);
          const wanted = targetInfo.type === "page" && !targetInfo.url.startsWith("devtools://") && (!pick || pick.test(targetInfo.url) || targetInfo.url === "about:blank");
          if (!wanted || app.page) {
            if (waitingForDebugger) send("Runtime.runIfWaitingForDebugger").catch(() => {});
            return;
          }
          s.marks.window = now() - t0;
          try {
            await Promise.all([send("Page.enable"), send("Runtime.enable"), send("Page.addScriptToEvaluateOnNewDocument", { source: FRAME_SCRIPT })]);
            if (renderer) {
              await send("Profiler.enable");
              await send("Profiler.setSamplingInterval", { interval: 200 });
              await send("Profiler.start");
            }
          } catch {}
          if (waitingForDebugger) await send("Runtime.runIfWaitingForDebugger").catch(() => {});
          await send("Runtime.evaluate", { expression: FRAME_SCRIPT }).catch(() => {});
          app.page = cdpPage(conn, sessionId, targetInfo.targetId);
          resolve(app.page);
        });
      });
      await conn.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      let to;
      await Promise.race([attached, new Promise((_, rej) => (to = setTimeout(() => rej(new Error(`electron: no window after ${fmtMs(timeout)}`)), timeout)))]).finally(() => clearTimeout(to));
      await waitReady(app.page);
      s.marks.ready = now() - t0;
      s.ms = s.marks.ready;
      return app;
    } catch (err) {
      await app.close();
      err.message = `electron: ${err.message}${tail.trim() ? `\n${tail.trim().slice(-600)}` : ""}`;
      throw err;
    }
  }

  let app = null;
  const ensureApp = async () => {
    if (!app) app = await launch({ inspect: plan.profile });
    return app;
  };
  const interact = async (i) => {
    const a = await ensureApp();
    if (e.before) await e.before(a.page);
    return uiSample(a.page, e, i, { app: a });
  };

  return {
    kind: "electron",
    async run(i, flags = {}) {
      let s;
      let out;
      if (each) {
        if (c.before) typeof c.before === "string" ? spawnSync(c.before, { shell: true, cwd }) : await c.before();
        const a = await launch();
        try {
          s = a.s;
          if (e.action) {
            const u = await uiSample(a.page, { action: e.action }, i, { app: a });
            Object.assign(s.marks, u.marks);
            Object.assign(s.metrics, u.metrics);
            s.marks.action = s.marks.ready + u.ms;
            s.ms = s.marks.action;
            out = u.out;
          }
          if (check) s.fail = await check(out, a.page);
        } finally {
          await a.close();
        }
      } else {
        s = await interact(i);
        out = s.out;
        if (check) s.fail = await check(out, app.page);
      }
      if (flags.hash && c.hash !== false && out !== undefined) s.outHash = stableHash(out);
      delete s.out;
      return s;
    },
    async profile(budgetMs = 300) {
      if (each) {
        // Startup: main paused at its first line (--inspect-brk), renderer profiled from its first line.
        const a = await launch({ brk: true, renderer: true });
        try {
          const { profile } = await a.page.cdp("Profiler.stop");
          const main = await a.insp.stop();
          return { profiles: [profile], main, runs: 1 };
        } finally {
          await a.close();
        }
      }
      const a = await ensureApp();
      await a.insp?.start();
      let runs = 0;
      const end = now() + budgetMs;
      let spent = 0;
      const profile = await cdpProfile(a.page, async () => {
        do {
          if (e.before) await e.before(a.page);
          spent += (await uiSample(a.page, e, -1, { app: a })).ms;
          runs++;
        } while (now() < end && spent < PROFILE_ENOUGH_MS);
      });
      const main = a.insp ? await a.insp.stop() : [];
      return { profiles: [profile], main, runs };
    },
    async close() {
      await app?.close();
    },
  };
}
