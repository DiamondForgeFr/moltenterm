// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The scenarios of the packaged baseline (#2857, phase 2 of the audit #2829), for the leads that wait for its numbers:
//   hiddenviews  memory per hidden tab view with 3, 2 and 0 of them, and the GPU process with 20 terminals in a view,
//                shown then hidden (leads 7 and 10);
//   webviews     a browser panel's page shown, frozen once hidden, then discarded (lead 4);
//   restart      wavesrv stopped while agents work: how long until every pane and companion is live again;
//   windowstates idle with the window focused, unfocused, hidden and minimised, at 1 and 6 workspaces (lead 8).
// Each one starts its own instance and stops everything it started in its finally block (the instance, a page server,
// the agents' timers, a window it hid or minimised), whether it succeeded or failed. What a build cannot be made to do
// is reported with its reason and never faked.

/* global console, process, setTimeout */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { evaluate } from "./cdp.mjs";
import { makeDriver } from "./packaged.mjs";
import { memory, processKind, sampleCpu, snapshot } from "./procs.mjs";
import { trace } from "./renderer.mjs";
import { launchInstance, makeInstance, memoryWithViews, Profiles, startAgentsAtWork } from "./scenarios.mjs";
import { round, single, summarize } from "./stats.mjs";
import { MacWindowControl, OutsideWindowDriver, stateReached } from "./window-os.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.error(`perf: ${msg}`);

// A scenario's settings: the profile's, else full's (a profile that does not list the scenario can still be asked for
// it with --scenarios).
function settingsOf(ctx, key) {
  return ctx.profile[key] ?? Profiles.full[key];
}

// A metric the run did not get (no GPU process, a page that never went) stays out of the report rather than null.
function put(ctx, id, summary) {
  if (summary?.value != null) {
    ctx.metrics[id] = summary;
  }
}

// The fixed pauses of a scenario, which a test shortens: after a launch (the page settles), between two memory
// snapshots, between two looks at the views or the pages, and before the GPU process is read with the terminals open.
function pausesOf(s) {
  return {
    startMs: (s.startS ?? 3) * 1000,
    gapMs: (s.memGapS ?? 3) * 1000,
    pollMs: s.pollMs ?? 1000,
    gpuSettleMs: (s.gpuSettleS ?? 10) * 1000,
  };
}

async function launchReady(ctx, inst, driver, opts) {
  await launchInstance(ctx, inst, opts);
  const t = await inst.waitReady((ctx.profile.readyTimeoutS ?? 60) * 1000);
  if (t.timedOut) {
    throw new Error("the app did not reach wave-ready");
  }
  await driver.attach();
  return t;
}

async function relaunch(ctx, inst, driver, opts) {
  driver.detach();
  await inst.stop();
  await sleep(1000);
  return launchReady(ctx, inst, driver, opts);
}

// A few memory snapshots a few seconds apart, so that a number gets a median and a spread.
async function memSnapshots(inst, driver, n, gapMs = 3000) {
  const snaps = [];
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      await sleep(gapMs);
    }
    snaps.push(await memoryWithViews(inst, driver));
  }
  return snaps;
}

const sum = (xs) =>
  round(
    xs.reduce((a, b) => a + b, 0),
    1
  );

// A terminal whose "shell" only sleeps: no rc file, no prompt, nothing typed. Not exec'd: the script's command line names
// the root, so the clean-up finds it and its sleep.
function idleShell(inst) {
  const file = path.join(inst.root, "idle-shell.sh");
  fs.writeFileSync(file, "#!/bin/sh\n/bin/sleep 86400\n", { mode: 0o755 });
  return file;
}

// --- hidden views

// moltenterm:hiddentabviews takes 1 to 10 views. 0 is the app relaunched on its workspaces: only the one on screen has a
// view, the others get one when they are shown.
export function hiddenViewSettings(count) {
  return count > 0 ? { "moltenterm:hiddentabviews": count } : {};
}

function hiddenOf(inv) {
  const tabViews = inv.filter((w) => w.isTabView);
  return {
    tabViews: tabViews.length,
    hidden: tabViews.filter((w) => typeof w.tabId === "string" && !w.tabId.startsWith("__") && !w.onScreen).length,
    spares: tabViews.filter((w) => w.tabId == null).length,
  };
}

