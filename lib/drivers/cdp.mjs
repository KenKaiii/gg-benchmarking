import fs from "node:fs";
import { fmtMs } from "../format.mjs";
import { sleep } from "../runtime.mjs";
import { FRAME_SCRIPT, PAGE_HELPERS, makePage } from "./page.mjs";

export function cdpConnect(wsUrl) {
  if (typeof WebSocket !== "function") throw new Error("browser, electron and webview cases need a global WebSocket: Node >= 22 or Bun");
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const listeners = new Map();
    ws.onerror = () => reject(new Error(`cannot connect to ${wsUrl}`));
    ws.onmessage = (ev) => {
      const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
      if (m.id != null) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}${m.error.data ? ` (${m.error.data})` : ""}`));
        else p.resolve(m.result);
      } else for (const fn of [...(listeners.get(`${m.sessionId ?? ""}|${m.method}`) ?? [])]) fn(m.params ?? {});
    };
    ws.onclose = () => {
      conn.closed = true;
      for (const p of pending.values()) p.reject(new Error(`${p.method}: connection closed`));
      pending.clear();
    };
    const conn = {
      closed: false,
      send(method, params = {}, sessionId) {
        if (conn.closed) return Promise.reject(new Error(`${method}: connection closed`));
        const i = ++id;
        ws.send(JSON.stringify(sessionId ? { id: i, method, params, sessionId } : { id: i, method, params }));
        return new Promise((res, rej) => pending.set(i, { resolve: res, reject: rej, method }));
      },
      on(method, fn, sessionId = "") {
        const k = `${sessionId}|${method}`;
        const set = listeners.get(k) ?? listeners.set(k, new Set()).get(k);
        set.add(fn);
        return () => set.delete(fn);
      },
      // An event as a promise that never rejects unobserved: { promise, cancel }.
      wait(method, sessionId, timeout, pred = () => true) {
        let off;
        let timer;
        let cancel;
        const promise = new Promise((res, rej) => {
          off = conn.on(method, (p) => pred(p) && (clearTimeout(timer), off(), res(p)), sessionId);
          timer = setTimeout(() => (off(), rej(new Error(`timed out after ${fmtMs(timeout)} waiting for ${method}`))), timeout);
          cancel = () => (clearTimeout(timer), off(), res(null));
        });
        promise.catch(() => {});
        return { promise, cancel };
      },
      close() {
        try {
          ws.close();
        } catch {}
      },
    };
    ws.onopen = () => resolve(conn);
  });
}

// Reads a URL from a child's stderr; by default Chrome's "DevTools listening on ws://..." line.
export function readStderrUrl(child, what, timeout, re = /DevTools listening on (ws:\/\/\S+)/) {
  return new Promise((resolve, reject) => {
    let tail = "";
    let done = false;
    const end = (err, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stderr.off("data", onData);
      child.off("exit", onExit);
      err ? reject(new Error(`${err}${tail.trim() ? `: ${tail.trim().slice(-400)}` : ""}`)) : resolve(v);
    };
    const onData = (d) => {
      tail = (tail + d).slice(-8000);
      const m = tail.match(re);
      if (m) end(null, m[1]);
    };
    const onExit = (code) => end(`${what} exited (code ${code}) before it was ready`);
    const timer = setTimeout(() => end(`${what}: not ready after ${fmtMs(timeout)}`), timeout);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", onData);
    child.once("exit", onExit);
    child.once("error", (e) => end(`${what}: ${e.message}`));
  });
}

// Attach to a page target and return the page API on it.
export async function cdpAttach(conn, targetId, { viewport, inject = true, preparing } = {}) {
  const { sessionId } = await conn.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (m, p) => conn.send(m, p, sessionId);
  await Promise.all([send("Page.enable"), send("Runtime.enable")]);
  if (inject) {
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FRAME_SCRIPT });
    await send("Runtime.evaluate", { expression: FRAME_SCRIPT }).catch(() => {});
  }
  if (viewport) await send("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.deviceScaleFactor ?? 0, mobile: !!viewport.isMobile });
  return cdpPage(conn, sessionId, targetId, preparing);
}

const KEYS = {
  Enter: [13, "\r"], Tab: [9, "\t"], Backspace: [8], Delete: [46], Escape: [27], Space: [32, " "], " ": [32, " "],
  ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40], Home: [36], End: [35], PageUp: [33], PageDown: [34],
  Shift: [16], Control: [17], Alt: [18], Meta: [91],
};
const MODS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
function keyInfo(key) {
  if (KEYS[key]) return { key: key === "Space" ? " " : key, code: key === " " ? "Space" : key, vk: KEYS[key][0], text: KEYS[key][1] };
  if (/^F\d{1,2}$/.test(key)) return { key, code: key, vk: 111 + Number(key.slice(1)) };
  const up = key.toUpperCase();
  const code = /^[A-Z]$/.test(up) ? `Key${up}` : /^\d$/.test(key) ? `Digit${key}` : "";
  return { key, code, vk: /^[A-Z0-9]$/.test(up) ? up.charCodeAt(0) : 0, text: key.length === 1 ? key : undefined };
}

const HELPERS_INIT = `(window.__benchH ??= ${PAGE_HELPERS})`;
// Names the kit's own in-page code, so profiles show it as (bench) instead of your page's code.
const BENCH_SRC = "bench://kit";

export function cdpPage(conn, sessionId, targetId, preparing = () => false) {
  const send = (m, p) => conn.send(m, p, sessionId);
  let mouse = { x: 0, y: 0 };
  const evalExpr = async (expression) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await send("Runtime.evaluate", { expression: `${HELPERS_INIT}, (${expression})\n//# sourceURL=${BENCH_SRC}`, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) {
          const d = r.exceptionDetails;
          throw Object.assign(new Error(`page: ${(d.exception?.description ?? d.text).split("\n")[0]}`), { page: true });
        }
        return r.result.value;
      } catch (e) {
        // A navigation can destroy the context mid-call (reloads, SPA boot): retry briefly on the new document.
        if (e.page || attempt >= 20 || !/context|destroyed|navigat|Target closed|not find/i.test(e.message)) throw e;
        await sleep(50);
      }
    }
  };
  const mouseEv = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "none", ...extra });
  const keyEv = async (key, modifiers = 0) => {
    const k = keyInfo(key);
    const text = modifiers & ~MODS.Shift ? undefined : k.text;
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
    // Pipelined: CDP keeps message order, so keyUp needn't wait for keyDown's reply.
    await Promise.all([send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, text, unmodifiedText: text }), send("Input.dispatchKeyEvent", { type: "keyUp", ...base })]);
  };
  const core = {
    kind: "cdp",
    send,
    evalExpr,
    async goto(url, { waitUntil = "load", timeout = 30_000 } = {}) {
      const ev = waitUntil === "domcontentloaded" ? "Page.domContentEventFired" : "Page.loadEventFired";
      const w = waitUntil === "commit" ? null : conn.wait(ev, sessionId, timeout);
      const r = await send("Page.navigate", { url });
      if (r.errorText) {
        w?.cancel();
        throw new Error(`goto ${url}: ${r.errorText}`);
      }
      // Same-document navigations (hash changes) have no loaderId and fire no load event.
      if (w && r.loaderId) await w.promise;
      else w?.cancel();
    },
    async reload({ waitUntil = "load", timeout = 30_000 } = {}) {
      const w = conn.wait(waitUntil === "domcontentloaded" ? "Page.domContentEventFired" : "Page.loadEventFired", sessionId, timeout);
      await send("Page.reload");
      await w.promise;
    },
    async click(sel, { timeout = 10_000, clickCount = 1, force = false } = {}) {
      const { x, y } = await evalExpr(`window.__benchH.point(${JSON.stringify(sel)}, ${timeout}, ${!!force})`);
      await Promise.all([mouseEv("mouseMoved", x, y), mouseEv("mousePressed", x, y, { button: "left", clickCount }), mouseEv("mouseReleased", x, y, { button: "left", clickCount })]);
      mouse = { x, y };
    },
    async mouseClick(x, y) {
      await mouseEv("mouseMoved", x, y);
      await mouseEv("mousePressed", x, y, { button: "left", clickCount: 1 });
      await mouseEv("mouseReleased", x, y, { button: "left", clickCount: 1 });
      mouse = { x, y };
    },
    async mouseMove(x, y) {
      await mouseEv("mouseMoved", x, y);
      mouse = { x, y };
    },
    async hover(sel, { timeout = 10_000, force = false } = {}) {
      const { x, y } = await evalExpr(`window.__benchH.point(${JSON.stringify(sel)}, ${timeout}, ${!!force})`);
      await mouseEv("mouseMoved", x, y);
      mouse = { x, y };
    },
    setViewport: ({ width, height, deviceScaleFactor = 0 }) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false }),
    async screenshot({ path: file } = {}) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      const buf = Buffer.from(data, "base64");
      if (file) fs.writeFileSync(file, buf);
      return buf;
    },
    async focus(sel, timeout = 10_000) {
      await evalExpr(`window.__benchH.point(${JSON.stringify(sel)}, ${timeout}).then(() => window.__benchH.find(${JSON.stringify(sel)}).focus())`);
    },
    async typeText(text, delay = 0) {
      // Only untimed setup can pipeline keys; measured actions keep their original pacing.
      const pending = !delay && preparing() ? [] : null;
      for (const ch of text) {
        const key = keyEv(ch === "\n" ? "Enter" : ch);
        if (pending) {
          pending.push(key);
          if (pending.length === 16 || ch === "\n") {
            await Promise.all(pending);
            pending.length = 0;
          }
        } else {
          await key;
          if (delay) await sleep(delay);
        }
      }
      if (pending?.length) await Promise.all(pending);
    },
    async press(combo) {
      const parts = combo.split("+").filter(Boolean);
      const key = parts.pop() ?? "+";
      const mods = parts.reduce((a, m) => a | (MODS[m] ?? 0), 0);
      await keyEv(key, mods);
    },
    async insertText(text) {
      await send("Input.insertText", { text });
    },
    async wheel(dx, dy, sel) {
      let pt = sel ? await evalExpr(`window.__benchH.point(${JSON.stringify(sel)}, 10000)`) : null;
      if (!pt) pt = mouse.x || mouse.y ? mouse : await evalExpr("({ x: innerWidth / 2, y: innerHeight / 2 })");
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: dx, deltaY: dy });
      mouse = pt;
    },
    async close() {
      await conn.send("Target.closeTarget", { targetId }).catch(() => {});
    },
  };
  return makePage(core);
}

export async function cdpProfile(page, fn) {
  await page.cdp("Profiler.enable");
  await page.cdp("Profiler.setSamplingInterval", { interval: 200 });
  await page.cdp("Profiler.start");
  try {
    await fn();
  } finally {
    var { profile } = await page.cdp("Profiler.stop");
  }
  return profile;
}
