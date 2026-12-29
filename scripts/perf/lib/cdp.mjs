// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Minimal Chrome DevTools Protocol client over Node's global WebSocket (Node 22), for the renderers
// (--remote-debugging-port) and the Electron main process (--inspect).

/* global fetch, WebSocket, setTimeout, clearTimeout */

const CallTimeoutMs = 30000;

export async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return res.json();
}

export function connect(wsUrl, { timeoutMs = CallTimeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 0;
    const pending = new Map();
    const listeners = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id != null && pending.has(d.id)) {
        const { done, timer } = pending.get(d.id);
        pending.delete(d.id);
        clearTimeout(timer);
        done(d);
        return;
      }
      for (const l of listeners) {
        l(d);
      }
    };
    const openTimer = setTimeout(() => {
      reject(new Error(`CDP connection to ${wsUrl} timed out`));
      ws.close();
    }, timeoutMs);
    ws.onerror = (e) => {
      clearTimeout(openTimer);
      reject(new Error(`CDP connection to ${wsUrl} failed: ${e.message ?? e.type}`));
    };
    ws.onclose = () => {
      for (const { done, timer } of pending.values()) {
        clearTimeout(timer);
        done({ error: { message: "connection closed" } });
      }
      pending.clear();
    };
    ws.onopen = () => {
      clearTimeout(openTimer);
      resolve({
        send(method, params = {}) {
          return new Promise((done) => {
            const id = ++nextId;
            const timer = setTimeout(() => {
              pending.delete(id);
              done({ error: { message: `${method} timed out` } });
            }, timeoutMs);
            pending.set(id, { done, timer });
            try {
              ws.send(JSON.stringify({ id, method, params }));
            } catch (e) {
              clearTimeout(timer);
              pending.delete(id);
              done({ error: { message: e.message } });
            }
          });
        },
        on(fn) {
          listeners.push(fn);
        },
        close() {
          ws.close();
        },
      });
    };
  });
}

// Evaluates an expression and returns its value; throws on an exception or a protocol error.
export async function evaluate(client, expression) {
  const r = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    includeCommandLineAPI: true,
    ...(client.uniqueContextId ? { uniqueContextId: client.uniqueContextId } : {}),
  });
  if (r.error) {
    throw new Error(r.error.message);
  }
  if (r.result?.exceptionDetails) {
    const ex = r.result.exceptionDetails;
    throw new Error(ex.exception?.description ?? ex.text);
  }
  return r.result?.result?.value;
}

// A page's JavaScript context can be replaced or torn down while the scenario talks to it (#895): the evaluation then
// fails without saying anything about the app. These errors are worth a retry on the page now on screen.
const ContextLostRe =
  /Cannot find context with specified id|Execution context was destroyed|Inspected target navigated or closed|Target closed|connection closed/;

export function isContextLost(e) {
  return ContextLostRe.test(String(e?.message ?? e));
}

// CDP refuses the evaluation before running anything: the expression had no effect.
export function neverRan(e) {
  return /Cannot find context with specified id/.test(String(e?.message ?? e));
}

// The Electron main process, through its Node inspector. `require` comes from the command-line API. `fetch` is for the
// tests: a real port they believe closed can be taken by another process meanwhile, which may never answer (#3054).
export async function connectMain(inspectPort, { fetch: get = fetch } = {}) {
  let targets;
  try {
    targets = await (await get(`http://127.0.0.1:${inspectPort}/json/list`)).json();
  } catch (e) {
    throw new Error(
      `the main-process inspector on port ${inspectPort} does not answer (${e.message}). A packaged build has ` +
        `--inspect off (the EnableNodeCliInspectArguments fuse, #1975): the dev build in node_modules/electron is ` +
        `driven through it, \`perf.mjs run --executable <app>\` measures a packaged app through its renderers, and ` +
        `scripts/moltenterm-qualify-packaged.mjs qualifies it.`
    );
  }
  if (!targets.length) {
    throw new Error("no main-process inspector target");
  }
  return pinDefaultContext(await connect(targets[0].webSocketDebuggerUrl));
}

