// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Whether the computer can show a window to measure (#2857). With the session locked or the display asleep, macOS
// reports every window as hidden (`document.visibilityState` hidden), the app rests its views as designed, and a
// scenario then fails with "no tab view on screen" or, worse, measures an app at rest. So `perf.mjs run` refuses to
// start a scenario that opens a window then, says why, and keeps the display awake for the time of a run. Both reads
// need no permission: the console's lock from the I/O registry (`ioreg`), the display's sleep from CoreGraphics
// (`CGDisplayIsAsleep`, through osascript). A state that cannot be read never blocks a run, and CI is not checked.

/* global process */

import { execFileSync, spawn } from "node:child_process";

// The scenarios that open no window, and so can run on a locked session.
export const WindowlessScenarios = ["bundle"];

const ReadTimeoutMs = 10000;

export const LockedReason =
  "the session of this computer is locked, so macOS reports every window as hidden and the app rests its views: " +
  "unlock the session, keep the screen on and leave the computer alone for the time of the run";

export const AsleepReason =
  "the display of this computer is asleep, so macOS reports every window as hidden and the app rests its views: " +
  "wake the screen, keep the session unlocked and leave the computer alone for the time of the run";

// The main display's id and whether it sleeps; 0 as the id when there is no display (a headless session).
export const DisplayScript = `ObjC.import("CoreGraphics"); const d = $.CGMainDisplayID(); [d, $.CGDisplayIsAsleep(d) ? 1 : 0].join(" ")`;

export function opensWindow(scenario) {
  return !WindowlessScenarios.includes(scenario);
}

function boolAfterKey(xml, key) {
  const m = new RegExp(`<key>${key}</key>\\s*<(true|false)\\s*/>`).exec(xml);
  return m == null ? null : m[1] === "true";
}

// `ioreg -n Root -d 1 -a`: IOConsoleLocked is the console's own lock; without it, the screen lock of the session on
// the console. null when neither is there.
export function parseConsoleLock(xml) {
  if (typeof xml !== "string") {
    return null;
  }
  const consoleLocked = boolAfterKey(xml, "IOConsoleLocked");
  if (consoleLocked != null) {
    return consoleLocked;
  }
  if (/<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/.test(xml)) {
    return true;
  }
  return boolAfterKey(xml, "CGSSessionScreenIsLocked");
}

// DisplayScript's answer: true asleep, false awake, null without a display or an answer to read.
export function parseDisplayAsleep(out) {
  const m = /^\s*(\d+)\s+([01])\s*$/.exec(String(out ?? ""));
  if (m == null || m[1] === "0") {
    return null;
  }
  return m[2] === "1";
}

function runCommand(cmd, args) {
  return execFileSync(cmd, args, { encoding: "utf8", timeout: ReadTimeoutMs, stdio: ["ignore", "pipe", "ignore"] });
}

// { state: "ok" | "locked" | "asleep" | "unknown", reason, note }: `reason` is why nothing can be measured, `note` a
// line to print when a part could not be read. `run(cmd, args)` is replaced by a test's fake.
export function readSession({ platform = process.platform, env = process.env, run = runCommand } = {}) {
  if (env.CI) {
    return { state: "unknown", reason: null, note: "the session is not checked on CI" };
  }
  if (platform !== "darwin") {
    return { state: "unknown", reason: null, note: `whether the session is locked is not checked on ${platform}` };
  }
  const read = (cmd, args, parse) => {
    try {
      return parse(run(cmd, args));
    } catch {
      return null;
    }
  };
  const locked = read("ioreg", ["-n", "Root", "-d", "1", "-a"], parseConsoleLock);
  if (locked === true) {
    return { state: "locked", reason: LockedReason, note: null };
  }
  const asleep = read("osascript", ["-l", "JavaScript", "-e", DisplayScript], parseDisplayAsleep);
  if (asleep === true) {
    return { state: "asleep", reason: AsleepReason, note: null };
  }
  const unread = [
    locked == null ? "whether the session is locked" : null,
    asleep == null ? "whether the display is asleep" : null,
  ].filter(Boolean);
  if (unread.length) {
    return { state: "unknown", reason: null, note: `could not read ${unread.join(" nor ")}` };
  }
  return { state: "ok", reason: null, note: null };
}

