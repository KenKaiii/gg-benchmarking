import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fmtMs } from "../format.mjs";
import { getNativeTool, nativeSampler } from "../profile/native.mjs";
import { IS_WIN, killTree, live, now, sleep } from "../runtime.mjs";
import { FRAME_SCRIPT, PAGE_HELPERS, makePage, uiSample } from "./page.mjs";
import { makeCheck, parseBenchLine, stableHash, toRe } from "./shared.mjs";

let collectorP = null;
function getCollector() {
  return (collectorP ??= (async () => {
    const http = await import("node:http");
    const port = Number(process.env.BENCH_PORT ?? 47615);
    const clientSrc = fs.readFileSync(new URL("../../client.js", import.meta.url), "utf8").replace("/*FRAME_SCRIPT*/", () => FRAME_SCRIPT).replace("/*PAGE_HELPERS*/ {}", () => PAGE_HELPERS);
    const helloWaiters = new Set();
    let seq = 0;
    let cmdSeq = 0;
    let current = null;
    const readBody = (req) =>
      new Promise((resolve) => {
        let b = "";
        req.setEncoding("utf8");
        req.on("data", (d) => (b += d));
        req.on("end", () => {
          try {
            resolve(JSON.parse(b || "{}"));
          } catch {
            resolve({});
          }
        });
      });
    const flush = (pg) => {
      if (!pg.waiter || !pg.queue.length) return;
      const res = pg.waiter;
      pg.waiter = null;
      clearTimeout(pg.waitTimer);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(pg.queue.shift().body);
    };
    const disconnect = (err) => {
      if (!current) return;
      clearTimeout(current.waitTimer);
      current.waiter?.writeHead(410).end();
      for (const p of current.pending.values()) p.reject(err);
      current = null;
    };
    const server = http.createServer(async (req, res) => {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-headers", "*");
      res.setHeader("access-control-allow-private-network", "true");
      res.setHeader("cache-control", "no-store");
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/client.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        return res.end(clientSrc);
      }
      if (url.pathname === "/hello" && req.method === "POST") {
        const body = await readBody(req);
        const pg = { id: ++seq, href: body.href, ua: body.ua, at: now(), queue: [], waiter: null, pending: new Map() };
        // A new document replaces the old one: its in-flight commands can never answer.
        disconnect(new Error("webview navigated"));
        current = pg;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: pg.id }));
        for (const w of [...helloWaiters]) w(pg);
        return;
      }
      const result = url.pathname === "/result" && req.method === "POST";
      if (url.pathname === "/poll" || result) {
        const body = result ? await readBody(req) : null;
        const pg = current;
        if (!pg || pg.id !== (result ? body?.id : Number(url.searchParams.get("id")))) return res.writeHead(410).end();
        if (result) {
          const p = pg.pending.get(body.cmd);
          if (!p) return res.writeHead(204).end();
          pg.pending.delete(body.cmd);
          body.error != null ? p.reject(Object.assign(new Error(`page: ${body.error}`), { page: true })) : p.resolve(body.value);
          // Return the next command on this response, rather than waiting for another GET.
          if (!url.searchParams.has("next")) return res.writeHead(204).end();
        }
        clearTimeout(pg.waitTimer);
        pg.waiter?.writeHead(204).end();
        pg.waiter = res;
        pg.waitTimer = setTimeout(() => pg.waiter === res && ((pg.waiter = null), res.writeHead(204).end()), 20_000);
        // The request closes after its body is read, before the waiting response closes.
        res.on("close", () => pg.waiter === res && ((pg.waiter = null), clearTimeout(pg.waitTimer)));
        return flush(pg);
      }
      res.writeHead(404).end();
    });
    await new Promise((resolve, reject) => {
      server.once("error", (e) =>
        reject(e.code === "EADDRINUSE" ? new Error(`webview: port ${port} is busy (another bench running?); set BENCH_PORT and point the app's script tag at it`) : e),
      );
      server.listen(port, "127.0.0.1", resolve);
    });
    server.unref();
    return {
      port,
      get current() {
        return current;
      },
      nextHello(timeout) {
        let w;
        let timer;
        const promise = new Promise((resolve, reject) => {
          w = (pg) => (helloWaiters.delete(w), clearTimeout(timer), resolve(pg));
          helloWaiters.add(w);
          timer = setTimeout(() => (helloWaiters.delete(w), reject(new Error(`webview: no page loaded client.js within ${fmtMs(timeout)} (is the script tag in the app's HTML, and does its CSP allow http://127.0.0.1:${port}?)`))), timeout);
        });
        promise.catch(() => {});
        return { promise, cancel: () => (helloWaiters.delete(w), clearTimeout(timer)) };
      },
      send(cmd, timeout = 60_000) {
        const pg = current;
        if (!pg) return Promise.reject(new Error("webview: no page connected"));
        const id = ++cmdSeq;
        return new Promise((resolve, reject) => {
          const body = JSON.stringify({ ...cmd, id });
          const timer = setTimeout(() => {
            pg.pending.delete(id);
            pg.queue = pg.queue.filter((item) => item.id !== id);
            reject(new Error(`webview: ${cmd.op} got no answer in ${fmtMs(timeout)}`));
          }, timeout);
          pg.pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
          pg.queue.push({ id, body });
          flush(pg);
        });
      },
      // The app died: nothing on the current page can answer any more.
      dropPage: disconnect,
      close() {
        server.close();
        server.closeAllConnections?.();
      },
    };
  })());
}