// Pins a connection's evaluations to its default context. Electron's main process has a second, internal context;
// without a context id the inspector resolves one at each call, and on a loaded machine that failed with "Cannot find
// context with specified id" for seconds at a time (#895).
export async function pinDefaultContext(client) {
  const contexts = [];
  client.on((d) => {
    if (d.method === "Runtime.executionContextCreated") {
      contexts.push(d.params.context);
    }
  });
  const r = await client.send("Runtime.enable");
  await client.send("Runtime.disable");
  if (r.error) {
    client.close();
    throw new Error(r.error.message);
  }
  client.uniqueContextId = contexts.find((c) => c.auxData?.isDefault)?.uniqueId;
  return client;
}

// A tab view loads the app's page from the package: served by the app scheme (molten-app://app/index.html, #2847), a
// file (file://.../frontend/index.html) before.
export const TabViewUrl = /^molten-app:\/\/app\/index\.html|\/frontend\/index\.html/;

// What a tab view says of itself (#2857): its tab, its activity state (DS-PERF-008), its document's visibility and focus.
export const ViewStateExpr = `(() => ({
    tabId: globalThis.globalAtoms ? globalStore.get(globalAtoms.staticTabId) ?? null : null,
    state: globalThis.moltenTabActivity?.state() ?? null,
    visibility: document.visibilityState,
    focused: document.hasFocus() }))()`;

// Tab id shown on screen: the tab view at the window's origin with a non-zero width.
export const OnScreenTabIdExpr = `(() => { const { BaseWindow } = require("electron");
    return BaseWindow.getAllWindows().filter((w) => !w.isDestroyed()).flatMap((w) => w.contentView.children)
        .filter((c) => { const b = c.getBounds(); return b.x === 0 && b.y === 0 && b.width > 0; })
        .map((c) => c.waveTabId).filter(Boolean); })()`;

// Every web contents with its OS process, and the tab id of each tab view (asked to the page itself).
export const InventoryExpr = `(async () => { const { webContents, BaseWindow } = require("electron");
    const onScreen = new Set(BaseWindow.getAllWindows().filter((w) => !w.isDestroyed()).flatMap((w) => w.contentView.children)
        .filter((c) => { const b = c.getBounds(); return b.x === 0 && b.y === 0 && b.width > 0; }).map((c) => c.waveTabId));
    const out = [];
    for (const wc of webContents.getAllWebContents()) {
        if (wc.isDestroyed()) continue;
        const type = wc.getType(); const url = wc.getURL();
        const isTabView = type !== "webview" && /^molten-app:\\/\\/app\\/index\\.html|\\/frontend\\/index\\.html/.test(url);
        let tabId = null;
        if (isTabView) {
            tabId = await Promise.race([
                wc.executeJavaScript("globalThis.globalAtoms ? globalStore.get(globalAtoms.staticTabId) ?? null : null").catch(() => "__error"),
                new Promise((r) => setTimeout(() => r("__timeout"), 3000)),
            ]);
        }
        out.push({ id: wc.id, pid: wc.getOSProcessId(), type, isTabView, tabId, onScreen: tabId != null && onScreen.has(tabId), url: url.slice(0, 100) });
    }
    return out; })()`;

export async function pageForTab(port, tabId) {
  for (const t of (await listTargets(port)).filter((x) => x.type === "page")) {
    let c;
    try {
      c = await connect(t.webSocketDebuggerUrl, { timeoutMs: 5000 });
      const v = await evaluate(c, "globalThis.globalAtoms ? globalStore.get(globalAtoms.staticTabId) : null");
      if (v === tabId) {
        return c;
      }
    } catch {
      // a page that does not answer is not the one we want
    }
    c?.close();
  }
  throw new Error(`no page for tab ${tabId}`);
}

export async function visiblePage(port, main) {
  const ids = await evaluate(main, OnScreenTabIdExpr);
  if (!ids?.length) {
    throw new Error("no tab view on screen");
  }
  return pageForTab(port, ids[0]);
}