// The hidden views once the budget has run: two reads `pollMs` apart that agree, at most `want` of them, or the last
// read after `timeoutMs` (the report then says how many there were).
export async function settledHiddenViews(driver, want, { timeoutMs = 30000, pollMs = 1000 } = {}) {
  const end = Date.now() + timeoutMs;
  let prev = hiddenOf(await driver.inventory());
  while (Date.now() < end) {
    await sleep(pollMs);
    const cur = hiddenOf(await driver.inventory());
    if (cur.hidden === prev.hidden && cur.tabViews === prev.tabViews && cur.hidden <= want) {
      return cur;
    }
    prev = cur;
  }
  return prev;
}

export function hiddenViewRow(count, seen, snaps) {
  const perView = snaps.flatMap((m) => m.views.hiddenMB);
  const gpu = snaps.map((m) => m.byKind.gpu).filter((x) => x != null);
  const active = snaps.map((m) => m.views.activeMB).filter((x) => x != null);
  return {
    asked: count,
    ...seen,
    total: summarize(snaps.map((m) => m.totalMB)),
    gpu: gpu.length ? summarize(gpu) : single(null),
    active: active.length ? summarize(active) : single(null),
    perView: perView.length ? summarize(perView) : single(null),
    hiddenSum: summarize(snaps.map((m) => sum(m.views.hiddenMB))),
  };
}

const TerminalsExpr = (count, shellPath) => `(async () => {
    const tabId = globalStore.get(globalAtoms.staticTabId);
    for (let i = 0; i < ${count}; i++) {
        await RpcApi.CreateBlockCommand(TabRpcClient, { tabid: tabId,
            blockdef: { meta: { view: "term", controller: "shell", "term:localshellpath": ${JSON.stringify(shellPath)} } } });
    }
    return ${count}; })()`;

// The GPU process with `gpuTerminals` terminals in the view on screen, then `gpuHiddenWaitS` after another workspace
// hid it (a hidden terminal gives its WebGL buffers back 10 s after its document is hidden).
async function gpuWithTerminals(inst, driver, hv, shellPath, memSamples) {
  const pauses = pausesOf(hv);
  const first = await driver.currentWorkspace();
  await driver.pageEval(TerminalsExpr(hv.gpuTerminals, shellPath));
  await sleep(pauses.gpuSettleMs);
  const shown = await memSnapshots(inst, driver, memSamples, pauses.gapMs);
  let target = (await driver.listWorkspaces()).map((w) => w.id).find((id) => id !== first);
  if (target == null) {
    target = (await driver.create()).workspace;
  } else {
    const r = await driver.switchTo(target);
    await driver.waitSpare(r.t0);
  }
  await driver.stopPoll();
  await sleep(hv.gpuHiddenWaitS * 1000);
  const hidden = await memSnapshots(inst, driver, memSamples, pauses.gapMs);
  const gpuOf = (snaps) => {
    const xs = snaps.map((m) => m.byKind.gpu).filter((x) => x != null);
    return xs.length ? summarize(xs) : single(null);
  };
  return {
    terminals: hv.gpuTerminals,
    hiddenWaitS: hv.gpuHiddenWaitS,
    shownGpu: gpuOf(shown),
    hiddenGpu: gpuOf(hidden),
    shownTotal: summarize(shown.map((m) => m.totalMB)),
    hiddenTotal: summarize(hidden.map((m) => m.totalMB)),
  };
}

