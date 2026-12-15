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

test('sweeps give each input separate setup, checks, budgets and before/after medians', t => {
  const job = multiplier => `{name:'size', sweep:{rows:[10,100], threads:'1..3..2'},
    setup:p=>p.rows, fn:({params,state})=>{clock+=state*${multiplier}-1; return state*params.threads},
    check:(v,s,p)=>s===p.rows && v===s*p.threads, budget:{p50:300}}`;
  const {run,config} = project(t,job(2));
  const base = run('-n','12','--save','before');
  assert.equal(base.status,0,base.stderr);
  assert.deepEqual(base.report.cases.map(c=>c.name),[
    'size [rows=10,threads=1]','size [rows=10,threads=3]',
    'size [rows=100,threads=1]','size [rows=100,threads=3]']);
  config(job(1));
  const {report,status} = run('size','-n','12','--vs','before','--ci');
  assert.equal(status,0);
  for (const r of report.cases) {
    assert.equal(r.stats.n,12);
    assert.equal(r.check.pass,12);
    assert.equal(r.compare.before,r.params.rows*2);
    assert.equal(r.compare.after,r.params.rows);
    assert.equal(r.compare.unit,'ms');
    assert.equal(r.compare.beforeN,12);
    assert.equal(r.compare.pct,-50);
    assert.equal(r.opsPerSec,1000/r.params.rows);
    assert.ok(r.timer.overheadMs >= 0 && r.timer.resolutionMs >= 0);
    assert.equal(r.timer.limited,false);
  }
  assert.equal(run('ab','size','size').status,2);
  assert.equal(run('ab','size [rows=10,threads=1]','size [rows=100,threads=1]','-n','12','--ci').status,1);
});

test('sweep CLI expands numbers only and rejects unsafe, duplicate or unbounded work before execution',t=>{
  const {run,config} = project(t,good);
  const args=['-n','1','-c','node -e "console.log({size})"','--sweep'];
  const {report,status} = run(...args,'size=1,5,10');
  assert.equal(status,0);
  assert.deepEqual(report.cases.map(c=>c.params.size),[1,5,10]);
  assert.equal(new Set(report.cases.map(c=>c.outHash)).size,3);
  for (const bad of ['size=1,1','size=-3','size=1..9999999999','size=7..3','size=1..7..0','size=4;exit','size=','other=1'])
    assert.equal(run(...args,bad).status,2,bad);
  assert.equal(run('--sweep','size=1,2').status,2);
  config(`{cmd:[process.execPath,'-e','console.log({n})'],sweep:{n:[2,4]},check:(s,_,p)=>Number(s)===p.n}`);
  assert.equal(run('-n','1').status,0);
  config(`{fn:()=>1,sweep:{a:'1..11',b:'1..10'}}`);
  assert.equal(run('-n','1').status,2);
});

test('outliers are counted, never removed from averages, raw results or gates',t=>{
  const {run,read}=project(t,timed('slow','c.i===0?2:c.i===19?100:10',`budget:{max:15}`));
  const {report,status} = run('-n','20','--check');
  assert.equal(status,1);
  const c=report.cases[0];
  assert.deepEqual(c.stats.outliers,{low:1,high:1,count:2});
  assert.equal(c.stats.n,20);
  assert.equal(c.stats.mean,14.1);
  assert.equal(c.stats.max,100);
  assert.equal(JSON.parse(read('last')).cases[0].times.at(-1),100);
  assert.equal(read('base'),null);
});

test('timer floor blocks speed claims without subtracting time or invoking the workload again',t=>{
  const {run,read}=project(t,`{name:'zero',fn:c=>{clock--;return 1}}`);
  const {report,status}=run('-n','12','--save','tiny');
  assert.equal(status,1);
  const [r]=report.cases;
  assert.equal(r.timer.limited,true);
  assert.match(r.uncertainty,/timer/);
  assert.equal(r.opsPerSec,undefined);
  assert.deepEqual(JSON.parse(read('last')).cases[0].times,Array(12).fill(0));
  assert.equal(read('tiny'),null);
});

test('explicit progress stays on stderr for single and paired JSON, imported metrics have no inferred rate',t=>{
  const {run,config}=project(t,`${timed('a',100)},${timed('b',80)}`);
  assert.equal(run('a','-n','10','--no-progress').stderr,'');
  assert.equal(run('a','-n','10').stderr,'');
  const single=run('a','-n','10','--progress');
  assert.equal(single.report.cases[0].opsPerSec,10);
  assert.match(single.stderr,/0\/10 samples/);
  assert.match(single.stderr,/10 samples recorded/);
  const pair=run('ab','a','b','-n','10','--progress');
  assert.match(pair.stderr,/10 pairs recorded/);
  assert.equal(pair.report.cases[1].compare.before,100);
  assert.equal(pair.report.cases[1].opsPerSec,12.5);
  config(`{name:'size',samples:{metric:'size',unit:'bytes',direction:'lower',target:'a',values:[42]}}`);
  const [external]=run().report.cases;
  assert.equal(external.opsPerSec,undefined);
  assert.equal(external.timer,undefined);
});

