import { now, sleep } from "../runtime.mjs";
import { quantile, sortedF64 } from "../stats.mjs";

// UI profiles repeat short actions until this much action time is covered (or the window ends).
export const PROFILE_ENOUGH_MS = 100;

// Frame deltas (rAF) and long tasks, shared by every UI driver. Idempotent: injected per document.
export const FRAME_SCRIPT = `(() => {
  if (window.__benchStart) return;
  let on = false, ts = [], lt = [], hasLT = false;
  const loop = (t) => { if (on) ts.push(t); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  // WebKit ignores unknown entry types without throwing, so feature-detect instead of try/catch.
  if ((PerformanceObserver.supportedEntryTypes || []).includes("longtask")) { new PerformanceObserver((l) => { if (on) for (const e of l.getEntries()) lt.push(e.duration); }).observe({ type: "longtask" }); hasLT = true; }
  window.__benchStart = () => { ts = []; lt = []; on = true; };
  window.__benchStop = () => { on = false; const d = []; for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]); return { d, lt: hasLT ? lt : null }; };
})()
//# sourceURL=bench://frames`;

function frameMetrics(f, s) {
  if (!f) return;
  if (!f.d.length && s.ms > 100) s.noFrames = true;
  if (f.d.length) {
    const d = sortedF64(f.d);
    const med = quantile(d, 0.5);
    const period = med > 12 ? 1000 / 60 : med > 7 ? 1000 / 120 : med;
    s.metrics.frame_p95_ms = quantile(d, 0.95);
    s.metrics.frame_max_ms = d[d.length - 1];
    s.metrics.dropped_frames = f.d.reduce((a, x) => a + Math.max(0, Math.round(x / period) - 1), 0);
  }
  // No Long Tasks API (WebKit webviews): frames over 50ms are the closest proxy, under their own name.
  const lt = f.lt ?? f.d.filter((x) => x > 50);
  const key = f.lt ? "longtask" : "long_frame";
  s.metrics[`${key}s`] = lt.length;
  s.metrics[`${key}_max_ms`] = lt.length ? Math.max(...lt) : 0;
}

// In-page helpers shared by the CDP driver and the webview client (same source, same semantics).
export const PAGE_HELPERS = `{
  // sel: a CSS selector, or a locator spec { q, text, re, flags, nth }.
  findAll(sel) {
    let els = [...document.querySelectorAll(sel.q)];
    if (sel.text != null) { const re = sel.re ? new RegExp(sel.text, sel.flags) : null; els = els.filter((e) => (re ? re.test(e.textContent) : e.textContent.includes(sel.text))); }
    return els;
  },
  find(sel) {
    if (typeof sel === "string") return document.querySelector(sel);
    if (!sel || !sel.q) return sel;
    const els = window.__benchH.findAll(sel);
    return els[sel.nth < 0 ? els.length + sel.nth : sel.nth || 0] || null;
  },
  visible(el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"; },
  until(cond, timeout, label) {
    return new Promise((resolve, reject) => {
      let mo, iv, to;
      const done = (v, e) => { mo && mo.disconnect(); clearInterval(iv); clearTimeout(to); e ? reject(e) : resolve(v); };
      const check = () => { let v; try { v = cond(); } catch (e) { v = false; } if (v) done(v); return v; };
      if (check()) return;
      mo = new MutationObserver(check);
      mo.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
      iv = setInterval(check, 16);
      to = setTimeout(() => done(null, new Error("waitFor timed out after " + timeout + "ms: " + label)), timeout);
    });
  },
  async point(sel, timeout, force) {
    const h = window.__benchH;
    const el = await h.until(() => { const e = h.find(sel); return (force ? !!e : h.visible(e)) && e; }, timeout, String(sel));
    const r0 = el.getBoundingClientRect();
    if (r0.bottom < 0 || r0.top > innerHeight || r0.right < 0 || r0.left > innerWidth) el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  },
}`;