// Memory per hidden tab view (FR-PERF-008): one instance with `workspaces` workspaces, relaunched for each count so that
// its views are clean (FR-PERF-001), every workspace shown once, then the first one on screen while the budget keeps
// `count` of the others. The GPU part runs last, on the relaunched app.
export async function runHiddenViews(ctx) {
  const p = ctx.profile;
  const hv = settingsOf(ctx, "hiddenViews");
  const pauses = pausesOf(hv);
  const memSamples = p.memSamples ?? 4;
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const res = { workspaces: null, counts: {} };
  ctx.details.hiddenViews = res;
  try {
    const shellPath = idleShell(inst);
    await launchReady(ctx, inst, driver);
    await sleep(pauses.startMs);
    for (let i = 1; i < hv.workspaces; i++) {
      const r = await driver.create();
      if (r.ms == null) {
        throw new Error("a created workspace never reached the screen");
      }
      await driver.waitSpare(r.t0);
    }
    res.workspaces = (await driver.listWorkspaces()).length;
    for (const count of hv.counts) {
      inst.writeConfig("settings.json", hiddenViewSettings(count));
      await relaunch(ctx, inst, driver);
      await sleep(pauses.startMs);
      const first = await driver.currentWorkspace();
      if (count > 0) {
        for (const ws of (await driver.listWorkspaces()).map((w) => w.id).filter((id) => id !== first)) {
          const r = await driver.switchTo(ws);
          await driver.waitSpare(r.t0);
        }
        await driver.switchTo(first);
      }
      await driver.stopPoll();
      const seen = await settledHiddenViews(driver, count, { pollMs: pauses.pollMs });
      await sleep(hv.settleS * 1000);
      const snaps = await memSnapshots(inst, driver, memSamples, pauses.gapMs);
      const row = hiddenViewRow(count, seen, snaps);
      res.counts[count] = row;
      ctx.details.memory[`${res.workspaces} ws, ${count} hidden views asked`] = snaps.at(-1);
      ctx.meta.memoryMethod ??= snaps.at(-1).method;
      put(ctx, `views.hidden${count}TotalMB`, row.total);
      put(ctx, `views.hidden${count}GpuMB`, row.gpu);
      put(ctx, `views.hidden${count}Count`, single(seen.hidden));
      if (count > 0) {
        put(ctx, `views.hidden${count}PerViewMB`, row.perView);
        put(ctx, `views.hidden${count}SumMB`, row.hiddenSum);
      }
      log(
        `hidden views ${count}: ${seen.hidden} hidden, total ${row.total.value} MB, per view ${row.perView.value} MB`
      );
    }
    res.gpu = await gpuWithTerminals(inst, driver, hv, shellPath, memSamples);
    put(ctx, "views.gpuTerminalsShownMB", res.gpu.shownGpu);
    put(ctx, "views.gpuTerminalsHiddenMB", res.gpu.hiddenGpu);
    log(
      `GPU with ${hv.gpuTerminals} terminals: shown ${res.gpu.shownGpu.value} MB, hidden ${res.gpu.hiddenGpu.value} MB`
    );
  } finally {
    driver.detach();
    await ctx.dispose(inst);
  }
}

// --- webviews

// A page that keeps its renderer busy as a live page does (a canvas drawn every frame, a 16 ms timer), and counts its
// timer's runs: a frozen page counts nothing, a hidden one is throttled to about one run a second.
export const WebviewPage = `<!doctype html>
<html><head><meta charset="utf-8"><title>perf page</title></head>
<body><canvas id="c" width="640" height="360"></canvas><script>
window.__mtperfTicks = 0;
window.__mtperfFrames = 0;
setInterval(() => { window.__mtperfTicks++; }, 16);
const g = document.getElementById("c").getContext("2d");
function draw(t) {
  window.__mtperfFrames++;
  g.clearRect(0, 0, 640, 360);
  g.fillRect((t / 4) % 640, 160, 40, 40);
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
</script></body></html>
`;

// The page server, on the loopback only, for the run: `close()` ends it and every connection it holds.
export function startPageServer(html = WebviewPage) {
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" || (req.url !== "/" && req.url !== "/index.html")) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

// A browser panel on the page, in the tab on screen, saved as a page the user typed (FR-BRW-014): a local page then opens
// without the question a terminal's link gets.
export const BrowserPanelExpr = (url) => `(async () => {
    const tabId = globalStore.get(globalAtoms.staticTabId);
    const id = "perf-" + Date.now().toString(36);
    const url = ${JSON.stringify(url)};
    const oref = await RpcApi.CreateBlockCommand(TabRpcClient, { tabid: tabId, blockdef: { meta: {
        view: "molten-browser", url, "molten:browser:tabs": [{ id, url, allowed: true }], "molten:browser:active": id } } });
    return String(oref).replace(/^block:/, ""); })()`;

const TicksExpr = `({ ticks: window.__mtperfTicks ?? null, frames: window.__mtperfFrames ?? null })`;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function readTicks(driver, urlRe) {
  const rows = await driver.evalWebviews(urlRe, TicksExpr);
  return rows.find((r) => r.value?.ticks != null)?.value ?? null;
}

// The page's timer runs a second over `windowS`, null when the page is not there or does not answer.
export async function tickRate(driver, urlRe, windowS) {
  const a = await readTicks(driver, urlRe);
  const t0 = Date.now();
  await sleep(windowS * 1000);
  const b = await readTicks(driver, urlRe);
  if (a == null || b == null) {
    return null;
  }
  const s = (Date.now() - t0) / 1000;
  return { ticksPerS: round((b.ticks - a.ticks) / s, 1), framesPerS: round((b.frames - a.frames) / s, 1) };
}

async function waitWebview(driver, urlRe, timeoutMs, pollMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const t = await readTicks(driver, urlRe).catch(() => null);
    if (t?.ticks > 0) {
      return true;
    }
    await sleep(pollMs);
  }
  return false;
}

