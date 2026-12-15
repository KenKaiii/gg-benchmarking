import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { cmdAB, cmdRun, runPairs } from "./commands.mjs";
import { configFiles, normCases } from "./config.mjs";
import { sweepValues } from "./sweep.mjs";

// Discovery reads small local files only. Never load a config or run a guessed script.
function discover() {
  const hints = [];
  function read(file) {
    if (!fs.existsSync(file)) return "";
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= 256 * 1024 ? fs.readFileSync(file, "utf8") : "";
  }
  const config = configFiles.find(f => fs.existsSync(f));
  if (config) {
    const names = [...read(config).matchAll(/\bname\s*:\s*['"]([\w .-]+)['"]/g)].slice(0, 8).map(m => m[1]);
    hints.push(`${config}: agent run [case]${names.length ? ` · possible cases: ${names.join(", ")}` : ""}`);
  }
  const pkg = JSON.parse(read("package.json") || "{}");
  const scripts = Object.keys(pkg.scripts ?? {}).filter(k => /^(?:perf|bench(?:mark)?|start|dev|build)(?:$|:)/.test(k));
  if (scripts.length) hints.push(`package scripts: ${scripts.slice(0, 8).join(", ")} · inspect before running`);
  if (pkg.bin) hints.push("CLI: agent -c 'command with fixed input'");
  if (fs.existsSync("index.html") || scripts.some(k => k === "dev")) hints.push("UI: agent page URL READY_SELECTOR [CLICK_SELECTOR]");
  for (const dir of [".", "src"]) {
    if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) continue;
    const files = fs.readdirSync(dir).filter(f => /\.[cm]?[jt]s$/.test(f) && !/(?:config|test|spec)\./.test(f)).slice(0, 24);
    for (const file of files) {
      const relative = path.join(dir, file);
      const code = read(relative);
      const exports = [...code.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+([\w$]+)/gm)].slice(0, 8).map(m => m[1]);
      if (exports.length) hints.push(`${relative}: ${exports.join(", ")} · agent fn FILE EXPORT [OTHER]`);
      else if (code.includes("process.argv")) hints.push(`${relative}: CLI · agent -c 'node FILE ARGS'`);
      if (hints.length >= 8) break;
    }
  }
  console.log(hints.length ? hints.slice(0, 8).join("\n") : "No obvious targets. Pick a repeatable local command, function or page; see recipes.md.");
}

async function functions(opt, args) {
  const [file, ...names] = args;
  if (!file || !names.length || names.length > 2 || new Set(names).size !== names.length)
    throw new Error("agent fn FILE EXPORT [OTHER] [--fixture NAME] [--sizes 10,100] [--warmup N]");
  const warmup = Number(opt.warmup ?? 0);
  if (!Number.isSafeInteger(warmup) || warmup < 0) throw new Error("warmup must be a nonnegative integer");
  const sizes = opt.sizes == null ? [undefined] : sweepValues(opt.sizes);
  const source = path.resolve(file);
  const module = await import(pathToFileURL(source).href);
  for (const key of [...names, ...(opt.fixture == null ? [] : [opt.fixture])]) {
    if (typeof module[key] !== "function") throw new Error(`${file}: missing function export ${key}`);
  }
  const cases = sizes.flatMap(size => {
    const input = size == null ? [] : [size];
    let reference;
    return names.map(name => {
      const fn = module[name];
      return {
        name: size == null ? name : `${name} [size=${size}]`,
        target: JSON.stringify([path.relative(process.cwd(), source), opt.fixture, size]),
        warmup,
        setup: opt.fixture ? () => module[opt.fixture](...input) : undefined,
        fn: ({state}) => opt.fixture ? fn(state) : fn(...input),
        check(out) {
          if (out === undefined) return "no output to compare; use a configured check";
          if (reference === undefined) reference = structuredClone(out);
          return isDeepStrictEqual(reference, out) || "outputs differ";
        },
      };
    });
  });
  const cfg = { cases, dir: process.cwd() };
  opt = { ...opt, agentFunction: true };
  if (names.length === 1) return cmdRun(opt, [], cfg);
  return runPairs(opt, cfg, normCases(cfg));
}

function localCase(mode, args) {
  const [url, ready, click] = args;
  if (!url || (mode === "http" ? args.length !== 1 : !ready || args.length > 3))
    throw new Error("agent http URL or agent page URL READY_SELECTOR [CLICK_SELECTOR]");
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || parsed.username || parsed.password)
    throw new Error("use a loopback URL without credentials; use a trusted config for other targets");
  if (mode === "http") return { name: `GET ${parsed.pathname}`, target: url, http: url };
  return {
    name: click ? `click ${click} → ${ready}` : `load → ${ready}`,
    target: JSON.stringify([url, ready, click]),
    browser: {
      url: click ? undefined : url,
      before: click ? async page => {
        await page.goto(url);
        await page.waitFor(click);
        if (await page.isVisible(ready)) throw new Error("ready selector is visible before the click");
      } : undefined,
      async action(page) {
        if (click) await page.click(click);
        await page.waitFor(ready);
        return true;
      },
    },
    check: ok => ok === true,
  };
}

export async function cmdAgent(options, [mode, ...args]) {
  const opt = { ...options, agent: true, check: true };
  if (mode !== "fn" && [opt.fixture, opt.sizes, opt.warmup].some(x => x != null)) throw new Error("fixture, sizes and warmup require agent fn");
  if (opt.cmd && mode && mode !== "run") throw new Error("use -c alone, not with an agent target");
  if (!mode && !opt.cmd && !opt.config) return discover();
  if (!mode || mode === "run") return cmdRun(opt, args);
  if (mode === "ab") return cmdAB(opt, args);
  if (opt.config) throw new Error("use agent run or agent ab with --config");
  if (mode === "fn") return functions(opt, args);
  if (["page", "http"].includes(mode)) return cmdRun(opt, [], { cases: [localCase(mode, args)], dir: process.cwd() });
  throw new Error("agent: use run, ab, fn, page, http or -c");
}
