// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The data of the transcripts scenario (#2856), all of it invented and made by a script inside the instance's root: a
// git project (long-lived and feature branches, tagged releases with notes, worktrees), a gh that logs each call and
// answers from fixtures, and a home folder holding what coding agents leave there: Claude Code's transcripts, one of
// them very long, with their sub-agents' folders, and a Codex session tree. Nothing here reads the developer's home
// or touches the network.

/* global Buffer, clearInterval, process, setInterval */

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MB = 1024 * 1024;
const Hour = 3600;
const DayMs = 24 * Hour * 1000;
// The invented repository's identity: nothing in it names a real person or project.
const Author = "Perf Fixture";
const AuthorEmail = "perf@example.invalid";
const RemoteUrl = "https://github.com/perf-fixture/project.git";

// What the profiles ask for. The `full` numbers are the phase 2 plan of the performance audit (#2829).
export const DataSizes = {
  full: {
    transcripts: 5,
    transcriptBytes: 256 * 1024,
    bigTranscriptBytes: 100 * MB,
    subagentsPerTranscript: 2,
    rollouts: 2000,
    codexNewestBytes: 8 * MB,
    branches: 40,
    tags: 8,
  },
  quick: {
    transcripts: 5,
    transcriptBytes: 64 * 1024,
    bigTranscriptBytes: 8 * MB,
    subagentsPerTranscript: 2,
    rollouts: 300,
    codexNewestBytes: 1 * MB,
    branches: 40,
    tags: 8,
  },
  // What a test of the scenario runs on: the same shapes, a few kilobytes of each.
  tiny: {
    transcripts: 2,
    transcriptBytes: 4 * 1024,
    bigTranscriptBytes: 16 * 1024,
    subagentsPerTranscript: 1,
    rollouts: 5,
    codexNewestBytes: 4 * 1024,
    branches: 3,
    tags: 1,
  },
};

// A transcript grows by this much each second while the scenario runs (the audit's 2 KB/s).
export const GrowthBytesPerSecond = 2048;
export const CodexNewestFiles = 4;

export function shq(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`;
}

// Claude Code's name for the folder of a working directory: every character but letters and digits becomes a dash.
export function claudeSlug(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

const IdPrefix = { claude: "c1a0de00", codex: "c0dec000" };

// Fixed ids, so that two runs make the same data.
export function idOf(kind, n) {
  return `${IdPrefix[kind]}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

// The line with its text padded to `bytes` in all; a line already longer is left as it is.
function padTo(line, bytes) {
  const missing = bytes - Buffer.byteLength(line);
  return missing > 0 ? line.replace('"text":""', `"text":"${"x".repeat(missing)}"`) : line;
}

// One transcript line of Claude Code's format (what pkg/molten/companion/claude.go reads): a user prompt, then the
// model's answer, alternating. `bytes` is the line's exact length, newline included.
export function claudeRecord({ n, sessionId, cwd, branch, atMs, bytes = 0 }) {
  const timestamp = new Date(atMs).toISOString();
  const base = { sessionId, cwd, gitBranch: branch, version: "2.1.0", timestamp };
  const record =
    n % 2 === 0
      ? { type: "user", ...base, message: { role: "user", content: [{ type: "text", text: "" }] } }
      : {
          type: "assistant",
          ...base,
          message: { role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: "" }] },
        };
  const line = JSON.stringify(record) + "\n";
  return bytes > 0 ? padTo(line, bytes) : line;
}

