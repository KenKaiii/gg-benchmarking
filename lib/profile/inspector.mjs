import { cdpConnect } from "../drivers/cdp.mjs";

// Attaches to every "Debugger listening" URL a process tree prints; profiles only between start() and stop().
export function nodeInspectors({ brk = false } = {}) {
  const sessions = [];
  const attaching = [];
  let active = false;
  let done = [];
  const begin = async (sess) => {
    if (sess.on || sess.closed) return;
    sess.on = true;
    await sess.conn.send("Profiler.start").catch(() => (sess.on = false));
  };
  const end = async (sess) => {
    if (!sess.on) return;
    sess.on = false;
    try {
      done.push((await sess.conn.send("Profiler.stop")).profile);
    } catch {}
  };
  const attach = async (url) => {
    try {
      const conn = await cdpConnect(url);
      const sess = { conn, on: false, closed: false };
      sessions.push(sess);
      // A process that ends while attached waits for us to disconnect: take its profile and let it go.
      conn.on("NodeRuntime.waitingForDisconnect", async () => {
        await end(sess);
        sess.closed = true;
        conn.close();
      });
      await conn.send("NodeRuntime.notifyWhenWaitingForDisconnect", { enabled: true }).catch(() => {});
      await conn.send("Profiler.enable");
      await conn.send("Profiler.setSamplingInterval", { interval: 200 });
      if (active) await begin(sess);
      if (brk) await conn.send("Runtime.runIfWaitingForDebugger");
    } catch {}
  };
  return {
    flag: brk ? "--inspect-brk=127.0.0.1:0" : "--inspect=127.0.0.1:0",
    get count() {
      return sessions.length;
    },
    onLine(line) {
      const m = line.match(/Debugger listening on (ws:\/\/\S+)/);
      if (m) attaching.push(attach(m[1]));
      return !!m || /^For help, see: https:\/\/nodejs\.org|^Debugger attached\.|^Waiting for the debugger to disconnect/.test(line);
    },
    async start() {
      await Promise.all(attaching);
      active = true;
      done = [];
      await Promise.all(sessions.map(begin));
    },
    async stop() {
      await Promise.all(attaching);
      active = false;
      await Promise.all(sessions.map(end));
      const out = done;
      done = [];
      return out;
    },
    close() {
      for (const s of sessions) {
        s.closed = true;
        s.conn.close();
      }
    },
  };
}
