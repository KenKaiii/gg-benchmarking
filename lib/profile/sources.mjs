import fs from "node:fs";
import { findSourceMap } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WEB_URL = /^(https?|webpack(-internal)?|tauri|views):\/\/[^/]*/;
export function shortPath(url, cwd) {
  if (!url) return "";
  if (WEB_URL.test(url)) url = url.replace(WEB_URL, "").replace(/[?#].*$/, "") || "/";
  const py = url.match(/[\\/]lib[\\/]python\d[.\d]*[\\/](?:(?:site|dist)-packages[\\/])?(.*)$/);
  if (py) return py[1];
  let p = url.startsWith("file://") ? fileURLToPath(url) : url;
  const nm = p.lastIndexOf("node_modules/");
  if (nm >= 0) return p.slice(nm + 13).replace(/^\.pnpm\/[^/]+\/node_modules\//, "");
  if (!path.isAbsolute(p)) return p;
  const rel = path.relative(cwd, p);
  return rel.length < p.length ? rel : p;
}

const B64 = Object.fromEntries([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((c, i) => [c, i]));
function decodeMappings(str) {
  const lines = [];
  let src = 0;
  let oLine = 0;
  let oCol = 0;
  for (const lineStr of str.split(";")) {
    const segs = [];
    let gCol = 0;
    if (lineStr) {
      for (const seg of lineStr.split(",")) {
        const v = [];
        let shift = 0;
        let value = 0;
        for (let i = 0; i < seg.length; i++) {
          const d = B64[seg[i]];
          value += (d & 31) * 2 ** shift;
          if (d & 32) shift += 5;
          else {
            v.push(value % 2 ? -Math.floor(value / 2) : value / 2);
            value = 0;
            shift = 0;
          }
        }
        gCol += v[0];
        if (v.length >= 4) {
          src += v[1];
          oLine += v[2];
          oCol += v[3];
          segs.push([gCol, src, oLine]);
        }
      }
    }
    lines.push(segs);
  }
  return lines;
}
// Plain and sectioned ("index") source maps, as { lines: null (decoded lazily), raw, sources }.
function prepMap(raw, resolve) {
  if (raw.sections) {
    const sources = [];
    for (const sec of raw.sections) if (sec.map) sources.push(...(sec.map.sources ?? []).map((x) => resolve(x, sec.map.sourceRoot)));
    return { lines: null, raw, sources };
  }
  if (raw.mappings == null) return null;
  return { lines: null, raw, sources: raw.sources.map((x) => resolve(x, raw.sourceRoot)) };
}
function decodeMap(raw) {
  if (!raw.sections) return decodeMappings(raw.mappings);
  const lines = [];
  let base = 0;
  for (const sec of raw.sections) {
    if (!sec.map) continue;
    const { line: L = 0, column: C = 0 } = sec.offset ?? {};
    decodeMappings(sec.map.mappings ?? "").forEach((segs, k) => {
      const out = (lines[L + k] ??= []);
      for (const [g, src, ol] of segs) out.push([k === 0 ? g + C : g, src + base, ol]);
    });
    base += (sec.map.sources ?? []).length;
  }
  for (let i = 0; i < lines.length; i++) lines[i] ??= [];
  return lines;
}
const mapCache = new Map();
function diskMap(file) {
  if (mapCache.has(file)) return mapCache.get(file);
  let m = null;
  try {
    if (fs.statSync(file).size < 20 * 1024 ** 2) {
      const code = fs.readFileSync(file, "utf8");
      const ref = code.slice(-2e6).match(/\/\/[#@] sourceMappingURL=(\S+)\s*$/)?.[1];
      if (ref) {
        let json;
        let base = path.dirname(file);
        if (ref.startsWith("data:")) json = Buffer.from(ref.slice(ref.indexOf(",") + 1), ref.includes(";base64,") ? "base64" : "utf8").toString("utf8");
        else {
          const mf = path.resolve(base, decodeURIComponent(ref));
          json = fs.readFileSync(mf, "utf8");
          base = path.dirname(mf);
        }
        m = prepMap(JSON.parse(json), (x, root = "") => (/^[a-z]+:/i.test(x) ? x : path.resolve(base, root, decodeURIComponent(x))));
      }
    }
  } catch {}
  mapCache.set(file, m);
  return m;
}
export async function fetchWebMaps(profiles) {
  const urls = new Set();
  for (const p of profiles) for (const n of p.nodes) if (/^https?:/.test(n.callFrame.url) && !mapCache.has(n.callFrame.url)) urls.add(n.callFrame.url);
  await Promise.all(
    [...urls].slice(0, 50).map(async (u) => {
      let m = null;
      try {
        const code = await (await fetch(u, { signal: AbortSignal.timeout(3000) })).text();
        const ref = code.slice(-2e6).match(/\/\/[#@] sourceMappingURL=(\S+)\s*$/)?.[1];
        if (ref) {
          const mapUrl = new URL(ref, u).href;
          const json = ref.startsWith("data:")
            ? Buffer.from(ref.slice(ref.indexOf(",") + 1), ref.includes(";base64,") ? "base64" : "utf8").toString("utf8")
            : await (await fetch(mapUrl, { signal: AbortSignal.timeout(3000) })).text();
          m = prepMap(JSON.parse(json), (x, root = "") => (/^[a-z-]+:/i.test(x) ? x : new URL(root + x, mapUrl).href));
        }
      } catch {}
      mapCache.set(u, m);
    }),
  );
}
export function mapFrame(url, line, col) {
  if (!url || url.startsWith("node:")) return null;
  if (mapCache.has(url) && /^https?:/.test(url)) return lookupMap(mapCache.get(url), line, col);
  try {
    const file = url.startsWith("file://") ? fileURLToPath(url) : url;
    if (!path.isAbsolute(file)) return null;
    const sm = findSourceMap?.(file) ?? findSourceMap?.(url);
    if (sm) {
      const e = sm.findEntry(line, col);
      if (e?.originalSource) return { url: e.originalSource, line: e.originalLine };
    }
    return lookupMap(diskMap(file), line, col);
  } catch {
    return null;
  }
}
function lookupMap(m, line, col) {
  if (!m) return null;
  try {
    m.lines ??= decodeMap(m.raw);
    const segs = m.lines[line];
    if (!segs?.length) return null;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid][0] <= col) lo = mid;
      else hi = mid - 1;
    }
    const sg = segs[lo];
    return { url: m.sources[sg[1]], line: sg[2] };
  } catch {
    return null;
  }
}
