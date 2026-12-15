import { now } from "../runtime.mjs";
import { makeCheck, stableHash } from "./shared.mjs";

export async function fnDriver(c) {
  const state = c.setup ? await c.setup() : undefined;
  const check = makeCheck(c);
  const batch = c.batch ?? 1;
  const once = async (i) => {
    if (c.before) await c.before(state);
    const s = { marks: {}, spans: {}, metrics: {} };
    let t0 = 0;
    const ctx = {
      i,
      state,
      mark: (n) => (s.marks[n] = now() - t0),
      span: (n, ms) => (s.spans[n] = (s.spans[n] ?? 0) + ms),
      metric: (n, v) => (s.metrics[n] = v),
    };
    t0 = now();
    let out = batch > 1 ? c.fn() : c.fn(ctx);
    if (out && typeof out.then === "function") out = await out;
    s.ms = now() - t0;
    s.out = out;
    return s;
  };
  return {
    kind: "fn",
    calls: () => batch,
    async run(i, flags = {}) {
      let s;
      if (batch === 1) s = await once(i);
      else {
        const t0 = now();
        let out;
        for (let k = 0; k < batch; k++) {
          out = c.fn();
          if (out && typeof out.then === "function") throw new Error("batch is for synchronous functions only");
        }
        s = { ms: (now() - t0) / batch, marks: {}, spans: {}, metrics: {}, out };
      }
      if (check) s.fail = await check(s.out, state);
      if (flags.hash && c.hash !== false) s.outHash = stableHash(s.out);
      s.rss = process.memoryUsage.rss();
      delete s.out;
      return s;
    },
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
        await once(-1);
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