// A transcript of at least `bytes`, made of lines of `recordBytes`, one after the other in time (the last one at
// `endMs`). Returns what was written.
export function writeTranscript(file, { sessionId, cwd, branch, bytes, recordBytes = 2048, endMs }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const count = Math.max(2, Math.ceil(bytes / recordBytes));
  const startMs = endMs - count * 1000;
  const fd = fs.openSync(file, "w");
  let size = 0;
  try {
    const perBlock = 512;
    for (let first = 0; first < count; first += perBlock) {
      const lines = [];
      for (let n = first; n < Math.min(count, first + perBlock); n++) {
        lines.push(claudeRecord({ n, sessionId, cwd, branch, atMs: startMs + n * 1000, bytes: recordBytes }));
      }
      const block = Buffer.from(lines.join(""));
      fs.writeSync(fd, block);
      size += block.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { path: file, sessionId, cwd, branch, size, records: count };
}

// A session's sub-agents: <session>/subagents/agent-<id>.jsonl and its meta file, as Claude Code writes them.
export function writeSubagents(sessionFile, { sessionId, cwd, branch, count, endMs }) {
  const dir = path.join(sessionFile.replace(/\.jsonl$/, ""), "subagents");
  fs.mkdirSync(dir, { recursive: true });
  const ids = [];
  for (let i = 1; i <= count; i++) {
    const agentId = `a${i.toString(16).padStart(15, "0")}`;
    ids.push(agentId);
    fs.writeFileSync(
      path.join(dir, `agent-${agentId}.jsonl`),
      claudeRecord({ n: 1, sessionId: `${sessionId}-sub-${i}`, cwd, branch, atMs: endMs - i * 1000, bytes: 1024 })
    );
    fs.writeFileSync(
      path.join(dir, `agent-${agentId}.meta.json`),
      JSON.stringify({
        agentType: "general-purpose",
        description: `Invented sub-agent ${i}`,
        toolUseId: `toolu_perf${i.toString().padStart(8, "0")}`,
        finished: false,
      })
    );
  }
  return ids;
}

function codexRateLimits(atMs) {
  const reset = (days) => Math.floor((atMs + days * DayMs) / 1000);
  return {
    limit_id: "codex",
    primary: { used_percent: 12.5, window_minutes: 300, resets_at: reset(0.2) },
    secondary: { used_percent: 3.2, window_minutes: 10080, resets_at: reset(5) },
  };
}

// A line of a Codex rollout: the session's first record, the plan limits after a reply (token_count), or padding.
export function codexRecord(kind, { id, cwd, atMs, bytes = 0 }) {
  const timestamp = new Date(atMs).toISOString();
  const records = {
    meta: { timestamp, type: "session_meta", payload: { id, cwd, originator: "perf_fixture", cli_version: "0.0.0" } },
    tokens: {
      timestamp,
      type: "event_msg",
      payload: { type: "token_count", info: null, rate_limits: codexRateLimits(atMs) },
    },
    message: {
      timestamp,
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "" }] },
    },
  };
  const line = JSON.stringify(records[kind]) + "\n";
  return bytes > 0 ? padTo(line, bytes) : line;
}

function rolloutName(atMs, id) {
  const t = new Date(atMs).toISOString().slice(0, 19).replace(/:/g, "-");
  return { dir: t.slice(0, 10).split("-").join(path.sep), file: `rollout-${t}-${id}.jsonl` };
}

// Codex's session tree: sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, `rollouts` of them one hour apart, the newest
// `CodexNewestFiles` of `newestBytes` each (the global usage reads the tail of those). Each file's modification time is
// its own time. Returns the paths of every rollout and of the newest ones, newest first.
export function writeCodexTree(codexHome, { rollouts, newestBytes, cwd, nowMs }) {
  const files = [];
  const newest = [];
  for (let i = 0; i < rollouts; i++) {
    const atMs = nowMs - i * Hour * 1000;
    const id = idOf("codex", i + 1);
    const { dir, file } = rolloutName(atMs, id);
    const folder = path.join(codexHome, "sessions", dir);
    fs.mkdirSync(folder, { recursive: true });
    const lines = [codexRecord("meta", { id, cwd, atMs: atMs - 60000 })];
    const big = i < CodexNewestFiles;
    if (big) {
      const padBytes = 4096;
      for (let n = 0; n < Math.ceil(newestBytes / padBytes); n++) {
        lines.push(codexRecord("message", { id, cwd, atMs: atMs - 50000 + n, bytes: padBytes }));
      }
    }
    lines.push(codexRecord("tokens", { id, cwd, atMs }));
    const target = path.join(folder, file);
    fs.writeFileSync(target, lines.join(""));
    fs.utimesSync(target, atMs / 1000, atMs / 1000);
    files.push(target);
    if (big) {
      newest.push(target);
    }
  }
  return { files, newest };
}

