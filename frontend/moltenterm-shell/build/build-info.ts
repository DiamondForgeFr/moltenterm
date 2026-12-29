// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The facts of a Moltenterm build, written once at build time for the status bar (FR-SHELL-008, DS-SHELL-008) and the
// About panel (FR-REL-001). Runs in the build configuration (Node), never in the app.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compareVersions, releaseOf, Version, VersionRules } from "../releases/versions";

export type MoltentermBuildInfo = {
    // dev, local, gold, rc or public.
    channel: string;
    // package.json's version (1.0.0-0 before the first release candidate).
    version: string;
    branch: string;
    commit: string;
    shortCommit: string;
    dirty: boolean;
    builtAt: string;
    // Unix seconds; the gold delivery sets it (MOLTENTERM_BUILD_ID) so the app and its manifest agree (#64).
    buildId: number;
    // The highest release (candidate or public) reachable from the built commit, "" before the first one.
    releaseTag: string;
    // The commits since releaseTag (all of them before the first release); -1 when git could not say.
    changesSinceRelease: number;
};

type Git = (args: string[]) => string;
type ReadText = (path: string) => string;

function realGit(args: string[]): string {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function realReadText(path: string): string {
    return readFileSync(resolve(process.cwd(), path), "utf8");
}

function tryGit(git: Git, args: string[]): string {
    try {
        return git(args);
    } catch {
        return "";
    }
}

function readJson(readText: ReadText, path: string): any {
    try {
        return JSON.parse(readText(path));
    } catch {
        return null;
    }
}

// The last release the build contains, read with the project's own rules: a fork's upstream tags do not count.
function lastReachableRelease(git: Git, rules: VersionRules): string {
    const listed = tryGit(git, ["tag", "--merged", "HEAD", "-l", `${rules.tagprefix || "v"}*`]);
    let best = "";
    let bestVersion: Version = null;
    for (const tag of listed.split("\n")) {
        const v = releaseOf(rules, tag);
        if (v && (bestVersion == null || compareVersions(v, bestVersion) > 0)) {
            best = tag.trim();
            bestVersion = v;
        }
    }
    return best;
}

// A commit since the last release, for the version history's "This build" (FR-REL-004).
export type MoltentermBuildChange = { sha: string; subject: string };

export const MaxBuildChanges = 200;

// The commits since the last release the build contains, newest first, merges and a fork's upstream history left out.
// A release candidate or a public release is exactly its tag: it lists none.
export function makeMoltentermBuildChanges(
    env: Record<string, string> = process.env,
    git: Git = realGit,
    readText: ReadText = realReadText
): MoltentermBuildChange[] {
    const channel = env.MOLTENTERM_BUILD_CHANNEL || "local";
    if (channel === "rc" || channel === "public" || !tryGit(git, ["rev-parse", "HEAD"])) {
        return [];
    }
    const rules: VersionRules = readJson(readText, ".molten/project.json")?.versions ?? {};
    const releaseTag = lastReachableRelease(git, rules);
    const args = [
        "log",
        "--no-merges",
        `--max-count=${MaxBuildChanges}`,
        "--format=%h%x09%s",
        releaseTag ? `${releaseTag}..HEAD` : "HEAD",
    ];
    if (tryGit(git, ["remote"]).split("\n").includes("upstream")) {
        args.push("--not", "--remotes=upstream");
    }
    const changes: MoltentermBuildChange[] = [];
    for (const line of tryGit(git, args).split("\n")) {
        const tab = line.indexOf("\t");
        if (tab > 0) {
            changes.push({ sha: line.slice(0, tab), subject: line.slice(tab + 1) });
        }
    }
    return changes;
}

// The branch a build was made from. A build run works in a worktree detached at the commit, so git says "HEAD": the run
// names the branch, the trunk or a release line, in MOLTENTERM_BUILD_BRANCH (FR-REL-009).
function builtFromBranch(env: Record<string, string>, git: Git): string {
    const named = (env.MOLTENTERM_BUILD_BRANCH ?? "").trim();
    return named || tryGit(git, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

export function makeMoltentermBuildInfo(
    env: Record<string, string> = process.env,
    git: Git = realGit,
    now: Date = new Date(),
    readText: ReadText = realReadText
): MoltentermBuildInfo {
    const commit = tryGit(git, ["rev-parse", "HEAD"]);
    const envBuildId = Number(env.MOLTENTERM_BUILD_ID);
    const rules: VersionRules = readJson(readText, ".molten/project.json")?.versions ?? {};
    const releaseTag = commit ? lastReachableRelease(git, rules) : "";
    const count = Number.parseInt(tryGit(git, ["rev-list", "--count", releaseTag ? `${releaseTag}..HEAD` : "HEAD"]), 10);
    return {
        channel: env.MOLTENTERM_BUILD_CHANNEL || "local",
        version: readJson(readText, "package.json")?.version ?? "",
        branch: builtFromBranch(env, git),
        commit,
        shortCommit: commit.slice(0, 7),
        dirty: tryGit(git, ["status", "--porcelain", "--untracked-files=no"]) !== "",
        builtAt: now.toISOString(),
        buildId: Number.isInteger(envBuildId) && envBuildId > 0 ? envBuildId : Math.floor(now.getTime() / 1000),
        releaseTag,
        changesSinceRelease: Number.isInteger(count) ? count : -1,
    };
}
