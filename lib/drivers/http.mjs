import { createHash, now } from "../runtime.mjs";
import { makeCheck, toRe } from "./shared.mjs";

export function httpDriver(c) {
  const h = typeof c.http === "string" ? { url: c.http } : c.http;
  const markOn = Object.entries(c.markOn ?? h.markOn ?? {}).map(([k, v]) => [k, toRe(v)]);
  const pattern = c.until ?? h.until;
  const until = pattern == null ? null : toRe(pattern);
  const timeout = c.timeout ?? 120_000;
  const check = makeCheck(c);
  return {
    kind: "http",
    async run(i, flags = {}) {
      if (c.before) await c.before();
      const s = { marks: {}, spans: {}, metrics: {} };
      const headers = { ...h.headers };
      let body = h.body;
      if (body && typeof body === "object" && !(body instanceof Uint8Array)) {
        body = JSON.stringify(body);
        headers["content-type"] ??= "application/json";
      }
      if (c.cold) headers.connection = "close";
      const needText = markOn.length || until || check;
      const dec = new TextDecoder();
      let text = "";
      let head = "";
      let matched = false;
      const hash = createHash("sha1");
      let bytes = 0;
      const t0 = now();
      const res = await fetch(h.url, {
        method: h.method ?? (body ? "POST" : "GET"),
        headers,
        body,
        signal: AbortSignal.timeout(timeout),
      });
      s.marks.headers = now() - t0;
      if (res.body) {
        for await (const chunk of res.body) {
          if (!bytes) s.marks.first_byte = now() - t0;
          bytes += chunk.length;
          hash.update(chunk);
          const str = needText || head.length < 400 ? dec.decode(chunk, { stream: true }) : "";
          if (head.length < 400) head += str;
          if (needText) {
            text += str;
            for (const [k, re] of markOn) if (!(k in s.marks) && re.test(text)) s.marks[k] = now() - t0;
            if (until?.test(text)) { matched = true; break; }
            if (text.length > 4e6 && !check) text = text.slice(-1e5);
          }
        }
      }
      s.ms = now() - t0;
      const okStatus = h.status ? res.status === h.status : res.ok;
      if (!okStatus) throw new Error(`HTTP ${res.status}: ${head.trim().slice(0, 300)}`);
      if (until && !matched) throw new Error(`HTTP response ended before /${until.source}/ matched`);
      s.metrics.bytes = bytes;
      if (check) s.fail = await check(text);
      if (flags.hash && c.hash !== false) s.outHash = hash.digest("hex").slice(0, 12);
      return s;
    },
  };
}
