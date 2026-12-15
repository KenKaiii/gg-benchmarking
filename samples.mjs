import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function readJSON(source) {
  return typeof source === 'string' ? JSON.parse(fs.readFileSync(source, 'utf8')) : source;
}

export function validateSamples(data) {
  for (const key of ['metric', 'unit', 'target']) {
    if (typeof data?.[key] !== 'string' || !data[key].trim() || /[\x00-\x1f]/.test(data[key]))
      throw new Error(`samples requires a nonempty ${key}`);
  }
  if (!['lower', 'higher'].includes(data.direction)) throw new Error('samples direction must be lower or higher');
  const {values, checks} = data;
  if (!Array.isArray(values) || !values.length || !Array.from(values).every(Number.isFinite))
    throw new Error('samples requires a flat, nonempty values array of finite observations');
  if (checks !== undefined && typeof checks !== 'boolean' &&
      (!Array.isArray(checks) || checks.length !== values.length || !Array.from(checks).every(v => typeof v === 'boolean')))
    throw new Error('checks must be a boolean or one boolean per observation');
  return data;
}

export async function loadSamples(source, {cwd = process.cwd(), env, timeout = 120000} = {}) {
  let data;
  if (typeof source === 'function') data = await source();
  else if (typeof source === 'string') data = readJSON(path.resolve(cwd, source));
  else if (source.cmd != null) {
    const argv = source.cmd;
    if (!Array.isArray(argv) || !argv[0] || !argv.every(s => typeof s === 'string') || source.values != null)
      throw new Error('samples.cmd needs one argv array, not inline values');
    const stdout = execFileSync(argv[0], argv.slice(1), {
      cwd, env: {...process.env, ...env, BENCH:'1'}, encoding:'utf8', timeout, windowsHide:true,
      stdio:['ignore','pipe','pipe'], maxBuffer:64 * 1024 ** 2,
    });
    data = JSON.parse(stdout);
  } else data = source;
  return validateSamples(data);
}
