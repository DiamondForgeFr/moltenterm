// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

/* global Buffer, process, setImmediate */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AgentCommitter,
  claudeRecord,
  claudeSlug,
  CodexNewestFiles,
  codexRecord,
  DataSizes,
  fakeGhScript,
  GhAnswers,
  GrowthBytesPerSecond,
  HistoryStream,
  idOf,
  makeGitProject,
  makeWorkingData,
  shq,
  TranscriptGrower,
  writeCodexTree,
  writeFakeGh,
  writeSubagents,
  writeTranscript,
} from "./lib/working.mjs";

// These tests start git and sh, a handful of processes each: on a loaded machine that is seconds, and the 5 s default
// would measure the machine. The bound only ends a stuck run.
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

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

const NoGlobalGit = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: NoGlobalGit }).trim();
const lines = (file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
const NowMs = Date.UTC(2026, 11, 5, 12, 0, 0);

// A transcript as pkg/molten/companion/claude.go reads it.
describe("Claude Code transcripts", () => {
  const rec = { sessionId: idOf("claude", 1), cwd: "/work/project", branch: "feature/agent-work", atMs: NowMs };

  it("makes a record of the exact size asked, user and assistant in turn, that the companion reads", () => {
    for (const [n, type] of [
      [0, "user"],
      [1, "assistant"],
    ]) {
      const line = claudeRecord({ ...rec, n, bytes: 2048 });
      expect(Buffer.byteLength(line)).toBe(2048);
      expect(line.endsWith("\n")).toBe(true);
      const parsed = JSON.parse(line);
      expect(parsed).toMatchObject({
        type,
        sessionId: rec.sessionId,
        cwd: rec.cwd,
        gitBranch: rec.branch,
        timestamp: new Date(NowMs).toISOString(),
      });
      expect(parsed.message.content[0].type).toBe("text");
    }
  });

  it("leaves a record longer than the size asked as it is, rather than cutting it", () => {
    const line = claudeRecord({ ...rec, n: 0, bytes: 10 });
    expect(Buffer.byteLength(line)).toBeGreaterThan(10);
    expect(() => JSON.parse(line)).not.toThrow();
  });

  it("names the folder of a working directory as Claude Code does", () => {
    expect(claudeSlug("/private/tmp/mtperf-AbC123/project-wt1")).toBe("-private-tmp-mtperf-AbC123-project-wt1");
    expect(idOf("claude", 255)).toBe("c1a0de00-0000-4000-8000-0000000000ff");
    expect(idOf("claude", 1)).not.toBe(idOf("codex", 1));
  });

  it("writes a transcript of at least the size asked, one valid line after the other, ending now", () => {
    const dir = tempDir("mtperf-claude-");
    const file = path.join(dir, "projects", "slug", "s.jsonl");
    const made = writeTranscript(file, { ...rec, bytes: 10 * 1024, recordBytes: 512, endMs: NowMs });
    expect(made.size).toBe(fs.statSync(file).size);
    expect(made.size).toBeGreaterThanOrEqual(10 * 1024);
    expect(made.records).toBe(20);
    const all = lines(file).map((l) => JSON.parse(l));
    expect(all).toHaveLength(20);
    expect(all[0].type).toBe("user");
    expect(all.every((r) => r.cwd === rec.cwd && r.sessionId === rec.sessionId)).toBe(true);
    const times = all.map((r) => Date.parse(r.timestamp));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(times.at(-1)).toBeLessThan(NowMs);
  });

  it("writes a very long transcript block by block", () => {
    const dir = tempDir("mtperf-claude-");
    const file = path.join(dir, "big.jsonl");
    const made = writeTranscript(file, { ...rec, bytes: 2 * 1024 * 1024, recordBytes: 2048, endMs: NowMs });
    expect(made.records).toBe(1024);
    expect(fs.statSync(file).size).toBe(1024 * 2048);
    expect(lines(file)).toHaveLength(1024);
  });

  it("writes the sub-agents' folder as Claude Code does", () => {
    const dir = tempDir("mtperf-claude-");
    const file = path.join(dir, "s1.jsonl");
    writeTranscript(file, { ...rec, bytes: 2048, endMs: NowMs });
    const ids = writeSubagents(file, { ...rec, count: 2, endMs: NowMs });
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{1,100}$/);
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "s1", "subagents", `agent-${id}.meta.json`), "utf8"));
      expect(meta).toMatchObject({ agentType: "general-purpose", finished: false });
      expect(meta.toolUseId).toMatch(/^toolu_/);
      expect(JSON.parse(lines(path.join(dir, "s1", "subagents", `agent-${id}.jsonl`))[0]).type).toBe("assistant");
    }
  });
});

