// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

/* global process */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTranscripts } from "./lib/scenarios.mjs";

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

// A packaged app that comes up (it logs its start as the real one does) and stays: all the harness needs of it is a
// process to watch and a log to read.
function standInApp(base) {
  const app = path.join(base, "MoltenTerm");
  fs.writeFileSync(
    app,
    `#!/bin/sh\nmkdir -p "$MOLTENTERM_DATA_HOME"\nprintf '%s wave-ready init time 100ms\\n' "$(date '+%Y-%m-%d %H:%M:%S.000')" >> "$MOLTENTERM_DATA_HOME/waveapp.log"\nexec /bin/sleep 600\n`,
    { mode: 0o755 }
  );
  return app;
}

// The page of a window in which six agents work, as far as the scenario asks of it. What the app does when asked for the
// project (a snapshot file written, a gh call logged) is done here.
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
        return ["b1", "b2", "b3", "b4", "b5", "b6"];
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

describe("the transcripts scenario, against a window that answers as agents at work would", () => {
  it("sets up six panes, follows their companions, grows the transcripts and reports the window", async () => {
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
        intervalS: 1,
        transcripts: { size: "quick", settleS: 0, windowS: 2, askEveryS: 1, commitEveryS: 1, pprofS: 0 },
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
    expect(calls.filter((c) => c.includes("moltenagentstateset"))).toHaveLength(6);
    expect(calls.filter((c) => c.includes("moltencompanionopen")).length).toBeGreaterThanOrEqual(12);
    expect(calls.some((c) => c.includes("moltenmissionget"))).toBe(true);

    expect(ctx.metrics["transcripts.companionsLive"].value).toBe(6);
    expect(ctx.metrics["transcripts.cpuPct"].value).toBeGreaterThanOrEqual(0);
    expect(ctx.metrics["transcripts.procTableReadsPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.snapshotPublishesPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.snapshotPublishedKBPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.ghCallsPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.snapshotWritesPerMin"].value).toBeGreaterThan(0);
    expect(ctx.metrics["transcripts.spawnsPerMin"]).toBeDefined();

    const d = ctx.details.transcripts;
    expect(d.data).toMatchObject({ agents: 6, tags: 8, worktrees: 2, rollouts: 300 });
    expect(d.data.bigTranscriptBytes).toBeGreaterThanOrEqual(8 * 1024 * 1024);
    expect(d.companions.live).toBe(6);
    expect(d.grownBytes).toBeGreaterThan(0);
    expect(d.pprof).toBeNull();
    expect(d.gh.byCommand).toHaveProperty(["pr list"]);

    expect(fs.existsSync(inst.root)).toBe(false);
  }, 60000);
});
