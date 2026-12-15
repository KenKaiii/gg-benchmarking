import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { sleep, tmpDir, trace } from "../runtime.mjs";

// Wait states are idle, not cost: a thread parked here isn't burning CPU.
const IDLE_SYM = /^(__psynch_cvwait|__psynch_mutexwait|__semwait_signal|semaphore_(timed)?wait_trap|mach_msg2?_trap|mach_msg_overwrite|__workq_kernreturn|kevent(64|_id|_qos)?|__select|__pselect|__ulock_wait2?|__sigsuspend|poll|__wait4|__nanosleep|nanosleep|epoll_wait|epoll_pwait|futex_wait|__futex_abstimed_wait_common|do_futex_wait|pthread_cond_wait|__GI___poll|start_wqthread)$/;

// Stacks (root first) with weights → a V8-style profile, so one summarizer ranks every language.
function stacksToProfile(stacks) {
  const nodes = [{ id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [] }];
  const kids = [new Map()];
  const samples = [];
  const timeDeltas = [0];
  for (const { frames, weight } of stacks) {
    let cur = 0;
    for (const f of frames) {
      const k = `${f.fn}\t${f.url}`;
      let id = kids[cur].get(k);
      if (id == null) {
        id = nodes.length + 1;
        nodes.push({ id, callFrame: { functionName: f.fn, url: f.url, lineNumber: -1 }, children: [] });
        kids.push(new Map());
        kids[cur].set(k, id);
        nodes[cur].children.push(id);
      }
      cur = id - 1;
    }
    for (let i = 0; i < weight; i++) {
      samples.push(cur + 1);
      timeDeltas.push(1000);
    }
  }
  return { nodes, samples, timeDeltas };
}

// macOS `sample` call graph → stacks. Each node's own samples = its count minus its children's.
function parseSampleOutput(txt, exe) {
  const start = txt.indexOf("Call graph:");
  const end = txt.indexOf("Total number in stack");
  if (start < 0) return [];
  const exeBase = exe ? path.basename(exe) : null;
  const stack = [];
  const out = [];
  const flush = (n) => {
    const own = n.count - n.childSum;
    if (own > 0) out.push({ frames: n.frames, weight: own });
  };
  for (const line of txt.slice(start, end < 0 ? undefined : end).split("\n").slice(1)) {
    const m = line.match(/^([ +!:|]*)(\d+) (.*)$/);
    if (!m) continue;
    const depth = m[1].length;
    const count = Number(m[2]);
    while (stack.length && stack[stack.length - 1].depth >= depth) flush(stack.pop());
    const parent = stack[stack.length - 1];
    if (parent) parent.childSum += count;
    let frame = null;
    const sym = m[3].match(/^(.+?)\s+\(in ([^)]+)\)/);
    if (sym) {
      const fn = sym[1].trim();
      const lib = sym[2];
      frame = { fn: IDLE_SYM.test(fn) ? "(idle)" : fn, url: exeBase && lib === exeBase ? exe : lib };
    } else if (!/^Thread_|^\?\?\?/.test(m[3])) frame = { fn: m[3].trim().split(/\s+/)[0], url: "" };
    stack.push({ depth, count, childSum: 0, frames: frame ? [...(parent?.frames ?? []), frame] : (parent?.frames ?? []) });
  }
  while (stack.length) flush(stack.pop());
  return out;
}

// A process tree from one async `ps` (never blocks the event loop while samples are timed).
function descendants(root) {
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }, (err, out) => {
      if (err) return resolve([root]);
      const kids = new Map();
      for (const line of out.split("\n")) {
        const [pid, ppid] = line.trim().split(/\s+/).map(Number);
        if (ppid) (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push(pid);
      }
      const tree = [root];
      for (let i = 0; i < tree.length && tree.length < 64; i++) tree.push(...(kids.get(tree[i]) ?? []));
      resolve(tree);
    });
  });
}

let nativeTool;
export function getNativeTool() {
  if (nativeTool !== undefined) return nativeTool;
  nativeTool = null;
  if (process.platform === "darwin" && fs.existsSync("/usr/bin/sample")) nativeTool = "sample";
  else if (process.platform === "linux" && spawnSync("perf", ["--version"]).status === 0) nativeTool = "perf";
  return nativeTool;
}

