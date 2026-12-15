#!/usr/bin/env node
import { createRequire } from "node:module";
import { HELP, die, readArgs } from "./lib/args.mjs";
import { cmdAB, cmdDoctor, cmdList, cmdRun } from "./lib/commands.mjs";
import { cmdShow } from "./lib/reports.mjs";
import { registerCleanup } from "./lib/runtime.mjs";

const { values: opt, positionals } = readArgs(process.argv.slice(2));
if (opt.help || positionals[0] === "help") {
  process.stdout.write(HELP);
} else if (opt.version) {
  const { version } = createRequire(import.meta.url)("./package.json");
  process.stdout.write(`${version}\n`);
} else {
  registerCleanup();
  const [first, ...rest] = positionals;
  const cmd = ["run", "ab", "list", "show", "doctor", "agent"].includes(first) ? first : "run";
  const args = cmd === first ? rest : positionals;
  try {
    if (opt.sweep && (!opt.cmd || !["run", "list", "agent"].includes(cmd))) die("--sweep requires -c with run or list");
    if (opt.progress && opt["no-progress"]) die("choose --progress or --no-progress");
    if (cmd !== "agent" && [opt.sizes, opt.fixture, opt.warmup].some(x => x != null)) die("use agent fn for --sizes, --fixture and --warmup");
    if (cmd === "agent") {
      const { cmdAgent } = await import("./lib/agent.mjs");
      await cmdAgent(opt, args);
    } else if (cmd === "run") await cmdRun(opt, args);
    else if (cmd === "ab") await cmdAB(opt, args);
    else if (cmd === "list") await cmdList(opt);
    else if (cmd === "doctor") cmdDoctor(opt);
    else cmdShow(opt, args[0]);
  } catch (e) {
    die(e?.stack ?? String(e));
  }
}
// Exit promptly once output is flushed: a case's leftover timers or sockets must not hold the bench open.
process.stdout.write("", () => process.exit());
