// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The scenarios of the packaged baseline (#2857), against fakes: a stand-in app that logs its start as the real one does
// (and, for the restart, a stand-in wavesrv under it), and drivers that answer as the app's pages would. The tests assert
// on what happened (the settings written, the metrics, the details, everything stopped and removed), never on how long it
// took; the scenarios' pauses are set to a few milliseconds, and the deadlines left generous only bound a stuck run.

/* global fetch, process, setImmediate */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserPanelExpr,
  hiddenViewRow,
  hiddenViewSettings,
  restartMetrics,
  runHiddenViews,
  runRestart,
  runWebviews,
  runWindowStates,
  settledHiddenViews,
  startPageServer,
  tickRate,
  WebviewPage,
} from "./lib/audit.mjs";
import { DataSizes } from "./lib/working.mjs";

const Panes = DataSizes.tiny.transcripts + 1;

const hoisted = vi.hoisted(() => ({ makeDriver: null }));

vi.mock("./lib/packaged.mjs", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, makeDriver: (inst) => hoisted.makeDriver(inst) };
});

const temps = [];
afterEach(() => {
  hoisted.makeDriver = null;
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempBase() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mtperf-audit-")));
  temps.push(base);
  return base;
}

// The app that comes up and stays (two minutes at most, whatever happens to the test). With `wavesrv`, it starts a
// stand-in wavesrv (its command line names it) and quits when that one ends, as v1.0.0 does; with a file `in-place` next
// to it, it starts another one instead and stays.
const StandInProgram = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const dir = process.env.MOLTENTERM_DATA_HOME;
const pad = (n, width = 2) => String(n).padStart(width, "0");
const stamp = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " +
  pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + "." + pad(d.getMilliseconds(), 3); };
const srv = path.join(__dirname, "wavesrv-stand-in.cjs");
let child = null;
const start = () => {
  child = spawn(process.execPath, [srv], { stdio: "ignore" });
  child.on("exit", () => {
    if (fs.existsSync(path.join(__dirname, "in-place"))) { start(); } else { process.exit(0); }
  });
};
const end = () => { child?.removeAllListeners("exit"); child?.kill("SIGKILL"); process.exit(0); };
process.on("SIGTERM", end);
// Started before wave-ready is logged, so that the harness counts it among the instance's processes.
if (fs.existsSync(srv)) { start(); }
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(path.join(dir, "waveapp.log"), stamp() + " wave-ready init time 100ms\\n");
setTimeout(end, 120000);
`;

const WavesrvProgram = `setTimeout(() => process.exit(0), 120000);\n`;

function standInApp(base, { wavesrv = false, inPlace = false } = {}) {
  const program = path.join(base, "stand-in.cjs");
  fs.writeFileSync(program, StandInProgram);
  if (wavesrv) {
    fs.writeFileSync(path.join(base, "wavesrv-stand-in.cjs"), WavesrvProgram);
  }
  if (inPlace) {
    fs.writeFileSync(path.join(base, "in-place"), "");
  }
  const app = path.join(base, "MoltenTerm");
  fs.writeFileSync(app, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(program)}\n`, {
    mode: 0o755,
  });
  return app;
}

function makeCtx(base, executable, profile, meta = {}) {
  return {
    repoRoot: process.cwd(),
    executable,
    tmpBase: base,
    outDir: base,
    profile: { readyTimeoutS: 30, memSamples: 2, samples: 1, intervalS: 0.05, settleS: 0, traceS: 0.05, ...profile },
    options: { windowStates: null, axMinimise: false },
    meta,
    metrics: {},
    details: { idle: {}, memory: {} },
    track: (i) => i,
    dispose: (i) => i.dispose(),
  };
}