function webviewPage(col, timeout) {
  const send = async (cmd) => {
    for (let attempt = 0; ; attempt++) {
      try {
        if (!col.current) await col.nextHello(timeout).promise;
        return await col.send(cmd, timeout);
      } catch (e) {
        // A reload or SPA boot replaced the document mid-command: retry on the new one.
        if (e.page || attempt >= 20 || !/navigated/.test(e.message)) throw e;
        await sleep(50);
      }
    }
  };
  const navigate = async (op, url) => {
    const h = col.nextHello(timeout);
    await col.send({ op, url }, timeout).catch(() => {});
    await h.promise;
    await send({ op: "eval", expr: `window.__benchH.until(() => document.readyState === "complete", ${timeout}, "load")` });
  };
  const page = makePage({
    kind: "webview",
    send: () => Promise.reject(new Error("webview cases have no DevTools protocol; use page.eval")),
    evalExpr: (expr) => send({ op: "eval", expr }),
    goto: (url) => navigate("goto", url),
    reload: () => navigate("reload"),
    click: (sel, o = {}) => send({ op: "click", sel, timeout: o.timeout, clickCount: o.clickCount, force: !!o.force }),
    hover: (sel, o = {}) => send({ op: "hover", sel, timeout: o.timeout, force: !!o.force }),
    mouseClick: (x, y) => send({ op: "mouseClick", x, y }),
    mouseMove: (x, y) => send({ op: "mouseMove", x, y }),
    focus: (sel) => send({ op: "focus", sel }),
    fill: (sel, text) => send({ op: "fill", sel, text }),
    type: (sel, text, o = {}) => send({ op: "type", sel, text, delay: o.delay ?? 0 }),
    pressOn: (sel, key) => send({ op: "press", sel, key }),
    typeText: (text, delay) => send({ op: "type", text, delay }),
    press: (key) => send({ op: "press", key }),
    insertText: (text) => send({ op: "insertText", text }),
    wheel: (dx, dy, sel) => send({ op: "wheel", dx, dy, sel }),
    close: async () => {},
  });
  // A partially completed batch must never be replayed on a new document.
  page.batch = async (fn, arg) => {
    if (typeof fn !== "function") throw new TypeError("webview: batch expects a page function");
    return col.send({ op: "batch", fn: fn.toString(), arg }, timeout);
  };
  return page;
}

