import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fmtMs } from "../format.mjs";
import { WEB_URL, mapFrame, shortPath } from "./sources.mjs";

const cli = new URL("../../bench.mjs", import.meta.url);
const lib = new URL("../", import.meta.url);
const cliPath = fileURLToPath(cli);
const libPath = fileURLToPath(lib);

// V8 can report either a file URL or a native path.
function isRunnerFrame(url) {
  return url.startsWith("bench://") || url === cli.href || url === cliPath ||
    url.startsWith(lib.href) || url.startsWith(libPath);
}

export function summarizeProfiles(profiles, cwd) {
  const self = new Map();
  const total = new Map();
  const meta = new Map();
  let all = 0;
  let gc = 0;
  let idle = 0;
  let program = 0;
  const SKIP = new Set(["(root)", "(program)", "(idle)"]);
  for (const prof of profiles) {
    const byId = new Map(prof.nodes.map((n) => [n.id, n]));
    const selfUs = new Map();
    for (let i = 0; i < prof.samples.length; i++) {
      const dt = prof.timeDeltas[i + 1] ?? 0;
      selfUs.set(prof.samples[i], (selfUs.get(prof.samples[i]) ?? 0) + dt);
    }
    const keyOf = (n) => {
      const cf = n.callFrame;
      const fn = cf.functionName || "(anonymous)";
      if (SKIP.has(fn) || fn === "(garbage collector)") return fn;
      if (isRunnerFrame(cf.url)) return "(bench)";
      const mapped = cf.lineNumber >= 0 ? mapFrame(cf.url, cf.lineNumber, cf.columnNumber) : null;
      const url = mapped?.url ?? cf.url;
      const line = mapped?.line ?? cf.lineNumber;
      const loc = !url ? (cf.scriptId && cf.scriptId !== "0" ? "(eval)" : "(native)") : line < 0 ? shortPath(url, cwd) : `${shortPath(url, cwd)}:${line + 1}`;
      const k = `${fn}\t${loc}`;
      if (!meta.has(k)) meta.set(k, { fn, loc, user: isUserFile(url, cwd) && !(line < 0 && NATIVE_RT.test(fn)) });
      return k;
    };
    // Iterative DFS: add each node's self time to every distinct frame on its stack.
    const root = prof.nodes[0];
    const stack = [[root, new Map()]];
    while (stack.length) {
      const [n, onStack] = stack.pop();
      const k = keyOf(n);
      const st = new Map(onStack);
      st.set(k, (st.get(k) ?? 0) + 1);
      const us = selfUs.get(n.id) ?? 0;
      if (us) {
        all += us;
        if (k === "(garbage collector)") gc += us;
        else if (k === "(idle)") idle += us;
        else if (k === "(program)") program += us;
        self.set(k, (self.get(k) ?? 0) + us);
        // Parked threads (native samples) sit under real frames; their wait isn't those frames' cost.
        if (k !== "(idle)") for (const key of st.keys()) total.set(key, (total.get(key) ?? 0) + us);
      }
      for (const id of n.children ?? []) stack.push([byId.get(id), st]);
    }
  }
  const busy = all - idle;
  const rank = (m, filter) =>
    [...m.entries()]
      .filter(([k]) => meta.has(k) && filter(meta.get(k)))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([k, us]) => ({ ...meta.get(k), pct: (us / busy) * 100, ms: us / 1000 }));
  const userTotal = rank(total, (m) => m.user);
  return {
    sampledMs: busy / 1000,
    gcPct: busy ? (gc / busy) * 100 : 0,
    programPct: busy ? (program / busy) * 100 : 0,
    self: rank(self, () => true),
    total: userTotal.length ? userTotal : rank(total, () => true),
    totalScope: userTotal.length ? "your code" : "all code",
  };
}