function readSettings(inst) {
  const file = path.join(inst.configDir, "settings.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

// A tab view's page over CDP, as far as the window states scenario asks of it: a count of running animations, and a
// trace that holds a few animation frames.
function fakePage(calls) {
  let listener = null;
  return {
    on: (fn) => (listener = fn),
    async send(method) {
      calls.push(method);
      if (method === "Runtime.evaluate") {
        return { result: { result: { value: 2 } } };
      }
      if (method === "Tracing.end") {
        setImmediate(() => {
          listener?.({
            method: "Tracing.dataCollected",
            params: { value: [{ name: "FireAnimationFrame" }, { name: "FireAnimationFrame" }, { name: "TimerFire" }] },
          });
          listener?.({ method: "Tracing.tracingComplete" });
        });
      }
      return { result: {} };
    },
    close: () => calls.push("page closed"),
  };
}

// Workspaces as the app keeps them: a list, the one on screen, and the tab views that the budget keeps hidden.
function fakeWorkspaces(inst, calls) {
  const ws = ["ws1"];
  let current = "ws1";
  const visited = new Set(["ws1"]);
  return {
    listWorkspaces: async () => ws.map((id) => ({ id })),
    currentWorkspace: async () => current,
    async create() {
      calls.push("create");
      const id = `ws${ws.length + 1}`;
      ws.push(id);
      current = id;
      visited.add(id);
      return { t0: Date.now(), ms: 5, workspace: id };
    },
    async switchTo(id) {
      calls.push(`switch ${id}`);
      current = id;
      visited.add(id);
      return { t0: Date.now(), ms: 5 };
    },
    waitSpare: async () => 1,
    visited,
    current: () => current,
    // The views the app keeps: the one on screen, and as many of the others shown since the launch as the setting
    // allows (1 by default, as the clamp of v1.0.0 makes 0).
    hiddenNow() {
      const asked = readSettings(inst)["moltenterm:hiddentabviews"] ?? 1;
      return Math.min(asked, visited.size - 1);
    },
  };
}

describe("hidden views settings and rows", () => {
  it("asks for 3 and 2 views, and leaves the setting out for 0", () => {
    expect(hiddenViewSettings(3)).toEqual({ "moltenterm:hiddentabviews": 3 });
    expect(hiddenViewSettings(2)).toEqual({ "moltenterm:hiddentabviews": 2 });
    expect(hiddenViewSettings(0)).toEqual({});
  });

  it("waits until two reads agree on at most the views asked for", async () => {
    const reads = [5, 4, 3, 3, 3].map((hidden) => [
      { isTabView: true, tabId: "on", onScreen: true },
      ...Array.from({ length: hidden }, (_, i) => ({ isTabView: true, tabId: `t${i}`, onScreen: false })),
      { isTabView: true, tabId: null, onScreen: false },
    ]);
    let n = 0;
    const driver = { inventory: async () => reads[Math.min(n++, reads.length - 1)] };
    const seen = await settledHiddenViews(driver, 3, { timeoutMs: 30000, pollMs: 1 });
    expect(seen).toEqual({ tabViews: 5, hidden: 3, spares: 1 });
  });

  it("reports what it saw when the views never come down to the number asked", async () => {
    const inv = [
      { isTabView: true, tabId: "on", onScreen: true },
      { isTabView: true, tabId: "a", onScreen: false },
      { isTabView: true, tabId: "b", onScreen: false },
    ];
    const seen = await settledHiddenViews({ inventory: async () => inv }, 1, { timeoutMs: 20, pollMs: 1 });
    expect(seen.hidden).toBe(2);
  });

  it("gives a view's share and the sum of the hidden ones", () => {
    const snap = (hidden) => ({ totalMB: 900, byKind: { gpu: 120 }, views: { activeMB: 200, hiddenMB: hidden } });
    const row = hiddenViewRow(2, { hidden: 2, tabViews: 3, spares: 0 }, [snap([100, 110]), snap([104, 106])]);
    expect(row).toMatchObject({ asked: 2, hidden: 2 });
    expect(row.perView.value).toBe(105);
    expect(row.hiddenSum.value).toBe(210);
    expect(row.gpu.value).toBe(120);
    expect(row.active.value).toBe(200);
  });
});

describe("the hidden views scenario", () => {
  it("relaunches for each count, shows every workspace, and measures the GPU with the terminals shown then hidden", async () => {
    const base = tempBase();
    const calls = [];
    let inst = null;
    let w = null;
    const settingsAtLaunch = [];
    hoisted.makeDriver = (made) => {
      inst = made;
      w = fakeWorkspaces(made, calls);
      return {
        ...w,
        attach: async () => {
          settingsAtLaunch.push(readSettings(made));
          w.visited.clear();
          w.visited.add(w.current());
        },
        detach: () => calls.push("detach"),
        stopPoll: async () => 1,
        async pageEval(expr) {
          calls.push(expr);
          return 1;
        },
        async inventory() {
          const hidden = w.hiddenNow();
          return [
            { isTabView: true, tabId: "on", onScreen: true, pid: made.pid },
            ...Array.from({ length: hidden }, (_, i) => ({
              isTabView: true,
              tabId: `h${i}`,
              onScreen: false,
              pid: made.pid,
            })),
          ];
        },
      };
    };
    const ctx = makeCtx(base, standInApp(base), {
      hiddenViews: {
        counts: [3, 2, 0],
        workspaces: 4,
        settleS: 0,
        gpuTerminals: 3,
        gpuHiddenWaitS: 0,
        startS: 0,
        memGapS: 0,
        pollMs: 1,
        gpuSettleS: 0,
      },
    });

    await runHiddenViews(ctx);

    expect(settingsAtLaunch).toEqual([{}, { "moltenterm:hiddentabviews": 3 }, { "moltenterm:hiddentabviews": 2 }, {}]);
    expect(calls.filter((c) => c === "create")).toHaveLength(3);
    // 3 and 2: every other workspace shown, then the first one again; 0: none.
    expect(calls.filter((c) => c.startsWith("switch "))).toHaveLength(2 * 4 + 1);
    const d = ctx.details.hiddenViews;
    expect(d.workspaces).toBe(4);
    expect(d.counts[3]).toMatchObject({ asked: 3, hidden: 3 });
    expect(d.counts[2]).toMatchObject({ asked: 2, hidden: 2 });
    expect(d.counts[0]).toMatchObject({ asked: 0, hidden: 0 });
    expect(ctx.metrics["views.hidden3Count"].value).toBe(3);
    expect(ctx.metrics["views.hidden0Count"].value).toBe(0);
    expect(ctx.metrics["views.hidden2PerViewMB"].value).toBeGreaterThan(0);
    expect(ctx.metrics["views.hidden0PerViewMB"]).toBeUndefined();
    expect(ctx.metrics["views.hidden0TotalMB"].value).toBeGreaterThan(0);
    const terms = calls.find((c) => typeof c === "string" && c.includes("term:localshellpath"));
    expect(terms).toContain(path.join(inst.root, "idle-shell.sh"));
    expect(terms).toContain("i < 3");
    expect(d.gpu).toMatchObject({ terminals: 3, hiddenWaitS: 0 });
    expect(d.gpu.shownTotal.value).toBeGreaterThan(0);
    expect(d.gpu.hiddenTotal.value).toBeGreaterThan(0);
    // The stand-in has no GPU process: no number rather than a null one.
    expect(ctx.metrics["views.gpuTerminalsShownMB"]).toBeUndefined();
    expect(ctx.metrics["views.hidden3GpuMB"]).toBeUndefined();
    expect(calls.at(-1)).toBe("detach");
    expect(fs.existsSync(inst.root)).toBe(false);
  }, 60000);

  it("stops the instance and removes its folder when a workspace never comes", async () => {
    const base = tempBase();
    let inst = null;
    hoisted.makeDriver = (made) => {
      inst = made;
      return {
        attach: async () => undefined,
        detach: () => undefined,
        create: async () => ({ t0: Date.now(), ms: null }),
        listWorkspaces: async () => [{ id: "ws1" }],
      };
    };
    const ctx = makeCtx(base, standInApp(base), {
      hiddenViews: { counts: [3], workspaces: 2, settleS: 0, gpuTerminals: 1, gpuHiddenWaitS: 0, startS: 0 },
    });

    await expect(runHiddenViews(ctx)).rejects.toThrow(/never reached the screen/);
    expect(inst.mainAlive()).toBe(false);
    expect(fs.existsSync(inst.root)).toBe(false);
  }, 60000);
});

describe("the browser panel's page", () => {
  it("is served on the loopback only, and the server ends with every connection", async () => {
    const server = await startPageServer();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await fetch(server.url);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(WebviewPage);
    expect((await fetch(`${server.url}other`)).status).toBe(404);
    await server.close();
    await expect(fetch(server.url)).rejects.toThrow();
  });

  it("is opened as a page the user typed, so that a local page asks nothing", () => {
    const expr = BrowserPanelExpr("http://127.0.0.1:1234/");
    expect(expr).toContain('view: "molten-browser"');
    expect(expr).toContain('"molten:browser:tabs": [{ id, url, allowed: true }]');
    expect(expr).toContain('"http://127.0.0.1:1234/"');
  });

  it("counts its timer's runs a second, and nothing when no webview answers", async () => {
    let ticks = 0;
    const driver = {
      async evalWebviews() {
        ticks += 10;
        return [{ id: "w", url: "u", value: { ticks, frames: ticks / 2 } }];
      },
    };
    const rate = await tickRate(driver, /u/, 0.01);
    expect(rate.ticksPerS).toBeGreaterThan(0);
    expect(rate.framesPerS).toBeGreaterThan(0);
    expect(await tickRate({ evalWebviews: async () => [] }, /u/, 0.01)).toBeNull();
  });
});

describe("the webviews scenario", () => {
  it("measures the page shown, frozen once hidden, then discarded, and closes its server", async () => {
    const base = tempBase();
    const calls = [];
    let inst = null;
    let url = null;
    let phase = "none";
    let ticks = 0;
    let goneReads = 0;
    hoisted.makeDriver = (made) => {
      inst = made;
      return {
        attach: async () => undefined,
        detach: () => calls.push("detach"),
        stopPoll: async () => 1,
        waitSpare: async () => 1,
        async create() {
          phase = "hidden";
          return { t0: Date.now(), ms: 5, workspace: "ws2" };
        },
        async pageEval(expr) {
          calls.push(expr);
          if (expr.includes("molten-browser")) {
            url = JSON.parse(expr.match(/const url = ("[^"]+")/)[1]);
            // The panel loads the page as a webview would.
            const html = await (await fetch(url)).text();
            expect(html).toContain("__mtperfTicks");
            phase = "shown";
            return "block-1";
          }
          return 1;
        },
        async inventory() {
          const rows = [{ isTabView: true, tabId: "on", onScreen: true, pid: made.pid }];
          if (phase === "shown" || phase === "hidden") {
            rows.push({ type: "webview", pid: made.pid, isTabView: false });
          }
          return rows;
        },
        async evalWebviews(urlRe) {
          expect(urlRe.test(url)).toBe(true);
          if (phase === "shown") {
            ticks += 5;
            return [{ id: "w", url, value: { ticks, frames: ticks } }];
          }
          if (phase === "hidden" && goneReads++ < 6) {
            return [{ id: "w", url, value: { ticks, frames: ticks } }];
          }
          phase = "discarded";
          return [];
        },
      };
    };
    const ctx = makeCtx(base, standInApp(base), {
      webviews: {
        discardMin: 1,
        shownSettleS: 0,
        frozenWaitS: 0,
        discardTimeoutS: 60,
        tickWindowS: 0.01,
        startS: 0,
        memGapS: 0,
        pollMs: 1,
      },
    });

    await runWebviews(ctx);

    const d = ctx.details.webviews;
    expect(d.block).toBe("block-1");
    expect(d.shown.present).toBe(1);
    expect(d.shown.rate.ticksPerS).toBeGreaterThan(0);
    expect(d.frozen.rate.ticksPerS).toBe(0);
    expect(d.frozen.isFrozen).toBe(true);
    expect(d.discardAfterS).not.toBeNull();
    expect(d.discarded.present).toBe(0);
    expect(ctx.metrics["webview.ticksFrozenPerS"].value).toBe(0);
    expect(ctx.metrics["webview.shownMB"].value).toBeGreaterThan(0);
    expect(ctx.metrics["webview.discardAfterS"]).toBeDefined();
    expect(ctx.metrics["webview.totalDiscardedMB"]).toBeDefined();
    expect(Object.keys(ctx.details.memory)).toEqual(["webview shown", "webview hidden (frozen)", "webview discarded"]);
    expect(calls.at(-1)).toBe("detach");
    expect(fs.existsSync(inst.root)).toBe(false);
    await expect(fetch(url)).rejects.toThrow();
  }, 60000);

  it("writes the discard delay into the settings before the launch", async () => {
    const base = tempBase();
    let settings = null;
    hoisted.makeDriver = (made) => ({
      attach: async () => {
        settings = readSettings(made);
      },
      detach: () => undefined,
      pageEval: async () => "block-1",
      evalWebviews: async () => [],
    });
    const ctx = makeCtx(base, standInApp(base), {
      webviews: {
        discardMin: 1.5,
        startS: 0,
        pollMs: 1,
        shownSettleS: 0,
        frozenWaitS: 0,
        tickWindowS: 0.01,
        pageTimeoutS: 0.05,
      },
    });
    // No webview ever answers: the scenario says so, and still stops the app and its server.
    await expect(runWebviews(ctx)).rejects.toThrow(/never ran/);
    expect(settings).toEqual({ "moltenterm:hiddenpagediscardmin": 1.5 });
  }, 60000);
});

// The agents' world, as the transcripts test fakes it, with the terminals' shells reported running.
function fakeAgentsDriver(calls) {
  return {
    attach: async () => calls.push("attach"),
    detach: () => calls.push("detach"),
    stopPoll: async () => 1,
    emulateFocus: async () => false,
    async pageEval(expr) {
      if (expr.includes("GetControllerStatus")) {
        const ids = JSON.parse(expr.match(/for \(const id of (\[[^\]]*\])\)/)[1]);
        return Object.fromEntries(ids.map((id) => [id, "running"]));
      }
      if (expr.includes("RpcApi.CreateBlockCommand")) {
        return Array.from({ length: Panes }, (_, i) => `b${i + 1}`);
      }
      if (expr.includes("moltencompanionopen")) {
        return { status: "live" };
      }
      return 1;
    },
  };
}

const RestartSettings = {
  size: "tiny",
  startS: 0,
  settleS: 0,
  exitTimeoutS: 30,
  liveTimeoutS: 30,
  askEveryS: 0.05,
  growEveryMs: 20,
  commitEveryS: 0.2,
  pollMs: 10,
};

describe("restart metrics", () => {
  it("names each moment from the stop, and the views live once both are", () => {
    const m = restartMetrics({
      inPlace: false,
      appExitMs: 40,
      waveReadyMs: 900,
      terminalsLiveMs: 1200,
      companionsLiveMs: 1500,
    });
    expect(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.value]))).toEqual({
      "restart.inPlace": 0,
      "restart.appExitMs": 40,
      "restart.waveReadyMs": 900,
      "restart.terminalsLiveMs": 1200,
      "restart.companionsLiveMs": 1500,
      "restart.viewsLiveMs": 1500,
    });
    expect(restartMetrics({ inPlace: true, terminalsLiveMs: 300, companionsLiveMs: null })).not.toHaveProperty(
      "restart.viewsLiveMs"
    );
  });
});

