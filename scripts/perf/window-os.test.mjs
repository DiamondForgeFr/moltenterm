// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window states of a packaged build, driven from outside (#2857): which ones each mode can reach and why the others
// cannot, the scripts given to the system, and everything put back. No script is run: the system is a fake.

import { describe, expect, it } from "vitest";
import { evaluate as evaluateBudgets, renderMarkdown } from "./lib/report.mjs";
import {
  MacWindowControl,
  OutsideWindowDriver,
  parseWindowStates,
  planWindowState,
  Scripts,
  stateReached,
  WindowStates,
} from "./lib/window-os.mjs";

describe("which window states can be driven from outside", () => {
  const mac = { platform: "darwin" };

  it("drives every state of a foreground instance on macOS, minimising only with the Accessibility API allowed", () => {
    const fg = { ...mac, background: false, other: 4242, axMinimise: true, axTrusted: true };
    expect(WindowStates.map((s) => planWindowState(s, fg).how)).toEqual([
      "activate",
      "activate-other",
      "hide",
      "ax-minimise",
    ]);
    expect(planWindowState("unfocused", { ...fg, other: null }).reason).toMatch(/no other program was active/);
    expect(planWindowState("minimised", { ...fg, axMinimise: false }).reason).toMatch(/--ax-minimise/);
    expect(planWindowState("minimised", { ...fg, axTrusted: false }).reason).toMatch(
      /not allowed to use the Accessibility/
    );
  });

  it("keeps the virtual focus of the background test mode, and says so for unfocused and minimised", () => {
    const bg = { ...mac, background: true, other: 4242, axMinimise: true, axTrusted: true };
    expect(planWindowState("focused", bg)).toEqual({ how: "none", reason: null });
    expect(planWindowState("unfocused", bg).reason).toMatch(/virtual focus.*--foreground/);
    expect(planWindowState("hidden", bg).how).toBe("hide");
    expect(planWindowState("minimised", bg).reason).toMatch(/--foreground/);
  });

  it("drives only the focus a window opens with elsewhere", () => {
    for (const background of [true, false]) {
      const linux = { platform: "linux", background, other: 4242, axMinimise: true, axTrusted: true };
      expect(planWindowState("focused", linux).how).toBe("none");
      for (const s of ["unfocused", "hidden", "minimised"]) {
        expect(planWindowState(s, linux).how).toBeNull();
        expect(planWindowState(s, linux).reason).toMatch(/on linux/);
      }
    }
  });

  it("reads a state from what the tab view says of itself", () => {
    expect(stateReached("focused", { state: "active" })).toBe(true);
    expect(stateReached("focused", { state: "visible" })).toBe(false);
    expect(stateReached("unfocused", { state: "visible" })).toBe(true);
    expect(stateReached("hidden", { state: "minimized" })).toBe(true);
    expect(stateReached("hidden", { state: "hidden" })).toBe(true);
    expect(stateReached("minimised", { state: "hidden" })).toBe(false);
    expect(stateReached("minimised", { state: "minimized" })).toBe(true);
    expect(stateReached("focused", null)).toBe(false);
    expect(stateReached("focused", { state: null })).toBe(false);
  });

  it("takes a list of states in their order, and refuses an unknown one", () => {
    expect(parseWindowStates(undefined)).toBeNull();
    expect(parseWindowStates("minimised, focused")).toEqual(["focused", "minimised"]);
    expect(() => parseWindowStates("asleep")).toThrow(/unknown window state asleep/);
    expect(() => parseWindowStates(true)).toThrow(/needs a list/);
  });
});

describe("the scripts given to the system", () => {
  it("write only a process id that is a positive integer", () => {
    expect(Scripts.activate(123)).toContain("runningApplicationWithProcessIdentifier(123)");
    expect(Scripts.minimise(123, true)).toContain("unix id is 123) to true");
    expect(Scripts.minimise(123, false)).toContain("to false");
    for (const bad of ['1; do shell script "x"', -1, 0, 1.5, null]) {
      expect(() => Scripts.hide(bad)).toThrow(/not a process id/);
    }
  });

  it("read the system's answers, and a failure as nothing allowed", () => {
    const ran = [];
    const answers = new Map([
      [Scripts.frontmost(), "777"],
      [Scripts.axTrusted(), "false"],
      [Scripts.activate(1), "true"],
      [Scripts.hide(1), "false"],
    ]);
    const control = new MacWindowControl({
      run(lang, script) {
        ran.push(lang);
        return answers.get(script) ?? "";
      },
    });
    expect(control.frontmost()).toBe(777);
    expect(control.axTrusted()).toBe(false);
    expect(control.activate(1)).toBe(true);
    expect(control.hide(1)).toBe(false);
    expect(control.minimise(1, true)).toBe(true);
    expect(ran.at(-1)).toBe("as");
    const broken = new MacWindowControl({
      run() {
        throw new Error("osascript: not allowed");
      },
    });
    expect(broken.frontmost()).toBeNull();
    expect(broken.axTrusted()).toBe(false);
  });
});

function fakeControl() {
  const calls = [];
  return {
    calls,
    axTrusted: () => true,
    activate: (pid) => calls.push(`activate ${pid}`) > 0,
    hide: () => calls.push("hide") > 0,
    unhide: () => calls.push("unhide") > 0,
    minimise: (pid, on) => calls.push(on ? "minimise" : "unminimise") > 0,
  };
}

