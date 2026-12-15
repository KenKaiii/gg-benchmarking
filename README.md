# GG Benchmarking

GG Benchmarking helps your AI coding agent find what’s slowing down your app and check whether a fix actually worked. [Set it up for your agent](#get-started).

## Performance comparison

**How long does a customer wait for a sales report?** In our sample app, the median wait in Chromium fell from **416 ms to 82 ms**. The app used to read individual orders into JavaScript to calculate monthly totals. We moved that calculation into SQLite and checked every number on screen.

These are **before and after the app changes**, not speedups from installing GG Benchmarking. We used 600,000 generated orders, 40 pairs per row and one Mac. Times are medians. [Run the benchmarks and see the uncertainty](benchmarks/README.md) · [Raw timings](benchmarks/results.json)

### Web apps (Chromium)

| Click to rendered report | Before | After | Less time |
| --- | ---: | ---: | ---: |
| GG Benchmarking | 416 ms | 82 ms | 80% |
| Playwright cross-check | 399 ms | 82 ms | 79% |

Both tools read the same clock inside the app. These runs check whether the two tools see the same improvement, not which tool clicks faster.

### Electron desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Click to rendered report | 391 ms | 66 ms | 83% |

### Tauri desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Click to rendered report | 398 ms | 81 ms | 80% |

### Electrobun desktop apps

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Click to rendered report | 399 ms | 80 ms | 80% |

### HTTP API

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Fetch the complete report locally | 383 ms | 55 ms | 86% |

The same API serves all four apps. This isolates how much time the request takes without rendering. The desktop tests use the same page in different shells, not four independent optimizations.

### Command-line export

| Task | Before | After | Less time |
| --- | ---: | ---: | ---: |
| Export 47,486 paid orders to CSV | 214 ms | 106 ms | 50% |

For this separate fix, we wrote the file in 64 KiB chunks instead of one row at a time. Every export matched the expected file byte for byte.

### Coding agent: from question to answer

| Per question | Codex alone | Codex with GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Time to answer | 37.3 s | **20.3 s** | 17 s less (46%) |
| Tool calls | 3.25 | **2.00** | 1.25 fewer (38%) |
| Tokens | 55,333 | **41,825** | 24% fewer |

This small pilot measured agent effort, not app latency. It averaged eight Codex sessions, four with GG Benchmarking and four without. Codex checked cart prices and compared inventory exports. Tokens include input, cached input and output. Results vary by task and machine.

## How it works

You can ask in plain English:

> Exporting my inventory takes too long. Find out why, speed it up, and show me how much time I’m saving. Make sure the file still contains the same data.

Instead of writing a new timing script, your agent can use GG Benchmarking to:

1. **Measure before editing.** Run the same export several times to see how long it usually takes.
2. **Find what’s slow.** See where the export spends its time so the agent knows what to change.
3. **Check the fix.** Repeat the export with the same data, compare the times and check that the output still matches.

If the times vary too much to tell whether the fix helped, your agent can say so instead of calling one lucky run a win.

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
