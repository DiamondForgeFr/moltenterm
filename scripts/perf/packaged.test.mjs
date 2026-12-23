// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

/* global process, setImmediate */

import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Instance } from "./lib/instance.mjs";
import {
  executableOf,
  isolatedEnv,
  isOnScreenState,
  makeDriver,
  onScreenIds,
  packagedAppInfo,
  PackagedDriver,
  PageHub,
  pickBurned,
  RendererAttribution,
  rendererPids,
  TabViewUrl,
} from "./lib/packaged.mjs";
import { planRun } from "./lib/plan.mjs";
import { launchInstance, makeInstance, Profiles, Runners } from "./lib/scenarios.mjs";
import { Driver } from "./lib/workspace.mjs";

// Two of these tests start a program and stop it with the clean-up that lists every process of the machine: on a loaded
// machine that is seconds, and the 5 s default would measure the machine. The bound only ends a stuck run.
vi.setConfig({ testTimeout: 60000 });

const temps = [];
function tempDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The processes of an app as CDP's SystemInfo.getProcessInfo lists them, and what a page does to them: a page that
// burns its renderer adds the burn to that process's CPU time, every other process idles by a hair.
function fakeProcesses(pages) {
  const world = { cpu: new Map(), owner: new Map(), burns: [], processInfoCalls: 0 };
  world.cpu.set(100, 5);
  world.cpu.set(200, 1);
  for (const [id, pid] of Object.entries(pages)) {
    world.owner.set(id, pid);
    world.cpu.set(pid, 1);
  }
  world.processInfo = async () => {
    world.processInfoCalls++;
    for (const pid of world.cpu.keys()) {
      world.cpu.set(pid, world.cpu.get(pid) + 0.004);
    }
    return [...world.cpu].map(([id, cpuTime]) => ({
      id,
      type: id === 100 ? "browser" : id === 200 ? "gpu" : "renderer",
      cpuTime,
    }));
  };
  world.burn = async (id, ms) => {
    world.burns.push(id);
    const pid = world.owner.get(id);
    if (pid == null) {
      throw new Error(`no page ${id}`);
    }
    world.cpu.set(pid, world.cpu.get(pid) + ms / 1000);
  };
  world.kindOf = (pid) => (pid === 100 ? "main" : pid === 200 ? "gpu" : world.cpu.has(pid) ? "renderer" : null);
  return world;
}