// What gh answers, by its first two arguments: the lists are empty, the repository is the invented one. Anything else
// gets an empty list. Each call is logged before it is answered.
export const GhAnswers = [
  { args: ["auth", "status"], out: "Logged in to github.com as perf-fixture" },
  {
    args: ["repo", "view"],
    out: '{"nameWithOwner":"perf-fixture/project","url":"https://github.com/perf-fixture/project"}',
  },
  { args: ["api", "graphql"], out: '{"data":{}}' },
];

export function fakeGhScript(logFile, answers = GhAnswers) {
  const cases = answers.map((a) => `  ${shq(a.args.join(" "))}) printf '%s\\n' ${shq(a.out)} ;;`).join("\n");
  return `#!/bin/sh
# The performance harness's gh: it logs each call and answers from fixtures. Nothing leaves this computer.
printf '%s\\t%s\\n' "$PWD" "$*" >> ${shq(logFile)}
case "$1 $2" in
${cases}
  *) printf '%s\\n' '[]' ;;
esac
exit 0
`;
}

export function writeFakeGh(binDir, logFile, answers = GhAnswers) {
  fs.mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, "gh");
  fs.writeFileSync(file, fakeGhScript(logFile, answers), { mode: 0o755 });
  fs.writeFileSync(logFile, "");
  return file;
}

// A git history written as one `git fast-import` stream: a process for the whole history, not one for each commit.
export class HistoryStream {
  parts = [];
  marks = 0;

  data(text) {
    return `data ${Buffer.byteLength(text)}\n${text}\n`;
  }

  who(role, when) {
    return `${role} ${Author} <${AuthorEmail}> ${when} +0000`;
  }

  // Returns the commit's mark. `from` and `merge` are marks of earlier commits; the first commit of a branch that
  // starts from nothing has neither.
  commit(ref, { message, files, when, from, merge }) {
    const mark = ++this.marks;
    this.parts.push(`commit refs/heads/${ref}\nmark :${mark}\n${this.who("committer", when)}\n${this.data(message)}`);
    if (from != null) {
      this.parts.push(`from :${from}\n`);
    }
    if (merge != null) {
      this.parts.push(`merge :${merge}\n`);
    }
    for (const [name, content] of Object.entries(files)) {
      this.parts.push(`M 100644 inline ${name}\n${this.data(content)}`);
    }
    this.parts.push("\n");
    return mark;
  }

  // An annotated tag on a commit, its notes as the message.
  tag(name, { from, notes, when }) {
    this.parts.push(`tag ${name}\nfrom :${from}\n${this.who("tagger", when)}\n${this.data(notes)}`);
  }

  text() {
    return this.parts.join("");
  }
}

function git(dir, args, env = {}) {
  return execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    env: gitEnv(env),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

// No global or system configuration, and an identity that is the fixture's: what the machine's git is set to never
// shows in the data.
function gitEnv(extra = {}) {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: Author,
    GIT_AUTHOR_EMAIL: AuthorEmail,
    GIT_COMMITTER_NAME: Author,
    GIT_COMMITTER_EMAIL: AuthorEmail,
    ...extra,
  };
}

