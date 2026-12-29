// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The harness against a packaged build (#2856, `perf.mjs run --executable`). A packaged app has the main process's
// `--inspect` off (#1975), so everything the dev driver reads from Electron main is read here from the renderers
// instead, through the remote debugging port a test profile opens (#2057):
//   - which tab view is on screen: each tab view says it itself (the tab activity model, `moltenTabActivity.state()`);
//   - which operating-system process runs which page: CDP's `SystemInfo.getProcessInfo` lists the processes with their
//     cumulative CPU time, and the process tree says which of them are renderers. A page is told apart by burning a
//     few hundred milliseconds in it and seeing whose CPU time moved (a new page and a new renderer, alone, need no
//     burn);
//   - the workspace operations' timing: a poll of the pages replaces the main process's 4 ms poll, so the latencies
//     of a packaged run compare with other packaged runs, not with the dev build's.
// What only the main process can do (minimise the window, take the focus) is not done: the minimised idle state is not
// measured, and the window keeps the virtual focus of the background test mode.

/* global fetch, setTimeout */

import fs from "node:fs";
import path from "node:path";
import { connect, evaluate, listTargets, TabViewUrl, ViewStateExpr } from "./cdp.mjs";
import { processKind, snapshot } from "./procs.mjs";
import { Driver } from "./workspace.mjs";

export { TabViewUrl };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A page that does not answer must not hold a poll or an inventory for the 30 s of a default call.
const PageCallTimeoutMs = 8000;
// The poll that replaces the main process's: each round asks every tab view whether it shows.
const PollMs = 20;
const MaxPollLog = 2000;
// How long a page burns its renderer to be told apart, and how much of it must show in a process's CPU time.
const BurnMs = 300;
const MinBurnShare = 0.5;
// A renderer whose CPU time moved more than this share of the winner's is not told apart from it.
const MaxRunnerUpShare = 0.5;

const UnsupportedMain =
  "this needs the Electron main process's inspector, which a packaged build has off (the EnableNodeCliInspectArguments " +
  "fuse, #1975): the packaged driver reads the renderers instead";

// The executable inside a macOS app, or the path itself.
export function executableOf(target) {
  if (!target.endsWith(".app")) {
    return target;
  }
  const dir = path.join(target, "Contents", "MacOS");
  const names = fs.readdirSync(dir);
  if (names.length !== 1) {
    throw new Error(`${dir} holds ${names.length} files, expected the one executable`);
  }
  return path.join(dir, names[0]);
}

// What the report says of the build it measured: its app folder and version, read from files only (never run).
export function packagedAppInfo(executable) {
  const info = { executable, bundle: null, version: null };
  const contents = path.dirname(path.dirname(executable));
  if (path.basename(path.dirname(executable)) === "MacOS" && path.basename(contents) === "Contents") {
    info.bundle = path.dirname(contents);
    try {
      const plist = fs.readFileSync(path.join(contents, "Info.plist"), "utf8");
      info.version = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? null;
    } catch {
      // a build without a readable plist is still measured
    }
  }
  return info;
}

// The environment a packaged run gets on top of the instance's own: a home of its own in the root, so that nothing the
// app or an agent integration reads or writes of "~" is the developer's (their agents' folders included), and no
// configuration folder named by the harness's own shell.
export function isolatedEnv(root) {
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CODEX_HOME: path.join(home, ".codex"),
  };
}

// Whether a tab view's own activity state says it is shown (active, or visible in an unfocused window).
export function isOnScreenState(state) {
  return state === "active" || state === "visible";
}

// The tab ids the rows say are on screen, in a stable order.
export function onScreenIds(rows) {
  return rows
    .filter((r) => r.isTabView && r.tabId != null && isOnScreenState(r.state))
    .map((r) => r.tabId)
    .sort();
}

const ProbeExpr = ViewStateExpr;

