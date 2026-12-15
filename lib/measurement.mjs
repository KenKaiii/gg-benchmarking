import { performance } from "node:perf_hooks";
import { quantile } from "./stats.mjs";

const readClock = performance.now.bind(performance);
let calibrated;

// Keep raw timings: subtracting timer cost from tiny durations would bias the lower tail.
export function clockCalibration() {
  if (calibrated) return calibrated;
  const costs = new Float64Array(1024);
  let tick = Infinity;
  for (let i = 0; i < costs.length; i++) {
    const start = readClock();
    const cost = readClock() - start;
    costs[i] = cost;
    if (cost > 0) tick = Math.min(tick, cost);
  }
  calibrated = { overheadMs: quantile(costs.sort(), 0.5), resolutionMs: Number.isFinite(tick) ? tick : 0 };
  return calibrated;
}

export function startProgress(plan, label, times, budgetMs, paired = false) {
  if (!plan.progress) return;
  const output = process.stderr;
  const tty = output.isTTY;
  const name = label.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 60);
  let phase = "preparing", start = Date.now(), last = start;
  function draw() {
    last = Date.now();
    const elapsed = last - start;
    const n = times.length;
    let status = phase;
    if (phase === "measuring") {
      const count = `${n}${plan.runs ? `/${plan.runs}` : ""} ${paired ? "pairs" : "samples"}`;
      const left = plan.runs ? (n ? elapsed * (plan.runs - n) / n : null) : budgetMs - elapsed;
      status = count + (left == null ? " · estimating" : ` · ~${Math.ceil(Math.max(0, left) / 1000)}s ${plan.runs ? "left" : "to time target"}`);
    }
    output.write(`${tty ? "\r\x1b[2K" : ""}bench: ${name} · ${status}${tty ? "" : "\n"}`);
  }
  draw();
  const interval = setInterval(draw, 500);
  interval.unref();
  return {
    measuring() { start = Date.now(); phase = "measuring"; draw(); },
    // Synchronous cases can keep the event loop too busy for the interval.
    tick() { if (Date.now() - last >= 500) draw(); },
    profiling() { phase = "profiling"; draw(); },
    close() {
      clearInterval(interval);
      if (tty) output.write("\r\x1b[2K");
      else if (phase === "measuring") output.write(`bench: ${name} · ${times.length} ${paired ? "pairs" : "samples"} recorded\n`);
    },
  };
}
