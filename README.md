# GG Benchmarking

**Did your change actually make the app faster?** `bench` compares repeated runs, checks that the output still matches, and reports **inconclusive** when the data is too noisy to tell.

Measure commands, APIs, JavaScript functions, browser interactions and desktop apps. Import mobile results from AndroidX or XCTest. No npm dependencies or build step.

## Manual timing vs. GG Benchmarking

**Nothing changed, but a single timing made the second run look 3% faster.** We ran `node --version` on both sides, using the same Node binary on the same Mac.

| Method | Before | After | Change | What the numbers tell you |
| --- | ---: | ---: | ---: | --- |
| Manual timer, first pair | 25.01 ms | 24.27 ms | −2.96% | The second run took less time. One pair can't tell us why. |
| GG Benchmarking, 30 pairs | 21.96 ms | 21.94 ms | −0.29% | **Inconclusive.** The 95% interval spans −1.46% to +2.35%. |

We repeated the manual two-reading test 30 times. **2 of 30 pairs** differed by at least 5% despite running identical code.

To do the same analysis by hand, you'd record 60 timings, check the outputs and calculate the interval. GG did that in **1.41 seconds** with one command:

```sh
bench ab "node --version" "node --version" -n 30 --check
```

[Reproduce both methods](scripts/compare.mjs) with `node scripts/compare.mjs manual` (no install). The manual timer uses `performance.now()` around each process. GG randomizes which side runs first in each pair. It reports each side's median and the median of the paired percentage changes. Compare **within** each row, not across timers. Measured on an Apple M4 Pro with Node.js 26.0.0.

## Install

Use **Node.js 20+** and a GitHub account with access to this repository.

```sh
git clone https://github.com/KenKaiii/gg-benchmarking.git
cd gg-benchmarking
npm install --global .
bench doctor
bench -n 5 -c "node --version"
```

Keep the folder in place: npm links the command to it. Prefer no install? Use `node /path/to/gg-benchmarking/bench.mjs` instead of `bench`. Browser tests need Node.js 22+ and Chrome or Chromium.

**GG Coder:** Copy the whole folder to `~/.gg/skills/bench/` and start a new session. Try “Find what makes search feel slow and measure it.” The agent shows **Before → After**, the change and the verdict directly in chat. No global CLI install needed.

## Compare before and after

Add this case to `bench.config.mjs` in a trusted project. It times Node startup, checks the version and sets a 100 ms median limit. For your own CLI, change `cmd` and `check` together.

```js
export default {
  cases: [{
    name: 'node-start',
    cmd: [process.execPath, '--version'],
    check: output => output.trim() === process.version,
    budget: { p50: '100ms' },
  }],
};
```

```sh
# Before editing, save a baseline
bench run node-start -n 30 --no-compare --save before

# After editing, repeat on the same machine with the same input
bench run node-start -n 30 --vs before --check
```

Confirm the first run saved `.bench/before.json`. Comparisons need at least 10 independent observations per side. Even `bench list` executes the project config.

| Goal | Command |
| --- | --- |
| Review the latest result | `bench show last` |
| Compare two live cases named `old` and `new` | `bench ab old new -n 30` |
| Find where time goes | `bench run node-start --profile` |
| Fail CI on a regression against `before` | `bench run node-start -n 30 --ci --vs before` |
| Enforce the 100 ms limit without a baseline | `bench run node-start -n 30 --ci --budgets-only` |

[Run several input sizes](recipes.md#input-sizes-and-progress) with `--sweep size=10,100,1000`. Live runs show ops/s and progress with a time estimate. Bench checks timer resolution and flags outliers without dropping samples.

## Measured results vs. Tinybench and Hyperfine

Median of 16 alternating trials on an Apple M4 Pro, Node.js 26.0.0. **Task** is the median time each tool reported per operation. **Total** is how long the benchmark took, including runner overhead. Lower is better for both.

| Workload | Compared with | GG task | Other task | GG total | Other total |
| --- | --- | ---: | ---: | ---: | ---: |
| Parse 10 JSON rows × 20,000 | Tinybench 6.2.5 | 1.04 µs | 1.00 µs | 44.8 ms | 30.2 ms |
| Parse 1,000 JSON rows × 1,000 | Tinybench 6.2.5 | 102.04 µs | 102.26 µs | 119.6 ms | 118.3 ms |
| `node --version` × 10 | Hyperfine 2.0.0 | 22.28 ms | 23.54 ms | 309.3 ms | 238.7 ms |

Tinybench finished the small test sooner. Both measured the larger parse at about 102 µs. Hyperfine finished the command suite sooner despite reporting a longer time per command. These are local measurements, not an accuracy ranking.

<details>
<summary>Reproduce the comparison</summary>

Run `node scripts/compare.mjs fn` with Tinybench 6.2.5 resolvable locally (or `TINYBENCH` pointing to its `dist/index.js`). Run `node scripts/compare.mjs cmd` with Hyperfine 2.0.0 on PATH (or `HYPERFINE` pointing to the executable). Neither is a runtime dependency.

[The harness](scripts/compare.mjs) alternates tool order in fresh processes. Function totals include 10% extra warmups, timing and statistics, but exclude Node startup. Both retain samples and check the same checksum and call counts. Command totals include CLI startup and JSON reporting, without warmups. GG also hashes command output and records project environment data.

</details>

## Built-in features

A dash means the workflow needs another tool or custom code.

| Feature | GG Benchmarking | [Hyperfine](https://github.com/sharkdp/hyperfine) | [Tinybench](https://github.com/tinylibs/tinybench) |
| --- | :---: | :---: | :---: |
| Time shell commands directly | ✓ | ✓ | — |
| Benchmark JavaScript functions in process | ✓ | — | ✓ |
| Sweep a range of command parameters | ✓ | ✓ | — |
| Flag statistical outliers | ✓ | ✓ | — |
| Check timer resolution for tiny functions | ✓ | — | ✓ |
| Run as a library inside a browser page | — | — | ✓ |
| Drive Chrome, Electron and desktop webviews | ✓ | — | — |
| Import AndroidX Macrobenchmark and XCTest results | ✓ | — | — |
| Fail CI against a saved baseline or a budget | ✓ | — | — |

[Recipes for APIs, UI, mobile, builds and agents](recipes.md) · [Agent instructions](SKILL.md) · `bench --help`

**From source:** `npm test` runs the core suite. `npm run test:browser` runs the Chromium checks. `npm pack` creates an installable archive.
