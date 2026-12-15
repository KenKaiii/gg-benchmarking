import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./bench.mjs', import.meta.url));
function project(t, cases, options = '') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const config = (cases, options = '') => fs.writeFileSync(path.join(cwd, 'bench.config.mjs'), `import {performance} from 'node:perf_hooks';
let clock=0; performance.now=()=>++clock;
export default {cases:[${cases}],${options}}`);
  config(cases, options);
  const file = name => path.join(cwd, '.bench', name + '.json');
  const read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null;
  const run = (...args) => {
    const { status, stderr, stdout, error } = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd, encoding: 'utf8', timeout: 15000 });
    assert.ifError(error);
    return { status, stderr, report: stdout && JSON.parse(stdout) };
  };
  return { cwd, config, file, read, run };
}

const bad = `{name:'bad', fn:()=>1, check:()=>false, warmup:0}`;
const good = `{name:'good', fn:()=>1, check:v=>v===1, warmup:0}`;
const instrumented = `{name:'tiny', warmup:4, fn:ctx=>{ctx.mark('start');ctx.span('work',2);ctx.metric('cost',42);return 1}, budget:{cost:1}}`;

test('ab --ci rejects failed checks on either side', t => {
  const { run } = project(t, `${bad},${good}`);
  const { status, report } = run('ab','bad','good','--ci','-n','5');
  assert.deepEqual(report.cases[0].check, {pass:0,total:5,first:'check returned false'});
  assert.equal(status, 1);
  assert.notEqual(report.cases[1].compare?.verdict, 'same');
});

test('a failed first run saves diagnostics, never base', t => {
  const { run, read } = project(t, bad);
  assert.equal(run('-n','12').status, 1);
  assert.equal(JSON.parse(read('last')).cases[0].check.pass, 0);
  assert.equal(read('base') === null, true);
});

test('fast functions retain every observation', t => {
  const { run } = project(t, instrumented);
  const {status,report} = run('-n','5','--ci');
  assert.equal(status, 1);
  const [r] = report.cases;
  assert.equal(r.metrics.cost?.mean, 42);
  assert.equal(r.metrics.cost.n, 5);
  assert.equal(r.marks.start.n, 5);
  assert.equal(r.spans.work.p50, 2);
  assert.equal(r.budgets[0].breach, true);
});

for (const [label, fn] of [['missing','()=>1'],['partial','c=>{if(!c.i)c.metric("cost",0)}'],['nonfinite','c=>c.metric("cost",NaN)'],['over limit','c=>c.metric("cost",42)']]) {
  test(`--check fails ${label} metric`, t => {
    const { run } = project(t, `{name:'gate',warmup:0,fn:${fn},budget:{cost:1}}`);
    assert.equal(run('--check','-n','3').status, 1);
  });
}

test('per-call index, late marks, checks and warmup are preserved', t => {
  const { run } = project(t, `{name:'late',warmup:3,fn:c=>{if(c.i>=0)c.metric('index',c.i);return c.i},check:i=>i!==2,hash:false}`);
  const {status,report} = run('-n','4');
  assert.equal(status, 1);
  assert.equal(report.cases[0].metrics.index.mean, 1.5);
  assert.equal(report.cases[0].check.pass, 3);
});

test('fixed runs and max cap parallel work even with oversized concurrency', t => {
  const { run } = project(t, `{name:'bounded',max:3,concurrency:8,setup:()=>[],fn:async c=>{c.state.push(c.i);return 1},check:(_,s)=>s.length<=3}`);
  for (const [args, n] of [[[],3],[['-n','2'],2]]) {
    const {status,report} = run(...args);
    assert.equal(status, 0);
    assert.equal(report.cases[0].stats.n, n);
    assert.equal(report.cases[0].warmup, 0);
  }
  assert.equal(run('-n','4').status, 2);
});

test('reject invalid counts, ambiguous cases and parallel UI before execution', t => {
  const { run, config } = project(t, good);
  for (const args of [['-n','0'],['-n','2.5'],['-j','-1'],['-t','NaN'],['-p','0']]) assert.equal(run(...args).status, 2);
  for (const cases of [`${good},${good}`,`{fn:()=>1,cmd:'echo'}`,`{name:' ',fn:()=>1}`,`{fn:()=>1,kind:'cmd'}`,`{fn:()=>1,min:5,max:2}`,`{fn:()=>1,warmup:-1}`]) {
    config(cases);
    assert.equal(run('-n','1').status, 2);
  }
  config(`{browser:{},concurrency:2}`);
  assert.match(run('-n','1').stderr, /concurrency 1/);
});