// The page API every UI case gets, on top of a driver core (CDP or the webview client).
export function makePage(core) {
  const lit = (v) => (v === undefined ? "undefined" : JSON.stringify(v));
  const call = (f, ...args) => core.evalExpr(typeof f === "function" ? `(${f})(${args.map(lit).join(", ")})` : String(f));
  const waitFor = (what, o = {}) => {
    const timeout = typeof o === "number" ? o : (o.timeout ?? 30_000);
    const state = o.state ?? "visible";
    const q = `document.querySelector(${lit(what)})`;
    const cond =
      typeof what === "function"
        ? `() => (${what})(${lit(o.arg)})`
        : state === "attached"
          ? `() => !!${q}`
          : state === "detached"
            ? `() => !${q}`
            : state === "hidden"
              ? `() => !window.__benchH.visible(${q})`
              : `() => window.__benchH.visible(${q})`;
    return core.evalExpr(`window.__benchH.until(${cond}, ${timeout}, ${lit(String(what).slice(0, 80))}).then((v) => (v !== null && typeof v === "object" ? true : v))`);
  };
  const scroll = (a = 1000, b) => (typeof a === "string" ? core.wheel(0, b ?? 1000, a) : core.wheel(b ?? 0, a));
  const fill = async (sel, text) => {
    if (core.fill) {
      await core.fill(sel, text);
      return;
    }
    await core.focus(sel);
    await call((s) => {
      const e = window.__benchH.find(s);
      if ("value" in e) e.value = "";
      else e.textContent = "";
    }, sel);
    await core.insertText(text);
  };
  const type = core.type ?? (async (sel, text, o = {}) => {
    await core.focus(sel);
    await core.typeText(text, o.delay ?? 0);
  });
  const pressOn = core.pressOn ?? (async (sel, key) => {
    await core.focus(sel);
    await core.press(key);
  });
  // Playwright-style locator, resolved in the page each time it is used.
  const locator = (q, o = {}, nth = 0) => {
    const t = o.hasText;
    const spec = { q, nth, ...(t instanceof RegExp ? { text: t.source, flags: t.flags, re: true } : t != null ? { text: String(t) } : {}) };
    const el = `window.__benchH.find(${lit(spec)})`;
    return {
      first: () => locator(q, o, 0),
      last: () => locator(q, o, -1),
      nth: (i) => locator(q, o, i),
      count: () => core.evalExpr(`window.__benchH.findAll(${lit(spec)}).length`),
      click: (co) => core.click(spec, co ?? {}),
      dblclick: (co) => core.click(spec, { ...co, clickCount: 2 }),
      hover: (co) => core.hover(spec, co ?? {}),
      focus: () => core.focus(spec),
      fill: (text) => fill(spec, text),
      type: (text, to) => type(spec, text, to),
      press: (key) => pressOn(spec, key),
      textContent: () => core.evalExpr(`(${el}) ? (${el}).textContent : null`),
      innerText: () => core.evalExpr(`(${el}) ? (${el}).innerText : null`),
      getAttribute: (n) => core.evalExpr(`(${el}) ? (${el}).getAttribute(${lit(n)}) : null`),
      isVisible: () => core.evalExpr(`window.__benchH.visible(${el})`),
      evaluate: (f, arg) => core.evalExpr(`(${f})(${el}, ${lit(arg)})`),
      waitFor: (wo = {}) => {
        const st = wo.state ?? "visible";
        const cond = st === "attached" ? `() => !!${el}` : st === "detached" ? `() => !${el}` : st === "hidden" ? `() => !window.__benchH.visible(${el})` : `() => window.__benchH.visible(${el})`;
        return core.evalExpr(`window.__benchH.until(${cond}, ${wo.timeout ?? 30_000}, ${lit(`${q}${t != null ? ` "${t}"` : ""}`)}).then(() => true)`);
      },
    };
  };
  return {
    locator,
    driver: core.kind,
    goto: (url, o) => core.goto(url, o ?? {}),
    reload: (o) => core.reload(o ?? {}),
    click: (sel, o) => core.click(sel, o ?? {}),
    dblclick: (sel, o) => core.click(sel, { ...o, clickCount: 2 }),
    hover: (sel, o) => core.hover(sel, o ?? {}),
    focus: (sel) => core.focus(sel),
    async type(sel, text, o = {}) {
      if (text === undefined || typeof text === "object") return core.typeText(sel, (text ?? {}).delay ?? 0);
      await type(sel, text, o);
    },
    fill,
    async press(a, b) {
      if (b === undefined) await core.press(a);
      else await pressOn(a, b);
    },
    scroll,
    waitFor,
    eval: call,
    wait: (ms) => sleep(ms),
    title: () => call(() => document.title),
    url: () => call(() => location.href),
    content: () => call(() => document.documentElement.outerHTML),
    textContent: (sel) => call((s) => document.querySelector(s)?.textContent ?? null, sel),
    innerText: (sel) => call((s) => document.querySelector(s)?.innerText ?? null, sel),
    getAttribute: (sel, name) => call((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name),
    isVisible: (sel) => call((s) => window.__benchH.visible(document.querySelector(s)), sel),
    setViewportSize: (vp) => (core.setViewport ? core.setViewport(vp) : Promise.reject(new Error(`${core.kind}: setViewportSize is not available; size the app window instead`))),
    screenshot: (o) => (core.screenshot ? core.screenshot(o ?? {}) : Promise.reject(new Error(`${core.kind}: screenshots are not available`))),
    // Playwright-style names, so existing scripts run unchanged.
    evaluate: (f, arg) => call(f, arg),
    $eval: (sel, f, arg) => core.evalExpr(`((e) => { if (!e) throw new Error("no element matches " + ${lit(sel)}); return (${f})(e, ${lit(arg)}); })(document.querySelector(${lit(sel)}))`),
    $$eval: (sel, f, arg) => core.evalExpr(`(${f})([...document.querySelectorAll(${lit(sel)})], ${lit(arg)})`),
    waitForSelector: (sel, o) => waitFor(sel, o ?? {}),
    waitForFunction: (f, arg, o = {}) => waitFor(f, { ...o, arg }),
    waitForTimeout: (ms) => sleep(ms),
    mouse: {
      wheel: (dx, dy) => core.wheel(dx, dy),
      click: (x, y) => core.mouseClick(x, y),
      move: (x, y) => core.mouseMove(x, y),
    },
    keyboard: {
      type: (text, o = {}) => core.typeText(text, o.delay ?? 0),
      press: (key) => core.press(key),
      insertText: (text) => core.insertText(text),
    },
    cdp: core.send,
    close: () => core.close(),
  };
}

// One timed UI sample: optional navigation, then the action with frames and long tasks recorded.
export async function uiSample(page, b, i, extra = {}) {
  const s = { marks: {}, spans: {}, metrics: {} };
  let t0 = now();
  const ctx = {
    i,
    page,
    ...extra,
    mark: (n) => (s.marks[n] = now() - t0),
    span: (n, ms) => (s.spans[n] = (s.spans[n] ?? 0) + ms),
    metric: (n, v) => (s.metrics[n] = v),
  };
  t0 = now();
  if (b.url) {
    await page.goto(b.url, { waitUntil: b.waitUntil ?? "load" });
    s.marks.loaded = now() - t0;
  }
  // Not awaited: protocol order runs it before the action's first command, without a round trip in the timing.
  const started = page.eval("window.__benchStart && window.__benchStart()").catch(() => {});
  const out = b.action ? await b.action(page, ctx) : undefined;
  s.ms = now() - t0;
  await started;
  frameMetrics(await page.eval("window.__benchStop ? window.__benchStop() : null"), s);
  s.out = out;
  return s;
}
