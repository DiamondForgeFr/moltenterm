// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The harness scenarios (FR-PERF-006, DS-PERF-001). Each one starts its own isolated instance and disposes of it in
// a finally block; a failing scenario is recorded in the report and the next one still runs.

/* global Buffer, console, fetch, process, setInterval, clearInterval, setTimeout */

import fs from "node:fs";
import path from "node:path";
// The scenarios of the packaged baseline (#2857). audit.mjs imports this module back: it uses its functions only when a
// scenario runs, and the runners below are function declarations, bound before either module runs.
import { runHiddenViews, runRestart, runWebviews, runWindowStates } from "./audit.mjs";
import { analyzeBundle } from "./bundle.mjs";
import { counterRates, ghRate, rateOf, readCounters, readGhCalls, snapshotRate, SnapshotWatcher } from "./counters.mjs";
import { BusyLoad, freePort, Instance } from "./instance.mjs";
import { isolatedEnv, makeDriver } from "./packaged.mjs";
import { memory, sampleCpu } from "./procs.mjs";
import { idleMetrics, jsEvaluated, trace } from "./renderer.mjs";
import { median, round, single, summarize } from "./stats.mjs";
import { AgentCommitter, DataSizes, makeWorkingData, TranscriptGrower } from "./working.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Create/delete loops after which the leaked views are counted (leak.viewsAfterLoops), the same in every profile.
const GatedLoops = 5;
// Memory growth per loop is only comparable over the same number of loops; the CI profile runs fewer and only
// reports it in the details.
const MemLoops = 20;

// `transcripts` sets that scenario: the size of the invented data (DataSizes in working.mjs), the window over which the
// counters are read, how often the project is asked for, how often the agent commits, and the CPU profile of wavesrv
// taken during the window (0: none). A test shortens startS (the wait after the app is ready, 3 s by default) and
// growEveryMs (the transcripts' growth tick, 1 s by default; a tick adds its share of the 2 KB a second).
//
// The scenarios of the packaged baseline (#2857, lib/audit.mjs), which a profile runs only when it lists them (`audit`
// does) but every profile can be asked for with --scenarios:
// - hiddenViews: the hidden view counts measured (moltenterm:hiddentabviews; 0 is the relaunched app, whose other
//   workspaces have no view yet), the workspaces, the settle before memory, and the GPU process with `gpuTerminals`
//   terminals in one view, shown then `gpuHiddenWaitS` after it was hidden;
// - webviews: moltenterm:hiddenpagediscardmin for the run, the settle of the shown page, the wait after it was hidden
//   (the app freezes a page 5 s after), and the longest wait for its discard;
// - restart: the agents' world of `transcripts` (its size), the settle before wavesrv is stopped, how long the app may
//   take to quit or recover, and how long until every pane and companion is live again;
// - windowStates: the states and workspace counts of the idle measurement, and the settle after each state is reached.
// A test shortens their fixed pauses: startS (after a launch, 3 s), memGapS (between memory snapshots, 3 s), pollMs (a
// look at the views or pages, 1 s; 500 ms for restart, 250 ms for windowStates), gpuSettleS (the terminals opened, 10 s)
// and pageTimeoutS (the browser panel's page running, 30 s).
const HiddenViewsFull = { counts: [3, 2, 0], workspaces: 6, settleS: 60, gpuTerminals: 20, gpuHiddenWaitS: 15 };
const WebviewsFull = { discardMin: 1, shownSettleS: 10, frozenWaitS: 10, discardTimeoutS: 180, tickWindowS: 3 };
const RestartFull = { size: "full", settleS: 30, exitTimeoutS: 30, liveTimeoutS: 120, askEveryS: 15, commitEveryS: 30 };
const WindowStatesFull = {
  states: ["focused", "unfocused", "hidden", "minimised"],
  workspaces: [1, 6],
  settleS: 10,
  reachTimeoutS: 10,
};

export const Profiles = {
  full: {
    scenarios: ["bundle", "startup", "session", "leaks", "load", "mods", "working", "transcripts"],
    transcripts: { size: "full", settleS: 20, windowS: 300, askEveryS: 15, commitEveryS: 30, pprofS: 30 },
    hiddenViews: HiddenViewsFull,
    webviews: WebviewsFull,
    restart: RestartFull,
    windowStates: WindowStatesFull,
    coldRuns: 3,
    warmRuns: 4,
    settleS: 60,
    samples: 12,
    intervalS: 5,
    minimisedSettleS: 10,
    switchRounds: 2,
    deletes: 4,
    loops: 20,
    loadProcs: 12,
    loadTimeoutS: 30,
    modsSettleS: 30,
    workingSettleS: 30,
    modsMany: 10,
    modsWorkspaces: 6,
    traceS: 5,
  },
  quick: {
    scenarios: ["bundle", "startup", "session", "leaks", "load", "mods", "working", "transcripts"],
    transcripts: { size: "quick", settleS: 10, windowS: 60, askEveryS: 15, commitEveryS: 20, pprofS: 0 },
    hiddenViews: { ...HiddenViewsFull, settleS: 20, gpuHiddenWaitS: 12 },
    webviews: WebviewsFull,
    restart: { ...RestartFull, size: "quick", settleS: 10, commitEveryS: 20 },
    windowStates: { ...WindowStatesFull, settleS: 5 },
    coldRuns: 2,
    warmRuns: 2,
    settleS: 20,
    samples: 6,
    intervalS: 5,
    minimisedSettleS: 5,
    switchRounds: 1,
    deletes: 4,
    loops: 20,
    loadProcs: 8,
    loadTimeoutS: 20,
    modsSettleS: 10,
    workingSettleS: 10,
    modsMany: 10,
    modsWorkspaces: 6,
    traceS: 3,
  },
  // The subset that is stable on CI runners: machine-independent numbers (bundle, JS evaluated, leaked views) and
  // a start-up smoke test. Times are reported but not gated there.
  ci: {
    scenarios: ["bundle", "startup", "leaks"],
    coldRuns: 1,
    warmRuns: 2,
    settleS: 5,
    samples: 0,
    intervalS: 5,
    deletes: 4,
    loops: 5,
    readyTimeoutS: 90,
  },
};