describe("Codex's session tree", () => {
  it("writes one rollout an hour, the newest ones big, dated by their own time, ending in a token_count", () => {
    const home = path.join(tempDir("mtperf-codex-"), ".codex");
    const { files: all, newest } = writeCodexTree(home, {
      rollouts: 10,
      newestBytes: 16 * 1024,
      cwd: "/work/project",
      nowMs: NowMs,
    });
    expect(newest).toHaveLength(CodexNewestFiles);
    expect(all).toHaveLength(10);
    for (const file of all) {
      expect(path.relative(home, file)).toMatch(
        /^sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f-]{36}\.jsonl$/
      );
      const rows = lines(file).map((l) => JSON.parse(l));
      expect(rows[0].type).toBe("session_meta");
      expect(rows.at(-1).payload).toMatchObject({ type: "token_count" });
      expect(rows.at(-1).payload.rate_limits.primary.window_minutes).toBe(300);
    }
    const byTime = [...all].sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    expect(byTime.slice(0, CodexNewestFiles).sort()).toEqual([...newest].sort());
    for (const file of newest) {
      expect(fs.statSync(file).size).toBeGreaterThanOrEqual(16 * 1024);
    }
    for (const file of byTime.slice(CodexNewestFiles)) {
      expect(fs.statSync(file).size).toBeLessThan(2048);
    }
    expect(fs.statSync(byTime[0]).mtimeMs).toBeCloseTo(NowMs, -3);
  });

  it("keeps the lines the global usage reads apart from the padding", () => {
    expect(codexRecord("message", { id: "x", cwd: "", atMs: NowMs, bytes: 4096 })).not.toContain("token_count");
    expect(codexRecord("tokens", { id: "x", cwd: "", atMs: NowMs })).toContain('"token_count"');
  });
});

describe("the fake gh", () => {
  const run = (script, args) => {
    const dir = tempDir("mtperf-gh-");
    const file = path.join(dir, "gh");
    fs.writeFileSync(file, script, { mode: 0o755 });
    return { dir, out: execFileSync(file, args, { encoding: "utf8", cwd: dir }) };
  };

  it("logs each call with where it was made, and answers from its fixtures", () => {
    const dir = tempDir("mtperf-gh-");
    const log = path.join(dir, "it's a log.txt");
    const gh = writeFakeGh(path.join(dir, "bin"), log);
    expect(fs.statSync(gh).mode & 0o111).not.toBe(0);
    const call = (...args) => execFileSync(gh, args, { encoding: "utf8", cwd: dir }).trim();
    expect(call("auth", "status")).toContain("Logged in");
    expect(JSON.parse(call("repo", "view", "--json", "nameWithOwner")).nameWithOwner).toBe("perf-fixture/project");
    expect(call("pr", "list", "--json", "number")).toBe("[]");
    expect(call("api", "graphql", "-f", "query=x y")).toBe('{"data":{}}');
    expect(call("api", "repos/perf-fixture/project/commits")).toBe("[]");
    expect(lines(log)).toEqual([
      `${dir}\tauth status`,
      `${dir}\trepo view --json nameWithOwner`,
      `${dir}\tpr list --json number`,
      `${dir}\tapi graphql -f query=x y`,
      `${dir}\tapi repos/perf-fixture/project/commits`,
    ]);
  });

  it("quotes what it is given, so that no fixture or path runs as a command", () => {
    expect(shq("it's")).toBe(`'it'\\''s'`);
    const { out } = run(
      fakeGhScript(path.join(os.tmpdir(), "mtperf-never.log"), [{ args: ["x", "y"], out: "a'b $(echo no) `echo no`" }]),
      ["x", "y"]
    );
    expect(out.trim()).toBe("a'b $(echo no) `echo no`");
    expect(GhAnswers.map((a) => a.args.join(" "))).toContain("repo view");
  });
});

