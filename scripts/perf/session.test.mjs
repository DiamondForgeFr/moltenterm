// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The harness refuses to measure with the session locked or the display asleep (#2857). The system is a fake: no
// command runs and nothing is locked.

import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./lib/report.mjs";
import {
  AsleepReason,
  baselineRefusal,
  DisplayScript,
  keepDisplayAwake,
  LockedReason,
  parseConsoleLock,
  parseDisplayAsleep,
  readSession,
  runScenarios,
  SessionGuard,
} from "./lib/session.mjs";

const rootXml = (consoleLocked, screenLocked) =>
  `<plist><dict>` +
  (consoleLocked == null ? "" : `<key>IOConsoleLocked</key>\n\t<${consoleLocked}/>`) +
  `<key>IOConsoleUsers</key><array><dict>` +
  (screenLocked == null ? "" : `<key>CGSSessionScreenIsLocked</key>\n\t\t\t<${screenLocked}/>`) +
  `<key>kCGSSessionOnConsoleKey</key><true/></dict></array></dict></plist>`;

// A fake of the two commands: `lock` is the registry's answer, `display` the display script's; an Error is thrown.
function fakeRun({ lock, display }) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const out = cmd === "ioreg" ? lock : cmd === "osascript" ? display : new Error(`unexpected ${cmd}`);
    if (out instanceof Error) {
      throw out;
    }
    return out;
  };
  return { run, calls };
}

const mac = (system, env = {}) => readSession({ platform: "darwin", env, run: fakeRun(system).run });

describe("reading the session", () => {
  it("reads the console's lock, and the screen lock of the session without it", () => {
    expect(parseConsoleLock(rootXml("true", "true"))).toBe(true);
    expect(parseConsoleLock(rootXml("false", "true"))).toBe(false);
    expect(parseConsoleLock(rootXml(null, "true"))).toBe(true);
    expect(parseConsoleLock(rootXml(null, "false"))).toBe(false);
    expect(parseConsoleLock(rootXml(null, null))).toBeNull();
    expect(parseConsoleLock(undefined)).toBeNull();
  });

  it("reads whether the main display sleeps, and nothing without a display", () => {
    expect(parseDisplayAsleep("1 1\n")).toBe(true);
    expect(parseDisplayAsleep("1 0")).toBe(false);
    expect(parseDisplayAsleep("0 0")).toBeNull();
    expect(parseDisplayAsleep("")).toBeNull();
    expect(DisplayScript).toMatch(/CGDisplayIsAsleep/);
  });

  it("refuses a locked session", () => {
    const s = mac({ lock: rootXml("true", "true"), display: "1 1" });
    expect(s).toEqual({ state: "locked", reason: LockedReason, note: null });
    expect(s.reason).toMatch(/locked.*unlock the session/);
  });

  it("refuses a display asleep on an unlocked session", () => {
    expect(mac({ lock: rootXml("false", "false"), display: "1 1" })).toEqual({
      state: "asleep",
      reason: AsleepReason,
      note: null,
    });
  });

  it("lets an unlocked session with the display on run", () => {
    const { run, calls } = fakeRun({ lock: rootXml("false", "false"), display: "1 0" });
    expect(readSession({ platform: "darwin", env: {}, run })).toEqual({ state: "ok", reason: null, note: null });
    expect(calls[0]).toEqual(["ioreg", "-n", "Root", "-d", "1", "-a"]);
    expect(calls[1].slice(0, 3)).toEqual(["osascript", "-l", "JavaScript"]);
  });

  it("goes on with a note when a part cannot be read", () => {
    const both = mac({ lock: new Error("no ioreg"), display: new Error("no osascript") });
    expect(both.state).toBe("unknown");
    expect(both.reason).toBeNull();
    expect(both.note).toMatch(/whether the session is locked nor whether the display is asleep/);
    expect(mac({ lock: rootXml(null, null), display: "1 0" }).note).toMatch(/session is locked$/);
    expect(mac({ lock: rootXml("false", null), display: "0 0" }).note).toMatch(/display is asleep$/);
  });

  it("checks nothing on another platform nor on CI", () => {
    const { run, calls } = fakeRun({ lock: rootXml("true", "true"), display: "1 1" });
    expect(readSession({ platform: "linux", env: {}, run })).toMatchObject({ state: "unknown", reason: null });
    expect(readSession({ platform: "linux", env: {}, run }).note).toMatch(/not checked on linux/);
    expect(readSession({ platform: "darwin", env: { CI: "true" }, run })).toMatchObject({ reason: null });
    expect(calls).toEqual([]);
  });
});

const locked = { state: "locked", reason: LockedReason, note: null };
const ok = { state: "ok", reason: null, note: null };

describe("the guard", () => {
  it("refuses a run with a window on a locked session, and lets the bundle alone run", () => {
    const guard = new SessionGuard({ read: () => locked });
    expect(guard.beforeRun(["bundle", "startup"])).toBe(LockedReason);
    expect(guard.beforeRun(["bundle"])).toBeNull();
    expect(guard.beforeScenario("bundle")).toBeNull();
  });

  it("prints a note once and never blocks on it", () => {
    const lines = [];
    const guard = new SessionGuard({
      read: () => ({ state: "unknown", reason: null, note: "could not read it" }),
      log: (l) => lines.push(l),
    });
    expect(guard.beforeRun(["startup"])).toBeNull();
    expect(guard.beforeScenario("startup")).toBeNull();
    expect(lines).toEqual(["perf: could not read it; going on"]);
  });

  it("gives the session as the reason of a scenario that found no tab view on screen", () => {
    expect(new SessionGuard({ read: () => locked }).explain(new Error("no tab view on screen"))).toBe(LockedReason);
    expect(new SessionGuard({ read: () => ok }).explain(new Error("no tab view on screen"))).toBeNull();
    expect(new SessionGuard({ read: () => locked }).explain(new Error("wavesrv did not start"))).toBeNull();
  });
});