// The packaged baseline of the audit (#2857): `full` with the counts the ticket asks for (3 cold launches and 5 warm,
// where `full` makes 4 warm; 10 minutes of agents at work, where `full` watches 5) and the scenarios of lib/audit.mjs.
// The window states are measured in a run of their own with --foreground (README, "The packaged baseline"): in the
// background test mode the window keeps a virtual focus, so it cannot be unfocused. 1.0.1 is compared with v1.0.0 on
// this same profile.
Profiles.audit = {
  ...Profiles.full,
  scenarios: [...Profiles.full.scenarios, "hiddenviews", "webviews", "restart"],
  warmRuns: 5,
  transcripts: { ...Profiles.full.transcripts, windowS: 600 },
};

const log = (msg) => console.error(`perf: ${msg}`);

// The instance of a scenario: the dev build of the checkout, or the packaged app `run --executable` names.
export function makeInstance(ctx) {
  return ctx.track(Instance.create(ctx.repoRoot, ctx.tmpBase, { executable: ctx.executable ?? null }));
}

// A packaged build has no main-process inspector to open, and gets a home of its own (nothing of the developer's is read
// or written through "~"); a scenario that needs more environment adds it.
export function launchInstance(ctx, inst, { extraEnv = {} } = {}) {
  return inst.launch({
    inspect: !ctx.executable,
    extraEnv: { ...(ctx.executable ? isolatedEnv(inst.root) : {}), ...extraEnv },
  });
}

// Memory of the tree, with each tab view's renderer attributed to it (active, hidden, spare) and the webviews.
export async function memoryWithViews(inst, driver) {
  const mem = memory(inst.pid);
  let inv = [];
  try {
    inv = await driver.inventory();
  } catch (e) {
    log(`inventory failed: ${e.message}`);
  }
  const byPid = new Map(mem.procs.map((p) => [p.pid, p.mb]));
  const mbOf = (wc) => byPid.get(wc.pid) ?? null;
  const tabViews = inv.filter((w) => w.isTabView);
  const views = {
    activeMB: mbOf(tabViews.find((w) => w.onScreen) ?? {}),
    hiddenMB: tabViews
      .filter((w) => w.tabId && !w.tabId.startsWith("__") && !w.onScreen)
      .map(mbOf)
      .filter((x) => x != null),
    spareMB: tabViews
      .filter((w) => w.tabId == null)
      .map(mbOf)
      .filter((x) => x != null),
    webviewMB: inv
      .filter((w) => w.type === "webview")
      .map(mbOf)
      .filter((x) => x != null),
  };
  return { ...mem, views, procs: undefined };
}

// The programs wavesrv started for its own work (FR-PERF-011, pkg/molten/spawns); null on a build without the counter.
const SpawnsExpr = `TabRpcClient.wshRpcCall("moltenmissionspawns", {}, { route: "molten:mission", timeout: 5000 })`;

export async function readSpawns(driver) {
  try {
    return await driver.pageEval(SpawnsExpr);
  } catch {
    return null;
  }
}

// git and gh started per minute between two reads of the counter.
export function spawnsPerMinute(before, after) {
  if (before?.counts == null || after?.counts == null || !(after.at > before.at)) {
    return null;
  }
  const gitGh = (s) => (s.counts.git ?? 0) + (s.counts.gh ?? 0);
  const minutes = (after.at - before.at) / 60000;
  return {
    gitGhPerMin: round((gitGh(after) - gitGh(before)) / minutes, 2),
    totalPerMin: round((after.total - before.total) / minutes, 2),
  };
}

// The reads of the process table a minute, for the builds that count them (the counters of pkg/molten/perfcounters).
function noteIdleCounters(ctx, label, visible) {
  const reads = rateOf(visible.counters, "proctree.reads");
  if (reads != null) {
    ctx.metrics[`idle.procTableReads${label}PerMin`] = single(reads);
  }
}

async function idleCondition(ctx, inst, driver, label, { withRenderer = false } = {}) {
  const p = ctx.profile;
  const out = {};
  await driver.stopPoll();
  // A packaged build's window cannot be minimised from a page: its minimised state is not measured.
  for (const state of driver.canMinimise ? ["visible", "minimised"] : ["visible"]) {
    if (state === "minimised") {
      await driver.minimize();
      await sleep(p.minimisedSettleS * 1000);
    }
    const window = await driver.windowState();
    log(`idle ${label} ${state}: sampling ${p.samples} x ${p.intervalS} s`);
    const spawnsBefore = await readSpawns(driver);
    const countersBefore = await readCounters(driver);
    const cpu = await sampleCpu(inst.pid, { samples: p.samples, intervalS: p.intervalS });
    out[state] = {
      ...cpu,
      window,
      spawns: spawnsPerMinute(spawnsBefore, await readSpawns(driver)),
      counters: counterRates(countersBefore, await readCounters(driver)),
    };
    ctx.details.idle[`${label} ${state}`] = out[state];
    if (state === "visible") {
      // A few snapshots, so that memory gets a median and a spread like CPU (the GPU process moves the most).
      const snaps = [];
      for (let i = 0; i < (p.memSamples ?? 4); i++) {
        if (i > 0) {
          await sleep(3000);
        }
        snaps.push(await memoryWithViews(inst, driver));
      }
      const hidden = snaps
        .map((m) => (m.views.hiddenMB.length ? median(m.views.hiddenMB) : null))
        .filter((x) => x != null);
      out.memory = {
        total: summarize(snaps.map((m) => m.totalMB)),
        gpu: summarize(snaps.map((m) => m.byKind.gpu).filter((x) => x != null)),
        hiddenView: hidden.length ? summarize(hidden) : single(null),
      };
      ctx.details.memory[label] = snaps.at(-1);
      ctx.meta.memoryMethod = snaps.at(-1).method;
      if (withRenderer) {
        const page = await driver.page();
        try {
          ctx.details.renderer = {
            metrics: await idleMetrics(page, 10),
            trace: await trace(page, p.traceS, path.join(ctx.outDir, "trace-idle-1ws.json")),
          };
        } finally {
          page.close();
        }
      }
    }
  }
  await driver.restore();
  await sleep(1000);
  return out;
}

