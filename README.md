# GG Benchmarking

**Did your change actually make the app faster?** `bench` compares repeated runs, checks that the output still matches, and reports **inconclusive** when the data is too noisy to tell.

Measure commands, APIs, JavaScript functions, browser interactions and desktop apps. Import mobile results from AndroidX or XCTest. No npm dependencies or build step.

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

**GG Coder:** Copy the whole folder to `~/.gg/skills/bench/` and start a new session. Try “Find what makes search feel slow and measure it.” The skill works without a global CLI install.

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

## How it compares

Built-in features only. A dash means the workflow needs another tool or custom code.

| Feature | GG Benchmarking | [Hyperfine](https://github.com/sharkdp/hyperfine) | [Tinybench](https://github.com/tinylibs/tinybench) |
| --- | :---: | :---: | :---: |
| Time shell commands directly | ✓ | ✓ | — |
| Benchmark JavaScript functions in process | ✓ | — | ✓ |
| Sweep a range of command parameters | — | ✓ | — |
| Run as a library inside a browser page | — | — | ✓ |
| Drive Chrome, Electron and desktop webviews | ✓ | — | — |
| Import AndroidX Macrobenchmark and XCTest results | ✓ | — | — |
| Fail CI against a saved baseline or a budget | ✓ | — | — |

[Recipes for APIs, UI, mobile, builds and agents](recipes.md) · [Agent instructions](SKILL.md) · `bench --help`

**From source:** `npm test` runs the core suite. `npm run test:browser` runs the Chromium checks. `npm pack` creates an installable archive.