function makeReport() {
  return { meta: { scenarios: [] }, metrics: {}, errors: [] };
}

// A run whose session answers `states` in turn, one read per question.
async function guardedRun(scenarios, states, runners) {
  let i = 0;
  const guard = new SessionGuard({ read: () => states[Math.min(i++, states.length - 1)] });
  const ran = [];
  const report = makeReport();
  let disposed = 0;
  const all = Object.fromEntries(
    scenarios.map((s) => [
      s,
      async () => {
        ran.push(s);
        await runners?.[s]?.();
      },
    ])
  );
  await runScenarios({
    scenarios,
    runners: all,
    ctx: {},
    report,
    guard,
    dispose: async () => {
      disposed++;
    },
    log: () => {},
  });
  return { report, ran, disposed };
}

describe("a run that the session stops", () => {
  it("stops before the next scenario with a window once the session is locked, and keeps what it finished", async () => {
    const { report, ran } = await guardedRun(["startup", "session", "leaks"], [ok, ok, locked]);
    expect(ran).toEqual(["startup", "session"]);
    expect(report.errors).toEqual([{ scenario: "leaks", message: LockedReason }]);
    expect(report.meta.notBaseline).toBe(LockedReason);
  });

  it("gives the lock as the reason of a scenario that found no tab view, and stops there", async () => {
    const { report, ran, disposed } = await guardedRun(["startup", "session"], [ok, locked], {
      startup: () => {
        throw new Error("no tab view on screen");
      },
    });
    expect(ran).toEqual(["startup"]);
    expect(disposed).toBe(1);
    expect(report.errors).toEqual([{ scenario: "startup", message: LockedReason }]);
    expect(report.meta.notBaseline).toBe(LockedReason);
  });

  it("records another failure and goes on, as before", async () => {
    const { report, ran } = await guardedRun(["startup", "session"], [ok], {
      startup: () => {
        throw new Error("wavesrv did not start");
      },
    });
    expect(ran).toEqual(["startup", "session"]);
    expect(report.errors).toEqual([{ scenario: "startup", message: "wavesrv did not start" }]);
    expect(report.meta.notBaseline).toBeUndefined();
  });

  it("marks the report when the session got locked during the last scenario", async () => {
    const { report, ran } = await guardedRun(["startup"], [ok, locked]);
    expect(ran).toEqual(["startup"]);
    expect(report.errors).toEqual([]);
    expect(report.meta.notBaseline).toMatch(/^by the end of the run, the session of this computer is locked/);
  });

  it("runs the bundle alone on a locked session", async () => {
    const { report, ran } = await guardedRun(["bundle"], [locked]);
    expect(ran).toEqual(["bundle"]);
    expect(report.errors).toEqual([]);
    expect(report.meta.notBaseline).toBeUndefined();
  });

  it("refuses such a report as a baseline, and says so in its Markdown", () => {
    expect(baselineRefusal({ meta: { notBaseline: LockedReason } })).toMatch(/cannot be a baseline: the session/);
    expect(baselineRefusal({ meta: {} })).toBeNull();
    const report = {
      meta: {
        notBaseline: LockedReason,
        commit: "abc",
        profile: "full",
        machine: { platform: "darwin", arch: "arm64", cpu: "?", cores: 1, memGB: 1, loadAvg: "0" },
      },
    };
    const evaluation = { pass: false, failures: [], errors: [], rows: [], noisy: [], scope: "local", measured: 0 };
    expect(renderMarkdown(report, evaluation)).toContain(`**Not a baseline (#2857):** ${LockedReason}.`);
  });
});

describe("keeping the display awake", () => {
  function fakeStart() {
    const started = [];
    const child = {
      killed: 0,
      kill() {
        this.killed++;
      },
      on() {},
      unref() {},
    };
    return {
      started,
      child,
      start: (cmd, args) => {
        started.push([cmd, ...args]);
        return child;
      },
    };
  }

  it("ties caffeinate to the harness's pid on macOS and stops it once, on exit too", () => {
    const f = fakeStart();
    const exits = [];
    const stop = keepDisplayAwake({
      scenarios: ["startup"],
      platform: "darwin",
      env: {},
      pid: 4242,
      start: f.start,
      onExit: (fn) => exits.push(fn),
    });
    expect(f.started).toEqual([["caffeinate", "-d", "-i", "-w", "4242"]]);
    expect(exits).toHaveLength(1);
    stop();
    exits[0]();
    expect(f.child.killed).toBe(1);
  });

  it("starts nothing for the bundle alone, elsewhere than macOS, or on CI", () => {
    for (const opts of [
      { scenarios: ["bundle"], platform: "darwin", env: {} },
      { scenarios: ["startup"], platform: "linux", env: {} },
      { scenarios: ["startup"], platform: "darwin", env: { CI: "1" } },
    ]) {
      const f = fakeStart();
      keepDisplayAwake({ ...opts, start: f.start, onExit: () => {} })();
      expect(f.started).toEqual([]);
    }
  });

  it("goes on when caffeinate cannot start", () => {
    const lines = [];
    const stop = keepDisplayAwake({
      scenarios: ["startup"],
      platform: "darwin",
      env: {},
      start: () => {
        throw new Error("spawn caffeinate ENOENT");
      },
      onExit: () => {},
      log: (l) => lines.push(l),
    });
    stop();
    expect(lines).toEqual(["perf: could not keep the display awake (spawn caffeinate ENOENT); going on"]);
  });
});
