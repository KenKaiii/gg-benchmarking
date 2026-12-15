import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { summarizeProfiles } from './lib/profile/summary.mjs';

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const cli = fileURLToPath(new URL(manifest.bin.bench, import.meta.url));

test('npm entry point reads its version locally and takes cases from the caller', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'bench cli '));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], {cwd, encoding:'utf8', timeout:15000});
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  writeFileSync(join(cwd, 'package.json'), '{"version":"9.9.9"}');
  writeFileSync(join(cwd, 'bench.config.mjs'), `export default {cases:[{name:'caller',samples:'input.json'}]}`);
  writeFileSync(join(cwd, 'input.json'), JSON.stringify({metric:'size', unit:'bytes', target:'fixture', direction:'lower', values:[17]}));
  assert.equal(run('--version'), manifest.version);
  assert.match(run('--help'), /bench doctor/);
  assert.match(run('list'), /caller/);
  assert.equal(JSON.parse(run('run','caller','--no-compare','--json')).cases[0].stats.p50,17);
  assert.equal(JSON.parse(run('show','--json')).cases[0].name,'caller');
});

test('profiles exclude the modular runner but keep project files of the same name', () => {
  const cwd = join(tmpdir(), 'bench-profile-project');
  const project = join(cwd, 'lib', 'runner.mjs');
  const urls = [cli, new URL('./lib/runner.mjs',import.meta.url).href,
    fileURLToPath(new URL('./lib/drivers/function.mjs',import.meta.url)),project];
  const nodes = urls.map((url,id)=>({id,callFrame:{url,functionName:'work',lineNumber:0,columnNumber:0},children:id<3?[id+1]:[]}));
  const result = summarizeProfiles([{nodes,samples:[0,1,2,3],timeDeltas:[0,100,100,100,100]}],cwd);
  assert.equal(result.self.length,1);
  assert.equal(result.self[0].pct,25);
  assert.ok(result.self[0].loc.endsWith('runner.mjs:1'));
});

test('the skill and mobile recipe work outside GG Coder from the calling project', t => {
  const home = mkdtempSync(join(tmpdir(), 'bench agent home '));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  const recipe = readFileSync(new URL('./recipes.md', import.meta.url), 'utf8')
    .split('## Android and iPhone')[1].split('```js')[1].split('```')[0];
  writeFileSync(join(cwd, 'bench.config.mjs'), recipe);
  for (const agent of ['.agents', '.claude']) {
    const skill = join(home, agent, 'skills', 'bench');
    mkdirSync(skill, {recursive:true});
    for (const file of ['package.json', 'bench.mjs', 'lib', 'mobile.mjs', 'samples.mjs', 'SKILL.md', 'recipes.md', 'client.js']) {
      cpSync(new URL(file, import.meta.url), join(skill, file), {recursive:true});
    }
    const run = command => {
      const proc = spawnSync(process.execPath, [join(skill, 'bench.mjs'), command], {
        cwd, env:{...process.env, HOME:home, USERPROFILE:home}, encoding:'utf8', timeout:10000,
      });
      assert.ifError(proc.error);
      assert.equal(proc.status, 0, proc.stderr);
      return proc.stdout;
    };
    assert.match(run('agent'), /bench\.config\.mjs: agent run/);
    assert.match(run('list'), /android-first-frame\s+samples/);
  }
});
