---
name: bench
description: Use for "make my app better", "it feels slow", battery drain or performance quick wins, even without a target. Discover and benchmark speed, smoothness, memory, size, energy, tokens or cost. Not for design or correctness alone.
---

# GG Benchmarking: find what matters, measure it, verify the fix

**Own the choice of what to measure.** The user needn't know the word “benchmark”, pick a metric or set up a test. If they name a problem, start there and stay in scope. If they just want a better app, use the discovery pass below. A question about benchmarking needs an answer, not a run. “Find quick wins” or “why is this slow?” means investigate and report, not edit the product. “Make it faster/better” allows focused performance fixes, not a redesign or changes to what the product does.

## Discovery pass: no target supplied

1. **Find the everyday task.** Read the project overview, entry points, existing checks and fixtures. Use a safe local walkthrough if needed. Follow what someone actually does from opening the product to getting a useful result. Use the user's context first, then the main route or workflow exercised by the tests. Don't ask “what should I benchmark?” or make the user choose tools. Ask only for a genuinely blocking decision, access or cost approval.
2. **Pick two or three small tests**, not a whole-project audit. Start with the first useful result and the action people repeat. Add a realistic heavier input or a check for work continuing after the user stops. Choose only relevant rows below. For each, identify the user pain, start, finish and a check that the right result appeared. Explain the choice in one sentence in everyday words.

| Product | First useful result | Repeated action or hidden waste |
|---|---|---|
| Web, desktop, phone | Open → primary screen usable, not just a splash | Type, scroll or switch → visible update; check missed frames, idle requests or memory after closing |
| API or service | Common request → first useful data and complete response | Repeat with a larger fixture; count duplicate reads or excess bytes |
| CLI, build or library | Typical input → correct output | Repeat an incremental task or larger input; isolate repeated parsing, disk work or peak memory |
| AI workflow | Prompt → first visible answer and completed task | Compare repeated context, tool calls, tokens and answer quality on an offline fixture first |

3. **Test the suspicion.** Reuse relevant cases if available. Otherwise adapt a recipe into a separate local config with `-C`; don't make the user write it. Prefer local fixtures, mocks or an existing capture over live services. On cheap, repeatable work, group the selected cases in one `-q --no-compare` run. Inspect the actual result and step timings, then profile only the likely bottleneck. A short run picks where to look; it doesn't prove a win. If blocked, measure the closest safe part and name what's still unknown. Never present a code smell, mock or simulator result as measured real-world impact.
4. **Prioritize the useful fix.** Rank by observed wait, stutter or wasted work per task, how often it occurs, confidence in the cause and risk of changing it. Prefer a repeated pause over a larger percentage on a rare, already fast task. Don't invent usage counts or convert CPU into battery hours or tokens into money without evidence. Check whether the cost is on the user's critical path. For example, two identical requests are only a fix candidate if both are unnecessary or one can safely serve both callers.
5. **Act according to the request.** For investigation, give the best measured opportunities and stop. For improvements, verify a baseline for the top low-risk candidate before editing, then follow the working loop below. Check a neighboring task too, so moving the wait from startup to first use doesn't count as a win. Keep only demonstrated improvements; undo only your own unsuccessful experiment. Stop when there's no meaningful safe gain left. If nothing stands out, say what was tested and leave the code alone.

## Runner

Run `bench` **from the project root**. When using the skill directly, invoke `node "<skill root>/bench.mjs"` instead, keeping the entire skill folder together. No installation or build required. For a global GG skill in a POSIX shell:

```sh
bench() { node "$HOME/.gg/skills/bench/bench.mjs" "$@"; }
bench doctor
bench list
```

Run these yourself. `doctor` checks local tool availability, not device access, permissions or app readiness. Use Node 20+ (22+ for built-in WebSocket on UI cases). Even `list` executes the project config: inspect it and its hooks first. Don't install tools, use private data, start paid work, modify live systems, clear data or reset a device without authorization.