describe("renderer attribution", () => {
  const before = [
    { id: 1, type: "browser", cpuTime: 9 },
    { id: 11, type: "renderer", cpuTime: 1 },
    { id: 12, type: "renderer", cpuTime: 1 },
    { id: 13, type: "renderer", cpuTime: 1 },
  ];
  const moved = (deltas) => before.map((p) => ({ ...p, cpuTime: p.cpuTime + (deltas[p.id] ?? 0) }));

  it("picks the renderer whose CPU time moved by the burn, whatever the other processes did", () => {
    const after = moved({ 1: 0.6, 11: 0.01, 12: 0.31, 13: 0.02 });
    expect(pickBurned(before, after, 0.3, [11, 12, 13])).toBe(12);
  });

  it("tells nothing when nothing moved enough, or when two renderers moved alike", () => {
    expect(pickBurned(before, moved({ 12: 0.05 }), 0.3, [11, 12, 13])).toBeNull();
    expect(pickBurned(before, moved({ 11: 0.3, 12: 0.28 }), 0.3, [11, 12, 13])).toBeNull();
    expect(pickBurned(before, moved({}), 0.3, [])).toBeNull();
  });

  it("calls a process a renderer by the process tree, else by the name CDP gives it", () => {
    const info = [
      { id: 1, type: "Browser" },
      { id: 2, type: "Tab" },
      { id: 3, type: "renderer" },
      { id: 4, type: "GPU" },
    ];
    expect(rendererPids(info, null)).toEqual([2, 3]);
    expect(rendererPids(info, (pid) => ({ 1: "main", 2: "gpu", 3: "renderer", 4: "renderer" })[pid] ?? null)).toEqual([
      3, 4,
    ]);
  });

  it("burns each page but the last, which the one renderer left belongs to", async () => {
    const world = fakeProcesses({ a: 11, b: 12, c: 13 });
    const attribution = new RendererAttribution({ processInfo: world.processInfo, burn: world.burn, burnMs: 300 });
    const got = await attribution.resolve(["a", "b", "c"], world.kindOf);
    expect([...got]).toEqual([
      ["a", 11],
      ["b", 12],
      ["c", 13],
    ]);
    expect(world.burns).toEqual(["a", "b"]);
  });

  it("needs no burn for the one new page that comes with the one new renderer, and forgets a closed page", async () => {
    const world = fakeProcesses({ a: 11, b: 12 });
    const attribution = new RendererAttribution({ processInfo: world.processInfo, burn: world.burn });
    await attribution.resolve(["a", "b"], world.kindOf);
    const burned = world.burns.length;
    world.owner.set("c", 14);
    world.cpu.set(14, 0.5);
    expect((await attribution.resolve(["a", "b", "c"], world.kindOf)).get("c")).toBe(14);
    expect(world.burns.length).toBe(burned);
    const after = await attribution.resolve(["a", "c"], world.kindOf);
    expect([...after]).toEqual([
      ["a", 11],
      ["c", 14],
    ]);
    expect(attribution.pids.has("b")).toBe(false);
  });

  it("leaves a page it could not tell apart without a process, and keeps what it knew", async () => {
    const world = fakeProcesses({ a: 11, b: 12 });
    const attribution = new RendererAttribution({ processInfo: world.processInfo, burn: world.burn });
    await attribution.resolve(["a", "b"], world.kindOf);
    world.cpu.set(15, 1);
    world.cpu.set(16, 1);
    attribution.burn = async () => {
      throw new Error("the page does not answer");
    };
    const got = await attribution.resolve(["a", "b", "x", "y"], world.kindOf);
    expect(got.get("a")).toBe(11);
    expect(got.get("x")).toBeNull();
    expect(got.get("y")).toBeNull();
  });

  it("does not take the browser or the GPU process for a page's renderer", async () => {
    const world = fakeProcesses({ a: 11 });
    world.owner.set("a", 200);
    world.cpu.set(11, 1);
    const attribution = new RendererAttribution({ processInfo: world.processInfo, burn: world.burn });
    const got = await attribution.resolve(["a", "z"], world.kindOf);
    expect(got.get("a")).not.toBe(200);
  });
});

// A window as the pages report it: each tab view answers the probe with its tab, its activity state and its focus, and a
// page asked to burn its renderer burns the one the fake processes say is its.
function fakeWindow(world = null) {
  const app = {
    pages: new Map(),
    opened: [],
    closed: 0,
    lists: 0,
  };
  const tabView = (id, tabId, state) => ({
    target: { id, type: "page", url: "molten-app://app/index.html", webSocketDebuggerUrl: `ws://fake/${id}` },
    answer: { tabId, state, focused: state === "active" },
    fail: null,
  });
  app.add = (id, tabId, state) => app.pages.set(id, tabView(id, tabId, state));
  app.addOther = (id, type, url) =>
    app.pages.set(id, { target: { id, type, url, webSocketDebuggerUrl: `ws://fake/${id}` }, answer: null, fail: null });
  app.show = (id, state) => {
    app.pages.get(id).answer.state = state;
    app.pages.get(id).answer.focused = state === "active";
  };
  app.list = async () => {
    app.lists++;
    return [...app.pages.values()].map((p) => p.target);
  };
  app.open = async (url) => {
    const id = url.replace("ws://fake/", "");
    app.opened.push(id);
    return {
      id,
      async send(method, params) {
        const page = app.pages.get(id);
        if (page == null) {
          return { error: { message: "target closed" } };
        }
        if (page.fail) {
          return { error: { message: page.fail } };
        }
        const burn = params.expression.match(/performance\.now\(\) \+ (\d+);/);
        if (burn) {
          await world?.burn(id, Number(burn[1]));
          return { result: { result: { value: 1 } } };
        }
        return { result: { result: { value: page.answer } } };
      },
      on() {},
      close() {
        app.closed++;
      },
    };
  };
  return app;
}

const instStub = (extra = {}) => ({
  port: 1,
  pid: 4242,
  root: "/nowhere",
  launches: 1,
  executable: "/app/MoltenTerm",
  ...extra,
});

