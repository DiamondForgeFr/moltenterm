#!/usr/bin/env node
// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// MoltenTerm performance harness (FR-PERF-006). See scripts/perf/README.md.
//
//   node scripts/perf/perf.mjs run [--profile full|quick|ci|audit] [--scenarios a,b] [--out dir] [--id name] [--gate ci|local]
//                                [--tmp dir] [--keep] [--baseline file] [--app checkout | --executable app] [--foreground]
//                                [--window-states a,b] [--ax-minimise]
//   node scripts/perf/perf.mjs check <report.json> [--scope ci|local] [--baseline file]
//   node scripts/perf/perf.mjs compare <a.json> <b.json>
//   node scripts/perf/perf.mjs baseline <report.json> [--id name]
//
// `run` needs a built app: `task build:backend` and `npm run build:prod` (the `task perf*` targets do both), or, with
// --executable, a packaged one (MoltenTerm.app or its executable), which it never builds.

/* global console, process */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { disposeAll, installCleanupHandlers, setBackgroundMode, sweepStaleRoots } from "./lib/instance.mjs";
import { packagedAppInfo } from "./lib/packaged.mjs";
import { planRun } from "./lib/plan.mjs";
import { compareReports, describeFailures, evaluate, renderCompare, renderMarkdown } from "./lib/report.mjs";
import { finalize, Profiles, Runners } from "./lib/scenarios.mjs";
import { baselineRefusal, keepDisplayAwake, runScenarios, SessionGuard } from "./lib/session.mjs";

const PerfDir = path.dirname(fileURLToPath(import.meta.url));
const RepoRoot = path.resolve(PerfDir, "..", "..");
const BudgetsFile = path.join(PerfDir, "budgets.json");

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const [k, v] = a.slice(2).split("=", 2);
    if (v != null) {
      opts[k] = v;
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      opts[k] = argv[++i];
    } else {
      opts[k] = true;
    }
  }
  return { pos, opts };
}

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

function loadBudgets() {
  return readJson(BudgetsFile);
}

function loadBaseline(budgets, override) {
  const file = override ? path.resolve(override) : budgets.baseline ? path.join(PerfDir, budgets.baseline) : null;
  if (!file || !fs.existsSync(file)) {
    return null;
  }
  return readJson(file);
}

function git(args, cwd = RepoRoot) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function machine() {
  const cpus = os.cpus();
  return {
    platform: process.platform,
    arch: process.arch,
    cpu: cpus[0]?.model ?? "?",
    cores: cpus.length,
    memGB: Math.round(os.totalmem() / 2 ** 30),
    loadAvg: os
      .loadavg()
      .map((x) => x.toFixed(2))
      .join(" "),
    ci: !!process.env.CI,
  };
}

function electronVersion(appRoot) {
  try {
    return readJson(path.join(appRoot, "node_modules", "electron", "package.json")).version;
  } catch {
    return null;
  }
}

function writeReport(outDir, report, evaluation) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ ...report, evaluation }, null, 1));
  fs.writeFileSync(path.join(outDir, "report.md"), renderMarkdown(report, evaluation) + "\n");
}