describe("the restart scenario", () => {
  it("stops wavesrv, starts the app again when it quits, and times every view live", async () => {
    const base = tempBase();
    const calls = [];
    let inst = null;
    hoisted.makeDriver = (made) => {
      inst = made;
      return fakeAgentsDriver(calls);
    };
    const ctx = makeCtx(base, standInApp(base, { wavesrv: true }), { restart: RestartSettings });

    await runRestart(ctx);

    const d = ctx.details.restart;
    expect(d.inPlace).toBe(false);
    expect(inst.launches).toBe(2);
    expect(d.appExitMs).toBeGreaterThanOrEqual(0);
    expect(d.waveReadyMs).toBeGreaterThan(0);
    expect(d.liveByDeadline).toBe(true);
    expect(d.before.companions).toHaveLength(Panes);
    expect(ctx.metrics["restart.inPlace"].value).toBe(0);
    expect(ctx.metrics["restart.viewsLiveMs"].value).toBeGreaterThanOrEqual(ctx.metrics["restart.waveReadyMs"].value);
    expect(calls.filter((c) => c === "attach")).toHaveLength(2);
    expect(calls.at(-1)).toBe("detach");
    expect(fs.existsSync(inst.root)).toBe(false);
  }, 90000);

  it("leaves a build that starts wavesrv again by itself running, and says so", async () => {
    const base = tempBase();
    const calls = [];
    let inst = null;
    hoisted.makeDriver = (made) => {
      inst = made;
      return fakeAgentsDriver(calls);
    };
    const ctx = makeCtx(base, standInApp(base, { wavesrv: true, inPlace: true }), {
      restart: { ...RestartSettings, exitTimeoutS: 0.3 },
    });

    await runRestart(ctx);

    expect(ctx.details.restart.inPlace).toBe(true);
    expect(inst.launches).toBe(1);
    expect(ctx.metrics["restart.inPlace"].value).toBe(1);
    expect(ctx.metrics["restart.appExitMs"]).toBeUndefined();
    expect(ctx.metrics["restart.terminalsLiveMs"]).toBeDefined();
    expect(fs.existsSync(inst.root)).toBe(false);
  }, 90000);
});

