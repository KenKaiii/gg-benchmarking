import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateSamples } from './samples.mjs';
import { androidMacrobenchmark, xctest, adbLaunch, parseAdbLaunch } from './mobile.mjs';

const cli = fileURLToPath(new URL('./bench.mjs', import.meta.url));
const data = {metric:'throughput', unit:'items/s', direction:'higher', target:'device-A', values:Array(12).fill(100), checks:true};
function fixture(t, cases = `{name:'speed',samples:'run.json',budget:{throughput:{min:60,max:200}}}`) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'bench-samples-'));
  t.after(() => fs.rmSync(cwd,{recursive:true,force:true}));
  const write = (name,body) => fs.writeFileSync(path.join(cwd,name),body);
  write('bench.config.mjs',`export default {cases:[${cases}]}`);
  const run = (input,...args) => {
    write('run.json',JSON.stringify(input));
    const {status,stdout,stderr,error} = spawnSync(process.execPath,[cli,...args,'--json'],{cwd,encoding:'utf8',timeout:10000});
    assert.ifError(error);
    const report = stdout && JSON.parse(stdout);
    return {status,report,result:report?.cases?.[0],stderr};
  };
  return {cwd,write,run};
}

test('arbitrary units, higher-is-better, min/max budgets and CI', t => {
  const {run} = fixture(t);
  const initial = run(data,'--save','base');
  assert.equal(initial.status,0);
  assert.deepEqual(initial.result.primary,{name:'throughput',unit:'items/s',direction:'higher'});
  assert.equal(initial.result.stats.n,12);
  const measure = (v,...args) => run({...data,values:Array(12).fill(v)}, ...args);
  const better = measure(125,'--ci');
  assert.equal(better.status,0);
  assert.equal(better.result.compare.verdict,'better');
  assert.equal(better.result.compare.pct,25);
  assert.equal(better.result.compare.before,100);
  assert.equal(better.result.compare.after,125);
  assert.equal(better.result.compare.unit,'items/s');
  assert.equal(better.result.compare.direction,'higher');
  assert.equal(measure(75,'--check').status,0);
  assert.equal(measure(75,'--ci').status,1);
  assert.equal(measure(95,'--ci').status,0);
  for (const v of [59,201]) assert.equal(measure(v,'--check').status,1);
  for (const different of [{unit:'bytes'},{target:'simulator'},{metric:'other'},{direction:'lower'}]) {
    const {status,result} = run({...data,...different},'--ci');
    assert.equal(status,1);
    assert.equal(result.compare.verdict,'inconclusive');
    assert.equal(result.compare.before,undefined);
  }
});

test('harness runs once; one exact size is usable for budgets, not a timing verdict', t => {
  const {cwd,write,run} = fixture(t, `{name:'size', samples:{cmd:[process.execPath,'emit.mjs']}, budget:{p50:'1KB'}}`);
  write('emit.mjs',`import fs from 'node:fs';fs.appendFileSync('calls','1'); console.log(JSON.stringify({metric:'size',unit:'bytes',target:'web',direction:'lower',values:[1024]}));`);
  const {status,result} = run({},'--ci','--budgets-only','-P');
  assert.equal(status,0);
  assert.equal(result.stats.n,1);
  assert.equal(result.stats.p50,1024);
  assert.equal(result.stopReason,'imported');
  assert.equal(run({},'-n','10').status,2);
  assert.equal(run({},'ab','size','size').status,2);
  assert.equal(fs.readFileSync(path.join(cwd,'calls'),'utf8'),'1');
  assert.equal(fs.existsSync(path.join(cwd,'.bench','base.json')),false);
});

test('raw values and both harness and case checks are mandatory when configured', t => {
  const {run} = fixture(t,`{name:'test',samples:'run.json',check:x=>x>0}`);
  for (const change of [{direction:'unknown'},{target:''},{metric:''},{unit:null},{checks:[true]}, {values:[]},{values:[[1,2]]},{values:[NaN]},{values:[null]},{values:undefined,mean:1}]) {
    assert.throws(()=>validateSamples({...data,...change}));
  }
  assert.equal(run({...data,values:[1,null]}).status,2);
  assert.equal(run({...data,values:[1,-1]}).status,1);
  const failed = run({...data,values:[1,2],checks:[true,false]});
  assert.equal(failed.status,1);
  assert.equal(failed.result.check.pass,1);
});

