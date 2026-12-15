# GG Benchmarking

**Give your AI coding agent a way to prove a speedup.** Ask in plain English:

> Our annual sales report takes too long to open. Find out why, speed it up and make sure every total is still right, including refunds.

GG Benchmarking gives your agent a repeatable way to measure the wait, find the slow part and check its fix. You get the before and after times, what the agent checked and a clear answer when the evidence is too weak to tell.

[Get started](#get-started) · [Try one command](#try-one-command) · [Compare tool speeds](#performance-comparison)

## Why use GG if you already have tests?

Keep your existing tests. They can tell you whether a report is correct. The harder question is **“Did this change really make it faster, or did we just get one lucky run?”**

With a stopwatch or a Playwright script, your agent can time a task. With GG, it doesn’t have to write and maintain the code that decides what those times mean.

- **Before editing**, the agent can save a reference time and see which functions take the most CPU time.
- **After editing**, GG repeats the task, checks the output and reports whether the change is large enough to trust. If both versions are available, it varies which runs first so one doesn’t always get the benefit of a warmed-up machine.
- **On future changes**, the same check can flag a slowdown before it reaches customers. Your team sets the limit and defines what a correct result looks like.

## How it works

Here’s what that looks like in our sample app, using 600,000 generated orders:

1. **Measure the wait.** From clicking “Annual sales” to seeing the numbers in Chrome, the report typically took **416 milliseconds**.
2. **Find the slow part.** Just getting the data took **383 milliseconds**. The app read 569,853 paid orders one by one. We changed it to ask the database to add them up and send back just 12 rows, one per month.
3. **Check the fix.** The wait dropped to **82 milliseconds**. We checked every month’s order count, sales, refunds and net revenue against totals calculated separately from the original orders.

**What if the faster version is off by one cent?** In a [test](benchmarks/apps.test.mjs), we deliberately changed a total from `$4.62` to `$4.61`. The check caught the missing cent. If the numbers are right but the timings vary too much, GG reports **inconclusive** instead of calling it a win.

### Try one command

From a clone of this repository with Node.js 22.13 or newer, compare the two ways of calculating those totals. No browser, API key or extra packages needed.

```sh
node bench.mjs agent fn benchmarks/report-query.mjs before after --warmup 2 -n 20
```

That one command runs **20 paired comparisons**, checks that the returned values match and gives the agent a short verdict. It times only the calculation, not loading the page. The [example](benchmarks/report-query.mjs) supplies the data and two functions. GG handles the timing, comparison and checks for inconsistent results.

For your own project, the [agent shortcuts](recipes.md#agent-shortcuts) work with commands, functions, local pages and APIs. If a result must meet a business rule, [add that check](recipes.md#checks-budgets-and-confidence). Two versions can agree and still both be wrong.

<details>
<summary>For developers: how to verify a speedup and catch regressions</summary>

- **Locate the bottleneck.** [Profile CPU time](recipes.md#profiling-and-confirmation) with `-P`, then confirm the change without the profiler. For this report, we timed the HTTP request separately from the full click-to-report path. The fix moved aggregation from JavaScript to SQLite’s `GROUP BY` and `SUM`.
- **Check the result.** The full report test compares the cells on screen with an independent reference. The CSV test compares a SHA-256 hash of the entire file.
- **Inspect the evidence.** The [raw data](benchmarks/results.json) includes every measured pair, including outliers. The [scoring code](benchmarks/summary.mjs) checks for noise and uses paired ratios. The [tests](benchmarks/apps.test.mjs) recompute every published app result from those pairs.
- **Guard against regressions.** Save a known-good baseline. In [CI](recipes.md#reports-and-ci), `--ci --regress 5` fails a slowdown when the entire change interval exceeds 5%. A missing baseline or failed output check doesn’t pass either.

</details>

## Performance comparison

### How long did the agent take to answer?

In a small trial, Codex answered **17 seconds sooner and used 24% fewer tokens per question** with GG. It checked cart prices and compared inventory exports.

| Per question | Codex alone | Codex with GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Time to answer | 37.3 s | **20.3 s** | 17 s less (46%) |
| Tool calls | 3.25 | **2.00** | 1.25 fewer (38%) |
| Tokens | 55,333 | **41,825** | 24% fewer |

These are averages from eight sessions, four with GG Benchmarking and four without. Tokens count the text the model processed and produced, including cached input. This trial measured the effort to answer questions, not whether Codex wrote faster code.

### How quickly did each tool finish the same browser test?

| Work done in Chromium | Playwright | GG Benchmarking | Less time with GG |
| --- | ---: | ---: | ---: |
| Enter 10 items and click Add after each one | 668 ms | **330 ms** | 51% |
| Launch the browser, compare both versions of the sales report and verify the totals | 6.82 s | **6.22 s** | 8.9% |

**Why twice as fast in one test but only 9% less time in the other?** The first test mostly measures how quickly the tool operates the page. In the second, both tools spend most of their time waiting for the app to calculate and display reports.

GG finished first in all 16 paired report trials on an Apple M4 Pro Mac. Both tools used the same checks and scoring code and reached the same verdict. These times exclude writing the test and the agent’s reasoning. [Methods and raw tool timings](benchmarks/README.md#time-to-a-checked-result)

## How much faster was the sample app?

These results measure **changes to the sample app**, not the effect of installing GG Benchmarking. The same sales report runs in a browser and three desktop apps. The CSV export tests a separate fix.

We ran the old and new versions **40 times each** per row on one Mac, varying which went first in each pair. Times are medians in milliseconds (ms). “Less time” is the median saving across pairs. [How we timed each task and calculated the 95% intervals](benchmarks/README.md#results-and-uncertainty) · [Raw timings](benchmarks/results.json)

### Web apps (Chromium)

| Task | Before the fix | After the fix | Less time |
| --- | ---: | ---: | ---: |
| Time to display the sales report | 416 ms | 82 ms | 80% |

<details>
<summary>Cross-check: did Playwright see the same improvement?</summary>

Yes. In a separate run, Playwright read the same clock inside the app. This measures how long the report took to appear, not how quickly either tool ran the test.

| Task | Before the fix | After the fix | Less time |
| --- | ---: | ---: | ---: |
| Time to display the sales report | 399 ms | 82 ms | 79% |

</details>

### Electron desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Time to display the sales report | 391 ms | 66 ms | 83% |

### Tauri desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Time to display the sales report | 398 ms | 81 ms | 80% |

### Electrobun desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Time to display the sales report | 399 ms | 80 ms | 80% |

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