// The operating system's side, faked: which program is active, and whether the instance is hidden or minimised. The
// tab view's state follows from it, as the app's activity model would say it.
function fakeControl(otherPid) {
  const s = { front: otherPid, hidden: false, minimised: false, calls: [] };
  return {
    s,
    frontmost: () => s.front,
    axTrusted: () => true,
    activate(pid) {
      s.calls.push(`activate ${pid === otherPid ? "other" : "instance"}`);
      s.front = pid;
      return true;
    },
    hide() {
      s.calls.push("hide");
      s.hidden = true;
      return true;
    },
    unhide() {
      s.calls.push("unhide");
      s.hidden = false;
      return true;
    },
    minimise(pid, on) {
      s.calls.push(on ? "minimise" : "unminimise");
      s.minimised = on;
      return true;
    },
  };
}

// `virtualFocus`: the background test mode, whose window keeps its focus whatever program is active.
function fakeWindowDriver(made, control, calls, { virtualFocus = false } = {}) {
  const page = fakePage(calls);
  return {
    drivesWindow: false,
    attach: async () => undefined,
    detach: () => calls.push("detach"),
    stopPoll: async () => 1,
    onScreen: async () => ["tab-1"],
    windowState: async () => [{ focused: true }],
    async viewStates() {
      const s = control.s;
      const focused = virtualFocus || s.front === made.pid;
      const state = s.hidden || s.minimised ? "minimized" : focused ? "active" : "visible";
      return [
        {
          tabId: "tab-1",
          state,
          visibility: state === "minimized" ? "hidden" : "visible",
          focused: state === "active",
        },
      ];
    },
    pageForTab: async () => page,
  };
}

