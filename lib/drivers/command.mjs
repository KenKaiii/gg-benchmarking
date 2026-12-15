import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fmtMs } from "../format.mjs";
import { nodeInspectors } from "../profile/inspector.mjs";
import { getNativeTool, nativeSampler } from "../profile/native.mjs";
import { profEnv, readProfDir } from "../profile/subprocess.mjs";
import { IS_WIN, createHash, killTree, live, now, tmpDir } from "../runtime.mjs";
import { makeCheck, parseBenchLine, toRe } from "./shared.mjs";

let timeFlag;
export function getTimeFlag() {
  if (timeFlag !== undefined) return timeFlag;
  timeFlag = null;
  if (fs.existsSync("/usr/bin/time")) {
    if (process.platform === "darwin") timeFlag = "-l";
    else if (process.platform === "linux" && spawnSync("/usr/bin/time", ["-v", "true"]).status === 0) timeFlag = "-v";
  }
  return timeFlag;
}
function parseTimeOutput(lines) {
  const txt = lines.join("\n");
  let m;
  if ((m = txt.match(/([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys/))) {
    const rss = txt.match(/(\d+)\s+maximum resident set size/);
    return { cpuMs: (Number(m[2]) + Number(m[3])) * 1000, rss: rss ? Number(rss[1]) : null };
  }
  const u = txt.match(/User time \(seconds\): ([\d.]+)/);
  const sy = txt.match(/System time \(seconds\): ([\d.]+)/);
  const r = txt.match(/Maximum resident set size \(kbytes\): (\d+)/);
  if (u && sy) return { cpuMs: (Number(u[1]) + Number(sy[1])) * 1000, rss: r ? Number(r[1]) * 1024 : null };
  return null;
}
const SIMPLE_CMD = /^[\w./@:=+,%-]+( +[\w./@:=+,%-]+)*$/;

export function cmdDriver(c) {
  const cwd = c.cwd ? path.resolve(c.cwd) : process.cwd();
  const env = { ...process.env, ...c.env, BENCH: "1" };
  const until = c.until ? toRe(c.until) : null;
  const markOn = Object.entries(c.markOn ?? {}).map(([k, v]) => [k, toRe(v)]);
  const timeout = c.timeout ?? 120_000;
  const check = makeCheck(c);
  const argv = Array.isArray(c.cmd) ? c.cmd : !IS_WIN && SIMPLE_CMD.test(c.cmd.trim()) ? c.cmd.trim().split(/ +/) : null;

  const shell = (cmd) =>
    new Promise((resolve, reject) => {
      const p = spawn(cmd, { cwd, env, shell: true, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      let err = "";
      p.stderr.on("data", (d) => (err = (err + d).slice(-1000)));
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`before failed (exit ${code}): ${err.trim()}`))));
    });

  // hooks (profiling): onLine(line) → true to swallow it, onSpawn(child, file), stop() before an --until kill.
  const exec = ({ wrapTime = false, extraEnv = null, wantOut = false, hooks = null } = {}) =>
    new Promise((resolve, reject) => {
      let file;
      let args;
      let useShell = false;
      if (argv) [file, ...args] = argv;
      else [file, args, useShell] = [c.cmd, [], true];
      if (wrapTime) {
        args = [getTimeFlag(), ...(argv ?? ["/bin/sh", "-c", c.cmd])];
        file = "/usr/bin/time";
        useShell = false;
      }
      const s = { marks: {}, spans: {}, metrics: {} };
      const hash = createHash("sha1");
      const timeLines = [];
      let out = wantOut ? "" : null;
      let errTail = "";
      let matched = false;
      let inTime = false;
      let t1 = null;
      let exit = null;
      let settled = false;
      const t0 = now();
      const child = spawn(file, args, {
        cwd,
        env: extraEnv ? { ...env, ...extraEnv } : env,
        shell: useShell,
        detached: !IS_WIN,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      live.add(child);
      hooks?.onSpawn?.(child, file);
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(closeTimer);
        live.delete(child);
        if (err) {
          killTree(child, "SIGKILL");
          return reject(err);
        }
        s.ms = t1 - t0;
        s.outHash = hash.digest("hex").slice(0, 12);
        if (wrapTime) s.resources = parseTimeOutput(timeLines);
        s.out = out;
        resolve(s);
      };
      const timer = setTimeout(() => finish(new Error(`timed out after ${fmtMs(timeout)}`)), timeout);
      let closeTimer = null;
      const onLine = (line, isErr) => {
        if (line.startsWith("BENCH:")) return parseBenchLine(line, t0, s);
        if (hooks?.onLine && isErr && hooks.onLine(line)) return;
        if (!isErr) {
          hash.update(line + "\n");
          if (out !== null && out.length < 5e6) out += line + "\n";
        } else {
          if (wrapTime && (inTime ||= /^\s+[\d.]+ real\s|^\tCommand being timed|^Command exited with non-zero/.test(line))) return void timeLines.push(line);
          errTail = (errTail + line + "\n").slice(-1500);
        }
        for (const [k, re] of markOn) if (!(k in s.marks) && re.test(line)) s.marks[k] = now() - t0;
        if (until && !matched && until.test(line)) {
          matched = true;
          t1 = now();
          const kill = () => {
            killTree(child);
            closeTimer = setTimeout(() => killTree(child, "SIGKILL"), 2000);
          };
          // Profiling: collect the inspector profiles while the processes are still alive.
          if (hooks?.stop) hooks.stop().then((p) => ((s.profiles = p), kill()));
          else kill();
        }
      };
      const split = (stream, isErr) => {
        let buf = "";
        stream.setEncoding("utf8");
        stream.on("data", (d) => {
          buf += d;
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            onLine(buf.slice(0, nl).replace(/\r$/, ""), isErr);
            buf = buf.slice(nl + 1);
          }
        });
        stream.on("end", () => buf && onLine(buf, isErr));
      };
      split(child.stdout, false);
      split(child.stderr, true);
      child.on("error", (e) => finish(e));
      child.on("exit", (code, signal) => {
        exit = { code, signal };
        if (t1 === null) t1 = now();
        // A backgrounded grandchild can hold the pipes open; don't wait on it forever.
        closeTimer ??= setTimeout(() => done(), 1000);
      });
      const done = () => {
        if (until && !matched) return finish(new Error(`exited (code ${exit?.code}) before /${until.source}/ matched: ${errTail.trim().slice(-400)}`));
        if (!until && exit?.code !== 0 && !c.allowFail)
          return finish(new Error(`exit ${exit?.code ?? exit?.signal}: ${errTail.trim().slice(-400) || "(no stderr)"}`));
        finish(null);
      };
      child.on("close", () => done());
    });

  return {
    kind: "cmd",
    async run(i, flags = {}) {
      if (c.before) typeof c.before === "string" ? await shell(c.before) : await c.before();
      const wrapped = flags.resources && !until && !!getTimeFlag();
      const s = await exec({ wrapTime: wrapped, wantOut: !!check });
      s.wrapped = wrapped;
      if (check) s.fail = await check(s.out);
      if (!flags.hash || c.hash === false) delete s.outHash;
      delete s.out;
      return s;
    },
    async profile(budgetMs) {
      const before = async () => c.before && (typeof c.before === "string" ? await shell(c.before) : await c.before());
      const dir = tmpDir("bench-prof-");
      try {
        await before();
        let profiles;
        let py = [];
        if (until) {
          // Killed at --until, so --cpu-prof never writes: Node over the inspector (paused at start),
          // Python through its hook (SIGTERM exits cleanly and writes).
          const insp = nodeInspectors({ brk: true });
          await insp.start();
          try {
            const env = { ...profEnv(dir, { node: false }), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${insp.flag}`.trim() };
            const s = await exec({ hooks: insp, extraEnv: env });
            profiles = s.profiles ?? [];
          } finally {
            insp.close();
          }
          py = readProfDir(dir).py;
        } else {
          await exec({ extraEnv: profEnv(dir) });
          ({ js: profiles, py } = readProfDir(dir));
        }
        if (profiles.length || py.length) {
          const n = profiles.length + py.length;
          return { profiles, py, runs: 1, note: n > 1 ? `${n} processes merged` : null };
        }
        return await this.nativeProfile(budgetMs, before);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    // No Node/Bun/Python process reported: sample the native process tree instead.
    async nativeProfile(budgetMs, before) {
      if (!getNativeTool()) return { profiles: [], runs: 0, note: "no profile: not a Node/Bun/Python process and no native sampler (macOS sample, Linux perf)" };
      const merged = [];
      const end = now() + budgetMs;
      let runs = 0;
      let wall = 0;
      do {
        if (runs) await before();
        let sampler = null;
        let early = null;
        const hooks = { onSpawn: (child, file) => (sampler = nativeSampler(child.pid, argv ? path.resolve(cwd, file) : null, cwd)) };
        // --until: stop sampling at the match, before the kill.
        if (until) hooks.stop = async () => ((early = (await sampler?.stop()) ?? null), (sampler = null), []);
        wall += (await exec({ hooks })).ms;
        const p = early ?? (await sampler?.stop());
        if (p) merged.push(p);
        runs++;
      } while (now() < end && !until && runs < 20);
      const got = merged.reduce((a, p) => a + p.samples.length, 0);
      const late = got < wall * 0.5 ? `; covers ${fmtMs(got)} of ${fmtMs(wall)}: the sampler attaches ~100ms after start, so profile a longer input` : "";
      return { profiles: merged, runs, note: merged.length ? `native: ${getNativeTool()}, 1ms samples${late}` : "native sampler got no samples (process too short-lived?)" };
    },
  };
}