describe("the invented git project", () => {
  // One project for the checks that only read it, made once and removed after them.
  let shared = null;
  const made = () => shared;

  beforeAll(() => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mtperf-git-")));
    const dir = path.join(base, "project");
    shared = { base, dir, project: makeGitProject(dir, { branches: 6, tags: 3, nowMs: NowMs, worktrees: 2 }) };
  });

  afterAll(() => {
    fs.rmSync(shared.base, { recursive: true, force: true });
  });

  it("has the long-lived branches, the feature and fix branches, and the agent's branch checked out", () => {
    const { dir, project } = made();
    const heads = git(dir, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").sort();
    expect(heads).toEqual(
      [
        "main",
        "develop",
        "rc-1.0",
        "feature/agent-work",
        "feature/1-topic-1",
        "feature/2-topic-2",
        "feature/3-topic-3",
        "fix/4-repair-4",
        "feature/5-topic-5",
        "feature/6-topic-6",
      ].sort()
    );
    expect(project.headCount).toBe(10);
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/agent-work");
    expect(git(dir, "status", "--porcelain")).toBe("");
    for (const name of heads) {
      expect(name).toMatch(/^(main|develop|rc-1\.0|(feature|fix)\/(\d+-.+|agent-work))$/);
    }
  });

  it("merged the first half of its branches into develop and left the others ahead of it", () => {
    const { dir } = made();
    const merged = git(dir, "branch", "--merged", "develop", "--format=%(refname:short)").split("\n");
    for (const name of ["feature/1-topic-1", "feature/2-topic-2", "feature/3-topic-3"]) {
      expect(merged).toContain(name);
    }
    for (const name of ["fix/4-repair-4", "feature/5-topic-5", "feature/6-topic-6", "feature/agent-work"]) {
      expect(merged).not.toContain(name);
    }
    expect(git(dir, "log", "--merges", "--format=%s", "develop").split("\n")).toHaveLength(3);
  });

  it("tags its releases with notes", () => {
    const { dir } = made();
    expect(git(dir, "tag", "--list").split("\n")).toEqual(["v0.1.0", "v0.2.0", "v0.3.0"]);
    for (const tag of ["v0.1.0", "v0.2.0", "v0.3.0"]) {
      expect(git(dir, "cat-file", "-t", `refs/tags/${tag}`)).toBe("tag");
    }
    expect(git(dir, "tag", "-n99", "--list", "v0.2.0")).toContain("the second change of 2");
    expect(git(dir, "merge-base", "--is-ancestor", "v0.3.0", "main")).toBe("");
  });

  it("has two worktrees, and the remote's branches as a fetch leaves them", () => {
    const { dir, project } = made();
    expect(project.worktrees).toHaveLength(2);
    const listed = git(dir, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((l) => l.startsWith("worktree "));
    expect(listed).toHaveLength(3);
    for (const tree of project.worktrees) {
      expect(fs.existsSync(path.join(tree, ".git"))).toBe(true);
    }
    const remotes = git(dir, "for-each-ref", "--format=%(refname:short)", "refs/remotes/origin").split("\n");
    expect(remotes).toContain("origin/develop");
    expect(remotes).toContain("origin/feature/1-topic-1");
    expect(remotes).toHaveLength(11);
    expect(git(dir, "symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/develop");
  });

  it("looks like a GitHub project and reaches nothing: a fetch is sent to a proxy that refuses", () => {
    const { dir } = made();
    expect(git(dir, "remote", "get-url", "origin")).toBe("https://github.com/perf-fixture/project.git");
    expect(git(dir, "config", "http.proxy")).toBe("http://127.0.0.1:9");
    expect(git(dir, "config", "user.email")).toBe("perf@example.invalid");
    expect(git(dir, "log", "-1", "--format=%an <%ae>", "main")).toBe("Perf Fixture <perf@example.invalid>");
  });

  it("takes the agent's commits on its branch", async () => {
    const dir = path.join(tempDir("mtperf-git-"), "project");
    makeGitProject(dir, { branches: 2, tags: 1, nowMs: NowMs, worktrees: 1 });
    const before = Number(git(dir, "rev-list", "--count", "HEAD"));
    const committer = new AgentCommitter(dir);
    expect(await committer.commit()).toBe(1);
    expect(await committer.commit()).toBe(2);
    expect(Number(git(dir, "rev-list", "--count", "HEAD"))).toBe(before + 2);
    expect(git(dir, "log", "-1", "--format=%s")).toBe("The agent's change 2");
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("is stopped only once the commit that is running has ended, so that its folder can go", async () => {
    const dir = path.join(tempDir("mtperf-git-"), "project");
    makeGitProject(dir, { branches: 2, tags: 1, nowMs: NowMs, worktrees: 1 });
    const before = Number(git(dir, "rev-list", "--count", "HEAD"));
    const committer = new AgentCommitter(dir);
    committer.start(5);
    // Until a commit is on its way; a deadline only bounds a run in which none ever starts.
    const deadline = Date.now() + 30000;
    while (!committer.running && Date.now() < deadline) {
      await new Promise((r) => setImmediate(r));
    }
    expect(committer.running).toBe(true);
    await committer.stop();
    expect(committer.running).toBe(false);
    expect(committer.timer).toBeNull();
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(Number(git(dir, "rev-list", "--count", "HEAD"))).toBe(before + committer.count);
  });
});

describe("a history stream for git fast-import", () => {
  it("counts a message's bytes, not its characters", () => {
    expect(new HistoryStream().data("é")).toBe("data 2\né\n");
  });
});

describe("the whole data of the scenario", () => {
  const tiny = DataSizes.tiny;
  // Two builds of the same data, made once: each starts a dozen git processes.
  let base = null;
  let data = null;
  let again = null;
  const root = () => path.join(base, "first");

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mtperf-data-")));
    for (const name of ["first", "second"]) {
      fs.mkdirSync(path.join(base, name));
    }
    data = makeWorkingData(path.join(base, "first"), tiny, { nowMs: NowMs });
    again = makeWorkingData(path.join(base, "second"), tiny, { nowMs: NowMs });
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("holds the project, the agents' folders and transcripts, the Codex tree and the fake gh, all inside the root", () => {
    expect(data.claude).toHaveLength(tiny.transcripts + 1);
    expect(data.claude.filter((f) => f.big)).toHaveLength(1);
    const cwds = data.claude.map((f) => f.cwd);
    expect(new Set(cwds).size).toBe(cwds.length);
    expect(cwds[0]).toBe(data.project);
    expect(data.repo.worktrees).toHaveLength(2);
    for (const f of data.claude) {
      expect(f.path).toBe(path.join(data.home, ".claude", "projects", claudeSlug(f.cwd), `${f.sessionId}.jsonl`));
      expect(fs.statSync(f.path).size).toBe(f.size);
      expect(fs.existsSync(f.cwd)).toBe(true);
      expect(path.relative(root(), f.path).startsWith("..")).toBe(false);
    }
    expect(data.claude.at(-1).size).toBeGreaterThan(data.claude[0].size);
    expect(fs.existsSync(path.join(data.claude[0].path.replace(/\.jsonl$/, ""), "subagents"))).toBe(true);
    expect(data.codexNewest).toHaveLength(CodexNewestFiles);
    expect(fs.readFileSync(data.ghLog, "utf8")).toBe("");
    expect(fs.statSync(path.join(data.bin, "gh")).mode & 0o111).not.toBe(0);
    expect(data.home).toBe(path.join(root(), "home"));
  });

  it("is the same data each run", () => {
    expect(git(data.project, "rev-parse", "develop")).toBe(git(again.project, "rev-parse", "develop"));
    expect(data.claude.map((f) => f.sessionId)).toEqual(again.claude.map((f) => f.sessionId));
  });
});

describe("the growth of the transcripts", () => {
  it("adds a record of 2 KB to each transcript and to the newest Codex rollout on each tick", () => {
    const root = tempDir("mtperf-grow-");
    const data = makeWorkingData(root, DataSizes.tiny, { nowMs: NowMs });
    const grower = new TranscriptGrower({
      claude: data.claude,
      codexNewest: data.codexNewest[0],
      now: () => NowMs + 1000,
    });
    const sizes = () => data.claude.map((f) => fs.statSync(f.path).size);
    const before = sizes();
    const codexBefore = fs.statSync(data.codexNewest[0]).size;
    grower.tick();
    grower.tick();
    expect(sizes().map((s, i) => s - before[i])).toEqual(data.claude.map(() => 2 * GrowthBytesPerSecond));
    expect(fs.statSync(data.codexNewest[0]).size - codexBefore).toBeGreaterThan(0);
    const codexGrowth = fs.statSync(data.codexNewest[0]).size - codexBefore;
    expect(grower.appended).toBe(2 * data.claude.length * GrowthBytesPerSecond + codexGrowth);
    const added = lines(data.claude[0].path)
      .slice(-2)
      .map((l) => JSON.parse(l));
    expect(added.every((r) => r.cwd === data.claude[0].cwd && r.sessionId === data.claude[0].sessionId)).toBe(true);
    expect(added.every((r) => Date.parse(r.timestamp) === NowMs + 1000)).toBe(true);
  });

  it("alternates the records it adds like the ones before them, and stops when told", () => {
    const root = tempDir("mtperf-grow-");
    const file = path.join(root, "s.jsonl");
    const made = writeTranscript(file, {
      sessionId: "s",
      cwd: "/x",
      branch: "b",
      bytes: 4096,
      recordBytes: 1024,
      endMs: NowMs,
    });
    expect(made.records).toBe(4);
    const grower = new TranscriptGrower({ claude: [made], intervalMs: 3600000, now: () => NowMs });
    grower.start();
    grower.stop();
    expect(grower.timer).toBeNull();
    for (let i = 0; i < 3; i++) {
      grower.tick();
    }
    expect(lines(file).map((l) => JSON.parse(l).type)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
  });
});