async function cmdRun(opts) {
  const { profileName, profile, scenarios, executable, options } = planRun(opts, { Profiles, Runners });
  const guard = new SessionGuard({ log: (line) => console.error(line) });
  const refused = guard.beforeRun(scenarios);
  if (refused) {
    console.error(`perf: nothing was launched: ${refused}.`);
    return 1;
  }
  setBackgroundMode(!opts.foreground);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.resolve(opts.out ?? path.join(RepoRoot, "dist", "perf", `${stamp}-${profileName}`));
  fs.mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  // --app measures the build of another checkout (a "before" worktree, for instance) with this harness; --executable a
  // packaged app, which says nothing of a commit: the report names its version and its folder.
  const appRoot = typeof opts.app === "string" ? path.resolve(opts.app) : RepoRoot;
  const packaged = executable ? packagedAppInfo(executable) : null;
  const commit = packaged ? null : git(["rev-parse", "--short=8", "HEAD"], appRoot);
  const report = {
    meta: {
      id: opts.id ?? (packaged ? `packaged-${packaged.version ?? "build"}` : commit),
      commit,
      dirty: packaged ? false : !!git(["status", "--porcelain", "--untracked-files=no"], appRoot),
      harnessCommit: git(["rev-parse", "--short=8", "HEAD"]),
      packaged,
      profile: profileName,
      scenarios,
      background: !opts.foreground,
      startedAt: new Date(started).toISOString(),
      durationS: null,
      machine: machine(),
      electron: packaged ? null : electronVersion(appRoot),
      memoryMethod: null,
      settings: profile,
    },
    metrics: {},
    details: { idle: {}, memory: {} },
    errors: [],
  };
  const instances = new Set();
  const ctx = {
    repoRoot: appRoot,
    executable,
    options,
    tmpBase: path.resolve(typeof opts.tmp === "string" ? opts.tmp : "/tmp"),
    outDir,
    profile,
    meta: report.meta,
    metrics: report.metrics,
    details: report.details,
    track(inst) {
      instances.add(inst);
      return inst;
    },
    async dispose(inst) {
      instances.delete(inst);
      await inst.dispose({ keep: !!opts.keep });
    },
  };
  installCleanupHandlers();
  const swept = sweepStaleRoots(RepoRoot, ctx.tmpBase);
  if (swept) {
    console.error(`perf: removed ${swept} root(s) left by a harness that was killed`);
  }
  const stopKeepingAwake = keepDisplayAwake({ scenarios, log: (line) => console.error(line) });
  await runScenarios({
    scenarios,
    runners: Runners,
    ctx,
    report,
    guard,
    dispose: () => disposeAll({ keep: !!opts.keep }),
    log: (line) => console.error(line),
  });
  stopKeepingAwake();
  finalize(ctx);
  if (!Object.keys(report.details.idle).length) {
    delete report.details.idle;
  }
  if (!Object.keys(report.details.memory).length) {
    delete report.details.memory;
  }
  report.meta.durationS = Math.round((Date.now() - started) / 1000);
  const budgets = loadBudgets();
  const scope = typeof opts.gate === "string" ? opts.gate : "local";
  // The stored baseline is a dev build's: a packaged run is compared only with the report it is given.
  const baseline = packaged && typeof opts.baseline !== "string" ? null : loadBaseline(budgets, opts.baseline);
  const evaluation = evaluate(report, budgets, baseline, scope);
  writeReport(outDir, report, evaluation);
  console.log(path.join(outDir, "report.md"));
  console.error(
    `perf: ${evaluation.pass ? "PASS" : `FAIL: ${evaluation.failures.join(", ")}`} (${scope} scope), report in ${outDir}`
  );
  for (const line of evaluation.pass ? [] : describeFailures(evaluation)) {
    console.error(`perf: ${line}`);
  }
  if (report.errors.length) {
    console.error(
      `perf: ${report.errors.length} scenario(s) failed: ${report.errors.map((e) => e.scenario).join(", ")}`
    );
  }
  if (report.meta.notBaseline || (opts.gate && (!evaluation.pass || report.errors.length))) {
    return 1;
  }
  return 0;
}

function cmdCheck(pos, opts) {
  const report = readJson(pos[0]);
  const budgets = loadBudgets();
  const scope = typeof opts.scope === "string" ? opts.scope : "local";
  const evaluation = evaluate(report, budgets, loadBaseline(budgets, opts.baseline), scope);
  const md = renderMarkdown(report, evaluation);
  if (opts.md) {
    fs.writeFileSync(opts.md, md + "\n");
  } else {
    console.log(md);
  }
  console.error(`perf: ${evaluation.pass ? "PASS" : `FAIL: ${evaluation.failures.join(", ")}`} (${scope} scope)`);
  return evaluation.pass ? 0 : 1;
}

function cmdCompare(pos, opts) {
  const a = readJson(pos[0]);
  const b = readJson(pos[1]);
  const cmp = compareReports(a, b, loadBudgets());
  const md = renderCompare(cmp, a, b);
  if (opts.md) {
    fs.writeFileSync(opts.md, md + "\n");
  } else {
    console.log(md);
  }
  return 0;
}

// Stores a report as the baseline the gate compares with, and points budgets.json at it.
function cmdBaseline(pos, opts) {
  const report = readJson(pos[0]);
  const refusal = baselineRefusal(report);
  if (refusal) {
    throw new Error(refusal);
  }
  const id = opts.id ?? report.meta.id;
  if (!/^[\w.-]+$/.test(id)) {
    throw new Error(`invalid baseline id ${id}`);
  }
  if (report.errors?.length && !opts.force) {
    throw new Error(
      `the report has failed scenarios (${report.errors.map((e) => e.scenario).join(", ")}); --force to store it anyway`
    );
  }
  report.meta.id = id;
  delete report.evaluation;
  const rel = `baselines/${id}.json`;
  fs.mkdirSync(path.join(PerfDir, "baselines"), { recursive: true });
  fs.writeFileSync(path.join(PerfDir, rel), JSON.stringify(report, null, 1) + "\n");
  const budgets = loadBudgets();
  budgets.baseline = rel;
  fs.writeFileSync(BudgetsFile, JSON.stringify(budgets, null, 4) + "\n");
  console.log(`baseline ${rel} stored; budgets.json points at it`);
  return 0;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opts } = parseArgs(rest);
  switch (cmd) {
    case "run":
      return cmdRun(opts);
    case "check":
      return cmdCheck(pos, opts);
    case "compare":
      return cmdCompare(pos, opts);
    case "baseline":
      return cmdBaseline(pos, opts);
    default:
      console.error("usage: perf.mjs run|check|compare|baseline (see scripts/perf/README.md)");
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`perf: ${e.stack ?? e.message}`);
    process.exit(2);
  }
);