export async function runBundle(ctx) {
  const b = analyzeBundle(path.join(ctx.repoRoot, "dist", "frontend"));
  ctx.details.bundle = b;
  ctx.metrics["bundle.initialJsMB"] = single(b.initialJsMB);
  ctx.metrics["bundle.jsMB"] = single(b.jsMB);
  ctx.metrics["bundle.jsGzipMB"] = single(b.jsGzipMB);
  ctx.metrics["bundle.cssMB"] = single(b.cssMB);
}

async function launchAndMeasure(ctx, inst, kind, { js = true } = {}) {
  await launchInstance(ctx, inst);
  const t = await inst.waitReady((ctx.profile.readyTimeoutS ?? 60) * 1000);
  const run = { kind, ...t, jsEvaluatedMB: null };
  if (!t.timedOut && js) {
    const driver = makeDriver(inst);
    try {
      await driver.attach();
      await sleep(3000);
      const page = await driver.page(15000);
      try {
        const js = await jsEvaluated(page);
        run.jsEvaluatedMB = js.mb;
        run.jsTop = js.top;
      } finally {
        page.close();
      }
    } catch (e) {
      run.error = e.message;
    } finally {
      driver.detach();
    }
  }
  ctx.details.startup.runs.push(run);
  log(
    `${kind} start: wave-ready ${t.timedOut ? "timeout" : `${t.waveReady} ms`}, tab view init ${t.firstTabviewInitMs} ms, JS ${run.jsEvaluatedMB} MB`
  );
  return run;
}

export async function runStartup(ctx) {
  const p = ctx.profile;
  ctx.details.startup = { runs: [] };
  for (let i = 0; i < p.coldRuns; i++) {
    const inst = makeInstance(ctx);
    try {
      await launchAndMeasure(ctx, inst, "cold");
      if (i === 0) {
        for (let j = 0; j < p.warmRuns; j++) {
          await inst.stop();
          await sleep(1000);
          await launchAndMeasure(ctx, inst, "warm");
        }
      }
    } finally {
      await ctx.dispose(inst);
    }
  }
  const runs = ctx.details.startup.runs;
  const ok = (k) => runs.filter((r) => r.kind === k && !r.timedOut);
  ctx.metrics["startup.failedLaunches"] = single(runs.filter((r) => r.timedOut).length);
  ctx.metrics["startup.jsEvaluatedMB"] = summarize(runs.map((r) => r.jsEvaluatedMB).filter((x) => x != null));
  ctx.metrics["startup.waveReadyColdMs"] = summarize(ok("cold").map((r) => r.waveReady));
  ctx.metrics["startup.tabviewInitColdMs"] = summarize(ok("cold").map((r) => r.firstTabviewInitMs));
  ctx.metrics["startup.waveReadyWarmMs"] = summarize(ok("warm").map((r) => r.waveReady));
  ctx.metrics["startup.tabviewInitWarmMs"] = summarize(ok("warm").map((r) => r.firstTabviewInitMs));
}

