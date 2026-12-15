# GG Benchmarking

GG Benchmarking helps your AI coding agent find what’s slowing down your app and check whether a fix actually worked. [Set it up for your agent](#get-started).

## Performance comparison

[Web apps](#web-apps-chromium) · [Electron](#electron-desktop-apps) · [Tauri](#tauri-desktop-apps) · [Electrobun](#electrobun-desktop-apps) · [Coding agents](#coding-agent-from-question-to-answer)

These results measure **how fast the tools ran the tests**, not how much faster your app will be.

- **List:** Enter ten items, click Add after each one and check that each item appears. That’s 20 actions.
- **Form:** Change 20 quantities and check every edit and the total shown on screen. [Batched](recipes.md#tauri-and-electrobun-fewer-trips-between-the-runner-and-the-window) means GG sends all 20 edits to the app in one go.

### Web apps (Chromium)

| List test | Playwright | GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Actions per second | 29.9 | **60.7** | **2.0×** (+31/sec) |
| Time for 20 actions | 668 ms | **330 ms** | 51% less time |

### Electron desktop apps

| List test | Playwright | GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Actions per second | 58.4 | **119.9** | **2.1×** (+62/sec) |
| Time for 20 actions | 342 ms | **167 ms** | 51% less time |

### Tauri desktop apps

| Test | Testing Library | GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Form fields per second (batched) | 172.4 | **619.3** | **3.6×** (+447/sec) |
| Time for 20 fields (batched) | 116 ms | **32 ms** | 72% less time |
| List actions per second | 60.0 | 59.9 | Nearly even |
| Time for 20 list actions | 333 ms | 334 ms | Nearly even |

Without batching, GG filled the same 20 fields in **64 ms**.

### Electrobun desktop apps

| Test | Testing Library | GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Form fields per second (batched) | 171.4 | **609.1** | **3.6×** (+438/sec) |
| Time for 20 fields (batched) | 117 ms | **33 ms** | 72% less time |
| List actions per second | 60.0 | 59.8 | Nearly even |
| Time for 20 list actions | 333 ms | 334 ms | Nearly even |

Without batching, GG took **62 ms** for the 20 fields, but those timings varied too much to claim a reliable speedup.

[See how we tested the apps, run counts and raw timings](benchmarks/README.md)

### Coding agent: from question to answer

| Per question | Codex alone | Codex with GG Benchmarking | Difference |
| --- | ---: | ---: | ---: |
| Time to answer | 37.3 s | **20.3 s** | 17 s less (46%) |
| Tool calls | 3.25 | **2.00** | 1.25 fewer (38%) |
| Tokens | 55,333 | **41,825** | 24% fewer |

This separate test averaged eight Codex sessions, four with GG Benchmarking and four without. Codex checked cart prices and compared inventory exports. Tokens include input, cached input and output. Results vary by task and machine.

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
