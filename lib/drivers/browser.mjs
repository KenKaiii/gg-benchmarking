import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IS_WIN, killTree, live, now, sleep, tempDirs, tmpDir } from "../runtime.mjs";
import { cdpAttach, cdpConnect, cdpProfile, readStderrUrl } from "./cdp.mjs";
import { PROFILE_ENOUGH_MS, uiSample } from "./page.mjs";
import { makeCheck, stableHash } from "./shared.mjs";

export function findChrome() {
  const env = process.env.BENCH_CHROME;
  if (env) {
    if (fs.existsSync(env)) return env;
    throw new Error(`BENCH_CHROME not found: ${env}`);
  }
  const home = os.homedir();
  const pwRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.platform === "darwin" ? path.join(home, "Library/Caches/ms-playwright") : IS_WIN ? path.join(process.env.LOCALAPPDATA ?? home, "ms-playwright") : path.join(home, ".cache/ms-playwright"),
  ].filter(Boolean);
  const pw = (prefix, rels) => {
    const out = [];
    for (const r of pwRoots) {
      try {
        const dirs = fs.readdirSync(r).filter((d) => d.startsWith(`${prefix}-`)).sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
        for (const d of dirs) out.push(...rels.map((x) => path.join(r, d, x)));
      } catch {}
    }
    return out;
  };
  const cfT = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
  let cands;
  if (process.platform === "darwin") {
    const apps = (names) => names.flatMap((n) => [`/Applications/${n}.app/Contents/MacOS/${n}`, path.join(home, `Applications/${n}.app/Contents/MacOS/${n}`)]);
    cands = [
      ...apps(["Google Chrome", "Chromium", "Microsoft Edge"]),
      ...pw("chromium", [`chrome-mac-arm64/${cfT}`, `chrome-mac/${cfT}`, `chrome-mac-x64/${cfT}`, "chrome-mac/Chromium.app/Contents/MacOS/Chromium"]),
      ...apps(["Brave Browser"]),
      ...pw("chromium_headless_shell", ["chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell", "chrome-mac/headless_shell"]),
    ];
  } else if (IS_WIN) {
    const bases = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
    const at = (rel) => bases.map((b) => path.join(b, rel));
    cands = [
      ...at("Google/Chrome/Application/chrome.exe"),
      ...at("Chromium/Application/chrome.exe"),
      ...at("Microsoft/Edge/Application/msedge.exe"),
      ...pw("chromium", ["chrome-win/chrome.exe", "chrome-win64/chrome.exe"]),
      ...at("BraveSoftware/Brave-Browser/Application/brave.exe"),
    ];
  } else {
    const onPath = (names) => names.flatMap((n) => (process.env.PATH ?? "").split(":").filter(Boolean).map((d) => path.join(d, n)));
    cands = [
      ...onPath(["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable"]),
      ...pw("chromium", ["chrome-linux/chrome", "chrome-linux64/chrome"]),
      ...onPath(["brave-browser", "brave"]),
      ...pw("chromium_headless_shell", ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/headless_shell"]),
    ];
  }
  const hit = cands.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
  if (!hit) throw new Error("no Chrome, Chromium, Edge or Brave found: install one, or set BENCH_CHROME=/path/to/chrome");
  return hit;
}

// Keep rAF and timers running at full rate even when the window is hidden or occluded.
export const NO_THROTTLE = ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
const CHROME_FLAGS = [
  "--no-first-run",
  "--disable-field-trial-config",
  "--disable-breakpad",
  "--disable-hang-monitor",
  "--no-service-autorun",
  "--disable-search-engine-choice-screen",
  "--disable-component-extensions-with-background-pages",
  "--disable-back-forward-cache",
  "--disable-dev-shm-usage",
  "--force-color-profile=srgb",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-extensions",
  "--disable-sync",
  "--disable-features=Translate,MediaRouter,OptimizationHints",
  "--metrics-recording-only",
  "--mute-audio",
  "--password-store=basic",
  "--use-mock-keychain",
  ...NO_THROTTLE,
];