test('async hooks and default parameters retain every instrumented result in the serial path',t=>{
  const {run}=project(t,`{name:'async', setup:()=>({n:0}),before:async s=>{s.n++},hash:false,
    fn:async (ctx={})=>{await Promise.resolve(); ctx.span('x',2);ctx.span('x',3);ctx.mark('m');ctx.metric('index',ctx.i);return ctx.state.n},
    check:async (v,s)=>v===s.n && v!==3}`);
  const {report,status}=run('-n','10');
  assert.equal(status,1);
  const [c]=report.cases;
  assert.equal(c.check.pass,9);
  assert.equal(c.marks.m.n,10);
  assert.equal(c.metrics.index.mean,4.5);
  assert.equal(c.spans.x.p50,5);
});

test('comparable noisy medians remain visible but never claim a percentage win',t=>{
  const {run,config,cwd}=project(t,timed('parse',100));
  assert.equal(run('-n','12','--save','old').status,0);
  config(timed('parse','c.i%2?5:95'));
  const {report}=run('-n','12','--vs','old');
  const {compare}=report.cases[0];
  assert.equal(compare.verdict,'inconclusive');
  assert.equal(compare.before,100);
  assert.equal(compare.after,50);
  assert.equal(compare.pct,undefined);
  const {stdout,status}=spawnSync(process.execPath,[cli,'show'],{cwd,encoding:'utf8'});
  assert.equal(status,0);
  assert.match(stdout,/before 100ms → after 50.0ms/);
  assert.match(stdout,/inconclusive/);
});

test('rates use wall time for overlapping calls and per-operation time for explicit batches',async()=>{
  const {summarizeSamples}=await import('./lib/runner.mjs');
  const concurrent={kind:'http',concurrency:2};
  summarizeSamples(concurrent,[{ms:100},{ms:100}],[100,100],125);
  assert.equal(concurrent.opsPerSec,16);
  const batch={kind:'fn',batch:20};
  summarizeSamples(batch,[{ms:0.5},{ms:0.5}]);
  assert.equal(batch.opsPerSec,2000);
});

test('clock quantization is not an outlier and large deviations are kept',async()=>{
  const {summarize}=await import('./lib/stats.mjs');
  const s=summarize([8,9,10,10,10,10,10,10,10,10,10,11,12,50],1);
  assert.deepEqual(s.outliers,{low:0,high:1,count:1});
  assert.equal(s.max,50);
  assert.equal(summarize([1,1,1,99]).outliers,null);
});

function agent(cwd, ...args) {
  const r = spawnSync(process.execPath,[cli,'agent',...args],{cwd,encoding:'utf8',timeout:15000});
  assert.ifError(r.error);
  return r;
}

test('agent discovery suggests local targets without running project code or saving reports', t => {
  const {cwd}=project(t,good);
  const write=(name,data)=>fs.writeFileSync(path.join(cwd,name),data);
  write('package.json',JSON.stringify({scripts:{dev:'node unsafe.mjs'}}));
  const sideEffect=`import fs from 'node:fs';fs.writeFileSync('side-effect','1');\n`;
  write('bench.config.mjs',sideEffect+`export default {cases:[{name:'startup',fn:()=>1}]}`);
  write('unsafe.mjs',sideEffect+'export function search(){}');
  const r=agent(cwd);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/startup/);
  assert.match(r.stdout,/unsafe.mjs: search/);
  assert.match(r.stdout,/agent page/);
  assert.equal(fs.existsSync(path.join(cwd,'side-effect')),false);
  assert.equal(fs.existsSync(path.join(cwd,'.bench')),false);
});

