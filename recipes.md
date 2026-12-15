# GG Benchmarking recipes

Use the installed `bench` command from the project root, or substitute `node "<skill root>/bench.mjs"`. Each standalone module below can be saved separately and selected with `bench -C my-bench.mjs case-name`. Adapt paths, selectors, device IDs, fixtures and budgets to the actual app. Preserve existing configs. Use `bench doctor` before choosing a driver.

## External data, size, throughput, energy and tokens

A `samples` case accepts a JSON file path, an argv command printing one JSON object, an inline object, or an async function returning that object. Commands and functions run **once**. A file contains raw observations, one per independent iteration, never a repeated aggregate. Example `run.json`:

```json
{"metric":"throughput","unit":"items/s","direction":"higher","target":"pixel8-physical-api35-release-fixture1","values":[320,321,318,322,317,320,319,322,320,321],"checks":true}
```

```js
import { statSync } from 'node:fs';
export default {cases:[
  {name:'throughput', samples:'run.json', budget:{p50:{min:300}}},
  {name:'size', samples:()=>({metric:'size', unit:'bytes', direction:'lower',
    target:'web-release-uncompressed', values:[statSync('dist/app.js').size]}),
    check:n=>n>0, budget:{size:'350KB'}},
  {name:'external', samples:{cmd:[process.execPath,'measure.mjs']},
    check:n=>n>=0, budget:{p50:{max:500}}},
]};
```

- `bench size --ci --budgets-only` checks bytes once. No latency claim. For energy or tokens use e.g. `metric:'energy', unit:'J', direction:'lower'` or `metric:'output', unit:'tokens', direction:'lower'`. Numeric bounds use those units. A primary metric name aliases its p50; use `max` to limit every value.
- `checks` is optional: one boolean for a completed harness check or one boolean per value. A configured `check(value, {i,metric,unit,target})` is additional. Validate that the expected task actually finished. Capture the same device, OS, mode, workload and instrument settings in `target`; keep version labels in report names, not the target. Don't put secrets in names, commands or exported data.
- Save a known-good capture with `bench throughput --check --save old`. Point the same case to a fresh independent capture and run `bench throughput --check --vs old`. `-n`, warmup, parallelism, live A/B and sample caps don't apply to imports; control repetitions **inside** the harness. A comparison is only as good as the claimed independence and provenance.

## Android and iPhone

Use your project's established benchmark target. Measure startup to first display, fully drawn content and successful interaction **separately**. For interaction, make the native harness tap, scroll or type and verify the resulting UI. Time the event through the visible result. Export release-like runs from the same device and thermal state. Keep cold/warm launches, simulators/emulators and physical devices separate. Simulator numbers do not establish phone performance.

```js
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// For a project-local npm install, import these from '@kenkaiiii/bench/mobile' instead.
const {androidMacrobenchmark,xctest,adbLaunch} = await import(
  pathToFileURL(join(homedir(),'.gg/skills/bench/mobile.mjs')).href);
const android = {device:'Pixel 8', test:'com.example.StartupBenchmark#cold', target:'physical-release'};
const ios = {device:process.env.IOS_DEVICE, test:'LaunchTests/testCold()',
  metric:'Application Launch', configuration:'Release', target:'physical-ios-release'};
export default {cases:[
  {name:'android-first-frame', samples:()=>androidMacrobenchmark('benchmarkData.json',
    {...android,metric:'timeToInitialDisplayMs'}), budget:{p50:'800ms'}},
  {name:'android-scroll', samples:()=>androidMacrobenchmark('benchmarkData.json',
    {...android,test:'scrollFeed',metric:'frameDurationCpuMs'}), budget:{p50:'17ms'}},
  {name:'ios-launch', samples:()=>xctest('Launch.xcresult',ios), budget:{p50:'1s'}},
  {name:'ios-export', samples:()=>xctest('metrics.json',{...ios,summary:'summary.json'}),
    budget:{p50:'1s'}},
  {name:'android-launch', samples:()=>adbLaunch({serial:process.env.ANDROID_SERIAL,
    component:'com.example/.MainActivity',target:'physical-api35'}), budget:{max:'1s'}},
]};
```

**AndroidX Macrobenchmark:** use the JSON artifact from the successful device test, not console summary percentiles. Match the exact benchmark `name` or `className#name`, `context.build.model`, `device` or `fingerprint`, and metric key. `metrics.*.runs` is flat. `sampledMetrics.*.runs` must group frames per iteration; Bench takes one interpolated p95 per iteration, then summarizes those p95s. It never counts individual frames as independent launches. For unfamiliar unit suffixes pass `unit`; use `direction:'higher'` when appropriate.

**XCTest:** use `XCTApplicationLaunchMetric` for launch, a clock/signpost or another performance metric for the action under test. On a Mac with compatible Xcode, `xctest('Launch.xcresult',...)` reads summary and metrics with `xcrun`. Or export from the same bundle:

```sh
xcrun xcresulttool get test-results metrics --path Launch.xcresult > metrics.json
xcrun xcresulttool get test-results summary --path Launch.xcresult > summary.json
```