// Language runtimes inside a native binary (Go, Rust, C++ std): not "your code".
const NATIVE_RT = /^(_(R|ZN)\w*?(3std|4core|5alloc|5tokio)\d|runtime[./]|sync[./]|internal\/|syscall\.|reflect\.|(net|crypto|encoding|math|unicode|compress|path|container|text|html|mime|hash|image|regexp|log)[./]|(fmt|bufio|io|os|strconv|strings|bytes|sort|slices|maps|time|context|errors)\.|std::|core::|alloc::|<?std::|_?_?rust_|__rust|tokio::|std\.|_start$|main$|start$|__libc|_dyld|dyld)/;
let gitRoot;
// Page scripts count as your code unless they are dependencies or framework/dev-server runtime.
const WEB_VENDOR = /node_modules|\/@vite\/|\/@react-refresh|\/\.vite\/deps\/|\/_next\/static\/chunks\/(framework|main|webpack|polyfills|turbopack)|\/(next|react-dom)\/|\/dist\/compiled\//;
function isUserFile(url, cwd) {
  if (!url || url.startsWith("node:") || /node_modules|site-packages|dist-packages|[\\/]\.?venv[\\/]/.test(url)) return false;
  if (WEB_URL.test(url)) return !WEB_VENDOR.test(url);
  const p = url.startsWith("file://") ? fileURLToPath(url) : url;
  if (!path.isAbsolute(p)) return false;
  if (gitRoot === undefined) {
    const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
    gitRoot = r.status === 0 ? path.resolve(r.stdout.trim()) : null;
  }
  return p.startsWith(cwd + path.sep) || (!!gitRoot && p.startsWith(gitRoot + path.sep));
}

// cProfile rows [file, line, fn, self s, total s] → the same summary shape as V8 profiles.
const PY_WAIT = /^(select\.|time\.sleep|_socket\.socket\.(accept|recv|recv_into|recvfrom)|_thread\.lock\.acquire|_thread\.RLock\.acquire|posix\.(read|waitpid|wait)|_queue\.SimpleQueue\.get|_overlapped|_winapi\.WaitFor)/;
export function summarizePy(runs, cwd) {
  let waits = 0;
  const self = new Map();
  const total = new Map();
  const meta = new Map();
  let all = 0;
  for (const rows of runs) {
    for (const [file, line, fn, tt, ct] of rows) {
      const builtin = file === "~" || file.startsWith("<");
      const name = builtin ? fn.replace(/^<built-in method (.*)>$/, "$1").replace(/^<method '(.*)' of '(.*)' objects>$/, "$2.$1") : fn;
      if (name === "disable" || name === "_lsprof.Profiler.disable") continue;
      // cProfile counts wall time: blocking waits aren't CPU cost.
      if (builtin && PY_WAIT.test(name)) {
        waits += tt;
        continue;
      }
      const loc = builtin ? "(native)" : `${shortPath(file, cwd)}:${line}`;
      const k = `${name}\t${loc}`;
      if (!meta.has(k)) meta.set(k, { fn: name, loc, user: !builtin && isUserFile(file, cwd) });
      self.set(k, (self.get(k) ?? 0) + tt);
      total.set(k, (total.get(k) ?? 0) + ct);
      all += tt;
    }
  }
  // Self is CPU-ish (waits removed); totals still include the waits beneath them, so use wall time.
  const rank = (m, filter, denom) =>
    [...m.entries()]
      .filter(([k]) => filter(meta.get(k)))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([k, s]) => ({ ...meta.get(k), pct: Math.min(100, (s / denom) * 100), ms: s * 1000 }));
  const userTotal = rank(total, (m) => m.user, all + waits);
  const wait = waits > all * 0.05 ? `, ${fmtMs(waits * 1000)} of blocking waits left out` : "";
  return { sampledMs: all * 1000, self: rank(self, () => true, all), total: userTotal.length ? userTotal : rank(total, () => true, all + waits), totalScope: userTotal.length ? "your code" : "all code", note: `cProfile (wall time, adds overhead to call-heavy code${wait})` };
}
