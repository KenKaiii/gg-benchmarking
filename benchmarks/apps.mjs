import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { makeDriver } from '../lib/runner.mjs';
import { closeChromes, findChrome } from '../lib/drivers/browser.mjs';
import { tmpDir } from '../lib/runtime.mjs';
import { sales } from './orders.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const platforms = ['web', 'electron', 'tauri', 'electrobun', 'playwright', 'api', 'cli'];

export function checkReport(result, version, expected) {
  assert.equal(result.version, version);
  assert.deepEqual(result.rows, expected.map(row => row.map((n, i) => i < 2 ? String(n) : (n / 100).toFixed(2))));
  assert.ok(Number.isFinite(result.ms) && result.ms > 0, 'Invalid frame timing');
}

export function checkExport(file, expected) {
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), expected, 'CSV differs');
}

export async function serve(db, bridge) {
  const html = readFileSync(join(here, 'report.html'), 'utf8') + (bridge ?
    `<script src="http://127.0.0.1:${Number(process.env.BENCH_PORT ?? 47615)}/client.js"></script>` : '');
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/') return res.writeHead(200, {'Content-Type':'text/html'}).end(html);
    const version = /^\/sales\/(before|after)$/.exec(req.url)?.[1];
    if (!version) return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type':'application/json', 'X-Version':version}).end(JSON.stringify(sales(db, version)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function prepare(page, version) {
  await page.evaluate(v => {
    document.querySelector('tbody').replaceChildren();
    document.querySelector('button').dataset.version = v;
    window.finished = null;
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
  }, version);
}

async function action(page) {
  await page.click('button');
  return page.evaluate(() => {
    if (!window.finished) throw Error('Click did not start a report');
    return window.finished;
  });
}

async function ui(platform, url, expected) {
  if (platform === 'playwright') {
    const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_DIR ?? 'playwright');
    const browser = await chromium.launch({executablePath:findChrome()});
    try {
      const page = await browser.newPage();
      await page.goto(url);
      return {
        async measure(version) {
          await prepare(page, version);
          const result = await action(page);
          checkReport(result, version, expected);
          return result.ms;
        },
        close: () => browser.close(),
      };
    } catch (err) {
      await browser.close();
      throw err;
    }
  }
  const kind = platform === 'web' ? 'browser' : platform === 'electron' ? 'electron' : 'webview';
  const env = {ENTRY_PORT:new URL(url).port};
  const options = {ready:'button'};
  if (kind === 'electron') {
    assert.ok(process.env.ELECTRON_EXE, 'Set ELECTRON_EXE to the Electron executable');
    env.ENTRY_DIR = tmpDir('sales-electron-');
    options.exe = process.env.ELECTRON_EXE;
    options.args = [join(here, 'desktop/electron.cjs')];
  } else if (kind === 'webview') {
    const key = `${platform.toUpperCase()}_CMD`;
    assert.ok(process.env[key], `Set ${key} to the desktop shell launch command`);
    options.cmd = process.env[key];
  }
  let loaded = false, version, ms;
  const driver = await makeDriver({kind, env, timeout:15_000,
    [kind]:{...options, action, async before(page) {
      if (kind === 'browser' && !loaded) await page.goto(url);
      loaded = true;
      await prepare(page, version);
    }},
    check(result) {
      checkReport(result, version, expected);
      ms = result.ms;
    },
  }, {dir:process.cwd()});
  return {
    async measure(side) {
      version = side;
      ms = undefined;
      const sample = await driver.run(0);
      assert.equal(sample.fail, null, sample.fail);
      assert.ok(ms > 0, 'Missing checked result');
      return ms;
    },
    close: () => driver.close(),
  };
}

export async function workload(platform, db, file, reference) {
  assert.ok(platforms.includes(platform), `Choose from ${platforms.join(', ')}`);
  if (platform === 'cli') {
    const dir = tmpDir('sales-csv-');
    let serial = 0;
    return {async measure(version) {
      const dest = join(dir, `${serial++}.csv`);
      const driver = await makeDriver({kind:'cmd', cmd:[process.execPath, join(here, 'export.mjs'), file, dest, version],
        check:() => checkExport(dest, reference.csv)});
      const sample = await driver.run(0);
      assert.equal(sample.fail, null, sample.fail);
      return sample.ms;
    }};
  }
  const server = await serve(db, platform === 'tauri' || platform === 'electrobun');
  const url = `http://127.0.0.1:${server.address().port}/`;
  let app;
  async function close() {
    try { await app?.close(); } finally {
      server.close();
      server.closeAllConnections();
      await closeChromes();
    }
  }
  if (platform === 'api') return {close, async measure(version) {
    const driver = await makeDriver({kind:'http', http:url + 'sales/' + version,
      check:out => assert.deepEqual(JSON.parse(out), reference.report)});
    const sample = await driver.run(0);
    assert.equal(sample.fail, null, sample.fail);
    return sample.ms;
  }};
  try {
    app = await ui(platform, url, reference.report);
    return {measure:app.measure, close};
  } catch (err) {
    await close();
    throw err;
  }
}
