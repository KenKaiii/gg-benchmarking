import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./bench.mjs', import.meta.url));
function browserProject(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-browser-'));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
  fs.writeFileSync(path.join(cwd, 'server.mjs'), `
    import http from 'node:http';
    import fs from 'node:fs';
    const server = http.createServer((req,res) => {
      res.setHeader('Content-Type','text/html');
      res.end('<input id="q"><output></output>');
    });
    server.listen(0,'127.0.0.1',()=>{
      fs.writeFileSync('address', 'http://127.0.0.1:'+server.address().port);
      console.log('listening');
    });
  `);
  fs.writeFileSync(path.join(cwd, 'bench.config.mjs'), `
    import fs from 'node:fs';
    const serve = {cmd:'node server.mjs',ready:/listening/};
    const text = 'abcdefghijklmno 1234567890 zyxwvutsrqponml';
    const scenario = (name,cold) => ({
      name, cold,
      browser:{
        viewport:{width:840,height:640},
        async before(p) {
          await p.goto(fs.readFileSync('address','utf8'));
          await p.eval(()=>{
            const input = document.querySelector('#q');
            window.events=[];
            for(const type of ['keydown','input','keyup']) input.addEventListener(type,e=>{
              window.events.push([e.type,e.data??e.key,e.isTrusted]);
            });
          });
          await p.type('#q',text);
          await p.keyboard.type('xy',{delay:2});
        },
        async action(p,ctx) {
          await p.keyboard.type('end');
          const result=await p.eval(()=>{
            const visits = Number(localStorage.visits||0);
            localStorage.visits = visits+1;
            return {visits, events:window.events, value:document.querySelector('#q').value, width:innerWidth, frame:typeof window.__benchStart};
          });
          if(ctx.i>=0 && result.visits!==(cold?0:ctx.i)) throw Error('unexpected context reuse');
          delete result.visits;
          ctx.mark('typed');
          return result;
        }
      },
      check:result=>{
        const full=text+'xyend';
        const events=[...full].flatMap(ch=>['keydown','input','keyup'].map(type=>[type,ch,true]));
        return result.value===full && result.width===840 && result.frame==='function' && JSON.stringify(result.events)===JSON.stringify(events);
      }
    });
    const cases=[scenario('cold',true),scenario('warm',false)];
    if(process.env.OWN_SERVER) cases[0].serve=serve;
    export default {serve:process.env.OWN_SERVER?null:serve,cases};
  `);
  return (args, env={}) => {
    const proc=spawnSync(process.execPath,[cli,...args,'--json','-n','3','--check'],{cwd,env:{...process.env,...env},encoding:'utf8',timeout:60000});
    assert.ifError(proc.error);
    assert.equal(proc.status,0,proc.stderr || proc.stdout);
    const {cases}=JSON.parse(proc.stdout);
    for(const c of cases){
      assert.equal(c.stats.n,3);
      assert.equal(c.check.pass,3);
      assert.equal(c.marks.typed.n,3);
      assert.equal(c.metrics.longtasks.n,3);
    }
    return cases;
  };
}

test('setup preserves trusted key events, fresh storage, viewport and profiling',t=>{
  const [cold]=browserProject(t)(['cold','-P'],{OWN_SERVER:'1'});
  assert.equal(cold.profile.runs,1);
});

test('A/B shares the ready server but never shares storage between cases',t=>{
  const [cold,warm]=browserProject(t)(['ab','cold','warm']);
  assert.equal(cold.outHash,warm.outHash);
});