// Until no webview shows the page any more (the panel dropped it), or the deadline: the time it went, or null.
async function waitGone(driver, urlRe, deadline, pollMs) {
  while (Date.now() < deadline) {
    const rows = await driver.evalWebviews(urlRe, "1").catch(() => null);
    if (rows != null && rows.length === 0) {
      return Date.now();
    }
    await sleep(pollMs);
  }
  return null;
}

function webviewRow(snaps, rate) {
  const guest = snaps.flatMap((m) => m.views.webviewMB);
  return {
    present: snaps.at(-1).views.webviewMB.length,
    guest: guest.length ? summarize(guest) : single(null),
    total: summarize(snaps.map((m) => m.totalMB)),
    rate,
  };
}

// Hidden browser pages frozen and discarded (FR-PERF-013): a page shown in a browser panel, its workspace left for a
// new one (the page is then hidden), measured once the app has frozen it (5 s after) and once it has discarded it
// (moltenterm:hiddenpagediscardmin, 1 minute for the run).
export async function runWebviews(ctx) {
  const p = ctx.profile;
  const wv = settingsOf(ctx, "webviews");
  const pauses = pausesOf(wv);
  const memSamples = p.memSamples ?? 4;
  let server = null;
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const res = { discardMin: wv.discardMin };
  ctx.details.webviews = res;
  try {
    server = await startPageServer();
    const urlRe = new RegExp(`^${escapeRe(server.url)}`);
    inst.writeConfig("settings.json", { "moltenterm:hiddenpagediscardmin": wv.discardMin });
    await launchReady(ctx, inst, driver);
    await sleep(pauses.startMs);
    res.block = await driver.pageEval(BrowserPanelExpr(server.url));
    if (!(await waitWebview(driver, urlRe, (wv.pageTimeoutS ?? 30) * 1000, pauses.pollMs))) {
      throw new Error(`the browser panel's page (${server.url}) never ran: no webview answered with its counter`);
    }
    await driver.stopPoll();
    await sleep(wv.shownSettleS * 1000);
    const shownRate = await tickRate(driver, urlRe, wv.tickWindowS);
    const shownSnaps = await memSnapshots(inst, driver, memSamples, pauses.gapMs);
    res.shown = webviewRow(shownSnaps, shownRate);
    ctx.details.memory["webview shown"] = shownSnaps.at(-1);
    ctx.meta.memoryMethod ??= shownSnaps.at(-1).method;

    const r = await driver.create();
    if (r.ms == null) {
      throw new Error("the new workspace never reached the screen: the page was not hidden");
    }
    const hiddenAt = r.t0 + r.ms;
    await driver.waitSpare(r.t0);
    await driver.stopPoll();
    await sleep(Math.max(0, hiddenAt + wv.frozenWaitS * 1000 - Date.now()));
    const frozenRate = await tickRate(driver, urlRe, wv.tickWindowS);
    const frozenSnaps = await memSnapshots(inst, driver, memSamples, pauses.gapMs);
    res.frozen = { ...webviewRow(frozenSnaps, frozenRate), afterS: wv.frozenWaitS };
    ctx.details.memory["webview hidden (frozen)"] = frozenSnaps.at(-1);
    // A frozen page runs nothing: its timer does not move. A hidden page that was not frozen still runs about once a
    // second.
    res.frozen.isFrozen = frozenRate != null ? frozenRate.ticksPerS === 0 : null;

    const deadline = hiddenAt + Math.max(wv.discardTimeoutS, wv.discardMin * 60 + 60) * 1000;
    const goneAt = await waitGone(driver, urlRe, deadline, pauses.pollMs);
    res.discardAfterS = goneAt == null ? null : round((goneAt - hiddenAt) / 1000, 1);
    res.discardLogged = inst.log(hiddenAt).some((l) => /\[#459\] discarding a page hidden/.test(l.s));
    await sleep(pauses.startMs);
    const discardedSnaps = await memSnapshots(inst, driver, memSamples, pauses.gapMs);
    res.discarded = webviewRow(discardedSnaps, null);
    ctx.details.memory[goneAt == null ? "webview hidden (not discarded)" : "webview discarded"] = discardedSnaps.at(-1);

    put(ctx, "webview.shownMB", res.shown.guest);
    put(ctx, "webview.frozenMB", res.frozen.guest);
    put(ctx, "webview.totalShownMB", res.shown.total);
    put(ctx, "webview.totalFrozenMB", res.frozen.total);
    if (goneAt != null) {
      put(ctx, "webview.totalDiscardedMB", res.discarded.total);
      put(ctx, "webview.discardAfterS", single(res.discardAfterS));
    }
    put(ctx, "webview.ticksShownPerS", single(shownRate?.ticksPerS));
    put(ctx, "webview.ticksFrozenPerS", single(frozenRate?.ticksPerS));
    log(
      `webview: shown ${res.shown.guest.value} MB, frozen ${res.frozen.guest.value} MB (frozen: ${res.frozen.isFrozen}), ` +
        `discarded after ${res.discardAfterS ?? "never"} s, total ${res.shown.total.value} / ${res.frozen.total.value} / ${res.discarded.total.value} MB`
    );
  } finally {
    driver.detach();
    await ctx.dispose(inst);
    await server?.close();
  }
}

// --- restart

const BlockStatusExpr = (ids) => `(async () => { const out = {};
    for (const id of ${JSON.stringify(ids)}) {
        try { out[id] = (await WOS.callBackendService("block", "GetControllerStatus", [id]))?.shellprocstatus ?? null; }
        catch (e) { out[id] = "error"; }
    }
    return out; })()`;

async function terminalStatuses(driver, blocks) {
  try {
    return await driver.pageEval(BlockStatusExpr(blocks));
  } catch {
    return null;
  }
}

const liveCount = (statuses) => (statuses ?? []).filter((s) => s === "live").length;

async function waitExit(inst, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!inst.mainAlive()) {
      return Date.now();
    }
    await sleep(100);
  }
  return null;
}