// Samples a process tree (macOS `sample`, Linux `perf record -p`) until stop(); returns a V8-style profile.
export function nativeSampler(rootPid, exe, cwd = process.cwd()) {
  const tool = getNativeTool();
  if (!tool) return null;
  const dir = tmpDir("bench-native-");
  const procs = [];
  const seen = new Set();
  const attach = (pid) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const file = path.join(dir, `${pid}.txt`);
    const bin = pid === rootPid ? exe : null;
    const x = { pid, file, bin, stopping: false };
    // `sample` can't attach while a shell is still exec'ing the real binary: retry briefly.
    const run = (tries) => {
      const p =
        tool === "sample"
          ? spawn("/usr/bin/sample", [String(pid), "600", "1", "-mayDie", "-file", file], { stdio: ["ignore", "pipe", "pipe"] })
          : spawn("perf", ["record", "-F", "999", "-g", "-p", String(pid), "-o", file], { stdio: ["ignore", "ignore", "pipe"] });
      p.on("error", () => {});
      let err = "";
      x.p = p;
      x.exited = new Promise((r) => p.once("exit", r));
      x.started = new Promise((r0) => {
        const r = () => ((x.attached = !/pid_for_task|cannot examine/.test(err)), r0());
        for (const st of [p.stdout, p.stderr])
          st?.on("data", (d) => {
            err += d;
            // "Sampling process 0" follows a failed attach (pid_for_task): treat it as a failure, not a start.
            if (/pid_for_task|cannot examine/.test(err)) {
              if (!x.stopping && tries > 0) p.kill("SIGKILL");
            } else if (/Sampling process|Recording|recording/i.test(String(d))) r();
          });
        x.exited.then(() => {
          if (!x.stopping && tries > 0 && /cannot examine|pid_for_task/.test(err)) setTimeout(() => (x.stopping ? r() : (run(tries - 1), x.started.then(r))), 30);
          else r();
        });
      });
    };
    run(10);
    procs.push(x);
  };
  attach(rootPid);
  // Shells and launchers start the real work in children: pick them up as they appear.
  let scanning = false;
  const scan = setInterval(async () => {
    if (scanning) return;
    scanning = true;
    for (const pid of await descendants(rootPid)) attach(pid);
    scanning = false;
  }, 200);
  return {
    async stop() {
      clearInterval(scan);
      // Each process's own executable (read now: a shell has exec'd the real binary by now),
      // so its frames count as your code.
      for (const x of procs) {
        if (x.bin) continue;
        const c = spawnSync("ps", ["-o", "comm=", "-p", String(x.pid)], { encoding: "utf8" }).stdout?.trim();
        if (c) x.bin = path.resolve(cwd, c);
      }
      await Promise.race([Promise.all(procs.map((x) => x.started)), sleep(3000)]);
      trace("native_attached");
      for (const x of procs) x.stopping = true;
      // Never attached: nothing to write, and a sampler still attaching may ignore SIGINT.
      for (const x of procs) if (x.p.exitCode === null) x.p.kill(x.attached ? "SIGINT" : "SIGKILL");
      const done = await Promise.race([Promise.all(procs.map((x) => x.exited)).then(() => true), sleep(5000)]);
      if (!done) for (const x of procs) if (x.p.exitCode === null) x.p.kill("SIGKILL");
      trace(`native_written_${procs.length}`);
      const stacks = [];
      for (const { file, bin } of procs) {
        if (!fs.existsSync(file)) continue;
        if (tool === "sample") stacks.push(...parseSampleOutput(fs.readFileSync(file, "utf8"), bin));
        else {
          const r = spawnSync("perf", ["script", "-i", file, "-F", "comm,sym,dso"], { encoding: "utf8", maxBuffer: 256 * 1024 ** 2 });
          for (const block of (r.stdout ?? "").split(/\n\s*\n/)) {
            const frames = block
              .split("\n")
              .slice(1)
              .map((l) => l.trim().match(/^\S+\s+(.+?)\s+\((.+)\)$/))
              .filter(Boolean)
              .map((m) => ({ fn: IDLE_SYM.test(m[1].replace(/\+0x[0-9a-f]+$/, "")) ? "(idle)" : m[1].replace(/\+0x[0-9a-f]+$/, ""), url: m[2] }))
              .reverse();
            if (frames.length) stacks.push({ frames, weight: 1 });
          }
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
      trace("native_parsed");
      return stacks.length ? stacksToProfile(stacks) : null;
    },
  };
}
