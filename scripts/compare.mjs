import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { measureCase } from '../lib/runner.mjs';
import { quantile, sortedF64 } from '../lib/stats.mjs';

const median = values => quantile(sortedF64(values), 0.5);
const tiny = process.env.TINYBENCH ? pathToFileURL(resolve(process.env.TINYBENCH)).href : 'tinybench';
const trials = 16;

async function parseTrial(tool, size, runs) {
  const { Bench } = await import(tiny);
  const json = JSON.stringify(Array.from({length:size}, (_,id) => ({id,name:'Item '+id,enabled:id%2===0})));
  const warmup = runs / 10;
  let checksum = 0, calls = 0, p50;
  function work() {
    const a = JSON.parse(json);
    checksum += a[a.length - 1].id;
    calls++;
  }
  const start = performance.now();
  if (tool === 'GG') {
    const r = await measureCase({name:'parse',kind:'fn',fn:work,warmup,hash:false},{},{runs,prec:2,budgetMs:10000});
    assert.ifError(r.error);
    assert.equal(r.stats.n,runs);
    p50 = r.stats.p50;
  } else {
    const b = new Bench({time:0,iterations:runs,warmupTime:0,warmupIterations:warmup,warmup:true,
      retainSamples:true,timestampProvider:'performanceNow'});
    b.add('parse',work,{async:false});
    await b.run();
    const r = b.tasks[0].result;
    assert.equal(r.state,'completed');
    assert.equal(r.latency.samplesCount,runs);
    p50 = r.latency.p50;
  }
  const wallMs = performance.now() - start;
  assert.equal(calls,runs+warmup);
  assert.equal(checksum,(runs+warmup)*(size-1));
  return {wallMs,p50Ms:p50};
}

function run(cmd, args, cwd, env = process.env) {
  const start = performance.now();
  const result = spawnSync(cmd,args,{cwd,env,encoding:'utf8',timeout:30000});
  const wallMs = performance.now()-start;
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  return {stdout:result.stdout,wallMs};
}

const cli = fileURLToPath(new URL('../bench.mjs', import.meta.url));

function manualComparison(cwd) {
  const pairs = 30;
  const cmd = 'node --version';
  const env = {PATH:process.env.PATH,HOME:cwd};
  const timeOnce = () => {
    const {stdout,wallMs} = run('node',['--version'],cwd,env);
    assert.equal(stdout.trim(),process.version);
    return wallMs;
  };
  // Repeat the manual two-reading shortcut to count how often noise looks like a change.
  const manual = Array.from({length:pairs}, () => {
    const before = timeOnce(), after = timeOnce();
    return {before,after,pct:(after/before-1)*100};
  });
  const {stdout,wallMs} = run(process.execPath,
    [cli,'ab',cmd,cmd,'-n',String(pairs),'--check','--json'],cwd,env);
  const [a,b] = JSON.parse(stdout).cases;
  assert.equal(a.stats.n,pairs);
  assert.equal(b.stats.n,pairs);
  assert.ok(a.outHash && a.outHash === b.outHash);
  console.log({workload:cmd,pairs,firstManualPair:manual[0],
    manualPairsOffByAtLeast5Percent:manual.filter(r=>Math.abs(r.pct)>=5).length,
    gg:b.compare,ggTotalMs:wallMs});
}

function commandTrial(tool, cwd) {
  const cmd = 'node --version';
  const env = {PATH:process.env.PATH,HOME:cwd};
  if (tool === 'GG') {
    const {stdout,wallMs} = run(process.execPath,[cli,'-c',cmd,'-n','10','--no-compare','--json'],cwd,env);
    const [r] = JSON.parse(stdout).cases;
    assert.equal(r.stats.n,10);
    return {wallMs,p50Ms:r.stats.p50};
  }
  const {wallMs} = run(process.env.HYPERFINE || 'hyperfine',
    ['--style','none','--runs','10','--export-json','out.json',cmd],cwd,env);
  const [{measurements}] = JSON.parse(readFileSync(join(cwd,'out.json'),'utf8')).results;
  assert.equal(measurements.length,10);
  const times = measurements.map(m => {
    assert.equal(m.exit_code,0);
    assert.equal(m.time_wall_clock.unit,'second');
    return m.time_wall_clock.value*1000;
  });
  return {wallMs,p50Ms:median(times)};
}

function compare(workload, other, trial) {
  const results = {GG:[],[other]:[]};
  for (let i = 0; i < trials; i++) {
    for (const tool of i%2 ? ['GG',other] : [other,'GG']) results[tool].push(trial(tool));
  }
  for (const [tool,rows] of Object.entries(results)) {
    console.log({workload,tool,trials,p50Ms:median(rows.map(r=>r.p50Ms)),wallMs:median(rows.map(r=>r.wallMs))});
  }
}

if (process.argv[2] === 'worker') {
  console.log(JSON.stringify(await parseTrial(process.argv[3],Number(process.argv[4]),Number(process.argv[5]))));
} else {
  const mode = process.argv[2];
  if (mode && !['manual','fn','cmd'].includes(mode)) throw new Error('Choose manual, fn or cmd');
  if (!mode || mode === 'fn') {
    for (const [size,n] of [[10,20000],[1000,1000]]) {
      compare(`${size} rows × ${n}`,'Tinybench',tool => JSON.parse(run(process.execPath,
        [process.argv[1],'worker',tool,String(size),String(n)]).stdout));
    }
  }
  if (mode !== 'fn') {
    const cwd = mkdtempSync(join(tmpdir(),'bench-comparison-'));
    try {
      if (mode === 'manual') manualComparison(cwd);
      else compare('node --version × 10','Hyperfine',tool => commandTrial(tool,cwd));
    } finally { rmSync(cwd,{recursive:true,force:true}); }
  }
}