// What the restart measured, in ms from the moment wavesrv was stopped.
export function restartMetrics(res) {
  const m = {};
  const put = (id, v) => {
    if (v != null) {
      m[id] = single(v);
    }
  };
  put("restart.inPlace", res.inPlace ? 1 : 0);
  put("restart.appExitMs", res.appExitMs);
  put("restart.waveReadyMs", res.waveReadyMs);
  put("restart.terminalsLiveMs", res.terminalsLiveMs);
  put("restart.companionsLiveMs", res.companionsLiveMs);
  if (res.terminalsLiveMs != null && res.companionsLiveMs != null) {
    put("restart.viewsLiveMs", Math.max(res.terminalsLiveMs, res.companionsLiveMs));
  }
  return m;
}

// wavesrv stopped while agents work (the transcripts scenario's world): v1.0.0 quits when wavesrv ends, so the app is
// started again on the same data, as the developer would; a build that restarts wavesrv by itself is left to do it
// (`inPlace`). Measured from the stop: the app's exit, wave-ready, every pane's shell running again, and as many
// companions live as before.
export async function runRestart(ctx) {
  const rs = settingsOf(ctx, "restart");
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const stops = [];
  const res = {};
  ctx.details.restart = res;
  try {
    const world = await startAgentsAtWork(ctx, inst, driver, rs, stops);
    await sleep(rs.settleS * 1000);
    res.before = { terminals: await terminalStatuses(driver, world.blocks), companions: await world.openCompanions() };
    const wantCompanions = liveCount(res.before.companions);
    const wavesrv = snapshot(inst.pid).find((x) => processKind(x, inst.pid) === "wavesrv");
    if (wavesrv == null) {
      throw new Error("no wavesrv process under the app");
    }
    const t0 = Date.now();
    process.kill(wavesrv.pid, "SIGTERM");
    log(`restart: wavesrv ${wavesrv.pid} stopped`);
    const exitedAt = await waitExit(inst, rs.exitTimeoutS * 1000);
    res.inPlace = exitedAt == null;
    res.appExitMs = exitedAt == null ? null : exitedAt - t0;
    driver.detach();
    if (exitedAt != null) {
      const t = await world.relaunch();
      res.relaunchWaveReadyMs = t.waveReady;
      res.waveReadyMs = inst.startMs + t.waveReady - t0;
    } else {
      await driver.attach();
    }
    const end = t0 + rs.liveTimeoutS * 1000;
    res.terminalsLiveMs = null;
    res.companionsLiveMs = null;
    while (Date.now() < end && (res.terminalsLiveMs == null || res.companionsLiveMs == null)) {
      if (res.terminalsLiveMs == null) {
        const statuses = await terminalStatuses(driver, world.blocks);
        if (statuses != null && world.blocks.every((b) => statuses[b] === "running")) {
          res.terminalsLiveMs = Date.now() - t0;
        }
        res.after = { ...res.after, terminals: statuses };
      }
      if (res.companionsLiveMs == null) {
        const companions = await world.openCompanions();
        if (liveCount(companions) >= wantCompanions) {
          res.companionsLiveMs = Date.now() - t0;
        }
        res.after = { ...res.after, companions };
      }
      await sleep(rs.pollMs ?? 500);
    }
    res.liveByDeadline = res.terminalsLiveMs != null && res.companionsLiveMs != null;
    Object.assign(ctx.metrics, restartMetrics(res));
    log(
      `restart: ${res.inPlace ? "recovered in place" : `app quit after ${res.appExitMs} ms, wave-ready ${res.waveReadyMs} ms`}, ` +
        `terminals live ${res.terminalsLiveMs ?? "never"} ms, companions live ${res.companionsLiveMs ?? "never"} ms`
    );
  } finally {
    for (const stop of stops.reverse()) {
      await stop();
    }
    driver.detach();
    await ctx.dispose(inst);
  }
}