const WindowSettings = {
  states: ["focused", "unfocused", "hidden", "minimised"],
  workspaces: [1],
  settleS: 0,
  reachTimeoutS: 5,
  pollMs: 1,
};

describe("the window states scenario", () => {
  it("drives a packaged build from outside in the foreground, measures each state and gives the focus back", async () => {
    const base = tempBase();
    const calls = [];
    const control = fakeControl(4242);
    let inst = null;
    hoisted.makeDriver = (made) => {
      inst = made;
      return fakeWindowDriver(made, control, calls);
    };
    const ctx = makeCtx(base, standInApp(base), { windowStates: WindowSettings }, { background: false });
    ctx.windowControl = control;
    ctx.options.axMinimise = true;

    await runWindowStates(ctx);

    const d = ctx.details.windowStates;
    expect(d.background).toBe(false);
    for (const state of WindowSettings.states) {
      expect(d.states[`1ws ${state}`]).toMatchObject({ driven: true, reached: true, held: true, animations: 2 });
      const k = `1ws${state[0].toUpperCase()}${state.slice(1)}`;
      expect(ctx.metrics[`window.cpu${k}Pct`]).toBeDefined();
      expect(ctx.metrics[`window.frames${k}PerS`].value).toBe(40);
      expect(ctx.metrics[`window.animations${k}`].value).toBe(2);
    }
    expect(d.states["1ws hidden"].how).toBe("hide");
    expect(d.states["1ws minimised"].how).toBe("ax-minimise");
    // Every state undone after its measurement, and the developer's program active again at the end.
    expect(control.s.calls).toEqual([
      "activate instance",
      "activate other",
      "hide",
      "unhide",
      "minimise",
      "unminimise",
      "activate instance",
      "activate other",
    ]);
    expect(control.s.hidden).toBe(false);
    expect(control.s.minimised).toBe(false);
    expect(control.s.front).toBe(4242);
    expect(calls.filter((c) => c === "page closed")).toHaveLength(4);
    expect(calls.at(-1)).toBe("detach");
    expect(fs.existsSync(inst.root)).toBe(false);
  }, 60000);

  it("says which states a packaged build in the background test mode cannot be put in, and fakes none", async () => {
    const base = tempBase();
    const calls = [];
    const control = fakeControl(4242);
    hoisted.makeDriver = (made) => fakeWindowDriver(made, control, calls, { virtualFocus: true });
    const ctx = makeCtx(base, standInApp(base), { windowStates: WindowSettings }, { background: true });
    ctx.windowControl = control;

    await runWindowStates(ctx);

    const d = ctx.details.windowStates.states;
    expect(d["1ws focused"]).toMatchObject({ how: "none", driven: true, reached: true });
    expect(d["1ws unfocused"]).toMatchObject({ driven: false });
    expect(d["1ws unfocused"].reason).toMatch(/--foreground/);
    expect(d["1ws hidden"]).toMatchObject({ how: "hide", driven: true, reached: true });
    expect(d["1ws minimised"]).toMatchObject({ driven: false });
    expect(ctx.metrics["window.cpu1wsUnfocusedPct"]).toBeUndefined();
    expect(ctx.metrics["window.cpu1wsMinimisedPct"]).toBeUndefined();
    expect(control.s.calls).toEqual(["hide", "unhide"]);
  }, 60000);

  it("reports a state the system did not reach, without numbers", async () => {
    const base = tempBase();
    const calls = [];
    const control = fakeControl(4242);
    // The system answers, but the window stays where it was (an activation macOS refused).
    control.activate = (pid) => {
      control.s.calls.push(`asked to activate ${pid === 4242 ? "other" : "instance"}`);
      return true;
    };
    hoisted.makeDriver = (made) => fakeWindowDriver(made, control, calls);
    const ctx = makeCtx(
      base,
      standInApp(base),
      { windowStates: { ...WindowSettings, states: ["focused"], reachTimeoutS: 0.05 } },
      { background: false }
    );
    ctx.windowControl = control;

    await runWindowStates(ctx);

    expect(ctx.details.windowStates.states["1ws focused"]).toMatchObject({
      driven: true,
      reached: false,
      observed: { state: "visible" },
    });
    expect(ctx.metrics["window.cpu1wsFocusedPct"]).toBeUndefined();
  }, 60000);
});
