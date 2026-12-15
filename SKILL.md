---
name: bench
description: Use for "make my app better", "it feels slow", battery drain or performance quick wins, even without a target. Discover and benchmark speed, smoothness, memory, size, energy, tokens or cost. Not for design or correctness alone.
---

# Bench · one call to evidence

Run commands from the project being measured, not the skill folder. In the examples, `bench` means `node "/absolute/path/to/bench.mjs"`. Resolve `bench.mjs` next to this `SKILL.md` using the skill location your agent provides. If only the CLI is installed, use `bench` on PATH.

For a known, trusted target **run the matching command immediately**. Combine a source read and the run in one shell call. No `doctor`, `list`, help, new config or JSON parsing needed.

```sh
bench agent ab 'command A' 'command B' -n 20
bench agent fn FILE EXPORT [OTHER] --fixture NAME --sizes 10,100 --warmup 10 -n 30
bench agent run CASE -n 20
bench agent -c 'command' -n 20
bench agent page LOCAL_URL READY_CSS [CLICK_CSS] -n 10
bench agent http LOCAL_URL -n 10
```

Two targets randomize order within pairs. Commands time startup through exit, require exit 0 and compare stdout hashes across all samples. `fn` calls ES module exports with a fixture(size) prepared once per side outside timing, or passes size directly without a fixture. Omit sizes for no argument. Returned values are deep-checked outside timing. Page times load or click until ready. The compact result includes all checks; use it directly, without reading runner code. Unknown project? `bench agent` safely suggests targets. Pick the everyday task, not a proxy.

For Tauri or Electrobun use a configured `webview` case. For multiple actions in one document, [batch them inside the window](recipes.md#tauri-and-electrobun-fewer-trips-between-the-runner-and-the-window). Keep the same driver, waits and output checks before and after.

For a fix, run **one target** before editing. Add `-P` on cheap local work for CPU hotspots (extra calls). Confirm baseline saved. For investigations report and stop. For requested fixes change only the measured cause. Repeat without `-P` for automatic comparison. Keep input and environment identical. No baseline or noisy data? Say so; don't claim a win.

Counts above are examples per side and size. Honor requested counts; warmups are extra. Inspect unfamiliar code/config first. Never guess paid, destructive or private workloads. For advanced cases, budgets and safety limits see [recipes](recipes.md).

Reply in chat: **Task | Before | After | Change | Result**. Give medians with units, signed change, regressions and uncertainty. Include counts and output checks. Label paired percentages. Explain the largest measured issue in one sentence. Never invent a baseline or a cause.
