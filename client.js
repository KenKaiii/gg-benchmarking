// bench webview client: lets `bench` drive and time this page from outside, for webviews that
// CDP can't reach (Tauri on macOS/Linux, Electrobun, WKWebView/WebKitGTK). Load it in dev builds only:
//   <script src="http://127.0.0.1:47615/client.js"></script>
// Served by the bench collector, which fills in the shared helpers below. Zero dependencies.
(() => {
  if (window.__benchClient) return;
  window.__benchClient = true;
  const base = (document.currentScript && new URL(document.currentScript.src).origin) || "http://127.0.0.1:47615";
  /*FRAME_SCRIPT*/;
  window.__benchH = window.__benchH || (/*PAGE_HELPERS*/ {});
  const H = window.__benchH;
  // rAF stops while the window is hidden or covered: never wait on it alone.
  const raf = () => new Promise((r) => (requestAnimationFrame(() => r()), setTimeout(r, 100)));
  const post = (p, body) => fetch(base + p, { method: "POST", body, headers: { "content-type": "text/plain" } });
  let mouse = null;

  // Synthetic input (no OS events here): the same event sequence a browser fires, in-page.
  const fire = (el, type, init, Ctor = MouseEvent) => el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true, view: window, ...init }));
  const ptr = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  async function clickAt(x, y, count = 1) {
    const el = document.elementFromPoint(x, y) || document.body;
    const init = { clientX: x, clientY: y, button: 0, detail: count };
    fire(el, "pointerdown", { ...init, pointerType: "mouse", isPrimary: true }, ptr);
    if (fire(el, "mousedown", { ...init, buttons: 1 })) {
      const f = el.closest("input,textarea,select,button,a,[tabindex],[contenteditable]");
      if (f && f.focus) f.focus();
    }
    fire(el, "pointerup", { ...init, pointerType: "mouse", isPrimary: true }, ptr);
    fire(el, "mouseup", init);
    for (let k = 1; k <= count; k++) fire(el, "click", { ...init, detail: k });
    if (count === 2) fire(el, "dblclick", { ...init, detail: 2 });
    mouse = { x, y };
  }
  const MODS = { Alt: "altKey", Control: "ctrlKey", Meta: "metaKey", Shift: "shiftKey" };
  const CODES = { Enter: 13, Tab: 9, Backspace: 8, Delete: 46, Escape: 27, " ": 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
  const keyInit = (key, mods) => {
    const up = key.length === 1 ? key.toUpperCase() : key;
    const code = /^[A-Z]$/.test(up) ? "Key" + up : /^\d$/.test(key) ? "Digit" + key : key === " " ? "Space" : key;
    const kc = CODES[key] || (key.length === 1 ? up.charCodeAt(0) : 0);
    return { key, code, keyCode: kc, which: kc, ...mods };
  };
  const editable = (el) => el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement);
  function insert(el, text, inputType = "insertText") {
    if (editable(el)) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const set = Object.getOwnPropertyDescriptor(proto, "value").set;
      let s = el.value.length;
      let e = s;
      try {
        if (el.selectionStart != null) [s, e] = [el.selectionStart, el.selectionEnd];
      } catch {}
      if (inputType === "deleteContentBackward" && s === e) s = Math.max(0, s - 1);
      // The prototype setter keeps React/Vue/Svelte value tracking in sync, like real typing.
      set.call(el, el.value.slice(0, s) + text + el.value.slice(e));
      try {
        el.setSelectionRange(s + text.length, s + text.length);
      } catch {}
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType, data: text || null }));
    } else if (el && el.isContentEditable) {
      document.execCommand(inputType === "deleteContentBackward" ? "delete" : "insertText", false, text);
    }
  }
  async function press(combo) {
    const parts = combo.split("+").filter(Boolean);
    const key = parts.pop() || "+";
    const mods = {};
    for (const m of parts) if (MODS[m]) mods[MODS[m]] = true;
    const el = document.activeElement || document.body;
    const init = keyInit(key === "Space" ? " " : key, mods);
    const go = fire(el, "keydown", init, KeyboardEvent);
    const printable = init.key.length === 1 && !mods.ctrlKey && !mods.metaKey && !mods.altKey;
    if (go && printable) {
      fire(el, "keypress", { ...init, charCode: init.key.charCodeAt(0) }, KeyboardEvent);
      insert(el, init.key);
    } else if (go && key === "Backspace") insert(el, "", "deleteContentBackward");
    else if (go && key === "Enter") {
      if (el instanceof HTMLTextAreaElement) insert(el, "\n", "insertLineBreak");
      else if (el.form && el.form.requestSubmit) el.form.requestSubmit();
      else if (el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement) el.click();
    }
    fire(el, "keyup", init, KeyboardEvent);
  }
  function scroller(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const o = getComputedStyle(n).overflowY + getComputedStyle(n).overflowX;
      if (/(auto|scroll)/.test(o) && (n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth)) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  const controls = {
    async focus(sel) {
      await H.point(sel, 10000);
      H.find(sel).focus();
    },
    async fill(sel, text) {
      await controls.focus(sel);
      const el = H.find(sel);
      if ("value" in el) el.value = "";
      else el.textContent = "";
      insert(document.activeElement, text);
    },
    async type(sel, text, { delay = 0 } = {}) {
      if (sel !== undefined) await controls.focus(sel);
      for (const ch of text) {
        await press(ch === "\n" ? "Enter" : ch);
        if (delay) await new Promise((r) => setTimeout(r, delay));
      }
    },
    async press(sel, key) {
      if (sel !== undefined) await controls.focus(sel);
      await press(key);
    },
    async click(sel, options = {}) {
      const p = await H.point(sel, options.timeout || 10000, options.force);
      await clickAt(p.x, p.y, options.clickCount || 1);
    },
    async waitFor(sel, { timeout = 30000 } = {}) {
      await H.until(() => H.visible(H.find(sel)), timeout, sel);
    },
  };
  const ops = {
    eval: (c) => (0, eval)(c.expr),
    batch: (c) => ops.eval({ expr: `(${c.fn})` })(controls, c.arg),
    click: (c) => controls.click(c.sel, c),
    async hover(c) {
      const p = await H.point(c.sel, c.timeout || 10000, c.force);
      const el = document.elementFromPoint(p.x, p.y) || document.body;
      for (const t of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) fire(el, t, { clientX: p.x, clientY: p.y, bubbles: !t.endsWith("enter") }, t.startsWith("pointer") ? ptr : MouseEvent);
      mouse = p;
    },
    mouseClick: (c) => clickAt(c.x, c.y, 1),
    mouseMove(c) {
      const el = document.elementFromPoint(c.x, c.y);
      if (el) fire(el, "mousemove", { clientX: c.x, clientY: c.y });
      mouse = { x: c.x, y: c.y };
    },
    focus: (c) => controls.focus(c.sel),
    fill: (c) => controls.fill(c.sel, c.text),
    type: (c) => controls.type(c.sel, c.text, c),
    press: (c) => controls.press(c.sel, c.key),
    insertText: (c) => insert(document.activeElement, c.text),
    async wheel(c) {
      const p = c.sel ? await H.point(c.sel, 10000) : mouse || { x: innerWidth / 2, y: innerHeight / 2 };
      const el = document.elementFromPoint(p.x, p.y) || document.body;
      if (fire(el, "wheel", { clientX: p.x, clientY: p.y, deltaX: c.dx, deltaY: c.dy, deltaMode: 0 }, WheelEvent)) scroller(el).scrollBy(c.dx, c.dy);
      mouse = p;
      await raf();
    },
    goto(c) {
      setTimeout(() => (location.href = c.url));
      return true;
    },
    reload() {
      setTimeout(() => location.reload());
      return true;
    },
  };

  async function loop(id) {
    let body;
    for (;;) {
      let cmd;
      try {
        const pending = body;
        body = undefined;
        const r = pending
          ? await post("/result?next", pending)
          : await fetch(base + "/poll?id=" + id, { cache: "no-store" });
        if (r.status === 410) return;
        if (r.status !== 200) continue;
        cmd = await r.json();
      } catch {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      let msg;
      try {
        let v = ops[cmd.op](cmd);
        if (v && typeof v.then === "function") v = await v;
        msg = { id, cmd: cmd.id, value: v === undefined ? null : v };
      } catch (e) {
        msg = { id, cmd: cmd.id, error: String((e && e.message) || e) };
      }
      try {
        body = JSON.stringify(msg);
      } catch {
        body = JSON.stringify({ id, cmd: cmd.id, error: "result is not JSON-serializable (return plain data, not DOM nodes)" });
      }
    }
  }
  post("/hello", JSON.stringify({ href: location.href, ua: navigator.userAgent, at: performance.now() }))
    .then((r) => r.json())
    .then((r) => loop(r.id))
    .catch(() => {});
})();