test('agent times local page readiness and click to new content, not an already visible result', async t => {
  const {createServer}=await import('node:http');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'bench-agent-ui-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html');
    res.end(`<button id="go" onclick="document.querySelector('output').hidden=false">View</button><output hidden>Done</output>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url=`http://127.0.0.1:${server.address().port}/`;
  const run=(...args)=>promisify(execFile)(process.execPath,[cli,'agent',...args,'-n','2','--json'],{cwd,timeout:30000});
  for(const args of [['page',url,'#go'],['page',url,'output','#go'],['http',url]]){
    const {stdout}=await run(...args);
    const [r]=JSON.parse(stdout).cases;
    assert.equal(r.stats.n,2);
    if (r.kind==='browser') assert.equal(r.check.pass,2);
    else assert.equal(r.marks.headers.n,2);
  }
  await assert.rejects(run('page',url,'#go','#go'),err=>err.code===2 && /visible before the click/.test(err.stdout));
});

test('WebView keeps input order, reuses each reply and runs checked batches in one document', async t => {
  const {createServer}=await import('node:http');
  const {browserDriver,closeChromes}=await import('./lib/drivers/browser.mjs');
  const {webviewDriver}=await import('./lib/drivers/webview.mjs');
  const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<input value="draft"><input id="q"><button id="save">Save</button><output hidden></output>
      <script>
        window.events=[]; window.requests=[];
        const send=window.fetch;
        window.fetch=(url,init)=>{ requests.push(new URL(url).pathname); return send(url,init) };
        document.oninput=e=>events.push([e.target.value,e.isTrusted]);
        document.querySelector('button').onclick=()=>requestAnimationFrame(()=>{
          const out=document.querySelector('output');out.textContent=document.getElementById('q').value;out.hidden=false;
        });
      </script><script src="http://127.0.0.1:${port}/client.js"></script>`);
  });
  const listen=()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await listen();
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const oldPort=process.env.BENCH_PORT;
  process.env.BENCH_PORT=String(port);
  t.after(()=>{if(oldPort===undefined)delete process.env.BENCH_PORT;else process.env.BENCH_PORT=oldPort});
  const driver=await webviewDriver({timeout:5000,webview:{ready:'#q',async action(p){
    const start=await p.evaluate(()=>window.requests.length);
    assert.equal(await p.fill('input','α'),undefined);
    await p.locator('input').nth(1).fill('A');
    assert.equal(await p.type('#q','B',{delay:1}),undefined);
    await p.locator('#q').press('Backspace');
    const result=await p.batch(async (ui,value)=>{
      await ui.fill('#q',value);
      await ui.type('#q','!');
      await ui.press('#q','Backspace');
      await ui.click('#save');
      await ui.waitFor('output');
      return {events:window.events, text:document.querySelector('output').textContent};
    },'item "β"');
    const requests=await p.evaluate(()=>window.requests);
    assert.equal(requests.filter(x=>x==='/poll').length,1);
    assert.deepEqual(requests.slice(start),Array(6).fill('/result'));
    assert.equal(result.text,'item "β"');
    assert.deepEqual(result.events,['α','A','AB','A',result.text,result.text+'!',result.text].map(v=>[v,false]));
    await assert.rejects(p.batch('not a function'),/expects a page function/);
    await assert.rejects(p.batch(()=>true,1n),/BigInt/i);
    await assert.rejects(p.batch(async ui=>{await ui.waitFor('#missing',{timeout:25});await ui.fill('#q','wrong')}),/^Error: page: waitFor timed out after 25ms: #missing$/);
    assert.equal(await p.evaluate(()=>document.querySelector('#q').value),result.text);
    await assert.rejects(p.batch(()=>{location.reload();return new Promise(()=>{})}),/webview navigated/);
    await p.waitFor('#q');
    return p.evaluate(()=>document.querySelector('input').value);
  }},check:r=>r==='draft'},{});
  await listen();
  t.after(async()=>{await driver.close();await closeChromes();server.close()});
  const browser=await browserDriver({browser:{url:`http://127.0.0.1:${server.address().port}/`}});
  try {
    await browser.run(0,{});
    const sample=await driver.run(0,{hash:true});
    assert.ifError(sample.fail);
    assert.ok(sample.outHash);
  } finally {await browser.close()}
});