// Idle at 1, 3 and 6 workspaces, workspace operations, and the create/delete race, in one instance.
export async function runSession(ctx) {
  const p = ctx.profile;
  const samples = opSamples(ctx);
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  try {
    await launchInstance(ctx, inst);
    const t = await inst.waitReady();
    if (t.timedOut) {
      throw new Error("the app did not reach wave-ready");
    }
    await driver.attach();
    await sleep(p.settleS * 1000);
    const idle1 = await idleCondition(ctx, inst, driver, "1 ws", { withRenderer: true });
    ctx.metrics["idle.cpu1wsVisiblePct"] = idle1.visible.total;
    if (idle1.minimised) {
      ctx.metrics["idle.cpu1wsMinimisedPct"] = idle1.minimised.total;
    }
    if (idle1.visible.spawns != null) {
      ctx.metrics["idle.spawns1wsPerMin"] = single(idle1.visible.spawns.gitGhPerMin);
    }
    noteIdleCounters(ctx, "1ws", idle1.visible);
    ctx.metrics["mem.total1wsMB"] = idle1.memory.total;
    ctx.metrics["renderer.taskMsPerS"] = single(ctx.details.renderer.metrics.taskMsPerS);
    ctx.metrics["renderer.timerFiresPerS"] = single(ctx.details.renderer.trace.timerFiresPerS);

    for (let i = 0; i < 5; i++) {
      const r = await driver.create();
      samples.create.push(r.ms);
      log(`create ${i + 1}: ${r.ms} ms`);
      await driver.waitSpare(r.t0);
      if (i === 1) {
        await sleep(p.settleS * 1000);
        const idle3 = await idleCondition(ctx, inst, driver, "3 ws");
        ctx.metrics["idle.cpu3wsVisiblePct"] = idle3.visible.total;
        if (idle3.minimised) {
          ctx.metrics["idle.cpu3wsMinimisedPct"] = idle3.minimised.total;
        }
      }
    }

    // Creating a workspace breaks the cached views of the others (FR-PERF-001); a relaunch gives clean views.
    driver.detach();
    await inst.stop();
    await sleep(1000);
    await launchInstance(ctx, inst);
    const relaunch = await inst.waitReady();
    ctx.details.workspaces.relaunch6ws = relaunch;
    await driver.attach();
    await sleep(3000);
    const first = await driver.currentWorkspace();
    const others = (await driver.listWorkspaces()).map((w) => w.id).filter((id) => id !== first);
    for (const ws of others) {
      const r = await driver.switchTo(ws);
      samples.switchNew.push(r.ms);
      log(`switch never visited: ${r.ms} ms`);
      await driver.waitSpare(r.t0);
    }
    for (let i = 0; i < p.switchRounds; i++) {
      for (const ws of [first, ...others]) {
        const r = await driver.switchTo(ws);
        samples.switchVisited.push(r.ms);
        await sleep(300);
      }
    }
    await driver.switchTo(first);
    log(`switch visited: ${samples.switchVisited.join(", ")} ms`);

    await sleep(p.settleS * 1000);
    const idle6 = await idleCondition(ctx, inst, driver, "6 ws");
    ctx.metrics["idle.cpu6wsVisiblePct"] = idle6.visible.total;
    if (idle6.minimised) {
      ctx.metrics["idle.cpu6wsMinimisedPct"] = idle6.minimised.total;
    }
    if (idle6.visible.spawns != null) {
      ctx.metrics["idle.spawns6wsPerMin"] = single(idle6.visible.spawns.gitGhPerMin);
    }
    noteIdleCounters(ctx, "6ws", idle6.visible);
    ctx.metrics["mem.total6wsMB"] = idle6.memory.total;
    ctx.metrics["mem.gpu6wsMB"] = idle6.memory.gpu;
    ctx.metrics["mem.hiddenViewMB"] = idle6.memory.hiddenView;

    await driver.startPoll();
    for (const ws of others.slice(0, p.deletes)) {
      const r = await driver.remove(ws);
      samples.delete.push(r.ms);
      log(`delete: ${r.ms} ms`);
      await sleep(500);
    }

    const race = await driver.race();
    ctx.details.workspaces.race = race;
    ctx.metrics["ws.raceBlockedMs"] = single(race.blockedMs);
    log(`race: queue blocked ${race.blockedMs} ms`);
  } finally {
    driver.detach();
    await ctx.dispose(inst);
  }
}

// Tab views whose tab is one of `tabs` (tabs of deleted workspaces) and that are still alive.
function leakedViews(inv, tabs) {
  const tabViews = inv.filter((w) => w.isTabView);
  return {
    tabViews: tabViews.length,
    spares: tabViews.filter((w) => w.tabId == null).length,
    unresponsive: tabViews.filter((w) => typeof w.tabId === "string" && w.tabId.startsWith("__")).length,
    leaked: tabViews.filter((w) => tabs.has(w.tabId)).length,
    webviews: inv.filter((w) => w.type === "webview").length,
  };
}

// Reads the views until two reads a second apart agree, so a destroy still in flight is not counted as a leak.
async function stableLeakedViews(driver, tabs, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  let prev = leakedViews(await driver.inventory(), tabs);
  while (Date.now() < end) {
    await sleep(1000);
    const cur = leakedViews(await driver.inventory(), tabs);
    if (cur.leaked === prev.leaked && cur.tabViews === prev.tabViews) {
      return cur;
    }
    prev = cur;
  }
  return prev;
}

async function createOrThrow(ctx, driver) {
  const r = await driver.create();
  opSamples(ctx).create.push(r.ms);
  if (r.ms == null || !r.workspace) {
    throw new Error("a created workspace never reached the screen: the leak counts would be wrong");
  }
  return r;
}

async function removeOrThrow(ctx, driver, ws) {
  const r = await driver.remove(ws);
  opSamples(ctx).delete.push(r.ms);
  if (r.ms == null) {
    throw new Error(`workspace ${ws} was not deleted within 30 s`);
  }
}

// NFR-PERF-006: views left after deleting workspaces, and over create/delete loops. Views are counted by the tabs
// of the workspaces this scenario deleted.
export async function runLeaks(ctx) {
  const p = ctx.profile;
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const leaks = {};
  ctx.details.leaks = leaks;
  try {
    await launchInstance(ctx, inst);
    const t = await inst.waitReady((p.readyTimeoutS ?? 60) * 1000);
    if (t.timedOut) {
      throw new Error("the app did not reach wave-ready");
    }
    await driver.attach();
    await sleep(3000);
    const first = await driver.currentWorkspace();
    const created = [];
    const deletedTabs = new Set();
    for (let i = 0; i < p.deletes; i++) {
      const r = await createOrThrow(ctx, driver);
      created.push(r);
      await driver.waitSpare(r.t0);
    }
    await driver.switchTo(first);
    await sleep(1000);
    for (const r of created) {
      await removeOrThrow(ctx, driver, r.workspace);
      deletedTabs.add(r.tab);
      await sleep(500);
    }
    leaks.afterDeletes = { deleted: created.length, ...(await stableLeakedViews(driver, deletedTabs)) };
    ctx.metrics["leak.viewsAfterDeletes"] = single(leaks.afterDeletes.leaked);
    log(`leaks after ${created.length} deletes: ${JSON.stringify(leaks.afterDeletes)}`);

    // The view count is read after a fixed number of loops in every profile, so CI and local runs compare with
    // the same baseline: the tab cache evicts old views, so the count per loop depends on the number of loops.
    const before = memory(inst.pid);
    ctx.meta.memoryMethod ??= before.method;
    const memBefore = before.totalMB;
    const loops = Math.max(p.loops, GatedLoops);
    const loopTabs = new Set();
    for (let i = 0; i < loops; i++) {
      const r = await createOrThrow(ctx, driver);
      await driver.waitSpare(r.t0);
      await removeOrThrow(ctx, driver, r.workspace);
      loopTabs.add(r.tab);
      await sleep(500);
      if (i + 1 === GatedLoops) {
        leaks.gatedLoops = { loops: GatedLoops, ...(await stableLeakedViews(driver, new Set(loopTabs))) };
      }
    }
    await sleep(3000);
    const after = leakedViews(await driver.inventory(), new Set([...deletedTabs, ...loopTabs]));
    const memAfter = memory(inst.pid).totalMB;
    leaks.loops = { loops, ...after, memBeforeMB: memBefore, memAfterMB: memAfter };
    ctx.metrics["leak.viewsAfterLoops"] = single(leaks.gatedLoops.leaked);
    if (loops === MemLoops) {
      ctx.metrics["leak.memGrowthPerLoopMB"] = single(round((memAfter - memBefore) / loops, 1));
    }
    log(`leaks after ${loops} loops: ${JSON.stringify(leaks.loops)}`);
  } finally {
    driver.detach();
    await ctx.dispose(inst);
  }
}