## Choose the measurement

- **Phone startup, interaction, energy:** `samples` from AndroidX Macrobenchmark or XCTest; `adbLaunch` for a single Android launch. Use the app's own harness for interaction or interactive readiness. Keep physical devices and simulators separate.
- **Web and desktop:** `browser`, `electron`, `webview`. Measure from the trigger to useful content, not just process start. For a process ready line use `cmd` + `until`.
- **CLI, build, test, native program:** `cmd` to exit. **API:** `http`, optionally `serve`. **Algorithm or agent call:** `fn` with step marks, result checks and resource metrics.
- **Other tools, non-time measurements, files:** `samples` imports independent raw observations once. It never times the harness. Use `--budgets-only` for an exact one-shot size, not a relative speed claim.

See [recipes.md](recipes.md) for runnable configs, mobile selectors, page APIs, profilers and measurement boundaries.

## Working loop

1. Define what the user waits for or spends, target identity, typical and difficult inputs, acceptable output and a cost cap. Keep an existing `bench.config.mjs` intact; use `-C path/to/config.mjs` for a separate setup. Also reads `.js`, `.ts`, `.mts` configs (tsx if already installed, otherwise runtime support required).
2. Measure serially, on the same build mode, input, device, power state and cache policy. Don't run competing builds. Group related browser cases in one invocation so they share server and Chrome startup, not cookies or storage. For a targeted investigation use `bench -q -P case --no-compare` on cheap cases, report and stop. Reuse discovery results rather than repeating the same exploratory work.
3. For optimization, get the baseline and hotspots in one pass: `bench case -n 30 -P --check --no-compare --save before` **only if this count and additional profiling work are safe**. Use a fresh report name instead of `before` if taken. Confirm the baseline was actually saved. Skip `-P` when profiling is unnecessary. Keep the old version runnable. Make one focused change; ask before trading away behavior, quality, freshness, privacy or visuals. Use `-q` only to explore the affected cases, never as proof.
4. Confirm with `bench case -n 30 --check --vs before` on the same workload. For close live results, use `bench ab old new -n 30 --check` (two case names or two shell commands). It randomizes order within pairs. Never call independent captures interleaved. Repeat independently before claiming a small win. Do not promote invalid, noisy or sparse results.
5. **Show the before and after directly in chat.** Lead with what changed for the person. Include a compact table even for one measured change: **Task | Before | After | Change | Result**. Use plain task names and input sizes. Put the actual medians with units in both columns, the absolute difference and signed percentage in Change, then Faster, Slower, Better, Worse, Unchanged or Inconclusive. Show regressions and trade-offs, not just wins. Never make the reader open a report to find the numbers.

Use the case's `compare.before`, `after`, `unit`, `direction`, `pct` and `verdict` from `--json`. Respect higher-is-better metrics. For interleaved A/B label the percentage as paired; it need not match the ratio of the two medians. Give the sample counts and whether output checks passed beneath the table. Include the interval for close results. Translate the main cause and any limits into plain language.

If checks failed, data is incompatible, or a timing verdict is inconclusive, say why and don't claim a gain. Show comparable observations as diagnostic only, with no claimed savings. If no baseline exists, say so and report only the current measurement. Don't invent a before, turn estimates into results, or generate export files for chat.

## Counts and cost

To test scale, use `sweep: {size:[10,100,1000]}` on a function or command (see [recipes](recipes.md)). Preview cases with `bench list`. Multiply the entire cost by the number of combinations and compare matching sizes only. Use `--progress` for long runs; it writes counts and an estimate to stderr without changing JSON.

`-n N` fixes measured observations **per side**, not a duration. A case `max` caps observations even with `-j`; `-n` above it is rejected. `min` is the earliest adaptive precision check, not a guaranteed count. `-n` and `max` disable implicit warmups. Explicit `warmup` calls are **extra**, indexed negatively. `-P` is also extra work, separate from observations; skipped for `max`, `profile:false` and `samples`. Profile live A/B sides separately.

