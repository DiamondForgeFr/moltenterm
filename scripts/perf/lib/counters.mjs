// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the harness counts of wavesrv's work (#2856): the counters wavesrv keeps (pkg/molten/perfcounters, read like
// pkg/molten/spawns), and what is seen from outside, which works on any build, v1.0.0's included: the calls the fake gh
// logged and the snapshot files wavesrv wrote.

/* global clearInterval, setInterval */

import fs from "node:fs";
import path from "node:path";
import { round } from "./stats.mjs";

// must match pkg/molten/perfcounters
export const CountersExpr = `TabRpcClient.wshRpcCall("moltenperfcounters", {}, { route: "molten:perf", timeout: 5000 })`;

// The counters of the build, or null when it has none (an earlier build answers that the command is unknown).
export async function readCounters(driver) {
  try {
    const stats = await driver.pageEval(CountersExpr);
    return stats?.counts ? stats : null;
  } catch {
    return null;
  }
}

// What each counter did between two reads: the difference and the rate per minute. Null when a read is missing, when
// the reads are not ordered, or when wavesrv started again between them (its counters began again at zero).
export function counterRates(before, after) {
  if (before?.counts == null || after?.counts == null || !(after.at > before.at) || before.since !== after.since) {
    return null;
  }
  const minutes = (after.at - before.at) / 60000;
  const delta = {};
  const perMin = {};
  for (const [name, value] of Object.entries(after.counts)) {
    delta[name] = value - (before.counts[name] ?? 0);
    perMin[name] = round(delta[name] / minutes, 2);
  }
  return { windowS: round((after.at - before.at) / 1000, 1), sizes: !!after.sizes, delta, perMin };
}

// The rate of one counter, or undefined when the build does not have it (the metric is then left out of the report).
export function rateOf(rates, name, scale = 1) {
  const v = rates?.perMin?.[name];
  return v == null ? undefined : round(v / scale, 2);
}

// The calls the fake gh logged: one line each, "<folder>\t<arguments>". Null when there is no log.
export function readGhCalls(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const lines = text.split("\n").filter(Boolean);
  const byCommand = {};
  for (const line of lines) {
    const args = line.split("\t")[1] ?? "";
    const [a, b] = args.split(" ");
    const key = [a, b].filter((x) => x && !x.startsWith("-")).join(" ") || "(none)";
    byCommand[key] = (byCommand[key] ?? 0) + 1;
  }
  return { total: lines.length, byCommand };
}

// Calls per minute between two reads of the log taken at `fromMs` and `toMs`.
export function ghRate(before, after, fromMs, toMs) {
  if (before == null || after == null || !(toMs > fromMs)) {
    return null;
  }
  const minutes = (toMs - fromMs) / 60000;
  return { calls: after.total - before.total, perMin: round((after.total - before.total) / minutes, 2) };
}

// The snapshot files wavesrv writes for each project (data/molten/mission/<project>.json, a temporary file renamed over
// the old one): each rewrite gives the file a new identity and time. Seen from outside by looking every pollMs, so a
// build is measured the same way whether or not it has counters; two rewrites inside one look count once.
export class SnapshotWatcher {
  dir;
  pollMs;
  known = new Map();
  writes = 0;
  bytes = 0;
  timer = null;

  constructor(dir, { pollMs = 100 } = {}) {
    this.dir = dir;
    this.pollMs = pollMs;
  }

  listing() {
    const rtn = new Map();
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith(".json"));
    } catch {
      return rtn;
    }
    for (const name of names) {
      try {
        const st = fs.statSync(path.join(this.dir, name));
        rtn.set(name, { id: `${st.ino}:${st.mtimeMs}:${st.size}`, size: st.size });
      } catch {
        // renamed away between the listing and the look
      }
    }
    return rtn;
  }

  // One look. The first only learns what is there.
  poll(count = true) {
    for (const [name, now] of this.listing()) {
      const was = this.known.get(name);
      if (count && (was == null || was.id !== now.id)) {
        this.writes++;
        this.bytes += now.size;
      }
      this.known.set(name, now);
    }
  }

  start() {
    this.poll(false);
    this.timer = setInterval(() => this.poll(), this.pollMs);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.poll();
    return this.stats();
  }

  stats() {
    return { writes: this.writes, bytes: this.bytes, files: this.known.size };
  }
}

// Writes and bytes per minute over `seconds`.
export function snapshotRate(stats, seconds) {
  if (!(seconds > 0)) {
    return null;
  }
  const minutes = seconds / 60;
  return {
    writes: stats.writes,
    bytes: stats.bytes,
    writesPerMin: round(stats.writes / minutes, 2),
    kbPerMin: round(stats.bytes / 1024 / minutes, 1),
  };
}