// Asked before the run, before each scenario and after a scenario failed. A note is printed once.
export class SessionGuard {
  read;
  log;
  noted = false;

  constructor({ read = readSession, log = () => {} } = {}) {
    this.read = read;
    this.log = log;
  }

  // Why a scenario that opens a window cannot run now, or null.
  blocker() {
    const s = this.read();
    if (s.note && !this.noted) {
      this.noted = true;
      this.log(`perf: ${s.note}; going on`);
    }
    return s.reason ?? null;
  }

  // Before anything starts: null when no scenario opens a window.
  beforeRun(scenarios) {
    return scenarios.some(opensWindow) ? this.blocker() : null;
  }

  beforeScenario(scenario) {
    return opensWindow(scenario) ? this.blocker() : null;
  }

  // A scenario that found no tab view on screen failed because of the session when it is locked now.
  explain(error) {
    if (!/no tab view on screen/.test(String(error?.message ?? ""))) {
      return null;
    }
    return this.blocker();
  }
}

// Runs the scenarios one after the other, a failing one recorded and the next one run, as before. Once the session is
// locked or the display asleep, every window is hidden: the run stops there, keeps what it finished, and its report
// is marked (`meta.notBaseline`) so that it can never be a baseline.
export async function runScenarios({ scenarios, runners, ctx, report, guard, dispose, log }) {
  const unmeasurable = (s, why) => {
    report.meta.notBaseline = why;
    report.errors.push({ scenario: s, message: why });
    log(`perf: stopped at scenario ${s}: ${why}.`);
  };
  for (const s of scenarios) {
    const blocked = guard.beforeScenario(s);
    if (blocked) {
      unmeasurable(s, blocked);
      return;
    }
    log(`perf: scenario ${s}`);
    let why = null;
    try {
      await runners[s](ctx);
    } catch (e) {
      why = guard.explain(e);
      if (why) {
        unmeasurable(s, why);
      } else {
        log(`perf: scenario ${s} failed: ${e.stack ?? e.message}`);
        report.errors.push({ scenario: s, message: e.message });
      }
    } finally {
      await dispose();
    }
    if (why) {
      return;
    }
  }
  // Locked during the last scenario: its numbers may be those of an app at rest.
  const last = scenarios.at(-1);
  if (last != null && opensWindow(last)) {
    const late = guard.blocker();
    if (late) {
      report.meta.notBaseline = `by the end of the run, ${late}`;
      log(`perf: ${report.meta.notBaseline}.`);
    }
  }
}

// A report measured while the session was locked or the display asleep is never a baseline, --force or not.
export function baselineRefusal(report) {
  const why = report?.meta?.notBaseline;
  return why ? `the report cannot be a baseline: ${why}` : null;
}

// Keeps the display awake while the harness runs (macOS, not CI, a scenario with a window): caffeinate follows the
// harness's pid (`-w`), so it ends with it even when the harness is killed outright, and it is stopped on exit. It
// never unlocks anything. Returns a stop function. `start(cmd, args)` is replaced by a test's fake.
export function keepDisplayAwake({
  scenarios,
  platform = process.platform,
  env = process.env,
  pid = process.pid,
  start = (cmd, args) => spawn(cmd, args, { stdio: "ignore" }),
  onExit = (fn) => process.on("exit", fn),
  log = () => {},
} = {}) {
  if (platform !== "darwin" || env.CI || !scenarios.some(opensWindow)) {
    return () => {};
  }
  let child;
  try {
    child = start("caffeinate", ["-d", "-i", "-w", String(pid)]);
  } catch (e) {
    log(`perf: could not keep the display awake (${e.message}); going on`);
    return () => {};
  }
  child.on?.("error", (e) => log(`perf: could not keep the display awake (${e.message}); going on`));
  child.unref?.();
  let stopped = false;
  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    try {
      child.kill();
    } catch {
      // already gone
    }
  };
  onExit(stop);
  return stop;
}