For slow, paid or state-changing calls always specify `warmup:0, max:N, profile:false`, use `-n N`, avoid batching and count teardown, retries and both sides. Use a small authorized cap even if proof is impossible. Set timeouts inside functions and SDKs. `-j` is for independent I/O; UI and A/B require concurrency 1. Parallel latency under load isn't serial latency or throughput. Don't assume correlated requests are independent.

Adaptive mode shares `-t` seconds (default 10) across live cases; case `time` overrides its share. `-p` targets a median interval (default 2%). `-q` aims for 4s/5%; `-T` for 60s/1%. Setup, warmup, in-flight work and profiling can exceed the target. Unbounded slow cases stop early; explicitly set counts if affordable. Inspect **actual** `n`, `stopReason`, `stats.ci` and `stats.medianInterval`.

## Checks, budgets and confidence

- Supply unique names and one driver per case. `check(out, state)` fails on false, a message string or a throw. Output hashes must agree within a run and across matching cases. For intentionally variable output set `hash:false` and check the content explicitly. `config.check` is a shell command or array run once for `--check`, `--ci`, `--save` or `--budgets-only`.
- `budget: { p50:'30ms', p95:'100ms', rss:'200MB', quality:{min:0.98}, tokens:{max:500} }`. Scalars are maxima. Primary `min`, `p50`, `p95`, `p99`, `max`, `mean` use the primary unit (live: ms). Marks and spans use their median; custom metrics their mean. Every required observation must be finite and present. Use plain numbers in the reported unit; time strings convert to ms, size suffixes KB/MB/GB use 1024. `cpu` and `rss` require a driver that reports them.
- At least 10 independent observations **per side** are necessary, not sufficient. The median interval uses binomial order statistics (unavailable below 6); `±ci` is the larger relative half-width. Saved comparisons combine two 97.5% intervals for the ratio of medians; `ab` uses the median and 95% interval of within-pair ratios. These are nominal fixed-count intervals, not sequential guarantees. Adaptive stopping and repeated looks weaken coverage.
- Outliers stay in all statistics and gates. Clock-limited functions need a larger unit of work. `opsPerSec` is derived from mean latency for serial runs, or actual completions over measured wall time for parallel runs. Do not equate those rates or mix in external observations.
- `same` requires the whole change interval to fit inside the floor (saved: ±3% by default; paired: zero). Crossing a boundary is inconclusive. CV above 15%, median uncertainty above 10%, nonpositive values, mismatched targets/settings or incompatible environments block timing conclusions. Tail estimates are flagged below 20 observations for p95 and 100 for p99; collect substantially more to study tails. Don't interpret a short run as tail proof.

## Reports and CI

`--json` emits the summary. `.bench/last.json` or `last-ab.json` retains raw observations (`times` in primary units) and diagnostics. `bench show [name]` reads a report. Local eligible first runs may add missing configured cases to `base` if suite checks are satisfied. Never rely on auto-save in CI. `--save name` merges eligible cases atomically, retaining unrelated ones. Old weak reports remain readable; refresh intentionally on known-good code with `--check --save base`. For intentional output or target changes use a fresh name with `--no-compare --save new-base`. Preserve and inspect corrupt files; don't overwrite them.

- **0:** completed. Plain runs can still report advisory budget breaches or insufficient evidence. `--check` enforces budgets and checks, not a relative regression threshold. Inspect status and comparison before claiming a win.
- **1:** failed quality/output check, enforced budget, insufficient explicit save, or CI failure. `--ci` additionally needs a usable comparison and gates regressions whose interval clears `--regress` (default 5%). A missing baseline is not a pass. Use `--ci --budgets-only` for absolute gates; every selected case needs a budget, and no baseline is read or written.
- **2:** configuration, execution or report error. Don't treat missing output as success.
