import { createHash, now } from "../runtime.mjs";

export const toRe = (v) => (v instanceof RegExp ? new RegExp(v.source, v.flags.replace(/[gy]/g, "")) : new RegExp(v));

export function stableHash(out) {
  if (out === undefined) return undefined;
  const h = createHash("sha1");
  if (typeof out === "string" || out instanceof Uint8Array) h.update(out);
  else {
    try {
      h.update(JSON.stringify(out) ?? String(out));
    } catch {
      h.update(String(out));
    }
  }
  return h.digest("hex").slice(0, 12);
}

export function parseBenchLine(line, t0, s) {
  const [, kind, name, val] = line.trim().match(/^BENCH:(\w+)\s+(\S+)(?:\s+(\S+))?/) ?? [];
  if (kind === "mark") s.marks[name] = now() - t0;
  else if (kind === "span") s.spans[name] = (s.spans[name] ?? 0) + Number(val);
  else if (kind === "metric") s.metrics[name] = Number(val);
}

export function makeCheck(c) {
  if (!c.check) return null;
  return async (out, state) => {
    try {
      const r = await (c.params ? c.check(out, state, c.params) : c.check(out, state));
      return r === false ? "check returned false" : typeof r === "string" ? r || "check failed" : null;
    } catch (e) {
      return e?.message || String(e) || "check threw";
    }
  };
}