const burnExpr = (ms) =>
  `(() => { const end = performance.now() + ${ms}; while (performance.now() < end) {} return 1; })()`;

// The pages the browser lists, each with a lazily opened connection of its own that the poll and the inventory keep.
export class PageHub {
  port;
  entries = new Map();
  list;
  open;

  constructor(port, { list = listTargets, open = connect } = {}) {
    this.port = port;
    this.list = list;
    this.open = open;
  }

  // The pages and webviews now listed; the entries of those that went away are closed.
  async refresh() {
    const targets = (await this.list(this.port)).filter((t) => t.type === "page" || t.type === "webview");
    const ids = new Set(targets.map((t) => t.id));
    for (const [id, entry] of [...this.entries]) {
      if (!ids.has(id)) {
        entry.client?.close();
        this.entries.delete(id);
      }
    }
    for (const t of targets) {
      const entry = this.entries.get(t.id);
      if (entry) {
        entry.target = t;
      } else {
        this.entries.set(t.id, { target: t, client: null });
      }
    }
    return targets;
  }

  async clientOf(id) {
    const entry = this.entries.get(id);
    if (!entry) {
      throw new Error(`no page ${id}`);
    }
    entry.client ??= await this.open(entry.target.webSocketDebuggerUrl, { timeoutMs: PageCallTimeoutMs });
    return entry.client;
  }

  forget(id) {
    const entry = this.entries.get(id);
    entry?.client?.close();
    if (entry) {
      entry.client = null;
    }
  }

  async evalOn(id, expression) {
    try {
      return await evaluate(await this.clientOf(id), expression);
    } catch (e) {
      this.forget(id);
      throw e;
    }
  }

  // Every page and webview, with what each tab view says of itself: its tab, its activity state, its focus. A page that
  // does not answer is a row with an error.
  async probeAll() {
    const targets = await this.refresh();
    return Promise.all(
      targets.map(async (t) => {
        const row = {
          id: t.id,
          type: t.type,
          url: t.url ?? "",
          isTabView: t.type === "page" && TabViewUrl.test(t.url ?? ""),
          target: t,
          tabId: null,
          state: null,
          focused: false,
        };
        if (!row.isTabView) {
          return row;
        }
        try {
          Object.assign(row, await this.evalOn(t.id, ProbeExpr));
        } catch (e) {
          row.error = /timed out/.test(e.message) ? "__timeout" : "__error";
        }
        return row;
      })
    );
  }

  async probeApp() {
    return (await this.probeAll()).filter((r) => r.isTabView);
  }

  close() {
    for (const entry of this.entries.values()) {
      entry.client?.close();
    }
    this.entries.clear();
  }
}

// Which renderer process runs which page, from the processes' CPU time (`SystemInfo.getProcessInfo`).
// The page that burned is the one whose renderer's CPU time moved by about the burn, and only that one's.
export function pickBurned(before, after, burnS, candidates) {
  const first = new Map(before.map((p) => [p.id, p.cpuTime]));
  const rows = after
    .filter((p) => candidates.includes(p.id) && first.has(p.id))
    .map((p) => ({ pid: p.id, delta: p.cpuTime - first.get(p.id) }))
    .sort((a, b) => b.delta - a.delta);
  const [best, runnerUp] = rows;
  if (!best || best.delta < burnS * MinBurnShare) {
    return null;
  }
  if (runnerUp && runnerUp.delta > best.delta * MaxRunnerUpShare) {
    return null;
  }
  return best.pid;
}

// A process of the list is a renderer when the process tree says so (its command line has --type=renderer); without a
// tree, when CDP names it so.
export function rendererPids(info, kindOf) {
  return info
    .filter((p) => {
      const kind = kindOf?.(p.id);
      return kind != null ? kind === "renderer" : /render|tab/i.test(String(p.type));
    })
    .map((p) => p.id);
}

export class RendererAttribution {
  pids = new Map();
  processInfo;
  burn;
  burnMs;