describe("the window driven from outside", () => {
  it("undoes what it changed, and gives the focus back to the developer's program", () => {
    const control = fakeControl();
    const w = new OutsideWindowDriver({
      pid: 10,
      control,
      background: false,
      platform: "darwin",
      axMinimise: true,
      other: 20,
    });
    expect(w.drive("hidden")).toMatchObject({ how: "hide", driven: true });
    expect(w.drive("minimised")).toMatchObject({ how: "ax-minimise", driven: true });
    w.restore();
    w.restore();
    expect(w.drive("unfocused")).toMatchObject({ how: "activate-other", driven: true });
    w.giveBack();
    expect(control.calls).toEqual(["hide", "minimise", "unminimise", "unhide", "activate 20", "activate 20"]);
  });

  it("reports a refusal or a failure of the system instead of a state", () => {
    const control = fakeControl();
    control.activate = () => false;
    control.hide = () => {
      throw new Error("execution error: not allowed\nmore");
    };
    const w = new OutsideWindowDriver({ pid: 10, control, background: false, platform: "darwin", other: 20 });
    expect(w.drive("focused")).toMatchObject({ driven: false, reason: "the system refused to activate" });
    expect(w.drive("hidden")).toMatchObject({ driven: false, reason: "hide failed: execution error: not allowed" });
    expect(w.drive("minimised")).toMatchObject({ driven: false });
  });

  it("leaves a hide the system answers false to be judged by the view, and still undoes it", () => {
    const control = fakeControl();
    control.hide = () => false;
    const w = new OutsideWindowDriver({ pid: 10, control, background: false, platform: "darwin", other: 20 });
    expect(w.drive("hidden")).toMatchObject({ how: "hide", driven: true });
    w.restore();
    expect(control.calls).toEqual(["unhide"]);
  });

  it("leaves the focus alone in the background test mode, and drives nothing without a control", () => {
    const control = fakeControl();
    const bg = new OutsideWindowDriver({ pid: 10, control, background: true, platform: "darwin", other: 20 });
    expect(bg.drive("focused")).toMatchObject({ how: "none", driven: true });
    bg.giveBack();
    expect(control.calls).toEqual([]);
    const none = new OutsideWindowDriver({ pid: 10, control: null, background: false, platform: "linux" });
    expect(none.drive("focused")).toMatchObject({ how: "none", driven: true });
    expect(none.drive("hidden")).toMatchObject({ driven: false, reason: "no window control from outside on linux" });
  });
});

describe("the report of the packaged baseline's scenarios", () => {
  it("lists the metrics without a budget and the details of each scenario", () => {
    const report = {
      meta: { id: "packaged-1.0.0", profile: "audit", scenarios: [], machine: {}, background: false },
      metrics: {
        "views.hidden3PerViewMB": { value: 120.5, n: 8, spreadPct: 2.1 },
        "window.cpu1wsHiddenPct": { value: 0.4, n: 24, spreadPct: null },
      },
      details: {
        idle: {},
        memory: {},
        hiddenViews: {
          workspaces: 6,
          counts: {
            3: { asked: 3, hidden: 3, total: { value: 1500 }, perView: { value: 120.5 }, hiddenSum: { value: 361 } },
          },
          gpu: { terminals: 20, hiddenWaitS: 15, shownGpu: { value: 300 }, hiddenGpu: { value: 120 } },
        },
        webviews: {
          discardMin: 1,
          shown: { guest: { value: 80 }, total: { value: 900 }, rate: { ticksPerS: 60, framesPerS: 60 }, present: 1 },
          frozen: {
            guest: { value: 78 },
            total: { value: 898 },
            rate: { ticksPerS: 0, framesPerS: 0 },
            present: 1,
            afterS: 10,
            isFrozen: true,
          },
          discarded: { guest: { value: null }, total: { value: 820 }, rate: null, present: 0 },
          discardAfterS: 64.2,
          discardLogged: true,
        },
        restart: { inPlace: false, appExitMs: 40 },
        windowStates: {
          background: false,
          states: {
            "1ws hidden": {
              how: "hide",
              driven: true,
              reached: true,
              held: true,
              cpu: { value: 0.4 },
              memMB: 900,
              animations: 0,
              trace: { animationFramesPerS: 0 },
            },
            "1ws minimised": { how: null, driven: false, reason: "pass --ax-minimise" },
          },
        },
      },
      errors: [],
    };
    const md = renderMarkdown(report, evaluateBudgets(report, { metrics: {} }, null, "local"));
    expect(md).toContain("### Without a budget (reported only)");
    expect(md).toMatch(/\| views\.hidden3PerViewMB \| 120\.5 \| 8 \| 2\.1 % \|/);
    expect(md).toContain("#### Hidden tab views (MB, 6 workspaces)");
    expect(md).toContain("GPU process with 20 terminals in one view");
    expect(md).toContain("Frozen: true. Discarded 64.2 s after it was hidden (logged by the app).");
    expect(md).toContain("#### wavesrv restart while agents work");
    expect(md).toContain("#### Window states (foreground)");
    expect(md).toMatch(/\| 1ws minimised \| — \| not driven \|.*\| pass --ax-minimise \|/);
  });
});