function driverFor(app, world = fakeProcesses({})) {
  const driver = new PackagedDriver(instStub(), {
    makeHub: () => new PageHub(1, { list: app.list, open: app.open }),
    openBrowser: async () => ({
      async send() {
        return { result: { processInfo: await world.processInfo() } };
      },
      close() {},
    }),
    open: app.open,
    processTree: () =>
      [...world.cpu.keys()].map((pid) => ({
        pid,
        ppid: 4242,
        cmd: pid === 100 ? "app" : pid === 200 ? "x --type=gpu-process" : "x --type=renderer",
      })),
  });
  driver.inst.pid = 100;
  return driver;
}

describe("the packaged driver reads the renderers instead of Electron's main process", () => {
  it("knows a tab view by the address of the app's page: the app scheme's, or a file's", () => {
    expect(TabViewUrl.test("molten-app://app/index.html")).toBe(true);
    expect(TabViewUrl.test("file:///app/dist/frontend/index.html")).toBe(true);
    for (const url of ["molten-app://other/index.html", "molten-app://app/other.html", "https://example.invalid/", ""]) {
      expect(TabViewUrl.test(url), url).toBe(false);
    }
  });

  it("tells which tab views are on screen from what they say of themselves", async () => {
    const app = fakeWindow();
    app.add("p1", "tab-b", "active");
    app.add("p2", "tab-a", "hidden");
    app.add("p3", null, "hidden");
    app.addOther("w1", "webview", "https://example.invalid/");
    const driver = driverFor(app);
    await driver.attach();
    expect(await driver.onScreen()).toEqual(["tab-b"]);
    app.show("p2", "visible");
    expect(await driver.onScreen()).toEqual(["tab-a", "tab-b"]);
    expect(isOnScreenState("minimized")).toBe(false);
    expect(onScreenIds([{ isTabView: true, tabId: "x", state: "hidden" }])).toEqual([]);
    driver.detach();
  });

  it("lists every page with its process, its tab and whether it shows", async () => {
    const world = fakeProcesses({ p1: 11, p2: 12, p3: 13, w1: 14 });
    const app = fakeWindow(world);
    app.add("p1", "tab-b", "active");
    app.add("p2", "tab-a", "hidden");
    app.add("p3", null, null);
    app.addOther("w1", "webview", "https://example.invalid/page");
    const driver = driverFor(app, world);
    await driver.attach();
    const inv = await driver.inventory();
    expect(
      inv.map((w) => ({
        id: w.id,
        pid: w.pid,
        type: w.type,
        isTabView: w.isTabView,
        tabId: w.tabId,
        onScreen: w.onScreen,
      }))
    ).toEqual([
      { id: "p1", pid: 11, type: "page", isTabView: true, tabId: "tab-b", onScreen: true },
      { id: "p2", pid: 12, type: "page", isTabView: true, tabId: "tab-a", onScreen: false },
      { id: "p3", pid: 13, type: "page", isTabView: true, tabId: null, onScreen: false },
      { id: "w1", pid: 14, type: "webview", isTabView: false, tabId: null, onScreen: false },
    ]);
    driver.detach();
  });

  it("says a page that does not answer did not, and drops a page that closed", async () => {
    const world = fakeProcesses({ p1: 11, p2: 12 });
    const app = fakeWindow(world);
    app.add("p1", "tab-a", "active");
    app.add("p2", "tab-b", "hidden");
    app.pages.get("p2").fail = "Runtime.evaluate timed out";
    const driver = driverFor(app, world);
    await driver.attach();
    const inv = await driver.inventory();
    expect(inv.find((w) => w.id === "p2")).toMatchObject({ tabId: "__timeout", onScreen: false });
    app.pages.delete("p2");
    expect((await driver.inventory()).map((w) => w.id)).toEqual(["p1"]);
    driver.detach();
  });

  it("reports the window from the views' state, and cannot minimise or focus it", async () => {
    const app = fakeWindow();
    app.add("p1", "tab-a", "visible");
    const driver = driverFor(app);
    await driver.attach();
    expect(await driver.windowState()).toEqual([{ focused: false, visible: true, minimized: false }]);
    app.show("p1", "minimized");
    expect(await driver.windowState()).toEqual([{ focused: false, visible: false, minimized: true }]);
    expect(driver.canMinimise).toBe(false);
    expect(() => driver.minimize()).toThrow(/cannot be minimised/);
    expect(await driver.restore()).toBe(1);
    expect(await driver.emulateFocus()).toBe(false);
    expect(() => driver.mainEval("1")).toThrow(/main process's inspector/);
    driver.detach();
  });

  it("opens the page that shows, and only that one", async () => {
    const app = fakeWindow();
    app.add("p1", "tab-a", "hidden");
    app.add("p2", "tab-b", "active");
    const driver = driverFor(app);
    await driver.attach();
    const page = await driver.page(1000);
    expect(page.id).toBe("p2");
    page.close();
    app.show("p2", "hidden");
    await expect(driver.page(0)).rejects.toThrow(/no tab view on screen/);
    driver.detach();
  });

  it("logs what is on screen like the main process's poll does, so that an operation is timed the same way", async () => {
    const app = fakeWindow();
    app.add("p1", "tab-a", "active");
    app.add("p2", "tab-b", "hidden");
    const driver = driverFor(app);
    await driver.attach();
    await driver.startPoll();
    await driver.startPoll();
    const t0 = Date.now();
    const waiting = driver.waitOnScreen(t0, (on) => on === "tab-b");
    app.show("p1", "hidden");
    app.show("p2", "active");
    const hit = await waiting;
    expect(hit[1]).toBe("tab-b");
    expect(hit[0]).toBeGreaterThanOrEqual(t0);
    expect((await driver.screenLog(t0)).map((e) => e[1]).at(-1)).toBe("tab-b");
    await driver.stopPoll();
    const looks = app.lists;
    app.show("p1", "active");
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(app.lists).toBe(looks);
    expect(driver.polling).toBeNull();
    driver.detach();
  });

  it("says which port to look at when the page debugging port does not answer", async () => {
    const driver = new PackagedDriver(instStub({ port: 9, root: "/nowhere" }), {
      makeHub: () => ({
        async refresh() {
          throw new Error("fetch failed");
        },
      }),
    });
    await expect(driver.attach()).rejects.toThrow(/debugging port 9 does not answer.*test profile \(#2057\)/);
  });

  it("is the driver of an instance made from an executable, and the dev driver of any other", () => {
    expect(makeDriver({ executable: "/app/MoltenTerm" })).toBeInstanceOf(PackagedDriver);
    expect(makeDriver({ executable: null })).toBeInstanceOf(Driver);
    expect(makeDriver({ executable: null })).not.toBeInstanceOf(PackagedDriver);
    expect(new Driver({}).canMinimise).toBe(true);
  });
});

describe("a packaged instance is isolated", () => {
  it("gets a home of its own inside its root, and no agent folder of the harness's shell", () => {
    const root = tempDir("mtperf-iso-");
    const env = isolatedEnv(root);
    expect(env.HOME).toBe(path.join(root, "home"));
    expect(fs.statSync(env.HOME).isDirectory()).toBe(true);
    expect(env.CLAUDE_CONFIG_DIR).toBe(path.join(root, "home", ".claude"));
    expect(env.CODEX_HOME).toBe(path.join(root, "home", ".codex"));
    for (const value of Object.values(env)) {
      expect(value.startsWith(root)).toBe(true);
      expect(value.startsWith(os.homedir())).toBe(false);
    }
  });

  it("starts the executable with the debugging port, no inspector and every folder inside the marked root", async () => {
    const base = tempDir("mtperf-base-");
    const record = path.join(base, "launch.txt");
    const app = path.join(base, "MoltenTerm");
    fs.writeFileSync(
      app,
      `#!/bin/sh\n{ printf 'ARGS=%s\\n' "$*"; printf 'CWD=%s\\n' "$PWD"; printf 'HOME=%s\\n' "$HOME"; ` +
        `printf 'CLAUDE=%s\\n' "$CLAUDE_CONFIG_DIR"; printf 'DATA=%s\\n' "$MOLTENTERM_DATA_HOME"; ` +
        `printf 'CONFIG=%s\\n' "$MOLTENTERM_CONFIG_HOME"; printf 'LEGACY=%s\\n' "$MOLTENTERM_HOME"; ` +
        `printf 'BACKGROUND=%s\\n' "$MOLTENTERM_BACKGROUND"; printf 'END\\n'; } > ${JSON.stringify(record)}\n`,
      { mode: 0o755 }
    );
    const ctx = { repoRoot: process.cwd(), tmpBase: base, executable: app, track: (inst) => inst };
    const inst = makeInstance(ctx);
    try {
      expect(inst.executable).toBe(app);
      await launchInstance(ctx, inst);
      const child = inst.child;
      if (child.exitCode == null) {
        await once(child, "exit");
      }
      const got = Object.fromEntries(
        fs
          .readFileSync(record, "utf8")
          .split("\n")
          .filter((l) => l.includes("="))
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
      );
      const args = got.ARGS.split(" ");
      expect(args).toContain(`--remote-debugging-port=${inst.port}`);
      expect(args.some((a) => a.startsWith("--inspect"))).toBe(false);
      expect(args).not.toContain(".");
      expect(got.CWD).toBe(inst.root);
      expect(got.DATA).toBe(path.join(inst.root, "data"));
      expect(got.CONFIG).toBe(path.join(inst.root, "config"));
      expect(got.HOME).toBe(path.join(inst.root, "home"));
      expect(got.CLAUDE).toBe(path.join(inst.root, "home", ".claude"));
      expect(got.LEGACY.startsWith(inst.root)).toBe(true);
      expect(fs.existsSync(got.LEGACY)).toBe(false);
      expect(got.BACKGROUND).toBe("1");
      expect(fs.existsSync(path.join(inst.root, ".moltenterm-perf-root"))).toBe(true);
    } finally {
      await inst.dispose();
    }
    expect(fs.existsSync(inst.root)).toBe(false);
  });

  it("starts the dev build the way it always did", async () => {
    const base = tempDir("mtperf-dev-");
    const record = path.join(base, "launch.txt");
    const fake = Instance.create(process.cwd(), base);
    try {
      expect(fake.executable).toBeNull();
      const ctx = { executable: null };
      fake.electronBinary = () => {
        const script = path.join(base, "electron");
        fs.writeFileSync(script, `#!/bin/sh\nprintf '%s|%s' "$*" "$HOME" > ${JSON.stringify(record)}\n`, {
          mode: 0o755,
        });
        return script;
      };
      await launchInstance(ctx, fake);
      if (fake.child.exitCode == null) {
        await once(fake.child, "exit");
      }
      const [args, home] = fs.readFileSync(record, "utf8").split("|");
      expect(args.split(" ")[0]).toBe(".");
      expect(args).toContain(`--inspect=${fake.inspectPort}`);
      expect(home).toBe(process.env.HOME);
    } finally {
      await fake.dispose();
    }
  });
});

describe("the packaged build the report names", () => {
  it("reads the version of a macOS app from its plist, never by running it", () => {
    const base = tempDir("mtperf-app-");
    const contents = path.join(base, "MoltenTerm.app", "Contents");
    fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    fs.writeFileSync(path.join(contents, "MacOS", "MoltenTerm"), "");
    fs.writeFileSync(
      path.join(contents, "Info.plist"),
      "<plist><dict><key>CFBundleName</key><string>MoltenTerm</string><key>CFBundleShortVersionString</key>\n<string>1.0.0</string></dict></plist>"
    );
    const exe = executableOf(path.join(base, "MoltenTerm.app"));
    expect(exe).toBe(path.join(contents, "MacOS", "MoltenTerm"));
    expect(packagedAppInfo(exe)).toEqual({
      executable: exe,
      bundle: path.join(base, "MoltenTerm.app"),
      version: "1.0.0",
    });
    expect(packagedAppInfo("/opt/moltenterm/moltenterm")).toEqual({
      executable: "/opt/moltenterm/moltenterm",
      bundle: null,
      version: null,
    });
  });
});

describe("what `run` is asked to do", () => {
  const known = { Profiles, Runners };

  function fakeApp() {
    const base = tempDir("mtperf-plan-");
    const contents = path.join(base, "MoltenTerm.app", "Contents", "MacOS");
    fs.mkdirSync(contents, { recursive: true });
    fs.writeFileSync(path.join(contents, "MoltenTerm"), "");
    return { app: path.join(base, "MoltenTerm.app"), exe: path.join(contents, "MoltenTerm") };
  }

  it("plans the dev build as before, bundle included", () => {
    const plan = planRun({ profile: "ci" }, known);
    expect(plan.executable).toBeNull();
    expect(plan.scenarios).toEqual(["bundle", "startup", "leaks"]);
    expect(planRun({}, known).scenarios).toEqual(Profiles.full.scenarios);
    expect(() => planRun({ profile: "nope" }, known)).toThrow(/unknown profile nope \(full, quick, ci, audit\)/);
    expect(() => planRun({ scenarios: "startup,nope" }, known)).toThrow(/unknown scenario nope/);
  });

  it("plans a packaged build from its app folder or its executable, without the scenario that reads a checkout", () => {
    const { app, exe } = fakeApp();
    for (const target of [app, exe]) {
      const plan = planRun({ executable: target, profile: "full" }, known);
      expect(plan.executable).toBe(exe);
      expect(plan.scenarios).toEqual(Profiles.full.scenarios.filter((s) => s !== "bundle"));
      expect(plan.scenarios).toContain("transcripts");
    }
    expect(planRun({ executable: exe, scenarios: "startup,leaks" }, known).scenarios).toEqual(["startup", "leaks"]);
  });

  it("refuses what cannot work against a packaged build", () => {
    const { exe } = fakeApp();
    expect(() => planRun({ executable: true }, known)).toThrow(/needs the path of a packaged app/);
    expect(() => planRun({ executable: "/nowhere/MoltenTerm" }, known)).toThrow(/does not exist/);
    expect(() => planRun({ executable: path.dirname(exe) }, known)).toThrow(/is not a program/);
    expect(() => planRun({ executable: exe, app: "/some/checkout" }, known)).toThrow(/pass one of them/);
    expect(() => planRun({ executable: exe, scenarios: "bundle" }, known)).toThrow(
      /bundle scenario measures a checkout/
    );
    expect(() => planRun({ executable: exe, gate: "ci" }, known)).toThrow(/gated against another packaged run/);
    expect(planRun({ executable: exe, gate: "ci", baseline: "/some/report.json" }, known).executable).toBe(exe);
  });

  it("knows the transcripts scenario in every profile that runs the others", () => {
    expect(Runners.transcripts).toBeTypeOf("function");
    for (const name of ["full", "quick"]) {
      expect(Profiles[name].scenarios).toContain("transcripts");
      expect(Profiles[name].transcripts.windowS).toBeGreaterThan(0);
    }
    expect(Profiles.ci.scenarios).not.toContain("transcripts");
  });

  // #2857: the counts the ticket asks for (3 cold and 5 warm launches, 10 minutes of agents at work) are the audit
  // profile's; full keeps its own, which the stored baselines were measured with.
  it("plans the packaged baseline's counts and scenarios with the audit profile", () => {
    const { exe } = fakeApp();
    const a = Profiles.audit;
    expect(a.coldRuns).toBe(3);
    expect(a.warmRuns).toBe(5);
    expect(a.transcripts.windowS).toBe(600);
    expect(Profiles.full.warmRuns).toBe(4);
    expect(Profiles.full.transcripts.windowS).toBe(300);
    const plan = planRun({ executable: exe, profile: "audit" }, known);
    expect(plan.scenarios).toEqual([...Profiles.full.scenarios.filter((s) => s !== "bundle"), "hiddenviews", "webviews", "restart"]);
    expect(plan.scenarios).not.toContain("windowstates");
    for (const s of ["hiddenviews", "webviews", "restart", "windowstates"]) {
      expect(Runners[s]).toBeTypeOf("function");
    }
    expect(Profiles.full.hiddenViews.counts).toEqual([3, 2, 0]);
    expect(Profiles.full.windowStates.workspaces).toEqual([1, 6]);
  });

  it("takes the window states to measure and the Accessibility minimise as options", () => {
    expect(planRun({}, known).options).toEqual({ windowStates: null, axMinimise: false });
    expect(planRun({ "window-states": "hidden,focused", "ax-minimise": true }, known).options).toEqual({
      windowStates: ["focused", "hidden"],
      axMinimise: true,
    });
    expect(() => planRun({ "window-states": "focused,asleep" }, known)).toThrow(/unknown window state asleep/);
    expect(() => planRun({ "window-states": true }, known)).toThrow(/needs a list/);
  });
});
