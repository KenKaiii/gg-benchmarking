# GG Benchmarking

GG Benchmarking helps your AI coding agent find what’s slowing down your app and check whether a fix actually worked.

## Performance comparison

### Browser actions per second

Every tool did the same **20 actions**: type an item, click Add and repeat until all ten items appeared. The difference was how many actions each tool could complete per second.

| Browser tool | Actions per second | Time for 20 actions | Extra actions per second with GG Benchmarking |
| --- | ---: | ---: | ---: |
| **GG Benchmarking** | **60.7** | **330 ms** | — |
| Playwright | 29.9 | 668 ms | **31 more** (2× as many) |
| GG Browser, batched calls | 19.5 | 1,025 ms | **41 more** (3.1× as many) |
| GG Browser, individual calls | 17.1 | 1,171 ms | **44 more** (3.5× as many) |

We used the median time from 20 runs per tool, excluding browser startup and agent thinking time. Extra actions are rounded to the nearest whole action.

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

## Get started with GG Coder

You’ll need access to this repository and [Node.js](https://nodejs.org/) 20 or newer. For browser tests, use Node.js 22 or newer and Chrome or Chromium.

Run this once in your terminal to install the skill:

```sh
git clone https://github.com/KenKaiii/gg-benchmarking.git ~/.gg/skills/bench
```

Start a new GG Coder session in your project and describe what feels slow. Pick a task that’s safe to repeat.

<details>
<summary>Use the command line without GG Coder</summary>

```sh
git clone https://github.com/KenKaiii/gg-benchmarking.git
cd gg-benchmarking
npm install --global .
bench doctor
```

Keep the folder in place. The `bench` command links to it.

For example, if your project has a script called `export.mjs`, run this from the project folder before and after your change:

```sh
bench agent -c 'node export.mjs' -n 20
```

The first run saves the starting times. The next run compares against them. Use the same input both times and only run code you trust.

</details>

[More examples](recipes.md) · [Instructions for coding agents](SKILL.md)