Match `testIdentifier` or URL, exact `deviceId` (preferred) or unique `deviceName`, and `identifier` or `displayName`. Supply the test plan configuration name/ID if needed. Multiple matching runs are ambiguous. Use `summary` with exported metrics to verify pass status; metrics alone often omit it. Similarly, validate Android instrumentation status upstream. Time normalizes to ms, recognized memory units to bytes (mobile kB decimal, KiB binary), µWs to J. For simulator exports label the target with platform and OS. Imported files need no attached phone.

**Android without a module:** inspect `adb devices -l` and explicitly set `ANDROID_SERIAL`. `bench android-launch --ci --budgets-only` calls `adb -s SERIAL shell am start -W -n COMPONENT` once, checks successful launch and uses `TotalTime`, not command duration or `WaitTime`. Already-foreground warnings are rejected. This is not proof of a cold start or interactive readiness. No force-stop, data deletion or automatic device selection.

## Input sizes and progress

```sh
bench list -c 'node parse.mjs {size}' --sweep size=10,100,1000
bench -c 'node parse.mjs {size}' --sweep size=10,100,1000 -n 30 --progress
```

Use a command that accepts a size, or save this standalone `bench.config.mjs`:

```js
export default {cases:[{
  name:'parse', sweep:{size:[10,100,1000]},
  setup:({size})=>JSON.stringify(Array.from({length:size},(_,i)=>i)),
  fn:({state})=>JSON.parse(state).length,
  check:(value,state,params)=>value===params.size,
}]};
```

Run `bench parse -n 30 --check --no-compare --save before`, then `bench parse -n 30 --check --vs before`. Each size has its own baseline. Select one with `bench 'parse [size=100]'`. The function receives `ctx.params`; `setup(params)` runs once per combination. For `cmd` strings or argument arrays, each `{key}` is replaced with an integer.

Use lists of distinct nonnegative integers or inclusive ranges like `1..9..2` (start, end, step). Repeat `--sweep` or add keys to cross dimensions, up to 100 combinations per case. Runs, warmups, caps and profiling are **per combination**. Don't multiply expensive or paid work without approval.

Progress defaults to interactive stderr except for JSON or CI. `--progress` forces it; `--no-progress` hides it. Fixed counts show an estimate once samples finish. Adaptive runs show time left to the target, not a deadline. Setup, warmup and profiling are separate.

`opsPerSec` is 1000 divided by mean milliseconds per operation for serial cases. Under concurrency it counts completed operations over the measured loop, including scheduling and hooks. No rate is inferred from imported data. Clock calibration measures adjacent timer reads once per process; function medians within two clock ticks or twice the read overhead are inconclusive. Raw durations are never corrected or discarded. From 10 observations, `stats.outliers` counts values beyond the quartiles by more than 1.5 times the interquartile range (at least two ticks for functions). They still count toward budgets and comparisons.

## Functions, memory, CLI and builds

```js
import { existsSync, readFileSync } from 'node:fs';
export default {cases:[
  {name:'parse', setup:()=>readFileSync('package.json','utf8'),
    fn:c=>{const pkg=JSON.parse(c.state); c.mark('decoded');
      c.metric('heap_bytes',process.memoryUsage().heapUsed); return pkg.name},
    check:s=>typeof s==='string' && !!s, budget:{heap_bytes:'200MB'}},
  {name:'node-version', cmd:[process.execPath,'--version'], check:s=>s.trim()===process.version},
  {name:'build', cmd:'npm run build', max:1, hash:false, check:()=>existsSync('dist/app.js')},
  {name:'ready', cmd:'node server.mjs', until:/listening/, markOn:{db:/database connected/}},
]};
```

- `bench -n 5 -c 'node --version'` needs no config. `--until` stops at a matching output line, then terminates the process. Prefer argv arrays for literal parameters. Build in an isolated output folder, verify the fresh artifact, and report cache state. Use `before` only for safe, repeatable preparation. Test commands must exit successfully unless explicitly allowed.
- `fn` receives `i`, `state`, `mark(name)`, `span(name,ms)` and `metric(name,value)`. `setup` and `teardown(state)` run once, `before(state)` before each call. Use small, medium and large fixtures. Only opt into `batch:100` for a pure synchronous zero-argument `fn` with `hash:false`, no hooks, instrumentation or check; verify correctness separately. One observation is then one batch average.
- `fn` reports CPU per call and peak observed process RSS. Compare repeated equivalent cycles and heap snapshots; RSS growth alone doesn't prove a leak. `cmd` may get resources from a warmup via `/usr/bin/time`; requiring `cpu` or `rss` wraps measured commands, so compare with identically wrapped runs. For process-specific metrics emit `BENCH:metric heap_bytes 1024` to stderr. `BENCH:mark loaded` and `BENCH:span parse 2.5` are step timings. Keep extra logging gated on `BENCH=1`.

## APIs and agents