export async function webviewDriver(c, cfg) {
  const w = c.webview;
  const dir = cfg.dir ?? process.cwd();
  const col = await getCollector();
  const timeout = c.timeout ?? 60_000;
  const each = !!w.cmd && (c.cold || w.launch === "each" || (w.launch !== "once" && !w.action));
  const markOn = Object.entries(c.markOn ?? {}).map(([k, v]) => [k, toRe(v)]);
  const check = makeCheck(c);
  const page = webviewPage(col, timeout);
  const waitReady = () => (w.ready ? page.waitFor(w.ready, { timeout }) : page.waitFor(() => document.readyState === "complete", { timeout }));

  // Launch the app and time it: process start → client.js connected → ready.
  const appCwd = w.cwd ? path.resolve(dir, w.cwd) : dir;
  async function launch(onSpawn) {
    const s = { marks: {}, spans: {}, metrics: {} };
    const hello = col.nextHello(timeout);
    const t0 = now();
    const child = spawn(w.cmd, { cwd: appCwd, env: { ...process.env, ...c.env, ...w.env, BENCH: "1" }, shell: true, detached: !IS_WIN, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    live.add(child);
    let tail = "";
    for (const stream of [child.stdout, child.stderr]) {
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line.startsWith("BENCH:")) parseBenchLine(line, t0, s);
          else {
            tail = (tail + line + "\n").slice(-2000);
            for (const [k, re] of markOn) if (!(k in s.marks) && re.test(line)) s.marks[k] = now() - t0;
          }
        }
      });
    }
    onSpawn?.(child);
    const app = { child, s, closing: false };
    child.once("exit", (code) => !app.closing && col.dropPage(new Error(`webview app exited (code ${code}) mid-sample${tail.trim() ? `\n${tail.trim().slice(-400)}` : ""}`)));
    app.close = async () => {
      app.closing = true;
      hello.cancel();
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((r) => child.once("exit", r));
        killTree(child, "SIGTERM");
        await Promise.race([exited, sleep(2000)]);
        killTree(child, "SIGKILL");
      }
      live.delete(child);
    };
    try {
      const exited = new Promise((_, rej) => child.once("exit", (code) => rej(new Error(`webview app exited (code ${code}) before client.js connected`))));
      exited.catch(() => {});
      await Promise.race([hello.promise, exited]);
      s.marks.client = now() - t0;
      await waitReady();
      s.marks.ready = now() - t0;
      s.ms = s.marks.ready;
      return app;
    } catch (err) {
      await app.close();
      err.message = `${err.message}${tail.trim() ? `\n${tail.trim().slice(-600)}` : ""}`;
      throw err;
    }
  }

  let app = null;
  const ensure = async () => {
    if (w.cmd) app ??= await launch();
    else if (!col.current) {
      process.stderr.write(`bench: waiting for the app to load http://127.0.0.1:${col.port}/client.js (start it now)...\n`);
      await col.nextHello(timeout).promise;
      await waitReady();
    }
  };
  return {
    kind: "webview",
    async run(i, flags = {}) {
      let s;
      let out;
      if (each) {
        if (c.before) typeof c.before === "string" ? spawnSync(c.before, { shell: true, cwd: dir }) : await c.before();
        const a = await launch();
        try {
          s = a.s;
          if (w.action) {
            const u = await uiSample(page, { action: w.action }, i, { app: a });
            Object.assign(s.marks, u.marks);
            Object.assign(s.metrics, u.metrics);
            s.marks.action = s.marks.ready + u.ms;
            s.ms = s.marks.action;
            out = u.out;
          }
          if (check) s.fail = await check(out, page);
        } finally {
          await a.close();
        }
      } else {
        await ensure();
        if (w.before) await w.before(page);
        s = await uiSample(page, w, i, { app });
        out = s.out;
        if (check) s.fail = await check(out, page);
      }
      if (flags.hash && c.hash !== false && out !== undefined) s.outHash = stableHash(out);
      delete s.out;
      return s;
    },
    // WebKit's JS can't be profiled from outside: sample the app's own process (Rust/Bun/Zig main) natively.
    async profile(budgetMs = 300) {
      const note = "native: app process; webview JS runs in WebKit's own process (profile it in Safari's Web Inspector)";
      if (!getNativeTool()) return { profiles: [], runs: 0, note: "webview JS can't be profiled from outside and no native sampler is available" };
      let sampler = null;
      if (each) {
        const a = await launch((child) => (sampler = nativeSampler(child.pid, null, appCwd)));
        try {
          if (w.action) await uiSample(page, { action: w.action }, -1, { app: a });
        } finally {
          var prof = await sampler?.stop();
          await a.close();
        }
      } else {
        await ensure();
        if (w.before) await w.before(page);
        sampler = app ? nativeSampler(app.child.pid, null, appCwd) : null;
        // The sampler attaches ~100ms late: repeat the interaction for the whole profile window.
        const end = now() + Math.max(budgetMs, 400);
        try {
          let n = 0;
          do {
            if (n++ && w.before) await w.before(page);
            await uiSample(page, w, -1, { app });
          } while (now() < end);
        } finally {
          var prof = await sampler?.stop();
        }
      }
      return { profiles: prof ? [prof] : [], runs: 1, note: prof ? note : "native sampler got no samples" };
    },
    async close() {
      await app?.close();
    },
  };
}