// NFR-PERF-005: first tab with N busy processes, and whether the window stays blank.
export async function runLoad(ctx) {
  const p = ctx.profile;
  const inst = makeInstance(ctx);
  const load = new BusyLoad();
  try {
    await launchInstance(ctx, inst);
    await inst.waitReady();
    await inst.stop();
    load.start(p.loadProcs);
    await sleep(3000);
    await launchInstance(ctx, inst);
    const t = await inst.waitReady(p.loadTimeoutS * 1000);
    let onScreen = null;
    const driver = makeDriver(inst);
    try {
      await driver.attach();
      onScreen = await driver.onScreen();
    } catch (e) {
      log(`load: main process did not answer: ${e.message}`);
    } finally {
      driver.detach();
    }
    load.stop();
    const blank = onScreen == null || onScreen.length === 0 ? 1 : 0;
    ctx.details.load = { busyProcesses: p.loadProcs, timeoutS: p.loadTimeoutS, ...t, onScreen, blank };
    // A timeout is reported as the timeout itself: a lower bound, flagged in the details.
    ctx.metrics["load.firstTabMs"] = single(t.timedOut ? p.loadTimeoutS * 1000 : t.waveReady);
    ctx.metrics["load.blankWindow"] = single(blank);
    log(`load ${p.loadProcs}: wave-ready ${t.timedOut ? "timeout" : `${t.waveReady} ms`}, blank ${blank}`);
  } finally {
    load.stop();
    await ctx.dispose(inst);
  }
}

// Built-in mods on (default) and off: idle CPU, memory and tab view init.
export async function runMods(ctx) {
  const p = ctx.profile;
  const res = {};
  for (const state of ["on", "off"]) {
    const inst = makeInstance(ctx);
    const driver = makeDriver(inst);
    try {
      if (state === "off") {
        inst.writeConfig("molten/mods.json", { enabled: [], disabled: ["copy-box"] });
      }
      await launchInstance(ctx, inst);
      const t = await inst.waitReady();
      await driver.attach();
      await sleep(p.modsSettleS * 1000);
      const cpu = await sampleCpu(inst.pid, { samples: p.samples, intervalS: p.intervalS });
      res[state] = { tabviewInitMs: t.firstTabviewInitMs, cpuPct: cpu.total.value, memMB: memory(inst.pid).totalMB };
      log(`mods ${state}: ${JSON.stringify(res[state])}`);
    } finally {
      driver.detach();
      await ctx.dispose(inst);
    }
  }
  ctx.details.mods = res;
  ctx.metrics["mods.cpuDeltaPct"] = single(round(res.on.cpuPct - res.off.cpuPct, 2));
  ctx.metrics["mods.memDeltaMB"] = single(round(res.on.memMB - res.off.memMB, 1));
  if (p.modsMany) {
    await runManyMods(ctx, res);
  }
}

// A small mod as /mt-morph makes them: one command and a timer that keeps a counter (FR-PERF-014-AC1).
function writePerfMod(inst, id) {
  inst.writeConfig(`mods/${id}/mod.json`, {
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    main: "main.js",
    capabilities: ["commands"],
  });
  inst.writeConfig(
    `mods/${id}/main.js`,
    `export function activate(api) {\n  let n = 0;\n  api.commands.register(${JSON.stringify(id)}, () => String(n));\n  setInterval(() => { n++; }, 1000);\n}\n`
  );
}

// No mod at all against p.modsMany user mods, each with p.modsWorkspaces workspaces visited: what mods add when they
// run in every tab view (FR-PERF-014-AC1: at most 0.5 % CPU and 50 MB).
async function runManyMods(ctx, res) {
  const p = ctx.profile;
  for (const state of ["none", "many"]) {
    const inst = makeInstance(ctx);
    const driver = makeDriver(inst);
    try {
      const ids = [];
      if (state === "many") {
        for (let i = 1; i <= p.modsMany; i++) {
          const id = `perf-mod-${i}`;
          writePerfMod(inst, id);
          ids.push(id);
        }
      }
      inst.writeConfig("molten/mods.json", { enabled: ids, disabled: ["copy-box"] });
      inst.writeData("molten/trust.json", {
        trusted: Object.fromEntries(ids.map((id) => [id, { name: id, trustedat: new Date().toISOString() }])),
      });
      await launchInstance(ctx, inst);
      const t = await inst.waitReady();
      await driver.attach();
      for (let i = 1; i < p.modsWorkspaces; i++) {
        const r = await driver.create();
        log(`mods ${state}: workspace ${i + 1} ${r.ms} ms`);
      }
      await driver.stopPoll();
      await sleep(p.modsSettleS * 1000);
      const cpu = await sampleCpu(inst.pid, { samples: p.samples, intervalS: p.intervalS });
      res[state] = {
        mods: ids.length,
        workspaces: p.modsWorkspaces,
        tabviewInitMs: t.firstTabviewInitMs,
        cpuPct: cpu.total.value,
        memMB: memory(inst.pid).totalMB,
      };
      log(`mods ${state}: ${JSON.stringify(res[state])}`);
    } finally {
      driver.detach();
      await ctx.dispose(inst);
    }
  }
  ctx.metrics["mods.manyCpuDeltaPct"] = single(round(res.many.cpuPct - res.none.cpuPct, 2));
  ctx.metrics["mods.manyMemDeltaMB"] = single(round(res.many.memMB - res.none.memMB, 1));
}