const android = {
  context:{build:{model:'Pixel',device:'panther',version:{sdk:35},fingerprint:'physical-35'}},
  benchmarks:[{className:'app.Startup',name:'cold',metrics:{timeToInitialDisplayMs:{runs:[12,14]},durationNs:{runs:[1000000]}},
    sampledMetrics:{frameDurationCpuMs:{runs:[[10,20],[1,2,3]]}}}],
};
const pick = {device:'Pixel',test:'cold',metric:'timeToInitialDisplayMs'};
test('Android selects the requested test, normalizes units and reduces frames within iterations', () => {
  assert.deepEqual(androidMacrobenchmark(android,pick).values,[12,14]);
  const ns = androidMacrobenchmark(android,{...pick,metric:'durationNs'});
  assert.deepEqual(ns.values,[1]);
  assert.equal(ns.unit,'ms');
  const frames = androidMacrobenchmark(android,{...pick,metric:'frameDurationCpuMs'});
  assert.deepEqual(frames.values,[19.5,2.9]);
  assert.match(frames.metric,/iterationP95/);
  const flat = structuredClone(android);
  flat.benchmarks[0].sampledMetrics.frameDurationCpuMs.runs = [1,2,3];
  assert.throws(()=>androidMacrobenchmark(flat,{...pick,metric:'frameDurationCpuMs'}),/nested/);
  for (const change of [{test:'wrong'},{device:'other'},{metric:'no'}]) assert.throws(()=>androidMacrobenchmark(android,{...pick,...change}));
  assert.throws(()=>androidMacrobenchmark({...android,benchmarks:[...android.benchmarks,...android.benchmarks]},pick),/exactly one/);
  assert.throws(()=>androidMacrobenchmark({...android,status:'failed'},pick),/failed/);
});

const iosRun = {
  device:{deviceId:'123',deviceName:'iPhone'},testPlanConfiguration:{configurationId:'1',configurationName:'Release'},
  metrics:[{identifier:'launch',displayName:'Launch time',unitOfMeasurement:'seconds',measurements:[0.123,0.124]},
    {identifier:'memory',displayName:'Peak Memory',unitOfMeasurement:'kB',measurements:[10,11]}],
};
const ios = [{testIdentifier:'Launch/testCold()',testRuns:[iosRun]}];
const selected = {test:'Launch/testCold()',metric:'launch',device:'123'};
test('XCTest exported metrics select one device, configuration and metric; failed bundles rejected', () => {
  const result = xctest(ios,selected);
  assert.deepEqual(result.values,[123,124]);
  assert.equal(result.unit,'ms');
  assert.deepEqual(xctest(ios,{...selected,metric:'memory'}).values,[10000,11000]);
  const both = [{...ios[0],testRuns:[iosRun,{...iosRun,device:{deviceId:'456',deviceName:'iPhone'}}]}];
  assert.throws(()=>xctest(both,{...selected,device:'iPhone'}),/exactly one/);
  assert.notEqual(xctest(both,{...selected,device:'456'}).target,result.target);
  assert.throws(()=>xctest(ios,{...selected,summary:{result:'Failed'}}),/failed/);
  assert.throws(()=>xctest(ios,{...selected,configuration:'Debug'}),/exactly one/);
  assert.throws(()=>xctest([{...ios[0],testRuns:[{...iosRun,result:'Skipped'}]}],selected),/failed/);
  const duplicate = {...iosRun,metrics:[iosRun.metrics[0],iosRun.metrics[0]]};
  assert.throws(()=>xctest([{...ios[0],testRuns:[duplicate]}],selected),/exactly one/);
});

test('mobile adapter feeds the normal CLI, not the adapter elapsed time', t => {
  const {cwd,write} = fixture(t);
  write('ios.json',JSON.stringify(ios));
  write('bench.config.mjs',`import {xctest} from ${JSON.stringify(new URL('./mobile.mjs',import.meta.url).href)};
    export default {cases:[{name:'phone',samples:()=>xctest('ios.json',${JSON.stringify(selected)}),budget:{p50:'100ms'}}]}`);
  const {status,stdout} = spawnSync(process.execPath,[cli,'--check'],{cwd,encoding:'utf8'});
  assert.equal(status,1);
  assert.match(stdout,/124ms/);
  assert.match(stdout,/launch .*lower is better/);
});

test('adb helper refuses missing serial, unsafe component, reused and failed launches', () => {
  const opts = {serial:'emulator-5554',component:'app.example/.MainActivity'};
  assert.throws(()=>adbLaunch({component:opts.component}),/explicit/);
  assert.throws(()=>adbLaunch({...opts,component:'app/.Activity; echo'}),/explicit/);
  const text = 'Status: ok\nLaunchState: COLD\nTotalTime: 223\nWaitTime: 240\nComplete';
  assert.deepEqual(parseAdbLaunch(text,opts).values,[223]);
  for (const bad of ['Status: error\nTotalTime: 1','Status: ok\nWaitTime: 250','Warning: Activity not started\n'+text])
    assert.throws(()=>parseAdbLaunch(bad,opts),/launch/);
});