// --- window states

const AnimationsExpr = `document.getAnimations().filter((a) => a.playState === "running").length`;

const titleCase = (s) => s[0].toUpperCase() + s.slice(1);

// The window states through the driver (the dev build's main process) or from outside (a packaged build).
function windowsOf(driver, outside) {
  if (driver.drivesWindow) {
    return { drive: (state) => driver.driveWindow(state), undo: () => driver.undoWindow() };
  }
  return { drive: async (state) => outside.drive(state), undo: async () => outside.restore() };
}

async function viewRow(driver, tabId) {
  try {
    return (await driver.viewStates()).find((r) => r.tabId === tabId) ?? null;
  } catch {
    return null;
  }
}

async function waitState(driver, tabId, state, timeoutMs, pollMs = 250) {
  const end = Date.now() + timeoutMs;
  let row = null;
  for (;;) {
    row = await viewRow(driver, tabId);
    if (stateReached(state, row)) {
      return { reached: true, row };
    }
    if (Date.now() >= end) {
      return { reached: false, row };
    }
    await sleep(pollMs);
  }
}

// One state: driven, checked against what the tab view says, then idle CPU, memory, running animations and frames over a
// trace. A state that cannot be driven or is not reached has no numbers, only the reason or what the view said.
async function measureState(ctx, inst, driver, windows, state, tabId, label) {
  const p = ctx.profile;
  const ws = settingsOf(ctx, "windowStates");
  const d = await windows.drive(state);
  const out = { state, how: d.how, driven: d.driven, reason: d.reason ?? null };
  if (!d.driven) {
    log(`window ${label} ${state}: not driven (${d.reason})`);
    return out;
  }
  const reach = await waitState(driver, tabId, state, ws.reachTimeoutS * 1000, ws.pollMs);
  out.reached = reach.reached;
  out.observed = reach.row && { state: reach.row.state, visibility: reach.row.visibility, focused: reach.row.focused };
  if (!reach.reached) {
    log(`window ${label} ${state}: not reached, the view says ${reach.row?.state ?? "nothing"}`);
    return out;
  }
  await sleep(ws.settleS * 1000);
  log(`window ${label} ${state}: sampling ${p.samples} x ${p.intervalS} s`);
  const cpu = await sampleCpu(inst.pid, { samples: p.samples, intervalS: p.intervalS });
  // Still in the state at the end: a click of the developer's during the samples would make them another state's.
  out.held = stateReached(state, await viewRow(driver, tabId));
  const mem = memory(inst.pid);
  ctx.meta.memoryMethod ??= mem.method;
  out.memMB = mem.totalMB;
  out.byKind = mem.byKind;
  const page = await driver.pageForTab(tabId);
  try {
    out.animations = await evaluate(page, AnimationsExpr);
    out.trace = await trace(page, p.traceS ?? 5, null);
  } finally {
    page.close();
  }
  out.cpu = cpu.total;
  ctx.details.idle[`${label} ${state} (window states)`] = { ...cpu, window: await driver.windowState() };
  if (out.held) {
    const k = `${label}${titleCase(state)}`;
    ctx.metrics[`window.cpu${k}Pct`] = cpu.total;
    ctx.metrics[`window.mem${k}MB`] = single(mem.totalMB);
    ctx.metrics[`window.animations${k}`] = single(out.animations);
    ctx.metrics[`window.frames${k}PerS`] = single(out.trace.animationFramesPerS);
  }
  log(`window ${label} ${state}: ${cpu.total.value} %, ${mem.totalMB} MB, ${out.animations} animations running`);
  return out;
}