test('agent automatically preserves the first eligible reference and compares without touching base', t => {
  const {cwd,run,read,config,file}=project(t,timed('work',100));
  const args=['run','work','-n','20'];
  assert.equal(run('-n','20','--save','base').status,0);
  const original=read('base');
  assert.equal(run('agent',...args,'--ci').status,1);
  const first=agent(cwd,...args);
  assert.equal(first.status,0,first.stderr);
  assert.match(first.stdout,/baseline saved/);
  const id=first.stdout.match(/agent-[a-f0-9]+/)[0];
  const raw=read(id);
  assert.ok(raw);
  config(timed('work',60));
  const after=agent(cwd,...args);
  assert.equal(after.status,0,after.stderr);
  assert.match(after.stdout,/100ms → 60.0ms · -40.0% .* faster/);
  assert.ok(after.stdout.includes(id));
  assert.ok(after.stdout.length<400);
  config(timed('work',125));
  assert.equal(run('agent',...args,'--ci').status,1);
  config(`{name:'work',fn:()=>2}`);
  assert.match(agent(cwd,...args).stdout,/OUTPUT MISMATCH/);
  assert.equal(read(id),raw);
  assert.equal(read('base'),original);
  fs.writeFileSync(file(id),'corrupt');
  assert.equal(agent(cwd,...args).status,2);
  assert.equal(read(id),'corrupt');
});

test('agent retains suite checks, limits and bottleneck evidence without promoting invalid cases',t=>{
  const {cwd,config}=project(t,instrumented);
  const result=agent(cwd,'run','-n','12');
  assert.equal(result.status,1);
  assert.match(result.stdout,/longest span: work/);
  assert.match(result.stdout,/FAIL cost: 42/);
  config(good,`check:'node -e "process.exit(1)"'`);
  assert.match(agent(cwd,'run','-n','10').stdout,/Suite check FAILED/);
  config(good);
  for(const args of [['-n','3'],['-q','-n','12'],['--no-compare','-n','10']])
    assert.match(agent(cwd,'run',...args).stdout,/no baseline saved/);
  assert.deepEqual(fs.readdirSync(path.join(cwd,'.bench')).sort(),['.gitignore','last.json']);
});

test('agent fn interleaves each size in one report, prepares fixtures once and compares actual outputs', t => {
  const {cwd,read,run}=project(t,'invalid unrelated config');
  const module=`import {performance} from 'node:perf_hooks'; import fs from 'node:fs';
    let clock=0; performance.now=()=>++clock;
    export function input(size){fs.appendFileSync('setups','x'); clock+=1000; return {size}}
    export function a({size}){fs.appendFileSync('calls','a');clock+=size-1;return [size]}
    export function b({size}){fs.appendFileSync('calls','b');clock+=size/2-1;return [size]}
    export function wrong({size}){return [String(size)]}
    export function empty(){}
  `;
  fs.writeFileSync(path.join(cwd,'job.mjs'),module);
  const fn=['agent','fn','job.mjs'];
  const options=['--fixture','input','--sizes','20,100','--warmup','2','-n','12'];
  const result=run(...fn,'a','b',...options);
  assert.equal(result.status,0,result.stderr);
  const rows=JSON.parse(read('last-ab')).cases;
  assert.deepEqual(rows.map(r=>r.stats.p50),[20,10,100,50]);
  assert.deepEqual(rows.map(r=>r.compare?.before),[undefined,20,undefined,100]);
  assert.equal(rows[3].compare.pct,-50);
  assert.ok(rows.every(r=>r.warmup===2 && r.check.pass===12 && r.stats.n===12));
  assert.equal(fs.readFileSync(path.join(cwd,'setups'),'utf8'),'xxxx');
  const calls=fs.readFileSync(path.join(cwd,'calls'),'utf8');
  assert.equal(calls.length,56);
  for(const start of [4,32])for(let i=start;i<start+24;i+=2)assert.match(calls.slice(i,i+2),/ab|ba/);
  assert.equal(run(...fn,'a','wrong',...options).status,1);
  assert.equal(run(...fn,'empty','-n','10').status,1);
  for (const args of [['missing'],['a','--sizes','1,1'],['a','--warmup','-1'],['a','--sizes','1..1000']])
    assert.equal(run(...fn,...args).status,2);
  assert.equal(read('base'),null);
});

test('agent ab summarizes commands including output failures, and URL shortcuts require loopback', t=>{
  const {cwd}=project(t,good);
  const same=agent(cwd,'ab','node --version','node --version','-n','2');
  assert.equal(same.status,0,same.stderr);
  assert.match(same.stdout,/randomized pairs/);
  assert.match(same.stdout,/exit 0: 2\/2/);
  assert.match(same.stdout,/all output hashes match/);
  assert.match(same.stdout,/p95=/);
  const changed=agent(cwd,'ab','node --version','node -e "console.log(5)"','-n','1');
  assert.equal(changed.status,1);
  assert.match(changed.stdout,/OUTPUT MISMATCH/);
  for (const mode of ['http','page']) {
    const args=mode==='page'?['#ready']:[];
    assert.equal(agent(cwd,mode,'https://example.org',...args).status,2);
    assert.equal(agent(cwd,mode,'file:///etc/hosts',...args).status,2);
  }
});