// The focused tab's panels replaced by `count` terminals, each set to the agent state "working" as an agent's hook
// would. They are shell terminals, which draw the panel header, but their "shell" is a script in the instance's root
// that only sleeps: no rc file, no prompt, nothing typed.
const WorkingSetupExpr = (count, shellPath) => `(async () => {
    const tabId = globalStore.get(globalAtoms.staticTabId);
    const tab = await WOS.callBackendService("object", "GetObject", ["tab:" + tabId]);
    const ids = [];
    for (let i = 0; i < ${count}; i++) {
        const oref = await RpcApi.CreateBlockCommand(TabRpcClient, { tabid: tabId,
            blockdef: { meta: { view: "term", controller: "shell", "term:localshellpath": ${JSON.stringify(shellPath)} } } });
        ids.push(String(oref).replace(/^block:/, ""));
    }
    // After the creation: deleting a tab's last panel closes the tab.
    for (const blockid of tab?.blockids ?? []) {
        await RpcApi.DeleteBlockCommand(TabRpcClient, { blockid });
    }
    await new Promise((r) => setTimeout(r, 1500));
    for (const blockid of ids) {
        await TabRpcClient.wshRpcCall("moltenagentstateset", { blockid, state: "working", agent: "claude" },
            { route: "molten:agents", timeout: 5000 });
    }
    return ids.length; })()`;

const WorkingStateExpr = `(() => ({ activity: globalThis.moltenTabActivity?.state() ?? null,
    motion: document.documentElement.dataset.mtMotion ?? null,
    headers: document.querySelectorAll('[data-role="molten-header-working"]').length,
    animations: document.getAnimations().filter((a) => a.playState === "running").length }))()`;

// The working indicators' budget (#473): the whole app with 3, then 10 agents working on the focused tab.
export async function runWorking(ctx) {
  const p = ctx.profile;
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const res = {};
  try {
    // Not exec'd: the script's command line names the root, so the clean-up finds it and its sleep.
    const shellPath = path.join(inst.root, "agent-shell.sh");
    fs.writeFileSync(shellPath, "#!/bin/sh\n/bin/sleep 86400\n", { mode: 0o755 });
    await launchInstance(ctx, inst);
    const t = await inst.waitReady();
    if (t.timedOut) {
      throw new Error("the app did not reach wave-ready");
    }
    await driver.attach();
    await driver.stopPoll();
    await sleep(3000);
    for (const count of [3, 10]) {
      await driver.pageEval(WorkingSetupExpr(count, shellPath));
      // A packaged build's window cannot be given the focus from a page: its view is shown, focused or not.
      const emulated = await driver.emulateFocus();
      await sleep(p.workingSettleS * 1000);
      log(`working ${count}: sampling ${p.samples} x ${p.intervalS} s`);
      const cpu = await sampleCpu(inst.pid, { samples: p.samples, intervalS: p.intervalS });
      const view = await driver.pageEval(WorkingStateExpr);
      res[count] = { ...cpu, view };
      log(`working ${count}: ${cpu.total.value} % ${JSON.stringify(view)}`);
      const shown = emulated
        ? view?.activity === "active"
        : view?.activity === "active" || view?.activity === "visible";
      if (!shown || view?.headers !== count) {
        throw new Error(`working ${count}: the view was ${view?.activity} with ${view?.headers} working headers`);
      }
    }
  } finally {
    driver.detach();
    await ctx.dispose(inst);
  }
  ctx.details.working = res;
  ctx.metrics["working.cpu3Pct"] = res[3].total;
  ctx.metrics["working.cpu10Pct"] = res[10].total;
}

// The transcripts scenario's panes: one terminal for each transcript, in the folder its agent works in, as a terminal
// the developer starts an agent in. Like the working scenario, the "shell" is a script that only sleeps, and the focused
// tab's own panels are replaced once the new ones exist (deleting a tab's last panel closes the tab).
const TranscriptsSetupExpr = (cwds, shellPath) => `(async () => {
    const tabId = globalStore.get(globalAtoms.staticTabId);
    const tab = await WOS.callBackendService("object", "GetObject", ["tab:" + tabId]);
    const ids = [];
    for (const cwd of ${JSON.stringify(cwds)}) {
        const oref = await RpcApi.CreateBlockCommand(TabRpcClient, { tabid: tabId,
            blockdef: { meta: { view: "term", controller: "shell", "term:localshellpath": ${JSON.stringify(shellPath)}, "cmd:cwd": cwd } } });
        ids.push(String(oref).replace(/^block:/, ""));
    }
    for (const blockid of tab?.blockids ?? []) {
        await RpcApi.DeleteBlockCommand(TabRpcClient, { blockid });
    }
    await new Promise((r) => setTimeout(r, 1500));
    return ids; })()`;

