// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window states of the idle measurement (#2857): focused, unfocused, hidden and minimised. The dev build is driven
// through its main process, with the app's own window methods. A packaged build has no inspector (#1975), so its
// window can only be driven from outside, by the operating system, and only where the system allows it without
// pretending: on macOS, NSRunningApplication activates or hides a program by its pid (no permission needed), and
// minimising needs the Accessibility API (System Events), which this terminal may not be allowed to use. Elsewhere, and
// for whatever the system does not allow, the state is not driven and the report says why: a state is never faked in
// the page (the tab activity model would then tell the page something the window is not).

/* global process */

import { execFileSync } from "node:child_process";

export const WindowStates = ["focused", "unfocused", "hidden", "minimised"];

const OsascriptTimeoutMs = 10000;

// --window-states a,b: a subset of the four, in their order; null when not given.
export function parseWindowStates(value) {
  if (value == null) {
    return null;
  }
  if (value === true) {
    throw new Error(`--window-states needs a list of ${WindowStates.join(", ")}`);
  }
  const asked = String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of asked) {
    if (!WindowStates.includes(s)) {
      throw new Error(`unknown window state ${s} (${WindowStates.join(", ")})`);
    }
  }
  return WindowStates.filter((s) => asked.includes(s));
}

// How a state is reached, or why it is not: `how` is null with a `reason` when it cannot be driven.
//   none: the state is the one the window is in already (the virtual focus of the background test mode, or the focus
//         a window takes when it opens);
//   activate: the instance is made the active program (it takes the focus);
//   activate-other: the program that was active before the run is made active again (the instance loses the focus);
//   hide: the instance is hidden (as its menu's Hide would);
//   ax-minimise: its windows are minimised through the Accessibility API.
export function planWindowState(state, { background, platform, axMinimise = false, axTrusted = false, other = null }) {
  const mac = platform === "darwin";
  const no = (reason) => ({ how: null, reason });
  switch (state) {
    case "focused":
      if (background || !mac) {
        return { how: "none", reason: null };
      }
      return { how: "activate", reason: null };
    case "unfocused":
      if (!mac) {
        return no(`no other program can be made active from outside on ${platform}`);
      }
      if (background) {
        return no(
          "the background test mode keeps the window's virtual focus whatever program is active: run with --foreground"
        );
      }
      if (other == null) {
        return no("no other program was active before the run, to give the focus back to");
      }
      return { how: "activate-other", reason: null };
    case "hidden":
      if (!mac) {
        return no(`another program's window cannot be hidden from outside on ${platform}`);
      }
      return { how: "hide", reason: null };
    case "minimised":
      if (!mac) {
        return no(`another program's window cannot be minimised from outside on ${platform}`);
      }
      if (background) {
        return no(
          "a minimised window is brought back through the Accessibility API, which may make the instance active: run with --foreground"
        );
      }
      if (!axMinimise) {
        return no(
          "minimising needs the Accessibility API (System Events): pass --ax-minimise, with this terminal allowed in " +
            "System Settings, Privacy & Security, Accessibility (the system may also ask once to let it control System Events)"
        );
      }
      if (!axTrusted) {
        return no(
          "this terminal is not allowed to use the Accessibility API (System Settings, Privacy & Security, Accessibility)"
        );
      }
      return { how: "ax-minimise", reason: null };
    default:
      return no(`unknown window state ${state}`);
  }
}

// Whether the tab view `tabId` says it is in `state` (the tab activity model's own words, DS-PERF-008): active is on
// screen in the focused window, visible on screen in an unfocused one, hidden not on screen or its document hidden,
// minimized the window minimised or not shown. A hidden program's window is not shown, so its views say "minimized"
// once the main process has heard of it, or "hidden" when only the document knows.
export function stateReached(state, row) {
  if (row == null || row.state == null) {
    return false;
  }
  switch (state) {
    case "focused":
      return row.state === "active";
    case "unfocused":
      return row.state === "visible";
    case "hidden":
      return row.state === "minimized" || row.state === "hidden";
    case "minimised":
      return row.state === "minimized";
    default:
      return false;
  }
}

function pidOf(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`not a process id: ${pid}`);
  }
  return n;
}

