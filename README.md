# GG Benchmarking

**Your AI coding agent says it made your app faster. How much faster? And are the results still right?**

GG Benchmarking helps your agent find where your app spends time, measure the difference after a fix and check that the results still match what you expect.

[Get started](#get-started) · [See the results](#performance-comparison) · [Run the tests yourself](benchmarks/README.md#reproduce-a-run)

## How it works

Ask your agent in plain English:

> Our annual sales report takes too long to open. Find out why, speed it up and make sure every total is still right, including refunds.

Here’s what that looks like in our sample app, using 600,000 generated orders:

1. **Measure the wait.** From clicking “Annual sales” to seeing the numbers in Chrome, the report typically took **416 milliseconds**.
2. **Find the slow part.** Just getting the data took **383 milliseconds**. The app read 569,853 paid orders one by one. We changed it to ask the database to add them up and send back just 12 rows, one per month.
3. **Check the fix.** The wait dropped to **82 milliseconds**. We checked every month’s order count, sales, refunds and net revenue against totals calculated separately from the original orders.

**What if the faster version is off by one cent?** In a [test](benchmarks/apps.test.mjs), we deliberately changed a total from `$4.62` to `$4.61`. The check caught the missing cent. If the numbers are right but the timings vary too much, GG reports **inconclusive** instead of calling it a win.

You can keep those checks running on future changes so you find out when the report gets slower again, before customers do.

<details>
<summary>For developers: how to verify a speedup and catch regressions</summary>

- **Locate the bottleneck.** [Profile CPU time](recipes.md#profiling-and-confirmation) with `-P`, then confirm the change without the profiler. For this report, we timed the HTTP request separately from the full click-to-report path. The fix moved aggregation from JavaScript to SQLite’s `GROUP BY` and `SUM`.
- **Define correctness.** Supply a `check` for the result that matters. The report checks the rendered cells against an independent reference. The CSV test compares a SHA-256 hash of the entire file. Comparing two versions alone would miss a bug they share.
- **Inspect the evidence.** The [raw data](benchmarks/results.json) includes every measured pair, including outliers. The [scoring code](benchmarks/summary.mjs) checks for noise and uses paired ratios. The [tests](benchmarks/apps.test.mjs) recompute every published app result from those pairs.
- **Guard against regressions.** Save a known-good baseline. In [CI](recipes.md#reports-and-ci), `--ci --regress 5` fails a slowdown when the entire change interval exceeds 5%. A missing baseline or failed output check doesn’t pass either.

</details>

## Performance comparison

These results measure **changes to the sample app**, not the effect of installing GG Benchmarking. The same sales report runs in a browser and three desktop apps. The CSV export tests a separate fix.

We ran the old and new versions **40 times each** per row on one Mac, varying which went first in each pair. Times are medians in milliseconds (ms). “Less time” is the median saving across pairs. [How we timed each task and calculated the 95% intervals](benchmarks/README.md#results-and-uncertainty) · [Raw timings](benchmarks/results.json)

### Web apps (Chromium)

| Click to report on screen | Before | After | Less time |
| --- | ---: | ---: | ---: |
| GG Benchmarking | 416 ms | 82 ms | 80% |
| Playwright cross-check | 399 ms | 82 ms | 79% |

Playwright measured the same report in a separate run. Both tools used the clock inside the app and found about 80% less waiting. This compares the app before and after the fix, not the speed of the testing tools.

### Electron desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Click to report on screen | 391 ms | 66 ms | 83% |

### Tauri desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Click to report on screen | 398 ms | 81 ms | 80% |

### Electrobun desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Click to report on screen | 399 ms | 80 ms | 80% |

### HTTP API

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Fetch the complete report locally | 383 ms | 55 ms | 86% |

This is the time to get the report data from the local server, before the app draws the table. All four apps use this same server.

### Command-line export

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Export 47,486 paid orders to CSV | 214 ms | 106 ms | 50% |

Writing rows in batches of about 64 KiB instead of one at a time cut the wait in half. Every file matched the expected export byte for byte.

## Coding agent: from question to answer

**Does the agent spend less time figuring out what’s slow?** In a small trial, Codex answered questions about cart prices and inventory exports in 20 seconds on average with GG Benchmarking, compared with 37 seconds without it.

| Per question | Codex alone | Codex with GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Time to answer | 37.3 s | **20.3 s** | 17 s less (46%) |
| Tool calls | 3.25 | **2.00** | 1.25 fewer (38%) |
| Tokens | 55,333 | **41,825** | 24% fewer |

These are averages from eight sessions, four with GG Benchmarking and four without. Tokens count the text the model processed and produced, including cached input. This trial measured the effort to answer questions, not whether Codex wrote faster code.

## Get started

**Any coding agent that can run Node.js commands can use GG Benchmarking.** Install it on the machine or in the remote workspace where your agent runs.

You’ll need Git, access to this private repository and [Node.js](https://nodejs.org/) 20 or newer. Browser and desktop tests need Node.js 22 or newer. Browser tests also need Chrome or Chromium.

### Codex, Cursor, Gemini CLI, GitHub Copilot CLI, OpenCode and GG Coder

Run this once. These agents share the same skills folder, so one copy works across projects:

```sh
git clone https://github.com/KenKaiii/gg-benchmarking.git "$HOME/.agents/skills/bench"
```

### Claude Code

Claude Code uses its own skills folder:

```sh
git clone https://github.com/KenKaiii/gg-benchmarking.git "$HOME/.claude/skills/bench"
```

After either install, start a new session in the project you want to test. Try: **“Use the bench skill to find out why search feels slow.”** Pick a task that’s safe to repeat.

### Other coding agents

If your agent supports [Agent Skills](https://agentskills.io), clone the whole repository into a folder named `bench` in its skills directory. The scripts next to `SKILL.md` are required.

If it only has a terminal, install the `bench` command instead:

```sh
git clone https://github.com/KenKaiii/gg-benchmarking.git
cd gg-benchmarking
npm install --global .
bench doctor
```

Keep the cloned folder in place. In the project you want to test, tell the agent: **“Run `bench agent` to discover what you can measure. Save a baseline before editing, then repeat the same test and check the output.”** You can also save that instruction in your agent’s project rules.

<details>
<summary>Project-only installs, existing GG Coder installs and updates</summary>

- **One project:** Use `.agents/skills/bench` or `.claude/skills/bench` in the project root instead of the home directory. Don’t commit this private repository into a public project.
- **Already using GG Coder?** Your existing `~/.gg/skills/bench` still works and takes priority in GG Coder. Install the shared copy for your other agents. No need to remove the original.
- **Updates:** Run `git pull --ff-only` inside each copy you installed, then restart the agent session.
- **No global npm install:** Run `node "/absolute/path/to/bench.mjs" agent` from the project you want to test, using the path to your copy.

</details>

[More examples](recipes.md) · [Instructions for coding agents](SKILL.md)