test('HTTP requires readiness match on every response', t => {
  const { run } = project(t, `{name:'yes',http:'data:text/plain,ready',until:/ready/g},{name:'no',http:{url:'data:text/plain,waiting',until:/ready/}}`);
  const {status,report} = run('-n','2');
  assert.equal(status, 2);
  assert.equal(report.cases[0].stats.n, 2);
  assert.match(report.cases[1].error,/before .*ready.* matched/);
});

test('A/B enforces suite, budgets, checks, output changes and opt-out', t => {
  const {run,config,read} = project(t, `${good},{name:'other',fn:()=>1}`, `check:'node -e "process.exit(1)"'`);
  const ab = () => run('ab','good','other','-n','4','--check');
  assert.equal(ab().status, 1);
  assert.equal(JSON.parse(read('last-ab')).check.ok, false);
  for (const fields of ['check:()=>false','budget:{missing:1}', 'budget:{p50:0}', 'fn:()=>2']) {
    config(`${good},{name:'other',fn:()=>1,${fields}}`);
    const {status,report} = ab();
    assert.equal(status, 1);
    assert.equal(report.cases[1].compare.verdict,'inconclusive');
  }
  config(`${good},{name:'other',fn:()=>2,hash:false}`);
  assert.equal(ab().status, 0);
});

test('baseline writes merge; failed and errored refreshes preserve every byte', t => {
  const {run,config,read,cwd} = project(t, good);
  const save = () => run('--save','base','-n','12');
  assert.equal(save().status, 0);
  config(`{name:'other',fn:()=>2}`);
  assert.equal(save().status, 0);
  const original = read('base');
  assert.deepEqual(JSON.parse(original).cases.map(x=>x.name), ['good','other']);
  for (const [fn,exit] of [['()=>2',1],['c=>c.i===7?0:1',1],['()=>{throw Error("broken")}',2]]) {
    config(`{name:'good',fn:${fn}}`);
    assert.equal(save().status, exit);
    assert.equal(JSON.parse(read('last')).exitCode, exit);
    assert.equal(read('base'),original);
  }
  config(good, `check:'node -e "process.exit(1)"'`);
  assert.equal(save().status,1);
  assert.equal(read('base'),original);
  assert.deepEqual(fs.readdirSync(path.join(cwd,'.bench')).sort(), ['.gitignore','base.json','last.json']);
});

test('corrupt reports are not replaced or treated as missing', t => {
  const {run,file,read} = project(t,good);
  fs.mkdirSync(path.dirname(file('base')));
  for (const raw of ['{','{"cases":{}}','{"env":{},"cases":[{}]}']) {
    fs.writeFileSync(file('base'),raw);
    assert.equal(run('-n','12','-s','base').status,2);
    assert.equal(read('base'),raw);
    assert.equal(JSON.parse(read('last')).status,'error');
  }
  assert.equal(run('-s','../oops').status,2);
});

test('CI needs comparison data unless explicitly budgets-only', t => {
  const {run,read} = project(t, `{name:'case',fn:()=>1,budget:{p50:'1s'}}`);
  const ci = run('--ci','-n','12');
  assert.equal(ci.status,1);
  assert.equal(ci.report.status,'inconclusive');
  assert.equal(run('--ci','--budgets-only','-n','1').status,0);
  assert.equal(read('base'),null);
});

const timed = (name, ms, opts='') => `{name:'${name}',fn:c=>{clock+=(${ms})-1;return 1},${opts}}`;
test('fixed small samples, quick mode and old weak baselines stay diagnostic', t => {
  const {run,read,file} = project(t, timed('work', 10));
  const {report} = run('-n','3');
  assert.equal(report.status,'inconclusive');
  assert.equal(report.cases[0].stats.ci, null);
  assert.equal(report.cases[0].stopReason,'fixed');
  assert.deepEqual(report.cases[0].stats.sparseTails,['p95','p99']);
  assert.equal(run('-q','-n','20','--save','base').status,1);
  assert.equal(read('base'),null);
  const legacy = JSON.parse(read('last'));
  legacy.version = 1;
  legacy.cases[0].quick = false;
  legacy.cases[0].times = [8,8,8];
  legacy.cases[0].stats = report.cases[0].stats;
  const raw = JSON.stringify(legacy);
  fs.writeFileSync(file('base'), raw);
  assert.equal(run('show','base').status,0);
  assert.equal(run('-n','10','--ci').status,1);
  assert.equal(run('-n','10').report.cases[0].compare.verdict,'inconclusive');
  assert.equal(read('base'),raw);
  assert.equal(run('-n','10','--save','base').status,0);
  assert.equal(JSON.parse(read('base')).cases[0].times.length,10);
});

