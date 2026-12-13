// A small client for WebKitGTK's remote inspector (TASK-094), so harness scripts can read the desktop app's DOM instead
// of only pixels. The app's webview is inspectable when the app is a debug build (wry turns WebKit's developer extras on
// with `debug_assertions`) and runs with `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port>`: WebKit then serves an index
// page of targets and a WebSocket per target. Protocol (verified in the spec's Reality check): every page command goes
// wrapped in `Target.sendMessageToTarget`, answers and events come back in `Target.dispatchMessageFromTarget`; Radica's
// DOM lives in a child frame of the Freenet gateway shell, so commands run in that frame's execution context.
// No npm dependency: Node's global fetch and WebSocket (Node ≥ 22).
import { parseInspectorIndex, pickRadicaContext, pickTarget, unwrapFromTarget, wrapForTarget, flattenFrames } from "./harness-lib.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY_RE = /\/v1\/contract\/web\/([1-9A-HJ-NP-Za-km-z]{32,64})\//;

export class InspectorError extends Error {}

/** The targets the inspector on `port` lists now (`[]` while the index answers with none). Throws when nothing answers. */
export async function listTargets(port, timeoutMs = 3000) {
  const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new InspectorError(`the inspector on 127.0.0.1:${port} answered ${res.status}`);
  return parseInspectorIndex(await res.text());
}

/** Connect to the inspector on 127.0.0.1:`port` and select Radica's frame. `radicaUrl`: the testnet contract URL (picks
 *  the target and the frame; without it the first non-call target and its main frame). `call: true` (TASK-095 core-10):
 *  the app's call window instead (its `call.html` target, `pickTarget(…, { call: true })`; one frame, no Radica key),
 *  e.g. `connectInspector(port, { call: true })`. `timeoutMs`: how long to wait for the index to list a target (the
 *  webview may still be starting) and the default for every command.
 *  Returns `{ eval, text, exists, waitFor, rect, frames, target, close, send, isClosed }` (`isClosed()`: the connection
 *  ended, e.g. the call window closed; connect again for the next one). */
