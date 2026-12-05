// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CountersExpr,
  SnapshotWatcher,
  counterRates,
  ghRate,
  rateOf,
  readCounters,
  readGhCalls,
  snapshotRate,
} from "./lib/counters.mjs";
import { transcriptMetrics, workingEnv } from "./lib/scenarios.mjs";
import { fakeGhScript } from "./lib/working.mjs";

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

const stats = (at, counts, extra = {}) => ({ since: 1000, at, sizes: true, counts, ...extra });

describe("counters read from wavesrv", () => {
  it("asks the route of pkg/molten/perfcounters, like the spawn counter's", () => {
    expect(CountersExpr).toContain('"moltenperfcounters"');
    expect(CountersExpr).toContain('route: "molten:perf"');
  });

  it("gives what each counter did between two reads, and its rate a minute", () => {
    const before = stats(60_000, { "proctree.reads": 100, "transcript.bytes": 5_000_000 });
    const after = stats(150_000, {
      "proctree.reads": 190,
      "transcript.bytes": 8_000_000,
      "mission.publishes": 6,
    });
    const rates = counterRates(before, after);
    expect(rates.windowS).toBe(90);
    expect(rates.delta).toEqual({ "proctree.reads": 90, "transcript.bytes": 3_000_000, "mission.publishes": 6 });
    expect(rates.perMin).toEqual({ "proctree.reads": 60, "transcript.bytes": 2_000_000, "mission.publishes": 4 });
    expect(rates.sizes).toBe(true);
    expect(rateOf(rates, "proctree.reads")).toBe(60);
    expect(rateOf(rates, "transcript.bytes", 1e6)).toBe(2);
    expect(rateOf(rates, "mission.publishbytes")).toBeUndefined();
    expect(rateOf(null, "proctree.reads")).toBeUndefined();
  });

  it("says nothing of a build without counters, of reads out of order, or of a wavesrv that started again", () => {
    const a = stats(60_000, { x: 1 });
    expect(counterRates(null, a)).toBeNull();
    expect(counterRates(a, null)).toBeNull();
    expect(counterRates(a, stats(60_000, { x: 2 }))).toBeNull();
    expect(counterRates(a, stats(120_000, { x: 2 }, { since: 99_000 }))).toBeNull();
  });

  it("reads the counters through the page, and gets null where the build has none", async () => {
    const asked = [];
    const ok = { pageEval: async (expr) => (asked.push(expr), stats(1, { x: 1 })) };
    expect((await readCounters(ok)).counts).toEqual({ x: 1 });
    expect(asked).toEqual([CountersExpr]);
    expect(
      await readCounters({ pageEval: async () => Promise.reject(new Error("unknown command moltenperfcounters")) })
    ).toBeNull();
    expect(await readCounters({ pageEval: async () => null })).toBeNull();
    expect(await readCounters({ pageEval: async () => ({ at: 1 }) })).toBeNull();
  });
});

describe("what is seen from outside", () => {
  it("counts the calls the fake gh logged, by command", () => {
    const dir = tempDir("mtperf-ghlog-");
    const file = path.join(dir, "gh.log");
    fs.writeFileSync(
      file,
      [
        "/p\tpr list --json number",
        "/p\tpr list --json state",
        "/p\trun list --limit 5",
        "/p\tapi graphql -f q=1",
        "/p\t--version",
      ].join("\n") + "\n"
    );
    expect(readGhCalls(file)).toEqual({
      total: 5,
      byCommand: { "pr list": 2, "run list": 1, "api graphql": 1, "(none)": 1 },
    });
    expect(readGhCalls(path.join(dir, "missing.log"))).toBeNull();
  });

  it("gives the calls a minute between two reads of the log", () => {
    expect(ghRate({ total: 10 }, { total: 40 }, 0, 90_000)).toEqual({ calls: 30, perMin: 20 });
    expect(ghRate(null, { total: 4 }, 0, 1000)).toBeNull();
    expect(ghRate({ total: 1 }, { total: 4 }, 5, 5)).toBeNull();
  });

  it("counts a snapshot file written again, not one that stayed, and the bytes of what was written", () => {
    const dir = tempDir("mtperf-snap-");
    const write = (name, text) => {
      const tmp = path.join(dir, `${name}.tmp`);
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, path.join(dir, name));
    };
    write("a.json", "x".repeat(100));
    const watcher = new SnapshotWatcher(dir);
    watcher.poll(false);
    expect(watcher.stats()).toEqual({ writes: 0, bytes: 0, files: 1 });
    watcher.poll();
    expect(watcher.writes).toBe(0);
    write("a.json", "y".repeat(250));
    watcher.poll();
    expect(watcher.stats()).toEqual({ writes: 1, bytes: 250, files: 1 });
    write("b.json", "z".repeat(40));
    fs.writeFileSync(path.join(dir, "c.json.tmp"), "not a snapshot yet");
    watcher.poll();
    expect(watcher.stats()).toEqual({ writes: 2, bytes: 290, files: 2 });
    write("a.json", "w".repeat(250));
    expect(watcher.stop()).toEqual({ writes: 3, bytes: 540, files: 2 });
  });

  it("lets a folder that is not there yet be", () => {
    const watcher = new SnapshotWatcher(path.join(tempDir("mtperf-snap-"), "later"));
    watcher.start();
    expect(watcher.stop()).toEqual({ writes: 0, bytes: 0, files: 0 });
  });

  it("gives the writes and the bytes a minute over the window", () => {
    expect(snapshotRate({ writes: 30, bytes: 3 * 1024 * 1024, files: 2 }, 120)).toEqual({
      writes: 30,
      bytes: 3 * 1024 * 1024,
      writesPerMin: 15,
      kbPerMin: 1536,
    });
    expect(snapshotRate({ writes: 1, bytes: 1, files: 1 }, 0)).toBeNull();
  });
});

