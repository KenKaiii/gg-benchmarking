# GG Benchmarking

GG Benchmarking helps your AI coding agent find what’s slowing down your app and check whether a fix actually worked.

You can ask in plain English:

> Exporting my inventory takes too long. Find out why, speed it up, and show me how much time I’m saving. Make sure the file still contains the same data.

Instead of writing a new timing script, your agent can use GG Benchmarking to:

1. **Measure before editing.** Run the same export several times to see how long it usually takes.
2. **Find what’s slow.** See where the export spends its time so the agent knows what to change.
3. **Check the fix.** Repeat the export with the same data, compare the times and check that the output still matches.

If the times vary too much to tell whether the fix helped, your agent can say so instead of calling one lucky run a win.

## How much time did it save?

**Getting an answer took 46% less time.** In a small test, Codex took an average of **20.3 seconds** with GG Benchmarking, down from **37.3 seconds** without it. We timed everything from the question to the final answer across eight sessions on two tasks: checking cart prices and comparing inventory exports.

**Browser actions ran 2× as fast as Playwright and 3.5× as fast as individual GG Browser calls.** In a separate test, filling in and submitting ten items took **330 ms** with GG Benchmarking, **668 ms** with Playwright and **1,171 ms** with individual calls.

Those are the middle times over 20 runs per tool. We timed only the 20 browser actions, not opening the browser or waiting for the agent to think. Results will vary by task and machine.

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