// A project of the size the audit measured: three long-lived branches (main, develop, rc-1.0), `branches` feature and
// fix branches (the first half merged into develop), `tags` annotated release tags with their notes on main, two
// worktrees, and the remote's branches as the remote-tracking refs a fetch leaves. Its origin looks like a GitHub
// repository, so that the collector asks gh about it, and reaches nothing: a fetch goes to a proxy that refuses.
export function makeGitProject(dir, { branches = 40, tags = 8, nowMs = Date.now(), worktrees = 2 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  const nowS = Math.floor(nowMs / 1000);
  const t0 = nowS - (branches + tags + 20) * Hour;
  const at = (k) => t0 + k * Hour;
  const h = new HistoryStream();
  const body = (n) => `Invented file ${n}\n${"line of the invented project\n".repeat(8)}`;
  const created = [];

  let k = 0;
  let main = h.commit("main", {
    message: "Start the invented project",
    when: at(k++),
    files: { "README.md": "# Invented project\n" },
  });
  for (let i = 1; i <= tags; i++) {
    for (let c = 0; c < 2; c++) {
      main = h.commit("main", {
        message: `Main work ${i}.${c}`,
        when: at(k++),
        files: { [`src/main-${i}-${c}.txt`]: body(k) },
        from: main,
      });
    }
    h.tag(`v0.${i}.0`, {
      from: main,
      when: at(k),
      notes: `Release 0.${i}.0\n\n- the first change of ${i}\n- the second change of ${i}\n- the third change of ${i}\n`,
    });
  }
  h.commit("rc-1.0", {
    message: "Cut the release candidate",
    when: at(k++),
    files: { "RELEASE.md": "rc 1.0\n" },
    from: main,
  });
  let develop = h.commit("develop", {
    message: "Open the development branch",
    when: at(k++),
    files: { "DEVELOP.md": "develop\n" },
    from: main,
  });

  const names = [];
  for (let i = 1; i <= branches; i++) {
    names.push(`${i % 4 === 0 ? "fix" : "feature"}/${i}-${i % 4 === 0 ? "repair" : "topic"}-${i}`);
  }
  const merged = Math.floor(branches / 2);
  for (const [i, name] of names.entries()) {
    const first = { [`work/${i + 1}-a.txt`]: body(i) };
    const second = { [`work/${i + 1}-b.txt`]: body(i + 1) };
    let tip = h.commit(name, { message: `Start ${name}`, when: at(k++), files: first, from: develop });
    tip = h.commit(name, { message: `Continue ${name}`, when: at(k++), files: second, from: tip });
    if (i < merged) {
      develop = h.commit("develop", {
        message: `Merge ${name}`,
        when: at(k++),
        files: { ...first, ...second },
        from: develop,
        merge: tip,
      });
    }
    created.push({ name, merged: i < merged });
  }
  h.commit("feature/agent-work", {
    message: "Start the agent's work",
    when: at(k++),
    files: { "agent-notes.txt": "notes\n" },
    from: develop,
  });

  execFileSync("git", ["-C", dir, "fast-import", "--quiet", "--date-format=raw"], {
    input: h.text(),
    env: gitEnv(),
    stdio: ["pipe", "ignore", "pipe"],
  });

  git(dir, ["checkout", "-q", "-f", "feature/agent-work"]);
  const heads = git(dir, ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"])
    .split("\n")
    .map((l) => l.split(" "));
  const updates = heads.map(([name, sha]) => `update refs/remotes/origin/${name} ${sha}\n`).join("");
  execFileSync("git", ["-C", dir, "update-ref", "--stdin"], {
    input: updates,
    env: gitEnv(),
    stdio: ["pipe", "ignore", "pipe"],
  });
  git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"]);
  git(dir, ["config", "remote.origin.url", RemoteUrl]);
  git(dir, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
  git(dir, ["config", "http.proxy", "http://127.0.0.1:9"]);
  git(dir, ["config", "user.name", Author]);
  git(dir, ["config", "user.email", AuthorEmail]);
  git(dir, ["config", "commit.gpgsign", "false"]);

  const trees = [];
  for (let i = 1; i <= worktrees; i++) {
    const target = `${dir}-wt${i}`;
    git(dir, ["worktree", "add", "-q", target, names[names.length - i]]);
    trees.push(target);
  }
  return { dir, branches: created, tags, worktrees: trees, headCount: heads.length };
}

// The agents' panes of the scenario: where each one's terminal works, which transcript is its, and how it grows.
export function paneFolders(project, worktrees) {
  const packages = path.join(project, "packages");
  return [project, ...worktrees, path.join(packages, "a"), path.join(packages, "b")];
}

// Everything the scenario needs, in the instance's root: the project, the fake gh, the home folder with Claude Code's
// transcripts (the five that grow, and the long one in a folder of its own) and Codex's tree.
export function makeWorkingData(root, sizes, { nowMs = Date.now() } = {}) {
  const project = path.join(root, "project");
  const repo = makeGitProject(project, { branches: sizes.branches, tags: sizes.tags, nowMs });
  const folders = paneFolders(project, repo.worktrees).slice(0, sizes.transcripts);
  for (const folder of folders) {
    fs.mkdirSync(folder, { recursive: true });
  }
  const bigFolder = path.join(project, "packages", "big");
  fs.mkdirSync(bigFolder, { recursive: true });

  const home = path.join(root, "home");
  const projects = path.join(home, ".claude", "projects");
  const branch = "feature/agent-work";
  const claude = folders.map((cwd, i) => {
    const sessionId = idOf("claude", i + 1);
    const file = path.join(projects, claudeSlug(cwd), `${sessionId}.jsonl`);
    const made = writeTranscript(file, { sessionId, cwd, branch, bytes: sizes.transcriptBytes, endMs: nowMs });
    writeSubagents(file, { sessionId, cwd, branch, count: sizes.subagentsPerTranscript, endMs: nowMs });
    return { ...made, big: false };
  });
  const bigId = idOf("claude", 99);
  const big = writeTranscript(path.join(projects, claudeSlug(bigFolder), `${bigId}.jsonl`), {
    sessionId: bigId,
    cwd: bigFolder,
    branch,
    bytes: sizes.bigTranscriptBytes,
    endMs: nowMs,
  });
  claude.push({ ...big, big: true });

  const codexHome = path.join(home, ".codex");
  const { newest: codexNewest } = writeCodexTree(codexHome, {
    rollouts: sizes.rollouts,
    newestBytes: sizes.codexNewestBytes,
    cwd: project,
    nowMs,
  });

  const bin = path.join(root, "bin");
  const ghLog = path.join(root, "gh-calls.log");
  writeFakeGh(bin, ghLog);
  return { root, project, repo, home, claude, codexHome, codexNewest, bin, ghLog };
}

// The transcripts keep growing while the scenario runs, as an agent's do: each tick, each one gets one more record
// whose size makes the growth `bytesPerSecond` (the Codex rollout that is the newest gets a token_count). The timer is
// the caller's to start; `tick` is what a test calls.
export class TranscriptGrower {
  files;
  codexNewest;
  bytesPerSecond;
  intervalMs;
  now;
  appended = 0;
  counts = new Map();
  timer = null;

  constructor({
    claude,
    codexNewest = null,
    bytesPerSecond = GrowthBytesPerSecond,
    intervalMs = 1000,
    now = Date.now,
  }) {
    this.files = claude;
    this.codexNewest = codexNewest;
    this.bytesPerSecond = bytesPerSecond;
    this.intervalMs = intervalMs;
    this.now = now;
  }

  tick() {
    const bytes = Math.max(300, Math.round((this.bytesPerSecond * this.intervalMs) / 1000));
    const atMs = this.now();
    for (const f of this.files) {
      const n = this.counts.get(f.path) ?? f.records;
      this.counts.set(f.path, n + 1);
      const line = claudeRecord({ n, sessionId: f.sessionId, cwd: f.cwd, branch: f.branch, atMs, bytes });
      fs.appendFileSync(f.path, line);
      this.appended += line.length;
    }
    if (this.codexNewest) {
      const line = codexRecord("tokens", { id: "grow", cwd: "", atMs });
      fs.appendFileSync(this.codexNewest, line);
      this.appended += line.length;
    }
    return this.appended;
  }

  start() {
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

// What an agent does to the repository: a commit now and then on the branch it works on. Asynchronous, so that the
// harness's own timers keep time while git runs.
export class AgentCommitter {
  dir;
  count = 0;
  timer = null;
  running = false;
  inflight = null;

  constructor(dir) {
    this.dir = dir;
  }

  async commit() {
    const n = ++this.count;
    fs.appendFileSync(path.join(this.dir, "agent-notes.txt"), `change ${n}\n`);
    const opts = { env: gitEnv(), encoding: "utf8" };
    await execFileAsync("git", ["-C", this.dir, "add", "-A"], opts);
    await execFileAsync(
      "git",
      ["-C", this.dir, "-c", "commit.gpgsign=false", "commit", "-q", "-m", `The agent's change ${n}`],
      opts
    );
    return n;
  }

  start(everyMs) {
    this.timer = setInterval(() => {
      if (this.running) {
        return;
      }
      this.running = true;
      this.inflight = this.commit()
        .catch(() => null)
        .finally(() => {
          this.running = false;
        });
    }, everyMs);
  }

  // Resolves once the commit that is running has ended: the project's folder is not removed under git.
  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    await this.inflight;
  }
}