describe("the metrics of the transcripts window", () => {
  const cpu = { total: { value: 12.5 }, perKind: { wavesrv: { cpuMed: 3.4 } } };
  const spawns = { gitGhPerMin: 11.5, totalPerMin: 12 };

  it("keeps what every build gives and leaves out the counters the build does not have", () => {
    const metrics = transcriptMetrics({
      cpu,
      spawns,
      counters: null,
      gh: { calls: 20, perMin: 4 },
      snapshots: { writes: 9, bytes: 0, writesPerMin: 1.8, kbPerMin: 0 },
      companionsLive: 6,
    });
    expect(Object.keys(metrics).sort()).toEqual(
      [
        "transcripts.companionsLive",
        "transcripts.cpuPct",
        "transcripts.ghCallsPerMin",
        "transcripts.snapshotWritesPerMin",
        "transcripts.snapshotWrittenKBPerMin",
        "transcripts.spawnsPerMin",
        "transcripts.wavesrvCpuPct",
      ].sort()
    );
    expect(metrics["transcripts.cpuPct"]).toBe(cpu.total);
    expect(metrics["transcripts.wavesrvCpuPct"].value).toBe(3.4);
    expect(metrics["transcripts.snapshotWrittenKBPerMin"].value).toBe(0);
    expect(metrics["transcripts.companionsLive"].value).toBe(6);
  });

  it("adds the process-table reads, the transcript bytes and the snapshots published where the build counts them", () => {
    const counters = counterRates(
      stats(0, { "proctree.reads": 0, "transcript.bytes": 0, "mission.publishes": 0, "mission.publishbytes": 0 }),
      stats(120_000, {
        "proctree.reads": 240,
        "transcript.bytes": 24_000_000,
        "mission.publishes": 30,
        "mission.publishbytes": 6 * 1024 * 1024,
      })
    );
    const metrics = transcriptMetrics({ cpu, spawns, counters, gh: null, snapshots: null, companionsLive: 0 });
    expect(metrics["transcripts.procTableReadsPerMin"].value).toBe(120);
    expect(metrics["transcripts.transcriptMBReadPerMin"].value).toBe(12);
    expect(metrics["transcripts.snapshotPublishesPerMin"].value).toBe(15);
    expect(metrics["transcripts.snapshotPublishedKBPerMin"].value).toBe(3072);
    expect(metrics["transcripts.companionsLive"].value).toBe(0);
    expect(metrics).not.toHaveProperty("transcripts.ghCallsPerMin");
  });
});

describe("the environment of the agents' world", () => {
  it("puts the fake gh in front of the search path, the login shell's included, and the home inside the root", () => {
    const root = tempDir("mtperf-env-");
    const env = workingEnv(root, { bin: path.join(root, "bin") });
    expect(env.PATH.startsWith(`${path.join(root, "bin")}${path.delimiter}`)).toBe(true);
    expect(env.MOLTENTERM_LOGIN_PATH).toBe(env.PATH);
    expect(env.HOME).toBe(path.join(root, "home"));
    expect(env.MOLTENTERM_PERF_SIZES).toBe("1");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  });

  it("is the gh a login shell would not put back: the script names its own log", () => {
    expect(fakeGhScript("/tmp/x/gh.log")).toContain(`>> '/tmp/x/gh.log'`);
  });
});