  // processInfo() lists {type, id, cpuTime} of every process; burn(pageId, ms) keeps that page's renderer busy.
  constructor({ processInfo, burn, burnMs = BurnMs }) {
    this.processInfo = processInfo;
    this.burn = burn;
    this.burnMs = burnMs;
  }

  // The renderer process of each page id, null for a page that could not be told apart. kindOf(pid) names a process by
  // the process tree ("renderer", "gpu", ...), or null when it is not in it.
  async resolve(ids, kindOf) {
    for (const id of [...this.pids.keys()]) {
      if (!ids.includes(id)) {
        this.pids.delete(id);
      }
    }
    let todo = ids.filter((id) => !this.pids.has(id));
    const rtn = new Map(ids.map((id) => [id, this.pids.get(id) ?? null]));
    if (!todo.length) {
      return rtn;
    }
    const renderers = rendererPids(await this.processInfo(), kindOf);
    while (todo.length) {
      const claimed = new Set(this.pids.values());
      const free = renderers.filter((p) => !claimed.has(p));
      const [id] = todo;
      todo = todo.slice(1);
      // The one page without a renderer and the one renderer without a page belong together.
      if (todo.length === 0 && free.length === 1) {
        this.assign(rtn, id, free[0]);
        break;
      }
      this.assign(rtn, id, await this.measure(id, renderers));
    }
    return rtn;
  }

  assign(rtn, id, pid) {
    if (pid != null) {
      this.pids.set(id, pid);
      rtn.set(id, pid);
    }
  }

  async measure(id, renderers) {
    try {
      const before = await this.processInfo();
      await this.burn(id, this.burnMs);
      return pickBurned(before, await this.processInfo(), this.burnMs / 1000, renderers);
    } catch {
      return null;
    }
  }
}

// The browser target's connection: the process list and nothing else.
async function openBrowser(port) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  return connect(version.webSocketDebuggerUrl, { timeoutMs: PageCallTimeoutMs });
}

export class PackagedDriver extends Driver {
  // The window cannot be minimised from a page.
  canMinimise = false;
  // Nor focused, blurred or hidden: the window states are driven from outside (window-os.mjs).
  drivesWindow = false;
  hub = null;
  browser = null;
  attribution = null;
  screen = [];
  polling = null;
  pollStop = false;
  deps;

  // `deps` replace what talks to the app (the page hub, the browser connection, the process tree): a test's fakes.
  constructor(inst, deps = {}) {
    super(inst);
    this.deps = {
      makeHub: (port) => new PageHub(port),
      openBrowser,
      open: connect,
      processTree: snapshot,
      ...deps,
    };
  }

  async attach() {
    this.screen = [];
    this.polling = null;
    this.pollStop = false;
    this.hub = this.deps.makeHub(this.inst.port);
    try {
      await this.hub.refresh();
    } catch (e) {
      throw new Error(
        `the page debugging port ${this.inst.port} does not answer (${e.message}). A packaged build opens it only on a ` +
          `test profile (#2057), which the harness's instance is; see ${this.inst.root}/electron-${this.inst.launches}.out`
      );
    }
    this.browser = await this.deps.openBrowser(this.inst.port);
    this.attribution = new RendererAttribution({
      processInfo: async () => {
        const r = await this.browser.send("SystemInfo.getProcessInfo");
        if (r.error || !r.result?.processInfo) {
          throw new Error(r.error?.message ?? "SystemInfo.getProcessInfo answered nothing");
        }
        return r.result.processInfo;
      },
      burn: (id, ms) => this.hub.evalOn(id, burnExpr(ms)),
    });
  }

  detach() {
    this.pollStop = true;
    this.polling = null;
    this.hub?.close();
    this.hub = null;
    this.browser?.close();
    this.browser = null;
  }

  mainEval() {
    throw new Error(UnsupportedMain);
  }