export async function connectInspector(port, { radicaUrl = null, call = false, timeoutMs = 30_000 } = {}) {
  const radicaKey = call ? null : (KEY_RE.exec(String(radicaUrl ?? ""))?.[1] ?? null);

  // 1. the index: wait until it answers and lists a target
  const until = Date.now() + timeoutMs;
  let target = null;
  let lastErr = null;
  let listed = false;
  while (Date.now() < until) {
    try {
      const targets = await listTargets(port);
      listed = true;
      target = pickTarget(targets, radicaUrl, { call });
      if (target) break;
    } catch (e) {
      lastErr = e;
    }
    await sleep(300);
  }
  if (!target)
    throw new InspectorError(
      listed && call
        ? `no call window target on 127.0.0.1:${port} within ${timeoutMs} ms (is a call window open?)`
        : listed
        ? `no inspectable target on 127.0.0.1:${port} (debug build needed: release builds turn WebKit's developer extras off)`
        : `the WebKit inspector does not answer on 127.0.0.1:${port} (${lastErr?.cause?.code ?? lastErr?.message ?? "no answer"}); is the app a debug build started with WEBKIT_INSPECTOR_HTTP_SERVER?`
    );

  // 2. the WebSocket
  const ws = new WebSocket(`ws://127.0.0.1:${port}${target.socket}`);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new InspectorError(`the inspector WebSocket ${target.socket} did not open within 10 s`)), 10_000);
    ws.addEventListener("open", () => (clearTimeout(t), resolve()), { once: true });
    ws.addEventListener("error", () => (clearTimeout(t), reject(new InspectorError(`the inspector WebSocket ${target.socket} failed to open`))), { once: true });
  });

  let nextId = 1;
  let closed = false;
  let pageId = null; // the page target's id (Target.targetCreated), changes when WebKit swaps processes
  let contexts = [];
  let tree = null;
  let treeStale = true;
  const pending = new Map(); // id → { resolve, reject, timer }
  let pageReady; // resolves once a page target is known
  let onPage = null;
  const resetPageReady = () => (pageReady = new Promise((r) => (onPage = r)));
  resetPageReady();

  const failAll = (why) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new InspectorError(why));
      pending.delete(id);
    }
  };

  const settle = (msg) => {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new InspectorError(`${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
    else p.resolve(msg.result ?? {});
  };

  const raw = (method, params, ms = timeoutMs) => {
    if (closed) return Promise.reject(new InspectorError("inspector closed"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new InspectorError(`${method} got no answer within ${ms} ms`));
      }, ms);
      pending.set(id, { resolve, reject, timer, method });
      ws.send(JSON.stringify(method.startsWith("Target.") ? { id, method, params } : wrapForTarget(pageId, id, method, params)));
    });
  };

  /** A page command (wrapped for the current page target). */
  const send = async (method, params = {}, ms = timeoutMs) => {
    if (!pageId) {
      let timer;
      const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new InspectorError(`no page target announced within ${ms} ms`)), ms)));
      try {
        await Promise.race([pageReady, late]);
      } finally {
        clearTimeout(timer);
      }
    }
    return raw(method, params, ms);
  };

  const attachPage = async (id) => {
    pageId = id;
    contexts = [];
    treeStale = true;
    onPage();
    // the enables answer with the existing contexts (executionContextCreated per frame)
    await Promise.all([raw("Runtime.enable", {}), raw("Page.enable", {})]).catch(() => {});
  };

  const handleEvent = (msg) => {
    switch (msg.method) {
      case "Runtime.executionContextCreated":
        contexts = contexts.filter((c) => c.id !== msg.params.context.id).concat(msg.params.context);
        break;
      case "Page.frameNavigated":
        contexts = contexts.filter((c) => c.frameId !== msg.params.frame?.id);
        treeStale = true;
        break;
      case "Page.frameDetached":
        contexts = contexts.filter((c) => c.frameId !== msg.params.frameId);
        treeStale = true;
        break;
    }
  };

  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
    } catch {
      return;
    }
    const inner = unwrapFromTarget(msg);
    if (inner) {
      if (msg.params.targetId && pageId && msg.params.targetId !== pageId) return; // a provisional target's chatter
      if (inner.id !== undefined) settle(inner);
      else handleEvent(inner);
      return;
    }
    if (msg.id !== undefined) {
      // the outer ack of a wrapped command: only an error counts (the inner reply settles it otherwise)
      if (msg.error) settle(msg);
      else if (pending.get(msg.id)?.method?.startsWith("Target.")) settle(msg);
      return;
    }
    const info = msg.params?.targetInfo;
    if (msg.method === "Target.targetCreated" && info?.type === "page" && !info.isProvisional && !pageId) {
      if (info.isPaused) void raw("Target.resume", { targetId: info.targetId }).catch(() => {});
      void attachPage(info.targetId);
    } else if (msg.method === "Target.didCommitProvisionalTarget" && (msg.params.oldTargetId === pageId || !pageId)) {
      failAll("the page target changed (process swap): retry");
      void attachPage(msg.params.newTargetId);
    } else if (msg.method === "Target.targetDestroyed" && msg.params.targetId === pageId) {
      pageId = null;
      contexts = [];
      resetPageReady();
      // a call window's page never comes back on this socket (its window closed): end the client so the harness
      // connects again to the next call window instead of waiting out a timeout
      if (call) {
        failAll("the call window closed");
        close();
      }
    }
  });
  ws.addEventListener("close", () => {
    closed = true;
    failAll("the inspector connection closed (the app quit?)");
  });

  const refreshTree = async () => {
    if (!treeStale && tree) return tree;
    tree = await send("Page.getResourceTree", {});
    treeStale = false;
    return tree;
  };

  /** The Radica context now: re-picked on every call (navigation replaces contexts). Waits up to `ms` for one. */
  const radicaContext = async (ms = timeoutMs) => {
    const end = Date.now() + ms;
    for (;;) {
      try {
        const t = await refreshTree();
        const c = pickRadicaContext(contexts, t, radicaKey);
        if (c) return c;
      } catch (e) {
        if (Date.now() >= end) throw e;
      }
      if (Date.now() >= end) throw new InspectorError(`no execution context for Radica's frame within ${ms} ms (frames: ${JSON.stringify(flattenFrames(tree).map((f) => f.url))})`);
      treeStale = true;
      await sleep(200);
    }
  };

  const evalIn = async (contextId, expression, ms) => {
    const r = await send("Runtime.evaluate", { expression, contextId, returnByValue: true, doNotPauseOnExceptionsAndMuteConsole: true }, ms);
    if (r.wasThrown) throw new InspectorError(`page threw: ${r.result?.description ?? JSON.stringify(r.result)}`);
    return r.result?.type === "undefined" ? undefined : r.result?.value;
  };

  /** Evaluate `expression` in Radica's frame; the value, JSON-serialised by WebKit. Retries once when the context went
   *  away under it (a navigation between picking and evaluating). */
  const evaluate = async (expression, { timeoutMs: ms = timeoutMs } = {}) => {
    for (let attempt = 1; ; attempt++) {
      const ctx = await radicaContext(ms);
      try {
        return await evalIn(ctx.id, expression, ms);
      } catch (e) {
        const gone = /context|target changed|not found/i.test(String(e?.message));
        if (attempt >= 2 || !gone || e?.message?.startsWith("page threw")) throw e;
        contexts = contexts.filter((c) => c.id !== ctx.id);
        treeStale = true;
      }
    }
  };

  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const text = (sel, o) => evaluate(`(() => { const e = ${q(sel)}; return e ? e.textContent : null; })()`, o);
  const exists = async (sel, o) => (await evaluate(`!!${q(sel)}`, o)) === true;
  const waitFor = async (sel, { timeoutMs: ms = timeoutMs, intervalMs = 250 } = {}) => {
    const end = Date.now() + ms;
    let last = null;
    while (Date.now() < end) {
      try {
        if (await exists(sel, { timeoutMs: Math.max(1000, end - Date.now()) })) return true;
      } catch (e) {
        last = e;
      }
      await sleep(intervalMs);
    }
    throw new InspectorError(`selector ${sel} did not appear within ${ms} ms${last ? ` (last error: ${last.message})` : ""}`);
  };

  /** The element's rect in window pixels: its rect in Radica's frame plus each enclosing iframe's content offset, times
   *  the top document's devicePixelRatio. Null when nothing matches. */
  const rect = async (sel, { timeoutMs: ms = timeoutMs } = {}) => {
    const ctx = await radicaContext(ms);
    const r = await evalIn(ctx.id, `(() => { const e = ${q(sel)}; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; })()`, ms);
    if (!r) return null;
    const frames = flattenFrames(tree);
    let frame = frames.find((f) => f.id === ctx.frameId);
    let dx = 0;
    let dy = 0;
    while (frame && frame.parentId) {
      const parent = frames.find((f) => f.id === frame.parentId);
      const pctx = parent && pickRadicaContext(contexts, { frame: { id: parent.id, url: parent.url } }, null);
      if (!pctx) throw new InspectorError(`no execution context for the frame around Radica (${parent?.url ?? frame.parentId})`);
      const off = await evalIn(
        pctx.id,
        `(() => { const want = ${JSON.stringify(frame.url.replace(/#.*$/, ""))}; const fs = [...document.querySelectorAll("iframe, frame")];
          const f = fs.find((x) => { try { return new URL(x.src, location.href).href.replace(/#.*$/, "") === want; } catch { return false; } }) ?? (fs.length === 1 ? fs[0] : null);
          if (!f) return null; const b = f.getBoundingClientRect(); return { x: b.left + f.clientLeft, y: b.top + f.clientTop, n: fs.length }; })()`,
        ms
      );
      if (!off) throw new InspectorError(`cannot find Radica's iframe in ${parent.url}`);
      dx += off.x;
      dy += off.y;
      frame = parent;
    }
    const top = frames.find((f) => f.depth === 0);
    const tctx = top && pickRadicaContext(contexts, { frame: { id: top.id, url: top.url } }, null);
    const dpr = (tctx && (await evalIn(tctx.id, "window.devicePixelRatio", ms))) || 1;
    return { x: (r.x + dx) * dpr, y: (r.y + dy) * dpr, width: r.width * dpr, height: r.height * dpr };
  };

  /** The frames now, with the one Radica commands run in marked (`radica: true`): to see the gateway shell's layout. */
  const frames = async () => {
    treeStale = true;
    const t = await refreshTree();
    const c = pickRadicaContext(contexts, t, radicaKey);
    return flattenFrames(t).map((f) => ({ ...f, contexts: contexts.filter((x) => x.frameId === f.id).map((x) => ({ id: x.id, type: x.type, name: x.name })), radica: !!c && c.frameId === f.id }));
  };

  const close = () => {
    if (closed) return;
    closed = true;
    failAll("inspector closed");
    try {
      ws.close();
    } catch {}
  };

  return { eval: evaluate, text, exists, waitFor, rect, frames, target, close, send, isClosed: () => closed };
}