// The run starts as a hook's SessionStart would say it; a build that refuses the start flag still gets the working state
// the working scenario sets.
const AgentStartExpr = (blockid) => `(async () => {
    const report = (extra) => TabRpcClient.wshRpcCall("moltenagentstateset",
        { blockid: ${JSON.stringify(blockid)}, state: "working", agent: "claude", ...extra }, { route: "molten:agents", timeout: 5000 });
    try { return await report({ start: true }); } catch { return await report({}); } })()`;

// A view opens its companion and renews the lease (45 s) while it shows it: the harness does the same.
const CompanionOpenExpr = (blockid) =>
  `TabRpcClient.wshRpcCall("moltencompanionopen", { blockid: ${JSON.stringify(blockid)}, viewid: "perf-harness", refresh: true }, { route: "molten:companion", timeout: 10000 })`;

// What a Mission Control view asks every 15 s while it is shown.
const MissionAskExpr = (dir, maxAgeSec) =>
  `TabRpcClient.wshRpcCall("moltenmissionget", { dir: ${JSON.stringify(dir)}, maxagesec: ${maxAgeSec} }, { route: "molten:mission", timeout: 60000 })`;

const CompanionLeaseMs = 20000;

// Runs `fn` every `everyMs` until stopped; a run still going when the next is due is not started again, and a failing
// run is only a missed one.
export function every(everyMs, fn) {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) {
      return;
    }
    busy = true;
    Promise.resolve()
      .then(fn)
      .catch(() => null)
      .finally(() => {
        busy = false;
      });
  }, everyMs);
  return () => clearInterval(timer);
}