```js
export default {cases:[
  {name:'api', serve:{cmd:'node server.mjs',url:'http://127.0.0.1:4800/health'},
    http:{url:'http://127.0.0.1:4800/search?q=bench'},
    check:text=>JSON.parse(text).results.length===20, budget:{first_byte:'100ms'}},
  {name:'stream', http:'http://127.0.0.1:4800/events', until:/event: done/,
    markOn:{first_result:/event: result/}, check:text=>text.includes('event: result')},
]};
```

`serve` can be suite-wide or per case. Use `ready:/listening/` instead of URL polling if appropriate. HTTP records headers, first byte and bytes. `until` requires a match, not just successful EOF; omit it to time the entire response. Use `method`, `headers`, `body` and `status` inside `http`. For intentionally variable streams `hash:false` requires a meaningful content check. Use parallel requests only for an explicitly approved load test.

For agents, prefer a replay fixture or a saved eval export. Example of a bounded **offline** replay using `replies.json`, an array of checked records with `text`, `tokens` and `cost` fields:

```js
import {readFileSync} from 'node:fs';
export default {cases:[{name:'agent-tokens', samples:()=>{
  const rows=JSON.parse(readFileSync('replies.json','utf8'));
  return {metric:'output',unit:'tokens',direction:'lower',target:'model-A-fixed-eval-v1',
    values:rows.map(r=>r.tokens),checks:rows.map(r=>/git branch -m/.test(r.text))};
},budget:{mean:500}}]};
```

For authorized live calls use a `fn` with `max`, `warmup:0`, `profile:false`, `hash:false`, a fixed prompt set and a grader. Mark the first **visible** token, record actual token counts and `cost_usd` with `ctx.metric`, and await the complete response. Set SDK timeouts and disable unbudgeted retries. Don't turn a paid request into an adaptive loop.

## Browser and desktop UI

```js
const url='data:text/html,'+encodeURIComponent('<input id="q"><output id="out"></output><script>q.oninput=()=>out.textContent=q.value</script>');
export default {cases:[
  {name:'type', browser:{before:p=>p.goto(url), action:async(p,c)=>{
    await p.type('#q','bench',{delay:20});
    await p.waitFor(()=>document.querySelector('#out').textContent==='bench');
    c.mark('visible'); return p.textContent('#out');
  }}, check:text=>text==='bench', budget:{longtasks:0}},
  {name:'desktop-start', electron:{app:'.',ready:'body[data-ready="1"]'}},
  {name:'desktop-filter', electron:{app:'.',ready:'#q',before:p=>p.reload(),
    action:async p=>{await p.fill('#q','work');await p.waitFor('#results .match');return p.textContent('#count')}},
    check:text=>text==='3 matches'},
  {name:'webview-start', webview:{cmd:'./target/debug/app',ready:'body[data-ready="1"]'}},
]};
```

- `browser` drives Chrome directly over the DevTools protocol, not through Playwright or the agent’s browser tool. It can use an executable from Playwright’s cache. Run related cases together (`bench search scroll -n 20 --check`) with matching launch options and a suite-wide `serve`. Bench prepares an empty page while the server starts; navigation and user hooks wait for readiness.
- Put fixture entry in `browser.before`, not the timed action. Unpaced setup typing sends ordered key events in small groups. For a typing benchmark, type inside `action`; measured typing and explicit delays keep per-key pacing.
- For web startup use `browser:{url,action:p=>p.waitFor('#ready')}`; `cold:true` creates a fresh browser context. Use a built app for absolute claims. `BENCH_CHROME` selects an executable; `BENCH_HEADLESS=0` shows a window. Keep it visible. Frame pacing depends on hardware and mode. Inspect `frame_p95_ms`, `frame_max_ms`, `dropped_frames`, `longtasks` (WebKit proxy: `long_frames`). Missing frames aren't zero jank.
- Page operations include `goto`, `click`, `type`, `fill`, `press`, `hover`, `scroll`, `waitFor`, `eval`, `reload`, `textContent`, `locator`, `mouse.wheel` and `keyboard.type`. Wait for a meaningful visible state rather than a fixed delay. Confirm actual behavior independently of the clock.
- Electron uses local `node_modules/electron` or `exe`. Without `action`, each observation launches to `ready`; with one, a window is reused. Tauri/Electrobun `webview` requires a trusted local dev-only page loading `<script src="http://127.0.0.1:47615/client.js"></script>` when benching. Never ship this bridge or loosen production CSP. Omit `cmd` to attach to an already instrumented app. Webview events are synthetic; don't compare absolute numbers across drivers.

## Profiling and confirmation

`-P` profiles additional work: V8 for `fn`, page JavaScript for browser/Electron, main-process inspector for supported Electron builds, Node/Bun CPU profiles or Python cProfile for commands, and native `sample`/`perf` where available. `serve` can expose server hotspots. Source maps help locate original code. Native sampling may miss short programs; Python isolated mode may ignore profiling hooks. Check profile notes. `self` is local CPU time; `total` includes callees. Wall time far above CPU suggests waiting: inspect marks and spans.

For cheap live code: `bench ab 'node old.mjs' 'node new.mjs' -n 30 --check`. Hold inputs and output quality constant. Treat inconclusive results as unresolved. Review [SKILL.md](SKILL.md) for proof, budgets, exit codes and intentional refreshes.