async function launchChrome({ headless = true, args = [], executablePath, size = [1280, 720] } = {}) {
  const exe = executablePath ?? findChrome();
  const dir = tmpDir("bench-chrome-");
  const shell = /headless[_-]shell/.test(exe);
  const flags = [
    ...CHROME_FLAGS,
    `--user-data-dir=${dir}`,
    "--remote-debugging-port=0",
    `--window-size=${size[0]},${size[1]}`,
    ...(headless ? [shell ? "--headless" : "--headless=new", "--hide-scrollbars"] : []),
    ...args,
    // No default window: every case opens its own target in its own context.
    "--no-startup-window",
  ];
  const child = spawn(exe, flags, { stdio: ["ignore", "ignore", "pipe"], detached: !IS_WIN, windowsHide: true });
  live.add(child);
  let conn;
  // Its profile folder is deleted anyway, so there is nothing a graceful shutdown would save.
  const close = async () => {
    conn?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      killTree(child, "SIGKILL");
      await Promise.race([exited, sleep(1500)]);
    }
    live.delete(child);
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    tempDirs.delete(dir);
  };
  try {
    conn = await cdpConnect(await readStderrUrl(child, path.basename(exe), 30_000));
    child.stderr.resume();
  } catch (e) {
    await close();
    throw e;
  }
  return { conn, child, exe, close };
}

// One browser per run, shared by every browser case (each case still gets its own context).
const chromes = new Map();
async function sharedChrome(opts) {
  const key = JSON.stringify(opts);
  const hit = chromes.get(key);
  if (hit) {
    const c = await hit.catch(() => null);
    if (c && !c.conn.closed) return c;
    chromes.delete(key);
    await c?.close();
  }
  const p = launchChrome(opts);
  chromes.set(key, p);
  p.catch(() => chromes.delete(key));
  return p;
}
export async function closeChromes() {
  const all = [...chromes.values()];
  chromes.clear();
  await Promise.all(all.map((p) => p.then((c) => c.close(), () => {})));
}

export function prepareBrowser(c) {
  if (c.kind !== "browser") return;
  // Only the empty, isolated page can start before the server is ready, never user hooks.
  const ready = browserDriver(c, true);
  ready.catch(() => {});
  return ready;
}

export async function browserDriver(c, prepare = false) {
  const b = c.browser;
  const viewport = b.viewport ?? b.context?.viewport;
  const chrome = await sharedChrome({
    headless: b.headless ?? process.env.BENCH_HEADLESS !== "0",
    args: b.args ?? b.launch?.args,
    executablePath: b.executablePath ?? b.launch?.executablePath,
    size: viewport ? [viewport.width, viewport.height] : undefined,
  });
  const { conn } = chrome;
  const fresh = c.cold || b.fresh;
  const check = makeCheck(c);
  let contextId = null;
  let page = null;
  let preparing = false;
  let used = false;
  const ensurePage = async () => {
    if (page && (!fresh || !used)) return;
    // Cold: a brand-new browser context per sample (empty cache, cookies and storage).
    if (page) await page.close();
    if (contextId) await conn.send("Target.disposeBrowserContext", { browserContextId: contextId }).catch(() => {});
    ({ browserContextId: contextId } = await conn.send("Target.createBrowserContext"));
    const { targetId } = await conn.send("Target.createTarget", { url: "about:blank", browserContextId: contextId });
    page = await cdpAttach(conn, targetId, { viewport, preparing: () => preparing });
  };
  if (prepare) await ensurePage();
  const before = async () => {
    if (!b.before) return;
    preparing = true;
    try {
      await b.before(page);
    } finally {
      preparing = false;
    }
  };
  const once = async (i) => {
    await ensurePage();
    used = true;
    await before();
    const s = await uiSample(page, b, i, { browser: chrome });
    if (check) s.fail = await check(s.out, page);
    return s;
  };
  return {
    kind: "browser",
    async run(i, flags = {}) {
      const s = await once(i);
      if (flags.hash && c.hash !== false && s.out !== undefined) s.outHash = stableHash(s.out);
      delete s.out;
      return s;
    },
    // Repeat the sample for the whole window: one 5ms page load alone is too few samples to rank.
    async profile(budgetMs = 300) {
      let runs = 0;
      const end = now() + budgetMs;
      // Cold cases get one fresh page (a new context would drop the profiler session).
      if (!page || fresh) await ensurePage();
      let spent = 0;
      const profile = await cdpProfile(page, async () => {
        do {
          await before();
          spent += (await uiSample(page, b, -1, { browser: chrome })).ms;
          runs++;
        } while (now() < end && spent < PROFILE_ENOUGH_MS && !fresh);
      });
      return { profiles: [profile], runs };
    },
    async close() {
      await page?.close();
      if (contextId) await conn.send("Target.disposeBrowserContext", { browserContextId: contextId }).catch(() => {});
    },
  };
}