// The environment of the agents' world: a home of its own holding their folders, the fake gh in front of the search path
// (the login shell's too, which wavesrv would otherwise ask), and the sizes of what wavesrv publishes counted.
export function workingEnv(root, data) {
  const searchPath = `${data.bin}${path.delimiter}${process.env.PATH ?? ""}`;
  return {
    ...isolatedEnv(root),
    PATH: searchPath,
    MOLTENTERM_LOGIN_PATH: searchPath,
    MOLTENTERM_PERF_SIZES: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

// wavesrv's CPU profile of the window (`debug:pprofport`, read once at start): go tool pprof -top reads it.
async function fetchPprof(port, seconds, file) {
  try {
    const res = await fetch(`http://localhost:${port}/debug/pprof/profile?seconds=${seconds}`);
    if (!res.ok) {
      return null;
    }
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return path.basename(file);
  } catch {
    return null;
  }
}

// The metrics of the window. A counter the build does not have leaves its metric out; what is seen from outside (the fake
// gh's calls, the snapshot files, the programs wavesrv started) is there for every build.
export function transcriptMetrics({ cpu, spawns, counters, gh, snapshots, companionsLive }) {
  const metrics = { "transcripts.cpuPct": cpu.total };
  const put = (id, value) => {
    if (value != null) {
      metrics[id] = single(value);
    }
  };
  put("transcripts.wavesrvCpuPct", cpu.perKind?.wavesrv?.cpuMed);
  put("transcripts.spawnsPerMin", spawns?.gitGhPerMin);
  put("transcripts.ghCallsPerMin", gh?.perMin);
  put("transcripts.snapshotWritesPerMin", snapshots?.writesPerMin);
  put("transcripts.snapshotWrittenKBPerMin", snapshots?.kbPerMin);
  put("transcripts.procTableReadsPerMin", rateOf(counters, "proctree.reads"));
  put("transcripts.transcriptMBReadPerMin", rateOf(counters, "transcript.bytes", 1e6));
  put("transcripts.snapshotPublishesPerMin", rateOf(counters, "mission.publishes"));
  put("transcripts.snapshotPublishedKBPerMin", rateOf(counters, "mission.publishbytes", 1024));
  put("transcripts.companionsLive", companionsLive);
  return metrics;
}

// The agents' world of the transcripts scenario, launched and at work: the invented data, the app started on it, six
// panes whose agents work, their companions followed, Mission Control asked for the project, the transcripts growing and
// the agent committing. `stops` holds what the caller stops, in reverse order, in its finally block; `relaunch` starts
// the app again on the same data (the restart scenario, #2857).
export async function startAgentsAtWork(ctx, inst, driver, w, stops) {
  const p = ctx.profile;
  const data = makeWorkingData(inst.root, DataSizes[w.size]);
  const shellPath = path.join(inst.root, "agent-shell.sh");
  fs.writeFileSync(shellPath, "#!/bin/sh\n/bin/sleep 86400\n", { mode: 0o755 });
  const pprofPort = await freePort();
  inst.writeConfig("settings.json", { "debug:pprofport": pprofPort });
  const launch = async () => {
    await launchInstance(ctx, inst, { extraEnv: workingEnv(inst.root, data) });
    const t = await inst.waitReady((p.readyTimeoutS ?? 60) * 1000);
    if (t.timedOut) {
      throw new Error("the app did not reach wave-ready");
    }
    await driver.attach();
    await driver.stopPoll();
    return t;
  };
  await launch();
  await sleep((w.startS ?? 3) * 1000);

  const blocks = await driver.pageEval(
    TranscriptsSetupExpr(
      data.claude.map((f) => f.cwd),
      shellPath
    )
  );
  await driver.emulateFocus();
  for (const blockid of blocks) {
    await driver.pageEval(AgentStartExpr(blockid));
  }
  // A companion that cannot be opened is a status of its own, which the report shows.
  const openCompanions = async () => {
    const statuses = [];
    for (const blockid of blocks) {
      try {
        statuses.push((await driver.pageEval(CompanionOpenExpr(blockid)))?.status ?? null);
      } catch (e) {
        statuses.push(`error: ${e.message}`);
      }
    }
    return statuses;
  };
  const opened = await openCompanions();
  stops.push(every(CompanionLeaseMs, openCompanions));
  await driver.pageEval(MissionAskExpr(data.project, w.askEveryS));
  stops.push(every(w.askEveryS * 1000, () => driver.pageEval(MissionAskExpr(data.project, w.askEveryS))));

  const grower = new TranscriptGrower({
    claude: data.claude,
    codexNewest: data.codexNewest[0],
    intervalMs: w.growEveryMs ?? 1000,
  });
  grower.start();
  stops.push(() => grower.stop());
  const committer = new AgentCommitter(data.project);
  committer.start(w.commitEveryS * 1000);
  stops.push(() => committer.stop());
  return { data, blocks, pprofPort, opened, openCompanions, grower, committer, relaunch: launch };
}

// Agents at work on a project (#2856): six terminals whose agents' transcripts grow by 2 KB a second (five of a few
// hundred KB, one of 100 MB), their companions open, the project's Mission Control read as a view reads it, an agent
// that commits now and then, a gh that logs each call, and a Codex tree of 2,000 rollouts. The window is the audit's
// phase 2 "working" measurement: what wavesrv costs while agents work, in CPU, programs started, gh calls, snapshot
// writes and, where the build counts them, process-table reads, transcript bytes and snapshots published.
export async function runTranscripts(ctx) {
  const p = ctx.profile;
  const w = p.transcripts;
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const stops = [];
  try {
    const { data, blocks, pprofPort, opened, openCompanions, grower, committer } = await startAgentsAtWork(
      ctx,
      inst,
      driver,
      w,
      stops
    );

    await sleep(w.settleS * 1000);
    const watcher = new SnapshotWatcher(path.join(inst.dataDir, "molten", "mission"));
    watcher.start();
    stops.push(() => watcher.stop());
    const spawns0 = await readSpawns(driver);
    const counters0 = await readCounters(driver);
    const gh0 = readGhCalls(data.ghLog);
    const from = Date.now();
    const samples = Math.max(1, Math.round(w.windowS / p.intervalS));
    log(`transcripts: sampling ${samples} x ${p.intervalS} s with ${data.claude.length} agents at work`);
    const pprofFile = w.pprofS > 0 ? path.join(ctx.outDir, "pprof-transcripts.pb.gz") : null;
    const [cpu, pprof] = await Promise.all([
      sampleCpu(inst.pid, { samples, intervalS: p.intervalS }),
      pprofFile ? fetchPprof(pprofPort, w.pprofS, pprofFile) : null,
    ]);
    const to = Date.now();
    const snapshots = snapshotRate(watcher.stop(), (to - from) / 1000);
    const gh1 = readGhCalls(data.ghLog);
    const counters = counterRates(counters0, await readCounters(driver));
    const spawns = spawnsPerMinute(spawns0, await readSpawns(driver));
    const companions = await openCompanions();
    const ghRates = ghRate(gh0, gh1, from, to);
    const companionsLive = companions.filter((s) => s === "live").length;

    Object.assign(ctx.metrics, transcriptMetrics({ cpu, spawns, counters, gh: ghRates, snapshots, companionsLive }));
    ctx.details.transcripts = {
      windowS: round((to - from) / 1000, 1),
      data: {
        agents: data.claude.length,
        bigTranscriptBytes: data.claude.at(-1).size,
        rollouts: DataSizes[w.size].rollouts,
        branches: data.repo.headCount,
        tags: data.repo.tags,
        worktrees: data.repo.worktrees.length,
      },
      cpu,
      spawns,
      counters,
      gh: ghRates && { ...ghRates, byCommand: gh1?.byCommand },
      snapshots,
      companions: { whenOpened: opened, atEnd: companions, live: companionsLive },
      grownBytes: grower.appended,
      agentCommits: committer.count,
      pprof,
    };
    log(
      `transcripts: wavesrv ${cpu.perKind?.wavesrv?.cpuMed ?? "?"} %, ${companionsLive} of ${blocks.length} companions live, ` +
        `${ghRates?.perMin ?? "?"} gh calls/min, ${snapshots?.writesPerMin ?? "?"} snapshot writes/min`
    );
  } finally {
    for (const stop of stops.reverse()) {
      await stop();
    }
    driver.detach();
    await ctx.dispose(inst);
  }
}

// Workspace operation latencies, pooled across the session and leaks scenarios so that the p95 rests on enough
// samples. An operation that never reached the screen is a null sample: it is counted in ws.failedOps, not in the p95.
function opSamples(ctx) {
  ctx.details.workspaces ??= {};
  ctx.details.workspaces.samples ??= { create: [], switchNew: [], switchVisited: [], delete: [] };
  return ctx.details.workspaces.samples;
}

export function finalize(ctx) {
  const samples = ctx.details.workspaces?.samples;
  if (!samples) {
    return;
  }
  const ops = {
    create: "ws.createP95Ms",
    switchNew: "ws.switchNewP95Ms",
    switchVisited: "ws.switchVisitedP95Ms",
    delete: "ws.deleteP95Ms",
  };
  let failed = 0;
  for (const [op, id] of Object.entries(ops)) {
    if (samples[op].length) {
      ctx.metrics[id] = summarize(samples[op], "p95");
      failed += samples[op].filter((x) => x == null).length;
    }
  }
  ctx.metrics["ws.failedOps"] = single(failed);
}

export const Runners = {
  bundle: runBundle,
  startup: runStartup,
  session: runSession,
  leaks: runLeaks,
  load: runLoad,
  mods: runMods,
  working: runWorking,
  transcripts: runTranscripts,
  hiddenviews: runHiddenViews,
  webviews: runWebviews,
  restart: runRestart,
  windowstates: runWindowStates,
};
