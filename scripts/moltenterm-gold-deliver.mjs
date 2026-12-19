// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Delivers a built Moltenterm.app as the new gold (#64), modelled on Notulia's scripts/build-local.sh: the next state
// (new app, the old one kept under previous/, the manifest) is assembled beside the gold folder, then renamed onto
// it, so the installed gold never sees a manifest without its complete app. The manifest's format must match
// frontend/util/moltenterm-gold.ts.
//
// usage: node scripts/moltenterm-gold-deliver.mjs --app <path/to/Moltenterm.app> --build-id <unix seconds>

/* global console, process */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GoldManifestSchema = 1;
// The name inside the gold folder, kept from the first golds so they keep recognising their updates; the app
// itself is MoltenTerm.app.
export const GoldAppName = "Moltenterm.app";
// The gold's own bundle identifier (#509); the golds before it had the releases' one, and refuse to update themselves
// to a gold with another identifier: that first one is installed by hand.
export const GoldIdentifier = "fr.diamondforge.moltenterm.gold";
export const LegacyGoldIdentifier = "fr.diamondforge.moltenterm";
const InstalledGold = "/Applications/MoltenTerm Gold.app";
// must match frontend/util/moltenterm-gold.ts (#191): Spotlight skips a folder named *.noindex, so only the installed
// gold is found; golds installed before read the old name, kept as a link.
export const GoldFolderName = "gold.noindex";
export const LegacyGoldFolderName = "gold";
const MaxNotes = 50;
const FallbackNotes = 20;

export function goldDir(env = process.env, home = os.homedir()) {
  if (env.MOLTENTERM_GOLD_DIR) {
    return env.MOLTENTERM_GOLD_DIR;
  }
  return path.join(home, "Library", "Application Support", "Moltenterm Local Builds", GoldFolderName);
}

// Moves a delivery made before #191 to the unindexed folder, once.
export function migrateLegacyGoldDir(dir) {
  if (path.basename(dir) !== GoldFolderName) {
    return;
  }
  const legacy = path.join(path.dirname(dir), LegacyGoldFolderName);
  const stat = fs.lstatSync(legacy, { throwIfNoEntry: false });
  if (stat == null || stat.isSymbolicLink() || !stat.isDirectory()) {
    return;
  }
  if (fs.existsSync(dir)) {
    fs.rmSync(legacy, { recursive: true, force: true });
    return;
  }
  fs.renameSync(legacy, dir);
}

