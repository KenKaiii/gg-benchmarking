export const HELP = `bench: fast adaptive benchmarks (zero deps)

  bench [run] [filter...]     run cases from bench.config.* (or -c commands)
  bench ab <A> <B>            interleaved A vs B (case names or shell commands)
  bench agent                 discover targets without executing project code
  bench agent run [case...]   check, auto-baseline, then compare on repeat (also -c)
  bench agent ab <A> <B>      compact interleaved comparison
  bench agent fn FILE FN [B]  local exports [--fixture NAME --sizes 10,100 --warmup 5]
  bench agent page URL READY [CLICK]   local load or click to visible selector
  bench agent http URL        local GET
  bench doctor                local runtime, browser, profiler and mobile tools
  bench list                  list cases
  bench show [name]           print a saved report (default: last)

Options
  -h, --help             show usage
  -v, --version          print the installed CLI version
  -c, --cmd <command>    ad-hoc command case (repeatable; replaces config cases)
      --sweep <key=list> -c: replace {key} with each integer (10,100 or 1..8)
      --progress         show sample counts and ETA on stderr (default: terminal)
      --no-progress      silence progress
      --until <regex>    ad-hoc: stop the clock when output matches, then kill it
      --before <command> ad-hoc: run untimed before every sample (e.g. clear a cache)
  -C, --config <file>    config (default: bench.config.{mjs,js,ts,mts} or .bench/config.mjs)
  -t, --time <sec>       total time to aim for (default 10)
  -q, --quick            exploratory only; no promotion or timing verdict
  -T, --thorough         aim for 60s and 1% (not a guarantee)
  -p, --precision <pct>  target relative median interval width ±pct (default 2)
  -n, --runs <n>         fixed live observations per side; no implicit warmup
  -j, --concurrency <n>  parallel samples for I/O-bound cases (APIs, agents)
  -P, --profile          extra profile work; avoid on paid calls; skipped for capped cases
  -s, --save <name>      merge eligible observations into .bench/<name>.json
  -b, --vs <name>        compare with .bench/<name>.json (default: base)
      --no-compare       skip comparison
      --check            enforce budgets and run config.check once
      --ci               also require usable comparisons; gate regressions
      --budgets-only     absolute gates only; require budgets, no baseline needed
      --regress <pct>    regression threshold for --ci (default 5)
      --floor <pct>      run-to-run noise floor for vs-baseline verdicts (default 3)
      --json             print the JSON report instead of the table

Live: fn, cmd, http, browser, electron, webview. Import: samples (one harness
or saved artifact; use --vs, not ab). Comparisons and baseline saves need
at least 10 independent observations per side. See recipes.md for examples.
Exit: 0 completed (inspect status), 1 gate failed or insufficient for CI/save,
2 invalid input, execution or report error.
`;

// ── args ───────────────────────────────────────────────────────────────────
function parseArgs(argv, options) {
  const values = {};
  const positionals = [];
  const short = Object.fromEntries(Object.entries(options).filter(([, o]) => o.short).map(([k, o]) => [o.short, k]));
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    let names;
    let inline;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      names = [eq > 0 ? a.slice(2, eq) : a.slice(2)];
      if (eq > 0) inline = a.slice(eq + 1);
    } else if (a.startsWith("-") && a.length > 1) {
      names = [...a.slice(1)].map((ch) => short[ch] ?? `-${ch}`);
    } else {
      positionals.push(a);
      continue;
    }
    for (let j = 0; j < names.length; j++) {
      const name = names[j];
      const o = Object.hasOwn(options, name) && options[name];
      if (!o) throw new Error(`unknown option ${name.startsWith("-") ? name : `--${name}`}`);
      if (o.type === "boolean") {
        values[name] = true;
        continue;
      }
      const v = inline ?? (j === names.length - 1 ? argv[++i] : undefined);
      if (v === undefined) throw new Error(`option --${name} needs a value`);
      if (o.multiple) (values[name] ??= []).push(v);
      else values[name] = v;
    }
  }
  return { values, positionals };
}

export function readArgs(argv) {
  try {
    return parseArgs(argv, {
      cmd: { type: "string", short: "c", multiple: true },
      sweep: { type: "string", multiple: true },
      fixture: { type: "string" },
      sizes: { type: "string" },
      warmup: { type: "string" },
      progress: { type: "boolean" },
      "no-progress": { type: "boolean" },
      until: { type: "string" },
      before: { type: "string" },
      config: { type: "string", short: "C" },
      time: { type: "string", short: "t" },
      quick: { type: "boolean", short: "q" },
      thorough: { type: "boolean", short: "T" },
      precision: { type: "string", short: "p" },
      runs: { type: "string", short: "n" },
      concurrency: { type: "string", short: "j" },
      profile: { type: "boolean", short: "P" },
      save: { type: "string", short: "s" },
      vs: { type: "string", short: "b" },
      "no-compare": { type: "boolean" },
      check: { type: "boolean" },
      ci: { type: "boolean" },
      "budgets-only": { type: "boolean" },
      regress: { type: "string" },
      floor: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    });
  } catch (e) {
    die(`${e.message}\n\n${HELP}`);
  }
}

export function die(msg, code = 2) {
  process.stderr.write(`bench: ${msg}\n`);
  process.exit(code);
}
