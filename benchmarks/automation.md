# Archive: automation throughput

These historical tests measure the cost of driving controls, not application performance. See [the application benchmarks](README.md) for the current study.

[Back to the comparison](../README.md#performance-comparison) · [Original list runs](actions.csv) · [WebView before, default, batched and Testing Library runs](webview.csv)

We ran local test apps on an Apple M4 Pro with macOS 27.2.1. Compare tools **within the same row**. Different windows draw frames at different rates, and filling a form isn't the same job as adding items to a list.

We started timing after the window and page were ready and stopped after reading the result. Startup, teardown and agent reasoning were outside the timer. All reported runs passed the output checks. The CSVs contain the time in milliseconds for every reported observation, including outliers. We divided 20,000 by the median time to get actions per second. Differences use unrounded rates.

## List: wait for each item to appear

We entered “Item 1”, clicked Add, waited two animation frames, then checked that the new row was visible and the count was correct. We repeated that through “Item 10” and checked the exact order of the ten inputs, ten clicks and ten rows.

- **Chromium and Electron 45.3.2:** Playwright 1.65.2 used its standard fill and click actions. GG Benchmarking used Chrome's DevTools protocol directly. Both produced browser-trusted events. The tools do different amounts of waiting before a click.
- **Tauri 2.11.6 and Electrobun 2.0.8:** Both used the Mac's built-in WebView. Testing Library's `user-event` 14.6.10 ran inside the page, pasting one value and clicking Add each time. GG used its default `fill` and `click` commands. Both used simulated events, not operating-system input. These are not WebdriverIO results.

The original study used fresh launches, balancing which tool ran first. A pilot stalled waiting for frames, so we kept desktop windows visible. Chromium had 20 pairs. Electron had 40, including a slow GG run (291 ms) and a second set of 20 pairs to check consistency. One launch did not reach readiness and was restarted before timing. The 95% intervals for the paired time savings were 49.0–51.1% in Chromium and 50.9–51.4% in Electron.

The original CSV also preserves the first 20 pairs per WebView, before the bridge changed. The follow-up WebView runs are described below. The list test still waited two frames per item on both sides. At 60 Hz those waits alone take about a third of a second. The new default and Testing Library were within 1% of each other on both apps.

## Form: replace 20 quantities and check the total

We filled 20 pre-populated fields with the same set of quantities for each tool in a round. The app recalculated the total on every input. After the last edit, every method waited two frames before reading the result. We checked all 20 values, all 20 input events in order and the final visible total. This tests a form that updates as you type, not a list that waits for a new row after each click.

- **Before:** GG at `d430989` sent focus, clear and insert as separate commands.
- **Default:** The same script now sends one command per field. Each reply also asks for the next command.
- **[Batched](../recipes.md#tauri-and-electrobun-fewer-trips-between-the-runner-and-the-window):** One `page.batch` call runs all 20 edits and the final read inside the window. This is the batched form result.
- **Testing Library:** One in-page callback focused each field, selected its contents and used `user.paste` with the default settings. The same bridge timed both in-page callbacks.

## WebView run counts and uncertainty

Each round compared the previous and current runner in separate launches, alternating which version went first in a balanced random order. We tested both tasks, reloading a clean page between methods and rotating the order of default, batched and Testing Library. A busy local port interrupted setup once; that round started again before timing. There were 24 rounds on Tauri and 48 on Electrobun. We repeated Electrobun's first 24 because the default form timings varied between frames. Both sets are included.

- **Tauri:** The default form median went from 130 to 64 ms. The 95% interval for paired time savings was 50.1–53.4%. Batching took 32 ms, saving 71.2–73.0% against Testing Library.
- **Electrobun:** The default form median went from 130 to 62 ms, but its median interval (about 50–63 ms) was too wide for a firm default speedup claim. Batching took 33 ms, saving 71.4–72.3% against Testing Library.

Intervals use the runner's [paired statistics](../lib/stats.mjs) for time changes and its median interval for individual tools. They describe these tasks on this Mac, not a guarantee for other workloads.