// The old folder name, as a link to the unindexed folder, for the golds installed before #191.
export function linkLegacyGoldDir(dir) {
  if (path.basename(dir) !== GoldFolderName) {
    return;
  }
  const legacy = path.join(path.dirname(dir), LegacyGoldFolderName);
  if (fs.lstatSync(legacy, { throwIfNoEntry: false }) == null) {
    fs.symlinkSync(GoldFolderName, legacy);
  }
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function tryGit(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

export function parseNotes(log) {
  return (log ?? "")
    .split("\n")
    .filter((line) => line.includes("\t"))
    .map((line) => {
      const [sha, ...rest] = line.split("\t");
      return { sha, subject: rest.join("\t") };
    });
}

// The commits since the previous gold, when it is an ancestor of this one; otherwise the last few.
export function goldNotes(previousCommit, commit, cwd) {
  const format = "--format=%H%x09%s";
  if (previousCommit && tryGit(["merge-base", "--is-ancestor", previousCommit, commit], cwd) !== null) {
    return parseNotes(tryGit(["log", format, "-n", String(MaxNotes), `${previousCommit}..${commit}`], cwd));
  }
  return parseNotes(tryGit(["log", format, "-n", String(FallbackNotes), commit], cwd));
}

// branch: the branch the commit was taken from, the trunk or a release line (FR-REL-009); left out when it is not known,
// as in a gold built before the manifest recorded it.
export function makeManifest({ version, buildId, builtAt, commit, branch, notes }) {
  return {
    schema: GoldManifestSchema,
    identifier: GoldIdentifier,
    productName: "MoltenTerm Gold",
    version,
    buildId,
    builtAt,
    commit,
    ...(branch ? { branch } : {}),
    app: GoldAppName,
    notes,
  };
}

// The branch the build was made from: the one the build run names (MOLTEN_BUILD_BRANCH, since its worktree is detached
// at the commit), else the one checked out for a gold built by hand.
export function builtFrom(env, cwd) {
  const named = (env.MOLTEN_BUILD_BRANCH ?? "").trim();
  if (named) {
    return named;
  }
  return tryGit(["symbolic-ref", "--short", "-q", "HEAD"], cwd) ?? "";
}

function readManifest(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// APFS clones: instant and free of extra space; a plain copy elsewhere (the tests also run on Linux).
function copyApp(from, to) {
  if (process.platform === "darwin") {
    try {
      execFileSync("cp", ["-c", "-R", from, to], { stdio: "ignore" });
      return;
    } catch {
      execFileSync("ditto", [from, to], { stdio: "ignore" });
      return;
    }
  }
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

export function deliverGold({ app, dir, manifest }) {
  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { recursive: true });
  const next = path.join(parent, `.${path.basename(dir)}.next`);
  const old = path.join(parent, `.${path.basename(dir)}.old`);
  fs.rmSync(next, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
  fs.mkdirSync(next);
  copyApp(app, path.join(next, GoldAppName));
  const currentApp = path.join(dir, GoldAppName);
  const currentManifest = path.join(dir, "manifest.json");
  if (fs.existsSync(currentApp) && fs.existsSync(currentManifest)) {
    fs.mkdirSync(path.join(next, "previous"));
    copyApp(currentApp, path.join(next, "previous", GoldAppName));
    fs.copyFileSync(currentManifest, path.join(next, "previous", "manifest.json"));
  }
  fs.writeFileSync(path.join(next, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  if (fs.existsSync(dir)) {
    fs.renameSync(dir, old);
  }
  fs.renameSync(next, dir);
  fs.rmSync(old, { recursive: true, force: true });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--app") {
      args.app = argv[++i];
    } else if (argv[i] === "--build-id") {
      args.buildId = Number(argv[++i]);
    }
  }
  return args;
}

function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { app, buildId } = parseArgs(process.argv.slice(2));
  if (!app || !fs.existsSync(app) || !Number.isInteger(buildId) || buildId <= 0) {
    console.error("usage: moltenterm-gold-deliver.mjs --app <MoltenTerm.app> --build-id <unix seconds>");
    process.exit(1);
  }
  const dir = goldDir();
  migrateLegacyGoldDir(dir);
  const previous = readManifest(path.join(dir, "manifest.json"));
  const commit = git(["rev-parse", "HEAD"], repo);
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  const manifest = makeManifest({
    version: pkg.version,
    buildId,
    builtAt: new Date(buildId * 1000).toISOString(),
    commit,
    branch: builtFrom(process.env, repo),
    notes: goldNotes(previous?.commit, commit, repo),
  });
  deliverGold({ app, dir, manifest });
  linkLegacyGoldDir(dir);
  console.log(`gold ${commit.slice(0, 7)} (build ${buildId}) delivered to ${dir}`);
  console.log(`${manifest.notes.length} change(s) since the previous gold`);
  const notice = identityNotice(previous, dir);
  if (notice) {
    console.log(notice);
  }
}

// The first gold with its own identifier cannot reach the installed one through its update: say how to install it.
export function identityNotice(previous, dir) {
  if (previous == null || previous.identifier !== LegacyGoldIdentifier) {
    return "";
  }
  const app = path.join(dir, GoldAppName);
  return [
    `⚠ this gold has an identity of its own (${GoldIdentifier}, #509): the installed gold cannot update itself to it.`,
    "  Install it once by hand: quit MoltenTerm Gold, then run",
    `    mv "${InstalledGold}" ~/.Trash/ && ditto "${app}" "${InstalledGold}" && open "${InstalledGold}"`,
    "  On its first start it moves its data and configuration to folders of its own (moltenterm-gold); give it its",
    "  privacy grants once more (Files and Folders, Full Disk Access): later golds keep them.",
  ].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
