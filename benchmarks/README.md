# Application benchmarks

[App results](../README.md#how-much-faster-was-the-sample-app) · [Tool comparison](#time-to-a-checked-result) · [Raw pairs and expected output](results.json) · [Workload code](orders.mjs) · [Tests](apps.test.mjs)

We measured two changes to a local order-management app. The first changes how the app calculates a yearly sales report. The second changes how its command-line exporter writes December orders. **GG Benchmarking measures the effect of the edits. It doesn't make an unchanged app faster.**

## Reproduce a run

From a checkout, use Node with built-in `node:sqlite` and statement iteration (tested on Node 26). The API and CLI need no browser, network service, account or npm install. The web case needs local Chrome or Chromium.

```sh
npm run test:apps
node benchmarks/run.mjs api cli web > my-run.json
```

Pass just `api`, `cli` or `web` to run one. Each invocation creates a new temporary database. It prints summaries to stderr and a JSON record to stdout. A failed output check aborts the run; `inconclusive` means there isn't enough reliable timing evidence. Don't run other benchmarks or builds at the same time.

### Optional platforms

- `playwright`: Make an existing Playwright installation resolvable from this checkout or set `PLAYWRIGHT_DIR` to its absolute package directory. Both web drivers use the same Chrome lookup; set `BENCH_CHROME` to pin a particular executable. Run `web playwright` together for a cross-check.
- `electron`: Set `ELECTRON_EXE` to the Electron executable. The runner passes it [the shell](desktop/electron.cjs) and an isolated profile directory.
- `tauri` and `electrobun`: Build the included [desktop shells](desktop/) with the corresponding toolchains. The example below is for macOS on Apple silicon. Set the command to the actual launcher path printed by your build. Keep the window visible. Both use the local WebView bridge on port 47615 (`BENCH_PORT` to override).

```sh
cargo build --locked --manifest-path benchmarks/desktop/tauri/Cargo.toml
(cd benchmarks/desktop/eb && hutch electrobun build)
export TAURI_CMD='./benchmarks/desktop/tauri/target/debug/entry-check'
export ELECTROBUN_CMD='./benchmarks/desktop/eb/build/dev-macos-arm64/MyApp-dev.app/Contents/MacOS/launcher'
node benchmarks/run.mjs api cli web playwright electron tauri electrobun > all-apps.json
```

Only run trusted local launch commands. No phone, production customer data or remote database is involved.

## Time to a checked result

The [tool comparison](../README.md#performance-comparison) uses an **outside clock**. The [app timings](#results-and-uncertainty) use the clock inside the sales page. They answer different questions.

- **20 actions:** [Raw action timings](actions.csv) · [procedure](automation.md#list-wait-for-each-item-to-appear). In 20 paired Chromium trials the page was already open. Each driver entered ten values, clicked Add after each value and checked every row. The drivers have different default waits before clicking. Median paired time saved: 50.6% (95% interval 49.0–51.1%).
- **Complete comparison:** [Raw trials](browser-checks.json) · [runner](browser-checks.mjs). The clock starts just before starting the local server and launching a fresh browser. It stops when the checked comparison is available, before teardown. Both libraries are loaded and the same SQLite dataset is ready before timing. Each tool runs one warmup pair and ten measured pairs of the old and new reports. Timing includes all 22 displays, clearing between displays, reading the cells, validating the totals and calculating the verdict.

We ran 16 pairs of complete comparisons, one tool at a time. Each went first eight times in shuffled order. Both used the same Chrome executable, app, order of report versions, correctness checks and [statistics](summary.mjs). This compares the browser drivers within that shared setup, not the time to write equivalent tooling, install packages or run an AI agent. Both confirmed the report improvement in every trial.

The median elapsed times were 6.82 s for Playwright and 6.22 s for GG. The median paired saving was 8.9% (nominal 95% interval 7.8–9.4%). In the raw data, `web` means GG, `elapsed` is the full time in milliseconds, `measured` excludes launch and warmup, and `appBefore` and `appAfter` are the in-page medians. The earlier [action tests](automation.md) include Electron and WebView results too. Don’t extrapolate one browser’s speed to every driver.

With the [Playwright setup](#optional-platforms) above, reproduce the complete comparison from the repository root. Allow several minutes. Each invocation starts 32 fresh browser sessions.

```sh
node benchmarks/browser-checks.mjs > my-browser-checks.json
```

## What changed and what we checked

[Seed generation](orders.mjs) creates 50,000 orders per month for a year, including unpaid orders and partial and full refunds. It calculates the expected totals and a SHA-256 digest of the expected CSV directly from the generated inputs, independently of the database queries. Neither implementation can pass just by agreeing with the other.

- **Report:** Both variants use the same indexed SQLite file. Before, the server iterated over 569,853 paid orders in JavaScript and accumulated the totals. After, `GROUP BY` and `SUM` return just 12 rows. Both recompute on every request. Every month, count, gross amount, refund and net amount must match, in order. The UI checks the actual table cells, including two-decimal currency formatting, and verifies the requested version served the response.
- **Export:** Both commands select the same 47,486 paid December orders in ID order. The only change is buffering about 64 KiB before writing, instead of writing each row separately. This costs a small buffer per export. Each invocation creates a new file, and the runner reads and hashes the entire file after timing. The checks cover the header, row order, values and final newline.

The [test suite](apps.test.mjs) includes hand-calculated examples and ten input sizes, from no orders to exports spanning multiple buffers. It deliberately supplies wrong totals, missing or stale results and truncated files to verify they fail. Timing tests also check that noisy, ambiguous and undersized samples cannot produce a win.

## Where the clocks start and stop

| Target | Start | Stop | Outside the timer |
| --- | --- | --- | --- |
| Browser and desktop | Annual sales click handler starts | Second animation frame after inserting the report | Launch, input dispatch, clearing old results, DOM readback and checks |
| API | Start the loopback HTTP request | End of response body | Server setup, JSON validation |
| CLI | Spawn a fresh Node process | Process exits after closing the CSV | Creating the database, verifying the file |

The [page](report.html) uses `performance.now()` and two animation frames to allow a paint opportunity. That's a proxy for rendering, not a physical display measurement. The request, server calculation, JSON transfer and DOM update are included. The [drivers](apps.mjs) use a single warm window per target and clear the previous result before each request. The WebViews use simulated clicks. Playwright repeats the same task in a separate Chromium run with the same in-page timer. A difference of one frame can be visible in the medians; don't rank drivers or frameworks with these numbers.

The HTTP driver and server run on the same machine in one Node process, with one request in flight. This measures request latency, not server capacity. The CLI includes startup and filesystem writes but not a forced disk sync. All runs use warm OS caches, not cold boots.

## Results and uncertainty

[The app runner](run.mjs) alternates versions in randomly ordered pairs (fixed seed 42). Each target gets three checked warmup pairs, then 40 measured pairs. No observations are trimmed or retried. The README rounds each median to the nearest millisecond. Savings are the median of `1 − after / before` within pairs, not a ratio of rounded medians.

| Target | Median before → after | 95% interval for paired time saved |
| --- | ---: | ---: |
| Chromium | 415.5 → 82.1 ms | 80.16–80.25% |
| Chromium via Playwright | 398.5 → 81.8 ms | 79.45–79.47% |
| Electron | 390.5 → 65.5 ms | 83.18–83.26% |
| Tauri | 398.0 → 81.0 ms | 79.85–80.39% |
| Electrobun | 398.5 → 80.0 ms | 79.75–80.43% |
| Local HTTP | 382.6 → 54.6 ms | 85.66–85.83% |
| CSV export | 213.6 → 105.6 ms | 49.81–50.65% |

[Scoring](summary.mjs) uses GG's [paired order-statistic intervals](../lib/stats.mjs) and [noise checks](../lib/reports.mjs). Fewer than ten pairs, a coefficient of variation above 15% or median uncertainty above 10% prevents a timing claim. The intervals are nominal, per comparison. Reusing one process and device can correlate observations. Frame timing and the fixed workload can produce very narrow intervals; they don't describe variability across machines, datasets or production traffic.

**Capture:** Apple M4 Pro, 24 GiB, AC power, macOS 27.2.1, Node 26.0.0 (SQLite 3.53.4), Chrome for Testing headless shell 159.0.8154.6, Playwright 1.65.2, Electron 45.3.2, Tauri 2.11.6 debug, Electrobun 2.0.8 dev. The raw `git` field records the parent commit plus local edits during capture. The supplied fixtures are those edits. The older [automation throughput experiments](automation.md) and the README's small Codex pilot answer different questions.
