import fs from "node:fs";
import path from "node:path";
import { now, sleep } from "../runtime.mjs";

// Imported by every Python process via PYTHONPATH while profiling: cProfile per thread, merged
// and written as JSON on exit (SIGTERM exits cleanly so a killed server still reports).
const PY_HOOK = String.raw`import os, sys
_d = os.environ.get("BENCH_PYPROF_DIR")
if _d:
    import atexit, cProfile, json, pstats, signal, threading
    # window mode (servers): idle until SIGUSR1, dump on SIGUSR2, so timed samples run unprofiled.
    _window = os.environ.get("BENCH_PYPROF_MODE") == "window"
    _st = {"profs": [], "active": False, "n": 0}
    _old = sys.version_info < (3, 12)
    if _old:
        # Before 3.12 cProfile sees only the thread that enabled it: one profiler per thread.
        _orig_run = threading.Thread.run
        def _run(self, *a, **k):
            if not _st["active"]:
                return _orig_run(self, *a, **k)
            p = cProfile.Profile()
            _st["profs"].append(p)
            p.enable()
            try:
                return _orig_run(self, *a, **k)
            finally:
                p.disable()
        threading.Thread.run = _run
    def _start(*a):
        p = cProfile.Profile()
        _st["profs"] = [p]
        _st["active"] = True
        p.enable()
    def _dump(*a):
        if not _st["active"]:
            return
        _st["active"] = False
        try:
            _st["profs"][0].disable()
            st = None
            for p in _st["profs"]:
                try:
                    st = pstats.Stats(p) if st is None else (st.add(p) or st)
                except Exception:
                    pass
            if st is None:
                return
            rows = [[f, l, n, tt, ct] for (f, l, n), (cc, nc, tt, ct, _) in st.stats.items()]
            _st["n"] += 1
            tmp = os.path.join(_d, "%d.%d.tmp" % (os.getpid(), _st["n"]))
            with open(tmp, "w") as fh:
                json.dump(rows, fh)
            os.replace(tmp, tmp[:-4] + ".pyprof.json")
        except Exception as e:
            sys.stderr.write("bench: python profile not written: %r\n" % (e,))
    atexit.register(_dump)
    try:
        if signal.getsignal(signal.SIGTERM) in (signal.SIG_DFL, None):
            signal.signal(signal.SIGTERM, lambda *a: sys.exit(143))
        if _window:
            signal.signal(signal.SIGUSR1, _start)
            signal.signal(signal.SIGUSR2, _dump)
            open(os.path.join(_d, "%d.pyready" % os.getpid()), "w").close()
    except Exception:
        pass
    if not _window:
        _start()
# Chain to a project's own sitecustomize, if any.
_here = os.path.dirname(os.path.abspath(__file__))
for _p in sys.path:
    _f = os.path.join(_p, "sitecustomize.py")
    if _p and os.path.abspath(_p) != _here and os.path.isfile(_f):
        exec(compile(open(_f).read(), _f, "exec"), {"__name__": "sitecustomize", "__file__": _f})
        break
`;

// Env that makes Node, Bun and Python processes write CPU profiles into `dir` when they exit.
export function profEnv(dir, { node = true } = {}) {
  fs.writeFileSync(path.join(dir, "sitecustomize.py"), PY_HOOK);
  const env = {
    BUN_OPTIONS: `${process.env.BUN_OPTIONS ?? ""} --cpu-prof --cpu-prof-dir=${dir}`.trim(),
    PYTHONPATH: [dir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
    BENCH_PYPROF_DIR: dir,
  };
  if (node) env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --cpu-prof --cpu-prof-dir=${dir} --cpu-prof-interval=200`.trim();
  return env;
}
export function readProfDir(dir, consume = false) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const read = (f) => {
    const v = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    if (consume) fs.rmSync(path.join(dir, f), { force: true });
    return v;
  };
  return { js: files.filter((f) => f.endsWith(".cpuprofile")).map(read), py: files.filter((f) => f.endsWith(".pyprof.json")).map(read) };
}
// Python processes in a serve tree, windowed by signals (only pids the hook registered: a
// SIGUSR1 would kill any other process).
export function pyWindow(dir) {
  const pids = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".pyready")).map((f) => Number(f.split(".")[0])) : []);
  const signal = (sig) => {
    const ps = pids().filter((pid) => {
      try {
        process.kill(pid, sig);
        return true;
      } catch {
        return false;
      }
    });
    return ps;
  };
  return {
    get count() {
      return pids().length;
    },
    start: () => signal("SIGUSR1"),
    async stop() {
      const sent = signal("SIGUSR2").length;
      const end = now() + 3000;
      let got = [];
      while (now() < end) {
        got = got.concat(readProfDir(dir, true).py);
        if (got.length >= sent) break;
        await sleep(20);
      }
      return got;
    },
  };
}
