// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

/* global process */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTranscripts } from "./lib/scenarios.mjs";
import { DataSizes } from "./lib/working.mjs";

// The panes of the scenario on the tiny data: one for each transcript, and one for the long one.
const Panes = DataSizes.tiny.transcripts + 1;

const hoisted = vi.hoisted(() => ({ makeDriver: null }));

vi.mock("./lib/packaged.mjs", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, makeDriver: (inst) => hoisted.makeDriver(inst) };
});

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A packaged app that comes up (it logs its start as the real one does, to the millisecond: the harness ignores a line
// dated before the launch) and stays: all the harness needs of it is a process to watch and a log to read. It ends by
// itself after two minutes, whatever happens to the test.
const StandInProgram = `
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.MOLTENTERM_DATA_HOME;
const pad = (n, width = 2) => String(n).padStart(width, "0");
const d = new Date();
const stamp = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" +
  pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + "." + pad(d.getMilliseconds(), 3);
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(path.join(dir, "waveapp.log"), stamp + " wave-ready init time 100ms\\n");
setTimeout(() => process.exit(0), 120000);
`;

function standInApp(base) {
  const program = path.join(base, "stand-in.cjs");
  fs.writeFileSync(program, StandInProgram);
  const app = path.join(base, "MoltenTerm");
  fs.writeFileSync(app, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(program)}\n`, {
    mode: 0o755,
  });
  return app;
}

// The page of a window in which the agents work, as far as the scenario asks of it. What the app does when asked for the
// project (a snapshot file written, a gh call logged) is done here, so that a tick of the scenario's asks that falls in
// the window is all the window needs to see them.
function fakeAgentsDriver(inst, calls) {
  const at = () => Date.now();
  let counterReads = 0;
  const snapshots = path.join(inst.dataDir, "molten", "mission");
  const ghLog = path.join(inst.root, "gh-calls.log");
  return {
    canMinimise: false,
    attach: async () => undefined,
    detach: () => calls.push("detach"),
    stopPoll: async () => 1,
    emulateFocus: async () => false,
    async pageEval(expr) {
      calls.push(expr);
      if (expr.includes("RpcApi.CreateBlockCommand")) {
        return Array.from({ length: Panes }, (_, i) => `b${i + 1}`);
      }
      if (expr.includes("moltencompanionopen")) {
        return { status: "live" };
      }
      if (expr.includes("moltenmissionget")) {
        fs.mkdirSync(snapshots, { recursive: true });
        fs.writeFileSync(path.join(snapshots, "p.json.tmp"), JSON.stringify({ at: at() }));
        fs.renameSync(path.join(snapshots, "p.json.tmp"), path.join(snapshots, "p.json"));
        fs.appendFileSync(ghLog, `${inst.root}/project\tpr list --json number\n`);
        return {};
      }
      if (expr.includes("moltenmissionspawns")) {
        return { since: 1, at: at(), total: 10, counts: { git: 8 * (1 + counterReads), gh: counterReads } };
      }
      if (expr.includes("moltenperfcounters")) {
        counterReads++;
        return {
          since: 1,
          at: at(),
          sizes: true,
          counts: {
            "mission.publishes": 2 * counterReads,
            "mission.publishbytes": 4096 * counterReads,
            "proctree.reads": 30 * counterReads,
          },
        };
      }
      return 1;
    },
  };
}

// The scenario's own pace is real time (its asks, its growth, its window). The test runs it on tiny data and ticks of
// tens of milliseconds, and asserts on what happened in the window, never on how long it took: the timers that fall in
// a window are fired before the timer that ends it, so a slow machine only stretches the run. The 60 s only bounds a
// run that is stuck.
describe("the transcripts scenario, against a window that answers as agents at work would", () => {
  it("sets up the panes, follows their companions, grows the transcripts and reports the window", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mtperf-scn-")));
    temps.push(base);
    const calls = [];
    let inst = null;
    hoisted.makeDriver = (made) => {
      inst = made;
      return fakeAgentsDriver(made, calls);
    };
    const ctx = {
      repoRoot: process.cwd(),
      executable: standInApp(base),
      tmpBase: base,
      outDir: base,
      profile: {
        intervalS: 0.5,
        readyTimeoutS: 30,
        transcripts: {
          size: "tiny",
          startS: 0,
          settleS: 0,
          windowS: 0.5,
          askEveryS: 0.02,
          growEveryMs: 20,
          commitEveryS: 0.2,
          pprofS: 0,
        },
      },
      meta: {},
      metrics: {},
      details: { idle: {}, memory: {} },
      track: (i) => i,
      dispose: (i) => i.dispose(),
    };

    await runTranscripts(ctx);

    expect(calls.at(-1)).toBe("detach");
    expect(calls.filter((c) => c.includes("RpcApi.CreateBlockCommand"))).toHaveLength(1);
    const setup = calls.find((c) => c.includes("RpcApi.CreateBlockCommand"));
    expect(setup).toContain(path.join(inst.root, "agent-shell.sh"));
    expect(setup).toContain(`${inst.root}/project/packages/big`);
    expect(calls.filter((c) => c.includes("moltenagentstateset"))).toHaveLength(Panes);
    expect(calls.filter((c) => c.includes("moltencompanionopen")).length).toBeGreaterThanOrEqual(2 * Panes);
    expect(calls.some((c) => c.includes("moltenmissionget"))).toBe(true);

    expect(ctx.metrics["transcripts.companionsLive"].value).toBe(Panes);
    expect(ctx.metrics["transcripts.cpuPct"].value).toBeGreaterThanOrEqual(0);
    expect(ctx.metrics["transcripts.procTableReadsPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.snapshotPublishesPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.snapshotPublishedKBPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.ghCallsPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.snapshotWritesPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.spawnsPerMin"]).toBeDefined();

    const d = ctx.details.transcripts;
    expect(d.data).toMatchObject({ agents: Panes, tags: 1, worktrees: 2, rollouts: DataSizes.tiny.rollouts });
    expect(d.data.bigTranscriptBytes).toBeGreaterThanOrEqual(DataSizes.tiny.bigTranscriptBytes);
    expect(d.companions.live).toBe(Panes);
    expect(d.grownBytes).toBeGreaterThan(0);
    expect(d.pprof).toBeNull();
    expect(d.gh.byCommand).toHaveProperty(["pr list"]);

    expect(fs.existsSync(inst.root)).toBe(false);
  }, 60000);
});
