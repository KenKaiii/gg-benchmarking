import { fmtMs } from "./format.mjs";

const num = n => Number(n.toPrecision(4));
const pct = n => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
const unit = (r, n) => !r.primary || r.primary.unit === "ms" ? fmtMs(n) : `${num(n)} ${r.primary.unit}`;
const line = text => String(text).split("\n")[0].slice(0, 200);

function focus(r) {
  const parts = [];
  for (const [label, profile] of [["CPU", r.profile], ["server", r.serverProfile], ["main", r.mainProfile]]) {
    const hot = profile?.self?.find(f => f.user) ?? profile?.total?.find(f => f.user);
    if (hot) parts.push(`${label}: ${hot.fn} ${hot.loc} (${num(hot.pct)}% sampled${profile.self?.includes(hot) ? " self" : " incl. calls"})`);
    else if (profile?.note) parts.push(line(profile.note));
  }
  const spans = Object.entries(r.spans ?? {}).filter(([,v]) => v.n === r.stats.n);
  const biggest = spans.sort((a,b) => b[1].p50 - a[1].p50)[0];
  if (biggest) parts.push(`longest span: ${biggest[0]} ${fmtMs(biggest[1].p50)}`);
  const marks = Object.entries(r.marks ?? {}).filter(([,v]) => v.n === r.stats.n).sort((a,b) => a[1].p50 - b[1].p50);
  if (marks.length) {
    let prev = "start", time = 0, max = 0, gap;
    for (const [key, {p50}] of [...marks, ["end", r.stats]]) {
      if (p50 - time > max) { max = p50 - time; gap = `${prev}→${key}`; }
      prev = key;
      time = p50;
    }
    if (gap) parts.push(`largest median gap: ${gap} ${fmtMs(max)}`);
  }
  if (r.metrics?.longtask_max_ms?.max > 0) parts.push(`longest task ${fmtMs(r.metrics.longtask_max_ms.max)}`);
  if (r.metrics?.dropped_frames?.max > 0) parts.push(`up to ${r.metrics.dropped_frames.max} dropped frames`);
  if (r.rssGrowth) parts.push(`RSS grew ${num((r.rssGrowth.to-r.rssGrowth.from)/1048576)} MiB`);
  return parts.join("; ");
}

function evidence(r, spec) {
  if (r.error) return `${r.name}: ERROR ${line(r.error)}`;
  const s = r.stats;
  const fields = [`${r.name}: n=${s.n}${r.batch > 1 ? `×${r.batch}` : ""} warmup=${r.warmup ?? 0}`,
    `p50=${unit(r,s.p50)} p95=${unit(r,s.p95)}${s.n < 20 ? " (sparse)" : ""}`];
  if (r.kind === "cmd" && !spec.allowFail && !spec.until) fields.push(`exit 0: ${s.n}/${s.n}`);
  if (r.primary) fields.push(`${r.primary.name}, ${r.primary.direction} better`);
  if (r.check) fields.push(`checks ${r.check.pass}/${r.check.total}${r.check.first ? `: ${line(r.check.first)}` : ""}`);
  if (r.unstableOutput || r.outChanged) fields.push("OUTPUT MISMATCH");
  else if (r.outHash) fields.push(`output=${r.outHash}`);
  else if (!r.check) fields.push("output unchecked");
  for (const b of r.budgets ?? []) if (b.breach) fields.push(`FAIL ${b.key}: ${b.missing ? "missing" : `${num(b.value)} (${b.bound} ${b.limit})`}`);
  if (r.uncertainty) fields.push(r.uncertainty);
  return fields.join(" · ");
}

export function brief(report, cases, agentFunction) {
  const paired = report.mode === "ab";
  const lines = [];
  for (const [i, r] of report.cases.entries()) {
    lines.push(evidence(r, cases[i]));
    if (r.error) continue;
    const c = r.compare;
    if (c) {
      const before = c.before == null ? "" : `${unit(r,c.before)} → ${unit(r,c.after)} · `;
      const change = Number.isFinite(c.pct) ? `${paired ? "paired " : ""}${pct(c.pct)} [${pct(c.lo)}, ${pct(c.hi)}]` :
        c.before > 0 && c.reason !== "failed validation" ? `observed median ${pct((c.after/c.before-1)*100)} only` : "";
      const a = paired ? report.cases[i-1] : null;
      const matched = r.outHash && r.outHash === a?.outHash && !r.unstableOutput && !a.unstableOutput;
      const result = `${c.verdict}${c.reason ? `: ${c.reason}` : ""}`;
      lines.push(`  ${before}${[change, result, matched && "all output hashes match"].filter(Boolean).join(" · ")}`);
    }
    const hint = focus(r);
    if (hint) lines.push(`  Inspect ${hint}`);
  }
  if (report.check) lines.push(report.check.ok ? "Suite check passed" : `Suite check FAILED: ${line(report.check.tail)}`);
  if (report.error) lines.push(`ERROR ${line(report.error)}`);
  const saved = report.saved.filter(f => !/[\\/]last(-ab)?\.json$/.test(f));
  const status = [report.status];
  if (saved.length) status.push(`baseline saved: ${saved.join(", ")}`);
  else if (!paired && report.vs && report.cases.some(c => c.compare)) status.push(`vs ${report.vs}`);
  else if (!paired && !report.budgetsOnly) status.push("no baseline saved");
  if (paired) status.push("randomized pairs");
  if (report.cases.every(r => !r.error && r.kind === "cmd") && cases.every(c => !c.until)) status.push("includes startup through exit");
  if (agentFunction && report.cases.every(r => !r.error))
    status.push("setup excluded; deep equality checked outside timing");
  lines.push(status.join(" · "));
  return lines.join("\n");
}
