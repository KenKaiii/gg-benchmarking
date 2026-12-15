import { now } from "../runtime.mjs";
import { makeCheck, stableHash } from "./shared.mjs";

export async function fnDriver(c) {
  const state = c.setup ? await (c.params ? c.setup(c.params) : c.setup()) : undefined;
  const check = makeCheck(c);
  const batch = c.batch ?? 1;
  async function run(i, flags = {}, profiling = false) {
    if (c.before) await c.before(state);
    const s = { ms: 0 };
    let out;
    if (batch > 1) {
      const calls = profiling ? 1 : batch;
      const start = now();
      for (let k = 0; k < calls; k++) {
        out = c.fn();
        if (out && typeof out.then === "function") throw new Error("batch is for synchronous functions only");
      }
      s.ms = (now() - start) / calls;
    } else {
      let start;
      const ctx = {
        i, state, params: c.params,
        mark: (name) => ((s.marks ??= {})[name] = now() - start),
        span: (name, ms) => ((s.spans ??= {})[name] = (s.spans[name] ?? 0) + ms),
        metric: (name, value) => ((s.metrics ??= {})[name] = value),
      };
      start = now();
      out = c.fn(ctx);
      if (out && typeof out.then === "function") out = await out;
      s.ms = now() - start;
    }
    if (!profiling) {
      if (check) s.fail = await check(out, state);
      if (flags.hash && c.hash !== false) s.outHash = stableHash(out);
      s.rss = process.memoryUsage.rss();
    }
    return s;
  }
  return {
    kind: "fn",
    calls: () => batch,
    run,
    async profile(budgetMs) {
      const { Session } = await import("node:inspector/promises");
      const session = new Session();
      session.connect();
      await session.post("Profiler.enable");
      await session.post("Profiler.setSamplingInterval", { interval: 100 });
      await session.post("Profiler.start");
      const end = now() + budgetMs;
      let runs = 0;
      do {
        await run(-1, {}, true);
        runs++;
      } while (now() < end || runs < 3);
      const { profile } = await session.post("Profiler.stop");
      session.disconnect();
      return { profiles: [profile], runs };
    },
    async close() {
      if (c.teardown) await c.teardown(state);
    },
  };
}