  async page(timeoutMs = 10000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const on = (await this.hub.probeApp()).find((r) => r.tabId != null && isOnScreenState(r.state));
      if (on) {
        return this.deps.open(on.target.webSocketDebuggerUrl);
      }
      if (Date.now() > end) {
        throw new Error("no tab view on screen");
      }
      await sleep(250);
    }
  }

  async onScreen() {
    return onScreenIds(await this.hub.probeApp());
  }

  startPoll() {
    if (!this.polling) {
      this.pollStop = false;
      this.polling = this.pollLoop();
    }
    return Promise.resolve(1);
  }

  async stopPoll() {
    this.pollStop = true;
    await this.polling;
    this.polling = null;
    return 1;
  }

  async pollLoop() {
    let last = null;
    while (!this.pollStop) {
      const rows = await this.hub?.probeApp().catch(() => null);
      if (rows) {
        const on = onScreenIds(rows).join(",");
        if (on !== last) {
          this.screen.push([Date.now(), on]);
          last = on;
          if (this.screen.length > MaxPollLog) {
            this.screen.splice(0, MaxPollLog / 2);
          }
        }
      }
      await sleep(PollMs);
    }
  }

  async screenLog(sinceMs) {
    return this.screen.filter((e) => e[0] >= sinceMs);
  }

  // Every page and webview: its operating-system process, and for a tab view its tab and whether it is on screen.
  async inventory() {
    const rows = await this.hub.probeAll();
    const tree = this.deps.processTree(this.inst.pid);
    const kinds = new Map(tree.map((p) => [p.pid, processKind(p, this.inst.pid)]));
    const pids = await this.attribution.resolve(
      rows.map((r) => r.id),
      (pid) => kinds.get(pid) ?? null
    );
    return rows.map((r) => ({
      id: r.id,
      pid: pids.get(r.id) ?? null,
      type: r.type === "webview" ? "webview" : "page",
      isTabView: r.isTabView,
      tabId: r.isTabView ? (r.error ?? r.tabId) : null,
      onScreen: r.isTabView && r.tabId != null && isOnScreenState(r.state),
      url: r.url.slice(0, 100),
    }));
  }

  // One entry for the window the page shows, from the state its tab views report.
  async windowState() {
    const rows = await this.hub.probeApp();
    const state = rows.find((r) => r.state != null && r.state !== "hidden")?.state ?? null;
    return [{ focused: state === "active", visible: isOnScreenState(state), minimized: state === "minimized" }];
  }

  // What each tab view says of itself, whether its window shows or not (#2857).
  async viewStates() {
    return (await this.hub.probeApp())
      .filter((r) => !r.error)
      .map((r) => ({ tabId: r.tabId, state: r.state, visibility: r.visibility ?? null, focused: !!r.focused }));
  }

  // A connection to the tab view of `tabId`, on screen or not: the caller closes it.
  async pageForTab(tabId) {
    const row = (await this.hub.probeApp()).find((r) => r.tabId === tabId);
    if (!row) {
      throw new Error(`no page for tab ${tabId}`);
    }
    return this.deps.open(row.target.webSocketDebuggerUrl);
  }

  // `expr` evaluated in every webview whose address matches `urlRe`: {id, url, value} or {id, url, error}.
  async evalWebviews(urlRe, expr) {
    const targets = (await this.hub.refresh()).filter((t) => t.type === "webview" && urlRe.test(t.url ?? ""));
    return Promise.all(
      targets.map(async (t) => {
        try {
          return { id: t.id, url: t.url, value: await this.hub.evalOn(t.id, expr) };
        } catch (e) {
          return { id: t.id, url: t.url, error: e.message };
        }
      })
    );
  }

  minimize() {
    throw new Error("a packaged build's window cannot be minimised from a page");
  }

  async restore() {
    return 1;
  }

  async emulateFocus() {
    return false;
  }
}

export function makeDriver(inst) {
  return inst.executable ? new PackagedDriver(inst) : new Driver(inst);
}