// Up to `count` workspaces, the app relaunched on them (clean views, FR-PERF-001) and each one shown once, the first one
// on screen at the end, as the session scenario does for its idle at 6 workspaces.
async function growWorkspaces(ctx, inst, driver, count, startMs) {
  const have = (await driver.listWorkspaces()).length;
  for (let i = have; i < count; i++) {
    const r = await driver.create();
    if (r.ms == null) {
      throw new Error("a created workspace never reached the screen");
    }
    await driver.waitSpare(r.t0);
  }
  await relaunch(ctx, inst, driver);
  await sleep(startMs);
  const first = await driver.currentWorkspace();
  for (const ws of (await driver.listWorkspaces()).map((w) => w.id).filter((id) => id !== first)) {
    const r = await driver.switchTo(ws);
    await driver.waitSpare(r.t0);
  }
  await driver.switchTo(first);
  await driver.stopPoll();
}

// Idle with the window focused, unfocused, hidden and minimised (DS-PERF-008), at each workspace count. The dev build's
// window is driven by its main process; a packaged build's from outside, which on macOS can activate it, give the focus
// back to the program that had it, hide it, and minimise it only with --ax-minimise (README, "Window states").
// `ctx.windowControl` replaces the operating system in a test.
export async function runWindowStates(ctx) {
  const p = ctx.profile;
  const ws = settingsOf(ctx, "windowStates");
  const states = ctx.options?.windowStates ?? ws.states;
  const background = ctx.meta.background !== false;
  const inst = makeInstance(ctx);
  const driver = makeDriver(inst);
  const res = { background, states: {}, workspaces: ws.workspaces };
  ctx.details.windowStates = res;
  let outside = null;
  try {
    const control =
      ctx.windowControl ?? (!driver.drivesWindow && process.platform === "darwin" ? new MacWindowControl() : null);
    // The program the developer was in, before the instance opens (in --foreground it then takes the focus).
    const other = control != null && !background ? control.frontmost() : null;
    await launchReady(ctx, inst, driver);
    if (!driver.drivesWindow) {
      outside = new OutsideWindowDriver({
        pid: inst.pid,
        control,
        background,
        platform: ctx.windowControl ? "darwin" : process.platform,
        axMinimise: !!ctx.options?.axMinimise,
        other: other === inst.pid ? null : other,
      });
    }
    const windows = windowsOf(driver, outside);
    for (const count of ws.workspaces) {
      if (count > 1) {
        await growWorkspaces(ctx, inst, driver, count, pausesOf(ws).startMs);
        if (outside) {
          outside.pid = inst.pid;
        }
      }
      await driver.stopPoll();
      await sleep(p.settleS * 1000);
      const tabId = (await driver.onScreen())[0];
      if (tabId == null) {
        throw new Error("no tab view on screen to measure");
      }
      const label = `${count}ws`;
      for (const state of states) {
        try {
          res.states[`${label} ${state}`] = await measureState(ctx, inst, driver, windows, state, tabId, label);
        } finally {
          await windows.undo();
        }
      }
      // Shown and in front again before workspaces are made (a packaged build is driven through the page on screen).
      await windows.drive("focused");
      await waitState(driver, tabId, "focused", ws.reachTimeoutS * 1000, ws.pollMs);
    }
  } finally {
    outside?.giveBack();
    driver.detach();
    await ctx.dispose(inst);
  }
}
