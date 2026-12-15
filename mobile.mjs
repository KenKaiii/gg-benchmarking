import { execFileSync } from 'node:child_process';
import { readJSON, validateSamples } from './samples.mjs';

function select(items, predicate, label) {
  if (!Array.isArray(items)) throw new Error(`missing ${label} list`);
  const matches = items.filter(predicate);
  if (matches.length !== 1) throw new Error(`expected exactly one ${label}, found ${matches.length}`);
  return matches[0];
}
function validResult(...items) {
  for (const item of items) {
    const status = item?.result ?? item?.status;
    if (!item || item.error || item.failure || item.failed || item.success === false || item.passed === false ||
        item.failedTests > 0 || item.testFailures?.length || item.failures?.length ||
        (status != null && !/^(passed|success|succeeded|ok)$/i.test(status))) throw new Error('failed or incomplete mobile result');
  }
}
const conversions = new Map([
  ['ns',['ms',1e-6]], ['nanoseconds',['ms',1e-6]], ['us',['ms',1e-3]], ['µs',['ms',1e-3]], ['microseconds',['ms',1e-3]],
  ['ms',['ms',1]], ['milliseconds',['ms',1]], ['s',['ms',1000]], ['seconds',['ms',1000]], ['sec',['ms',1000]],
  ['b',['bytes',1]], ['bytes',['bytes',1]], ['kb',['bytes',1000]], ['mb',['bytes',1e6]], ['kib',['bytes',1024]], ['mib',['bytes',1024 ** 2]],
  ['uws',['J',1e-6]], ['µws',['J',1e-6]], ['uj',['J',1e-6]], ['mj',['J',1e-3]], ['j',['J',1]], ['joules',['J',1]],
]);
function normalize(metric, rawUnit, values, target, direction = 'lower') {
  if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite)) throw new Error('expected finite raw measurements');
  if (typeof rawUnit !== 'string' || !rawUnit.trim()) throw new Error(`specify a unit for ${metric}`);
  const [unit, scale] = conversions.get(rawUnit.toLowerCase()) ?? [rawUnit, 1];
  return validateSamples({metric, unit, direction, target:JSON.stringify(target), values:values.map(v => v * scale)});
}
function frameP95(frames) {
  if (!Array.isArray(frames) || !frames.length || !frames.every(Number.isFinite)) throw new Error('expected nested frames grouped by iteration');
  const sorted = [...frames].sort((a,b) => a-b);
  const pos = (sorted.length - 1) * 0.95;
  const i = Math.floor(pos);
  return sorted[i] + (sorted[Math.ceil(pos)] - sorted[i]) * (pos - i);
}

export function androidMacrobenchmark(source, {test, device, metric, unit, direction, target}) {
  const data = readJSON(source);
  const build = data?.context?.build;
  if (!test || !device || !metric || !build || ![build.model, build.device, build.fingerprint].includes(device))
    throw new Error('specify a test, matching Android device and metric');
  const bench = select(data.benchmarks, b => b.name === test || `${b.className}#${b.name}` === test, 'Android test');
  const [field, result] = select(['metrics','sampledMetrics'].map(k => [k,bench[k]?.[metric]]), ([,v]) => v != null, 'Android metric');
  validResult(data, bench, result);
  const sampled = field === 'sampledMetrics';
  const runs = result.runs;
  if (!Array.isArray(runs)) throw new Error('need raw Android runs, not a summary');
  const suffix = metric.match(/(Ns|Us|Ms|Bytes|Kb|Mb|Uws|Count)$/)?.[1];
  return normalize(metric + (sampled ? '.iterationP95' : ''), result.unit ?? unit ?? suffix,
    sampled ? runs.map(frameP95) : runs,
    ['android',build.model,build.device,build.fingerprint,build.version?.sdk,bench.className,bench.name,bench.params,target], direction);
}

function xcresult(bundle, kind, args = []) {
  const out = execFileSync('xcrun', ['xcresulttool','get','test-results',kind,'--path',bundle,...args], {
    encoding:'utf8', timeout:60000, maxBuffer:64 * 1024 ** 2, stdio:['ignore','pipe','pipe'],
  });
  return JSON.parse(out);
}
export function xctest(source, {test, device, metric, configuration, direction, target, summary}) {
  if (!test || !device || !metric) throw new Error('specify an XCTest test, device and metric');
  const bundle = typeof source === 'string' && /\.xcresult\/?$/.test(source);
  const status = bundle ? xcresult(source, 'summary') : readJSON(summary);
  if (status !== undefined) {
    validResult(status);
    if (status.result !== 'Passed') throw new Error('missing passing XCTest summary');
  }
  const data = bundle ? xcresult(source, 'metrics', ['--test-id',test]) : readJSON(source);
  const entry = select(data, t => t.testIdentifier === test || t.testIdentifierURL === test, 'XCTest test');
  const run = select(entry.testRuns, r => [r.device?.deviceId, r.device?.deviceName].includes(device) &&
    (!configuration || [r.testPlanConfiguration?.configurationId,r.testPlanConfiguration?.configurationName].includes(configuration)), 'XCTest device/configuration');
  const m = select(run.metrics, m => m.identifier === metric || m.displayName === metric, 'XCTest metric');
  validResult(entry, run, m);
  const id = run.device.deviceId;
  if (!id) throw new Error('missing XCTest deviceId');
  const config = run.testPlanConfiguration?.configurationName;
  const info = status?.devicesAndConfigurations && select(status.devicesAndConfigurations,
    row => row.device?.deviceId === id && row.testPlanConfiguration?.configurationName === config, 'summary device/configuration').device;
  const higher = /higher|larger|bigger|positive/i.test(m.polarity ?? '');
  const result = normalize(m.identifier ?? m.displayName, m.unitOfMeasurement, m.measurements,
    ['xctest',id,run.device.deviceName,info?.platform,info?.osVersion,config,entry.testIdentifier,target], direction ?? (higher ? 'higher' : 'lower'));
  if (status) result.checks = true;
  return result;
}

export function parseAdbLaunch(text, {serial, component, target}) {
  const total = text.match(/^TotalTime:\s*(\d+)\s*$/m);
  const state = text.match(/^LaunchState:\s*(\w+)/m)?.[1] ?? 'unknown';
  if (!/^Status:\s*ok\s*$/mi.test(text) || !total || Number(total[1]) <= 0 || /warning:|error:|exception|not started|timeout/i.test(text))
    throw new Error('adb did not report a fresh successful launch with TotalTime');
  return {...normalize('TotalTime','ms',[Number(total[1])],['adb',serial,component,state,target]), checks:true};
}
export function adbLaunch({serial, component, target, timeout = 30000}) {
  if (!serial || !/^[\w.:\[\]-]+$/.test(serial) || !/^[\w.]+\/[\w.]+$/.test(component))
    throw new Error('provide an explicit adb serial and package/activity component');
  const out = execFileSync('adb',['-s',serial,'shell','am','start','-W','-n',component], {
    encoding:'utf8', timeout, windowsHide:true, stdio:['ignore','pipe','pipe'],
  });
  return parseAdbLaunch(out, {serial,component,target});
}