// The scripts, one per action. The pid is checked to be a positive integer before it is written into a script.
export const Scripts = {
  frontmost: () => `ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier`,
  activate: (pid) =>
    `ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pidOf(pid)}); ` +
    `a.isNil() ? false : a.activateWithOptions($.NSApplicationActivateIgnoringOtherApps)`,
  hide: (pid) =>
    `ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pidOf(pid)}); ` +
    `a.isNil() ? false : a.hide`,
  unhide: (pid) =>
    `ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pidOf(pid)}); ` +
    `a.isNil() ? false : a.unhide`,
  axTrusted: () => `ObjC.import("ApplicationServices"); $.AXIsProcessTrusted()`,
  minimise: (pid, on) =>
    `tell application "System Events" to set value of attribute "AXMinimized" of every window of ` +
    `(first process whose unix id is ${pidOf(pid)}) to ${on ? "true" : "false"}`,
};

function osascript(lang, script) {
  const args = lang === "js" ? ["-l", "JavaScript", "-e", script] : ["-e", script];
  return execFileSync("osascript", args, {
    encoding: "utf8",
    timeout: OsascriptTimeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

// The macOS side, through osascript. `run(lang, script)` is replaced by a test's fake.
export class MacWindowControl {
  run;

  constructor({ run = osascript } = {}) {
    this.run = run;
  }

  frontmost() {
    try {
      const pid = Number(this.run("js", Scripts.frontmost()));
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  axTrusted() {
    try {
      return this.run("js", Scripts.axTrusted()) === "true";
    } catch {
      return false;
    }
  }

  activate(pid) {
    return this.run("js", Scripts.activate(pid)) === "true";
  }

  hide(pid) {
    return this.run("js", Scripts.hide(pid)) === "true";
  }

  unhide(pid) {
    return this.run("js", Scripts.unhide(pid)) === "true";
  }

  minimise(pid, on = true) {
    this.run("as", Scripts.minimise(pid, on));
    return true;
  }
}

// Drives a packaged instance's window from outside (`pid` is its main process), and puts everything back: the
// instance shown and not minimised, and the program that was active before the run active again.
export class OutsideWindowDriver {
  pid;
  control;
  background;
  platform;
  axMinimise;
  other;
  axTrusted = false;
  touched = new Set();

  constructor({ pid, control = null, background, platform = process.platform, axMinimise = false, other = null }) {
    this.pid = pid;
    this.control = control ?? (platform === "darwin" ? new MacWindowControl() : null);
    this.background = background;
    this.platform = platform;
    this.axMinimise = axMinimise;
    this.other = other;
    if (axMinimise && this.control != null) {
      this.axTrusted = this.control.axTrusted();
    }
  }

  plan(state) {
    if (this.control == null && state !== "focused") {
      return { how: null, reason: `no window control from outside on ${this.platform}` };
    }
    return planWindowState(state, {
      background: this.background,
      platform: this.platform,
      axMinimise: this.axMinimise,
      axTrusted: this.axTrusted,
      other: this.other,
    });
  }

  // Returns the plan, with `driven` false and the reason when the system refused.
  drive(state) {
    const plan = this.plan(state);
    if (plan.how == null || plan.how === "none") {
      return { ...plan, driven: plan.how === "none" };
    }
    try {
      let ok = true;
      if (plan.how === "activate") {
        ok = this.control.activate(this.pid);
      } else if (plan.how === "activate-other") {
        ok = this.control.activate(this.other);
      } else if (plan.how === "hide") {
        this.touched.add("hidden");
        // NSRunningApplication.hide answers false for a request that went through: the caller reads the view's own state.
        this.control.hide(this.pid);
      } else if (plan.how === "ax-minimise") {
        this.touched.add("minimised");
        ok = this.control.minimise(this.pid, true);
      }
      return ok ? { ...plan, driven: true } : { ...plan, driven: false, reason: `the system refused to ${plan.how}` };
    } catch (e) {
      return { ...plan, driven: false, reason: `${plan.how} failed: ${e.message.split("\n")[0]}` };
    }
  }

  // Back to a shown, not minimised window: what each state changed is undone, whatever happened since.
  restore() {
    if (this.control == null) {
      return;
    }
    const undo = [
      ["minimised", () => this.control.minimise(this.pid, false)],
      ["hidden", () => this.control.unhide(this.pid)],
    ];
    for (const [state, fn] of undo) {
      if (!this.touched.has(state)) {
        continue;
      }
      try {
        fn();
      } catch {
        // the instance may be gone: nothing left to put back
      }
      this.touched.delete(state);
    }
  }

  // At the end of the scenario: the developer's program gets the focus back.
  giveBack() {
    this.restore();
    if (this.background || this.control == null || this.other == null) {
      return;
    }
    try {
      this.control.activate(this.other);
    } catch {
      // that program may have quit meanwhile
    }
  }
}