test('warmup is never an observation; adaptive stop reports time, max, precision and slow limits', t => {
  const {run,config} = project(t, timed('slow','c.i<0?300:301'));
  let r = run().report.cases[0];
  assert.equal(r.warmup,1);
  assert.match(r.stopReason,/slow/);
  assert.deepEqual(r.stats.medianInterval,null);
  assert.equal(r.stats.min,301);
  config(timed('work',4,'warmup:2'));
  r = run().report.cases[0];
  assert.equal(r.stopReason,'precision');
  assert.equal(r.stats.n,10);
  assert.deepEqual(r.stats.medianInterval,[4,4]);
  assert.equal(run('-t','0.001').report.cases[0].stopReason,'time');
  config(`${timed('a',300,'max:4,warmup:1')},${timed('b',100,'max:3,warmup:1')}`);
  const pair = run('ab','a','b').report.cases;
  for (const side of pair) {
    assert.equal(side.stats.n,3);
    assert.equal(side.warmup,1);
    assert.equal(side.stopReason,'max');
  }
  assert.equal(pair[1].compare.verdict,'inconclusive');
});

test('median comparisons distinguish real changes, noisy runs, incompatible targets and CI thresholds', t => {
  const {run,config} = project(t,timed('job',100));
  const measure = (...args) => run('-n','10',...args);
  assert.equal(measure().status,0);
  assert.equal(measure('--ci').report.cases[0].compare.verdict,'same');
  config(timed('job',80));
  assert.equal(measure('--ci').report.cases[0].compare.verdict,'faster');
  config(timed('job',120));
  assert.equal(measure('--check').status,0);
  assert.equal(measure('--ci').status,1);
  assert.equal(measure('--ci','--regress','25').status,0);
  config(timed('job',90,`target:'other'`));
  assert.equal(measure('--ci').report.status,'inconclusive');
  config(timed('job','c.i%2?5:90'));
  assert.equal(measure().report.cases[0].compare.verdict,'inconclusive');
  assert.equal(measure('-s','base').status,1);
});

test('interleaved comparison uses actual pairs and CI-only regression threshold', t => {
  const {run} = project(t,`${timed('slow',100)},${timed('fast',80)}`);
  const ab = (...args) => run('ab','-n','10',...args);
  const {status,report} = ab('slow','fast','--ci');
  assert.equal(status,0);
  assert.equal(report.cases[1].compare.verdict,'faster');
  assert.equal(report.cases[1].pairedPrecision,0);
  assert.equal(ab('fast','slow','--ci').status,1);
  assert.equal(ab('fast','slow','--check').status,0);
});

test('errors retain completed observations, without promotion', t => {
  const {run,read} = project(t, `{name:'broken',fn:c=>{if(c.i===2)throw Error('oops');return 1}}`);
  assert.equal(run('-n','12').status,2);
  const last = JSON.parse(read('last'));
  assert.equal(last.cases[0].times.length,2);
  assert.equal(read('base'),null);
});

test('doctor reports availability without loading project config or touching reports', t => {
  const {run,cwd} = project(t, `invalid syntax`);
  const {status,report} = run('doctor');
  assert.equal(status,0);
  for (const tool of ['runtime','browser','V8 profiler','native profiler','adb','xcresulttool']) {
    assert.equal(typeof report[tool].available,'boolean');
    assert.ok(report[tool].detail);
  }
  assert.equal(fs.existsSync(path.join(cwd,'.bench')),false);
});

test('explicit batching cannot hide a check or ctx instrumentation', t => {
  const {run,config} = project(t, `{fn:()=>1,batch:3,hash:false}`);
  const {report} = run('-n','4');
  assert.equal(report.cases[0].batch,3);
  assert.equal(report.cases[0].stats.n,4);
  for (const fields of ['fn:()=>1,check:()=>false', 'fn:c=>c.mark("x")']) {
    config(`{${fields},batch:3,hash:false}`);
    assert.equal(run('-n','1').status,2);
  }
});
