const sig = (x) => (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2));
export function fmtMs(ms) {
  if (ms == null || Number.isNaN(ms)) return "-";
  if (ms === 0) return "0";
  if (ms < 0.001) return `${sig(ms * 1e6)}ns`;
  if (ms < 1) return `${sig(ms * 1e3)}µs`;
  if (ms < 1000) return `${sig(ms)}ms`;
  return `${sig(ms / 1000)}s`;
}
function fmtBytes(b) {
  if (b == null) return "-";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (Math.abs(b) >= 1024 && i < u.length - 1) (b /= 1024), i++;
  return `${i ? sig(b) : b.toFixed(0)}${u[i]}`;
}
function fmtNum(name, v) {
  if (v == null) return "-";
  if (/bytes|rss|heap|mem/i.test(name)) return fmtBytes(v);
  if (/_ms$|^ms_/.test(name)) return fmtMs(v);
  if (Number.isInteger(v)) return String(v);
  return Math.abs(v) < 0.01 ? v.toPrecision(2) : sig(v);
}

function envLine(env) {
  const bits = [env.git && `git ${env.git}`, `${env.cpu} x${env.cores}`, env.runtime ?? `node ${env.node}`, env.power, env.load != null && `load ${env.load}`];
  return bits.filter(Boolean).join(" · ");
}
export function pad(s, n, right = false) {
  s = String(s);
  return right ? s.padStart(n) : s.padEnd(n);
}
export function fmtCmp(cmp) {
  if (!cmp) return "";
  if (cmp.reason) return `inconclusive (${cmp.reason})`;
  const f = (x) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  return `${f(cmp.pct)}% [${f(cmp.lo)},${f(cmp.hi)}] ${cmp.verdict}`;
}
function printProfile(lines, label, p) {
  if (!p) return;
  if (p.self?.length) {
    lines.push(`  ${label}  ${p.runs} run${p.runs === 1 ? "" : "s"}, ${fmtMs(p.sampledMs)} sampled${p.gcPct != null ? `, gc ${p.gcPct.toFixed(0)}%` : ""}${p.programPct >= 10 ? `, non-JS ${p.programPct.toFixed(0)}%` : ""}${p.note ? ` (${p.note})` : ""}`);
    const fw = Math.min(30, Math.max(...p.self.concat(p.total).map((x) => x.fn.length)));
    const row = (x) => `${pad(`${x.pct.toFixed(1)}%`, 6, true)}  ${pad(x.fn.length > fw ? `${x.fn.slice(0, fw - 1)}…` : x.fn, fw)}  ${x.loc}`;
    p.self.forEach((x, i) => lines.push(`    ${i ? "     " : "self "} ${row(x)}`));
    p.total.forEach((x, i) => lines.push(`    ${i ? "     " : "total"} ${row(x)}${i === 0 ? `   (${p.totalScope})` : ""}`));
  } else if (p.sampledMs != null) lines.push(`  ${label}  idle: ${fmtMs(p.sampledMs)} of CPU while profiling, nothing to rank${p.note ? ` (${p.note})` : ""}`);
  else if (p.note) lines.push(`  ${label}  ${p.note}`);
}
export function printReport(report) {
  const lines = [];
  const w = Math.min(28, Math.max(6, ...report.cases.map((c) => c.name.length)));
  lines.push(`bench · ${report.cases.length} case${report.cases.length === 1 ? "" : "s"} · ${(report.wallMs / 1000).toFixed(1)}s · ${envLine(report.env)}`);
  if (report.serve) lines.push(`serve ready in ${fmtMs(report.serve.readyMs)}: ${report.serve.cmd}`);
  const hasCmp = report.cases.some((c) => c.compare);
  lines.push(
    `${pad("case", w)} ${pad("n", 5, true)} ${pad("p50", 8, true)} ${pad("p95", 8, true)} ${pad("max", 8, true)} ${pad("±ci", 6, true)} ${pad("cpu", 8, true)} ${pad("rss", 7, true)}${hasCmp ? `  vs ${report.vs}` : ""}`,
  );
  const warns = [];
  for (const c of report.cases) {
    const name = pad(c.name.length > w ? `${c.name.slice(0, w - 1)}…` : c.name, w);
    if (c.error) {
      lines.push(`${name} ERROR ${c.error.split("\n").join("\n  ")}`);
      continue;
    }
    const s = c.stats;
    const format = v => !c.primary || c.primary.unit === "ms" ? fmtMs(v) : `${Number(v.toPrecision(6))} ${c.primary.unit}`;
    if (c.params && c.name.length > w) lines.push(`  ${c.name}`);
    if (c.primary) lines.push(`  ${c.primary.name} (${c.primary.direction} is better) · ${c.target}`);
    const n = c.batch > 1 ? `${s.n}x${c.batch >= 1000 ? `${Math.round(c.batch / 1000)}k` : c.batch}` : String(s.n);
    lines.push(
      `${name} ${pad(n, 5, true)} ${pad(format(s.p50), 8, true)} ${pad(format(s.p95), 8, true)} ${pad(format(s.max), 8, true)} ${pad(Number.isFinite(s.ci) ? `${s.ci.toFixed(1)}%` : "-", 6, true)} ${pad(fmtMs(c.resources?.cpuMs), 8, true)} ${pad(fmtBytes(c.resources?.rss), 7, true)}${c.compare ? `  ${fmtCmp(c.compare)}` : ""}`,
    );
    if (c.compare?.before != null) lines.push(`  median   before ${format(c.compare.before)} → after ${format(c.compare.after)} (n=${c.compare.beforeN} → ${c.compare.afterN})`);
    if (c.opsPerSec != null) lines.push(`  rate     ${Number(c.opsPerSec.toPrecision(5))} ops/s (${c.concurrency > 1 ? "wall time" : "serial, from mean latency"})`);
    if (s.outliers?.count) warns.push(`${c.name}: ${s.outliers.count}/${s.n} outliers (${s.outliers.low} low, ${s.outliers.high} high); kept in results`);
    if (c.timer?.limited) warns.push(`${c.name}: clock overhead ${fmtMs(c.timer.overheadMs)}, resolution ${fmtMs(c.timer.resolutionMs)}; increase work per sample`);
    if (c.stopReason) lines.push(`  sampling ${c.stopReason} · warmup ${c.warmup} · median CI ${s.medianInterval ? s.medianInterval.map(format).join("–") : "unavailable"}${c.targetPrecision ? ` · target ±${c.targetPrecision}%` : ""}`);
    if (c.pairedTarget) lines.push(`  pair CI  ${Number.isFinite(c.pairedPrecision) ? `±${c.pairedPrecision.toFixed(1)}%` : "unavailable"} · target ±${c.pairedTarget}%`);
    if (c.uncertainty) warns.push(`${c.name}: ${c.uncertainty}`);
    if (s.sparseTails?.length) warns.push(`${c.name}: sparse ${s.sparseTails.join(", ")} (n=${s.n}); descriptive only`);
    const marks = Object.entries(c.marks ?? {}).sort((a, b) => a[1].p50 - b[1].p50);
    if (marks.length) {
      let prev = 0;
      const seg = marks.map(([k, v]) => {
        const d = v.p50 - prev;
        prev = v.p50;
        return `${k} ${fmtMs(v.p50)} (+${fmtMs(d)})`;
      });
      seg.push(`end ${fmtMs(s.p50)} (+${fmtMs(s.p50 - prev)})`);
      lines.push(`  marks    ${seg.join(" → ")}`);
    }
    const spans = Object.entries(c.spans ?? {}).sort((a, b) => b[1].p50 - a[1].p50);
    if (spans.length) lines.push(`  spans    ${spans.map(([k, v]) => `${k} ${fmtMs(v.p50)} ${((v.p50 / s.p50) * 100).toFixed(0)}%`).join(" · ")}`);
    const metrics = Object.entries(c.metrics ?? {});
    if (metrics.length) {
      const base = c.baseMetrics ?? {};
      lines.push(
        `  metrics  ${metrics
          .map(([k, v]) => {
            const b = base[k]?.mean;
            const delta = b != null && b !== 0 && b !== v.mean ? ` (${v.mean >= b ? "+" : ""}${(((v.mean - b) / b) * 100).toFixed(0)}%)` : "";
            return `${k} ${fmtNum(k, v.mean)}${delta}`;
          })
          .join(" · ")}  (mean)`,
      );
    }
    if (c.check) {
      lines.push(c.check.pass === c.check.total ? `  check    ${c.check.pass}/${c.check.total} pass` : `  check    FAIL ${c.check.total - c.check.pass}/${c.check.total}: ${c.check.first}`);
      if (c.check.pass !== c.check.total) warns.push(`${c.name}: quality check failed`);
    }
    if (c.serve) lines.push(`  serve    ready in ${fmtMs(c.serve.readyMs)}: ${c.serve.cmd}`);
    printProfile(lines, "profile", c.profile);
    printProfile(lines, "main   ", c.mainProfile);
    printProfile(lines, "server ", c.serverProfile);
    for (const b of c.budgets ?? []) {
      if (b.missing) warns.push(`${c.name}: budget "${b.key}" missing, incomplete or nonfinite`);
      else if (b.breach) warns.push(`${c.name}: budget ${b.key} ${c.primary ? format(b.value) : fmtNum(b.key, b.value)} ${b.bound === "min" ? "<" : ">"} ${c.primary ? format(b.limit) : fmtNum(b.key, b.limit)}`);
    }
    if (c.unstableOutput) warns.push(`${c.name}: output varied between observations; use hash:false only if expected`);
    if (c.outChanged) warns.push(`${c.name}: output differs from ${report.vs} (hash ${c.outHash} vs ${c.outChanged})`);
    if (c.loadChanged) warns.push(`${c.name}: machine load changed since ${report.vs} (${c.loadChanged}); vs-baseline numbers are unreliable: rerun --save ${report.vs} or use \`bench ab\``);
    if (c.envChanged) warns.push(`${c.name}: ${report.vs} was recorded on ${c.envChanged}; comparison is not like-for-like`);
    if (!c.uncertainty && c.stats.cv > 15 && c.stats.n >= 5) warns.push(`${c.name}: noisy (cv ${c.stats.cv.toFixed(0)}%); look at p50 and the CI, not max`);
    if (c.noFrames) warns.push(`${c.name}: no frames painted during some samples (window hidden, minimized or covered? rendering pauses): keep it visible`);
    if (c.rssGrowth) warns.push(`${c.name}: rss grew ${fmtBytes(c.rssGrowth.from)} → ${fmtBytes(c.rssGrowth.to)} over ${c.rssGrowth.runs} runs (leak or cache?)`);
    if (c.regression) warns.push(`${c.name}: regression ${fmtCmp(c.compare)}`);
  }
  if (report.check) lines.push(`check    ${report.check.ok ? "pass" : "FAIL"} (${fmtMs(report.check.ms)}) ${report.check.cmd}${report.check.ok ? "" : `\n${report.check.tail}`}`);
  if (report.env.power === "battery") warns.push("on battery: CPU may be throttled; plug in for final numbers");
  if (report.env.load != null && report.env.load > report.env.cores * 0.5) warns.push(`load ${report.env.load} on ${report.env.cores} cores: other work is competing; results may be noisy`);
  for (const w2 of warns) lines.push(`! ${w2}`);
  if (report.error) lines.push(`ERROR ${report.error}`);
  if (report.status) lines.push(`status: ${report.status}`);
  if (report.saved?.length) lines.push(`saved ${report.saved.join(", ")}`);
  return lines.join("\n");
}
