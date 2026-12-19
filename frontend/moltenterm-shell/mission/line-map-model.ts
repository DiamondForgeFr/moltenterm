// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the line map draws (FR-MC-022, DS-MC-013), in time rather than pixels: develop and main, the branches that left
// and rejoined develop, the ones still open, every version tag as a station with the develop commit it came from,
// and the next public release ahead. Computed from what the collector returns; a pure function, tested without the
// app. line-map-geometry.ts turns it into pixels.
//
// Only real branches are drawn as branches: the open ones, and on a project that merges with merge commits, the ones
// git.merges found (wavesrv walked each merge back to its fork). A project that rebases or squashes keeps no trace
// of its branches in git, and an active one lands hundreds of tickets in three weeks: its landed work is shown on
// develop itself, as its commits (one tick each, or a mark per day when they are too dense).

import { NextStation, nextStation } from "../project/next-station-model";
import { BranchPr, projectBranchRows } from "../project/project-model";
import { channelOfTag, DefaultTagPrefix, parseVersion, VersionRules } from "../releases/versions";
import { ticketOfBranch } from "../ticket-ref";
import { CiBranch, CiState, CiVerdictStatus } from "./ci-model";
import { GithubRelease, Milestone, PullRequest } from "./github";
import { BuildMarker, LocalBuild, placeBuildMarkers, PlaceBuildsInput } from "./line-map-builds";
import { MissionGit, RawCommit, RawTag, toTreeData } from "./mission-model";
import type { LineCarry, LineConflict, LineFacts, LineFixState } from "./release-line-facts";
import { lineTag } from "./release-line-model";
import { releaseBaseOf, ReleaseSession } from "./release-model";
import { isPrereleaseTag, readableSubject, releaseState, treeRules } from "./versions";

const Day = 86_400_000;
// A tag commit and its develop source may be a few seconds apart (one script cuts both).
const SourceSlack = 60_000;
// Open branches drawn before the merged ones, the most recently touched.
const OpenFirst = 2;
// How far down main's history a tag's develop commit is looked for.
const SourceSearchDepth = 50;
// The collector reads at most this many commits of an open branch (branchLogLimit in pkg/molten/mission/git.go).
export const BranchCommitsRead = 150;
// must match maxMergeCommits and trunkLogLimit in pkg/molten/mission/git.go
const MergeCommitsRead = 150;
export const TrunkCommitsRead = 300;

// The line map full size's view type (line-map-view.tsx); here so pure code (the split's picker) can name it.
export const MoltentermLineMapView = "molten-linemap";

// The branch the local CI runs on, if a run is under way.
export function ciRunningBranch(ci: CiState): string {
    if (!ci?.running) {
        return null;
    }
    return (ci.runs ?? []).find((r) => r.id === ci.running)?.branch || null;
}

export const DefaultLineMapDays = 21;
export const DefaultFullLineMapDays = 60;
export const LineMapDayChoices = [7, 14, 21, 30, 60, 90];
export const FullLineMapDayChoices = [7, 14, 21, 30, 60, 90, 180];

export type LineMapCommit = { sha: string; at: number; date: string; subject: string };

export type LineMapBranch = {
    id: string;
    name: string;
    ticket: string;
    state: "merged" | "open";
    // When it left develop; false when nothing tells (a squash merge), and the drawing makes it short.
    fork: number;
    forkKnown: boolean;
    // When it rejoined develop; null while open.
    merge: number;
    mergeSha: string;
    // Its own commits when known (open branches), newest first; count holds the number either way.
    commits: LineMapCommit[];
    count: number;
    // The count stops at what the collector reads.
    countCapped: boolean;
    pr: BranchPr;
    prNumber: number;
    ci: CiVerdictStatus;
    url: string;
    // An agent tool's worktree branch (#1123), labelled as such.
    agentTree?: boolean;
    // The linked worktree holding it (#1133): the row names the branch, the worktree shows on hover only.
    worktree?: string;
};

export type StationKind = "rc" | "public";

export type LineMapStation = {
    name: string;
    sha: string;
    at: number;
    date: string;
    kind: StationKind;
    notes: string;
    // The develop commit pushed to main for this tag; null when develop's history does not reach it.
    source: LineMapCommit;
    latest: boolean;
    url: string;
};

// The next station of the Project header, from the same function (nextStation), so both always agree; and how many
// changes wait for it. With a release line open the station is the line's own version, which leaves from the line
// (FR-REL-010): fromLine holds its version.
export type LineMapTerminus = NextStation & { waiting: number; fromLine?: string };

// The next version is a button (FR-MC-022, #1384) when a release can be set up: something waits on the trunk and no
// release is under way. The action orange is for what clicks, so the ring is neutral otherwise. A line's release is
// started from the line's own Release menu, never from the map.
export function canSetUpRelease(terminus: LineMapTerminus, session: ReleaseSession): boolean {
    return (
        terminus != null &&
        terminus.fromLine == null &&
        terminus.state !== "nothing" &&
        terminus.state !== "planned" &&
        terminus.tag != null &&
        session == null
    );
}

// A fix merged into the release line: a tick on its lane, with its ticket and the state of its carry to the trunk.
export type LineMapFix = {
    key: string;
    ticket: number;
    title: string;
    at: number;
    sha: string;
    state: LineFixState;
    pr: number;
    url: string;
    carry: LineCarry;
    conflict: LineConflict;
};

// A candidate tag of the line (v1.2.0-1): a station on the line's lane, not on main.
export type LineMapLineStation = { name: string; sha: string; at: number; date: string; url: string; notes: string };

// The release line drawn between main and develop (FR-REL-010): forked from develop at the freeze commit, fixes as ticks,
// its candidates as stations, the gold on the commit it was built from. A closed line is drawn rejoining develop like a
// merged branch; the collector keeps no record of its fixes, so it shows its candidates only.
export type LineMapLine = {
    name: string;
    version: string;
    // "v1.2.0"
    tag: string;
    closed: boolean;
    // When it left develop (the freeze commit's date); NaN when nothing tells.
    forkAt: number;
    cut: string;
    // Closed: when it rejoined develop, and the merge commit.
    closedAt: number;
    mergeSha: string;
    fixes: LineMapFix[];
    stations: LineMapLineStation[];
    url: string;
};

const ClosedLine = /^rc-(\d+\.\d+\.\d+)$/;

export type LineMapModel = {
    start: number;
    now: number;
    days: number;
    trunk: string;
    // null in a single-branch project: everything happens on the trunk.
    release: string;
    head: LineMapCommit;
    // develop's own commits in the window, merge commits aside: the work that landed, oldest first.
    commits: LineMapCommit[];
    branches: LineMapBranch[];
    stations: LineMapStation[];
    // Tags older than the window, newest first: one "earlier" marker.
    earlier: LineMapStation[];
    terminus: LineMapTerminus;
    github: string;
    // When the window starts before the oldest develop commit the collector read (it reads a bounded history), the
    // date from which the map is complete; null when it is complete over the whole window.
    historyFrom: number;
    // Where the most recent local build of each flavor sits (#288).
    builds?: BuildMarker[];
    // The release line between main and develop (FR-REL-010); null with none open and none closed in the window, and the
    // map is as it was.
    line?: LineMapLine;
    // Where the trunk's name was read (MissionGit.trunkfrom, #2556).
    trunkFrom?: string;
    // The newest activity the collector read (a commit on any branch read, a tag); NaN when none.
    lastActivity?: number;
    // Nothing happened in the window: the map would be an empty line, and the panel says so instead (#2556).
    quiet?: boolean;
};

// The window that reaches the last activity of a quiet map (#2556): the smallest choice that shows it; null when none
// does, since a wider empty line would explain nothing more.
export function widerWindow(model: LineMapModel, choices: readonly number[]): number {
    if (!model?.quiet || !Number.isFinite(model.lastActivity)) {
        return null;
    }
    return choices.find((d) => d > model.days && model.now - d * Day <= model.lastActivity) ?? null;
}

export type LineMapInput = {
    git: MissionGit;
    prs?: readonly PullRequest[];
    ciBranches?: readonly CiBranch[];
    releases?: readonly GithubRelease[];
    // The release under way: a public one carries the number chosen in the Release menu.
    session?: ReleaseSession;
    // The open GitHub milestones: the terminus shows its milestone's due date as the header's chip does.
    milestones?: readonly Milestone[];
    // The delivered local builds, from their manifests.
    builds?: readonly LocalBuild[];
    // The open release line, as the collector read it (FR-REL-010).
    line?: LineFacts;
    now: number;
    days: number;
};

function time(iso: string): number {
    const t = new Date(iso ?? "").getTime();
    return Number.isFinite(t) ? t : NaN;
}

function toCommit(c: RawCommit): LineMapCommit {
    return { sha: c.sha, at: time(c.date), date: c.date, subject: c.subject };
}

function enc(part: string): string {
    return part
        .split("/")
        .map((p) => encodeURIComponent(p))
        .join("/");
}

// The branch a merge commit names: GitHub's "Merge pull request #12 from owner/feature/12-x", git's
// "Merge branch 'feature/12-x' into develop" or "Merge remote-tracking branch 'origin/x'".
export function mergedBranchName(subject: string): { name: string; pr: number } {
    const text = subject ?? "";
    const pull = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(text);
    if (pull) {
        return { name: pull[2], pr: Number(pull[1]) };
    }
    const branch = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(text);
    if (branch) {
        return { name: branch[1].replace(/^origin\//, ""), pr: null };
    }
    return { name: null, pr: null };
}

// The ticket a branch name carries (feature/12-x, fix/12, 12-x), read by ticket-ref.ts.
export function branchTicket(name: string): string {
    const ticket = ticketOfBranch(name);
    return ticket > 0 ? String(ticket) : null;
}

function githubLinks(github: string) {
    return {
        commit: (sha: string) => (github && sha ? `${github}/commit/${sha}` : null),
        pull: (n: number) => (github && n ? `${github}/pull/${n}` : null),
        issue: (ticket: string) => (github && ticket ? `${github}/issues/${ticket}` : null),
        tag: (name: string, released: boolean) =>
            github ? `${github}/${released ? "releases/tag" : "tree"}/${enc(name)}` : null,
    };
}

function mergeBranches(
    git: MissionGit,
    start: number,
    now: number,
    links: ReturnType<typeof githubLinks>
): LineMapBranch[] {
    const rtn: LineMapBranch[] = [];
    for (const m of git.merges ?? []) {
        const merge = time(m.date);
        if (!(merge >= start && merge <= now + Day)) {
            continue;
        }
        const parsed = mergedBranchName(m.subject);
        // A back-merge of the long-lived branches (main into develop) or of a tag is no branch of work.
        if (parsed.name === git.release || parsed.name === git.trunk || /^Merge tag /.test(m.subject)) {
            continue;
        }
        const name = parsed.name ?? m.subject;
        const ticket = branchTicket(name);
        const forkAt = time(m.fork?.date);
        // A walk that stopped at its cap never reached develop: its first commit is not where the branch began.
        const firstAt = m.commits < MergeCommitsRead ? time(m.firstdate) : NaN;
        const fork = Number.isFinite(forkAt) ? forkAt : firstAt;
        const forkKnown = Number.isFinite(fork) && fork < merge;
        rtn.push({
            id: `merged:${m.sha}`,
            name,
            ticket,
            state: "merged",
            fork: forkKnown ? fork : merge,
            forkKnown,
            merge,
            mergeSha: m.sha,
            commits: [],
            count: m.commits,
            countCapped: false,
            pr: null,
            prNumber: parsed.pr,
            ci: null,
            url: links.pull(parsed.pr) ?? links.issue(ticket) ?? links.commit(m.sha),
        });
    }
    return rtn;
}

export type WorktreeHover = { folder: string; agent: string };

// /tmp and /private/tmp are one folder on some systems; git and the shell may each name either.
function samePathForm(path: string): string {
    return (path ?? "").replace(/[/\\]+$/, "").replace(/^\/private(?=\/)/, "");
}

// What a branch's hover says of its worktree (#1133): the folder's name, and the first agent whose pane works in it.
export function worktreeHover(worktree: string, agents: readonly { name: string; cwd: string }[]): WorktreeHover {
    if (!worktree) {
        return null;
    }
    const root = samePathForm(worktree);
    const folder = root.split(/[/\\]/).pop() || root;
    const agent = (agents ?? []).find((a) => {
        const cwd = samePathForm(a.cwd);
        return cwd !== "" && (cwd === root || cwd.startsWith(root + "/") || cwd.startsWith(root + "\\"));
    });
    return { folder, agent: agent?.name ?? "" };
}

function openBranches(input: LineMapInput, links: ReturnType<typeof githubLinks>): LineMapBranch[] {
    const { git } = input;
    const rows = projectBranchRows(git, input.ciBranches, input.prs).rows.filter((r) => r.role === "feature");
    const rtn: LineMapBranch[] = [];
    for (const row of rows) {
        const branch = (git.branches ?? []).find((b) => b.name === row.name);
        if (branch == null) {
            continue;
        }
        const commits = (branch.commits ?? []).map(toCommit);
        const oldest = commits.length ? Math.min(...commits.map((c) => c.at).filter(Number.isFinite)) : NaN;
        const forkAt = time(branch.fork?.date);
        const fork = Number.isFinite(forkAt) ? forkAt : Number.isFinite(oldest) ? oldest : time(branch.date);
        const ticket = branchTicket(row.name);
        rtn.push({
            id: `open:${row.name}`,
            name: row.name,
            ticket,
            state: "open",
            fork: Number.isFinite(fork) ? Math.min(fork, input.now) : input.now,
            forkKnown: Number.isFinite(forkAt),
            merge: null,
            mergeSha: null,
            commits,
            count: commits.length,
            countCapped: commits.length >= BranchCommitsRead,
            pr: row.pr,
            prNumber: row.pr?.number ?? null,
            ci: row.ci,
            url: links.pull(row.pr?.number) ?? links.issue(ticket),
            agentTree: !!branch.agenttree,
            worktree: branch.worktree || null,
        });
    }
    return rtn;
}

// A tag's kind, or null when it is not one of the project's releases (below versions.firstpublic). A tag outside the
// strict X.Y.Z[-N|-rc.N] form still counts, by Notulia's dash rule.
export function stationKind(name: string, rules: VersionRules): StationKind {
    const channel = channelOfTag(rules, name);
    if (channel) {
        return channel;
    }
    const prefix = rules.tagprefix || DefaultTagPrefix;
    if (!name.startsWith(prefix) || parseVersion(name.slice(prefix.length)) != null) {
        return null;
    }
    return isPrereleaseTag(name, prefix) ? "rc" : "public";
}

// The develop commit pushed to main for a tag: the tag commit itself when develop has it, else, down main's history
// from the tag, the first commit develop has, merged from develop (second parent), or copied from develop by a
// rebase or a cherry-pick (same subject and author date). Failing all, the last develop commit before the tag.
// A develop commit committed after the tag cannot be what the tag shipped (a fix picked back from main, say).
// contained maps a tag's sha to the newest develop commit it contains, as wavesrv computed it (Tag.Source, #1727): it
// is the answer when known, since main's history alone misses an rc branch's (cut from develop, its release commit
// merged into main). A newer copy still beats it: a rebased or cherry-picked main contains no recent develop commit.
export function makeSourceFinder(
    trunk: readonly RawCommit[],
    release: readonly RawCommit[],
    contained?: ReadonlyMap<string, string>
): (tag: { sha: string; at: number }) => RawCommit {
    const onTrunk = new Map(trunk.map((c) => [c.sha, c]));
    const trunkIndex = new Map(trunk.map((c, i) => [c.sha, i]));
    const copies = new Map<string, RawCommit>();
    for (const c of trunk) {
        if (c.authordate) {
            copies.set(`${c.subject}\u0000${c.authordate}`, c);
        }
    }
    const releaseIndex = new Map(release.map((c, i) => [c.sha, i]));
    const fromRelease = (tag: { sha: string; at: number }): RawCommit => {
        const before = (c: RawCommit) => (c != null && time(c.date) <= tag.at + SourceSlack ? c : null);
        const from = releaseIndex.get(tag.sha);
        if (from == null) {
            return null;
        }
        for (let i = from; i < Math.min(release.length, from + SourceSearchDepth); i++) {
            const c = release[i];
            const hit =
                before(onTrunk.get(c.sha)) ??
                (c.parents?.length > 1 ? before(onTrunk.get(c.parents[1])) : null) ??
                (c.authordate ? before(copies.get(`${c.subject}\u0000${c.authordate}`)) : null);
            if (hit) {
                return hit;
            }
        }
        return null;
    };
    return (tag) => {
        const exact = onTrunk.get(tag.sha);
        if (exact) {
            return exact;
        }
        const known = onTrunk.get(contained?.get(tag.sha));
        const found = fromRelease(tag);
        if (known && found) {
            return trunkIndex.get(found.sha) < trunkIndex.get(known.sha) ? found : known;
        }
        return known ?? found ?? trunk.find((c) => time(c.date) <= tag.at) ?? null;
    };
}

export function stationSource(
    tag: { sha: string; at: number; source?: string },
    trunk: readonly RawCommit[],
    release: readonly RawCommit[]
): RawCommit {
    const contained = tag.source ? new Map([[tag.sha, tag.source]]) : undefined;
    return makeSourceFinder(trunk, release, contained)(tag);
}

// The sources wavesrv computed, by tag commit (Tag.Source in pkg/molten/mission/git.go).
function containedSources(tags: readonly RawTag[]): Map<string, string> {
    return new Map(tags.filter((t) => t.source).map((t) => [t.sha, t.source]));
}

export function buildLineMap(input: LineMapInput): LineMapModel {
    const { git, now, days } = input;
    const start = now - days * Day;
    const github = git.remoteurl ?? "";
    const links = githubLinks(github);
    const single = !git.release || git.release === git.trunk;
    const named = (name: string) => (git.branches ?? []).find((b) => b.name === name);
    const trunkCommits = named(git.trunk)?.commits ?? [];
    const releaseCommits = single ? [] : (named(git.release)?.commits ?? []);
    const commits = trunkCommits
        .filter((c) => (c.parents?.length ?? 1) <= 1)
        .map(toCommit)
        .filter((c) => c.at >= start && c.at <= now + Day)
        .reverse();
    const merged = mergeBranches(git, start, now, links);

    // A branch squashed or rebased into develop and not deleted still holds commits develop lacks (their shas changed):
    // its ticket landed on develop after its last commit, so it is no work in progress.
    const landed = new Map<string, number>();
    for (const c of trunkCommits) {
        const ticket = readableSubject(c.subject).ticket;
        if (ticket) {
            landed.set(ticket, Math.max(landed.get(ticket) ?? -Infinity, time(c.date)));
        }
    }
    for (const b of merged) {
        if (b.ticket) {
            landed.set(b.ticket, Math.max(landed.get(b.ticket) ?? -Infinity, b.merge));
        }
    }
    const opened = openBranches(input, links).filter(
        (b) => !(b.ticket && landed.get(b.ticket) >= Math.max(...b.commits.map((c) => c.at).filter(Number.isFinite)))
    );
    // Lane order: the work in progress most recently touched first (what one looks for), then the merged branches,
    // then the other open ones. An open branch holds its lane up to now, so forgotten ones go last and cannot push
    // the window's merges past the lane cap.
    const byFork = (a: LineMapBranch, b: LineMapBranch) => a.fork - b.fork || a.id.localeCompare(b.id);
    const lastTouch = (b: LineMapBranch) => Math.max(b.fork, ...b.commits.map((c) => c.at).filter(Number.isFinite));
    const recent = [...opened].sort((a, b) => lastTouch(b) - lastTouch(a)).slice(0, OpenFirst);
    const rest = opened.filter((b) => !recent.includes(b));
    const branches = [...recent.sort(byFork), ...merged.sort(byFork), ...rest.sort(byFork)];

    const tree = toTreeData(git);
    const rules = treeRules(tree);
    const released = new Set((input.releases ?? []).filter((r) => !r.isDraft).map((r) => r.tagName));
    const all: LineMapStation[] = [];
    const contained = containedSources(tree.tags);
    const findSource = single ? null : makeSourceFinder(trunkCommits, releaseCommits, contained);
    for (const tag of tree.tags) {
        const kind = stationKind(tag.name, rules);
        const at = time(tag.date);
        if (kind == null || !Number.isFinite(at)) {
            continue;
        }
        // Only the window's stations draw a connector; the earlier ones are listed, not drawn.
        const source = findSource && at >= start ? findSource({ sha: tag.sha, at }) : null;
        all.push({
            name: tag.name,
            sha: tag.sha,
            at,
            date: tag.date,
            kind,
            notes: tag.notes ?? tag.notesInternal,
            source: source ? toCommit(source) : null,
            latest: false,
            url: links.tag(tag.name, released.has(tag.name)),
        });
    }
    all.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
    if (all.length) {
        all[all.length - 1].latest = true;
    }
    const split = splitLine(input, { rules, all, merged, links, single, start, now });
    const onMain = all.filter((s) => !split.candidates.includes(s));
    const stations = onMain.filter((s) => s.at >= start && s.at <= now + Day);
    const earlier = onMain.filter((s) => s.at < start).reverse();

    const state = releaseState(tree.tags, git.ahead ?? [], git.sincepublic ?? [], rules);
    const terminus: LineMapTerminus = {
        ...nextStation(git, input.session, input.milestones, now),
        waiting: state.pending.total,
    };
    if (split.line != null && !split.line.closed) {
        terminus.fromLine = split.line.version;
        terminus.tag = split.line.tag;
    }

    const headCommit = trunkCommits[0];
    const oldestRead = trunkCommits.length >= TrunkCommitsRead ? time(trunkCommits[trunkCommits.length - 1].date) : NaN;
    const activity = [
        ...(git.branches ?? []).map((b) => time(b.date)),
        ...(git.branches ?? []).flatMap((b) => (b.commits ?? []).slice(0, 1).map((c) => time(c.date))),
        ...all.map((s) => s.at),
    ].filter(Number.isFinite);
    const lastActivity = activity.length ? Math.max(...activity) : NaN;
    const quiet =
        commits.length === 0 &&
        merged.length === 0 &&
        stations.length === 0 &&
        Number.isFinite(lastActivity) &&
        lastActivity < start;
    return {
        trunkFrom: git.trunkfrom ?? "",
        lastActivity,
        quiet,
        start,
        now,
        days,
        trunk: git.trunk,
        release: single ? null : git.release,
        head: headCommit ? toCommit(headCommit) : null,
        commits,
        branches: branches.filter((b) => b.id !== split.closedBranch),
        stations,
        earlier,
        terminus,
        github,
        historyFrom: oldestRead > start ? oldestRead : null,
        line: split.line,
        builds: placeBuildMarkers(input.builds ?? [], {
            trunk: trunkCommits,
            release: releaseCommits,
            stations: onMain,
            findSource: makeSourceFinder(trunkCommits, releaseCommits, contained),
            start,
            trunkRead: TrunkCommitsRead,
            line: openLineCommits(split.line),
        }),
    };
}

type LineSplit = {
    line: LineMapLine;
    // The candidate tags that belong to the line's lane, not to main.
    candidates: LineMapStation[];
    // The merged branch that stands for the closed line: drawn as the lane, not as a branch.
    closedBranch: string;
};

// The release line of the map (FR-REL-010): the open one from the collector's facts, else the last one closed in the window,
// which a merged branch of its name tells of. A single-branch project has no lane to draw it on.
function splitLine(
    input: LineMapInput,
    o: {
        rules: VersionRules;
        all: readonly LineMapStation[];
        merged: readonly LineMapBranch[];
        links: ReturnType<typeof githubLinks>;
        single: boolean;
        start: number;
        now: number;
    }
): LineSplit {
    const none: LineSplit = { line: null, candidates: [], closedBranch: null };
    if (o.single) {
        return none;
    }
    const prefix = o.rules.tagprefix || DefaultTagPrefix;
    const candidatesOf = (version: string) =>
        o.all.filter((s) => s.kind === "rc" && releaseBaseOf(o.rules, s.name) === version);
    const stationOf = (s: LineMapStation): LineMapLineStation => ({
        name: s.name,
        sha: s.sha,
        at: s.at,
        date: s.date,
        url: s.url,
        notes: s.notes,
    });
    const facts = input.line;
    if (facts != null) {
        const candidates = candidatesOf(facts.version);
        const forkAt = time(facts.cutdate);
        const line: LineMapLine = {
            name: facts.name,
            version: facts.version,
            tag: lineTag(facts, prefix),
            closed: false,
            forkAt,
            cut: facts.cut ?? "",
            closedAt: NaN,
            mergeSha: null,
            fixes: (facts.fixes ?? []).map((f) => {
                const at = time(f.at);
                return {
                    key: `fix:${f.sha}`,
                    ticket: f.ticket ?? 0,
                    title: f.title,
                    at: Number.isFinite(at) ? at : forkAt,
                    sha: f.sha,
                    state: f.state,
                    pr: f.pr ?? 0,
                    url: f.prurl ?? o.links.commit(f.sha),
                    carry: f.carry ?? null,
                    conflict: f.conflict ?? null,
                };
            }),
            stations: candidates.filter((s) => s.at >= o.start).map(stationOf),
            url: o.links.tag(facts.name, false),
        };
        return { line, candidates, closedBranch: o.merged.find((b) => b.name === facts.name)?.id ?? null };
    }
    const closed = [...o.merged].filter((b) => ClosedLine.test(b.name)).sort((a, b) => b.merge - a.merge)[0];
    if (closed == null) {
        return none;
    }
    const version = ClosedLine.exec(closed.name)[1];
    const candidates = candidatesOf(version);
    const line: LineMapLine = {
        name: closed.name,
        version,
        tag: prefix + version,
        closed: true,
        forkAt: closed.forkKnown ? closed.fork : NaN,
        cut: "",
        closedAt: closed.merge,
        mergeSha: closed.mergeSha,
        fixes: [],
        stations: candidates.filter((s) => s.at >= o.start).map(stationOf),
        url: closed.url,
    };
    return { line, candidates, closedBranch: closed.id };
}

// The commits of the open line a build can have been made from: the freeze commit's successors, its fixes and its
// candidates, oldest first.
function openLineCommits(line: LineMapLine): PlaceBuildsInput["line"] {
    if (line == null || line.closed) {
        return undefined;
    }
    // A candidate tags the commit of a fix: one commit, counted once, named by its fix.
    const bySha = new Map<string, { sha: string; at: number; subject: string; fix: boolean }>();
    for (const s of line.stations) {
        bySha.set(s.sha, { sha: s.sha, at: s.at, subject: s.name, fix: false });
    }
    for (const f of line.fixes) {
        bySha.set(f.sha, { sha: f.sha, at: f.at, subject: f.title, fix: true });
    }
    return { name: line.name, commits: [...bySha.values()].sort((a, b) => a.at - b.at) };
}

// What of the collector's answer the map draws, as a key: equal keys draw the same map, so a snapshot that only
// changed elsewhere (refreshing, GitHub's runs) rebuilds nothing.
export function gitFingerprint(git: MissionGit): string {
    if (git == null) {
        return "";
    }
    const branches = (git.branches ?? []).map(
        (b) => `${b.name}@${b.sha}:${b.commits?.length ?? 0}:${b.fork?.sha ?? ""}`
    );
    const tags = (git.tags ?? []).map((t) => `${t.name}@${t.sha}:${t.date}:${(t.notes ?? "").length}`);
    const merges = (git.merges ?? []).map((m) => m.sha);
    return [
        git.trunk,
        git.release,
        git.remoteurl ?? "",
        git.tagprefix ?? "",
        git.firstpublic ?? "",
        git.lastpublic ?? "",
        `${git.ahead?.length ?? 0}:${git.ahead?.[0]?.sha ?? ""}`,
        `${git.sincepublic?.length ?? 0}:${git.sincepublic?.[0]?.sha ?? ""}`,
        branches.join(","),
        tags.join(","),
        merges.join(","),
    ].join("|");
}

// The same for the release line: what the lane draws, nothing of what only the header reads.
export function lineFingerprint(line: LineFacts): string {
    if (line == null) {
        return "";
    }
    const fixes = (line.fixes ?? []).map(
        (f) => `${f.sha}:${f.state}:${f.at ?? ""}:${f.carry?.number ?? ""}:${f.carry?.state ?? ""}`
    );
    return [line.name, line.commit, line.cut, line.cutdate ?? "", fixes.join(",")].join("|");
}

export function prsFingerprint(prs: readonly PullRequest[]): string {
    return (prs ?? [])
        .map((p) => {
            const checks = (p.statusCheckRollup ?? [])
                .map((c) => `${c.status ?? ""}${c.conclusion ?? ""}${c.state ?? ""}`)
                .join("");
            return `${p.headRefName}#${p.number}:${p.isDraft}:${p.mergeStateStatus ?? ""}:${checks}`;
        })
        .join(",");
}

export function commitUrl(model: LineMapModel, sha: string): string {
    return model.github && sha ? `${model.github}/commit/${sha}` : null;
}

// The window each project's map was left at, overview and full size apart, kept in the client's meta: it lives in
// the app's database, follows restarts, and never reaches the project.
export const LineMapMetaKey = "molten:linemap";

export type LineMapPrefs = Record<string, { days?: number; fulldays?: number }>;

export function lineMapDays(prefs: unknown, dir: string, full: boolean): number {
    const entry = prefs != null && typeof prefs === "object" ? (prefs as LineMapPrefs)[dir] : null;
    const value = full ? entry?.fulldays : entry?.days;
    const choices = full ? FullLineMapDayChoices : LineMapDayChoices;
    if (typeof value === "number" && choices.includes(value)) {
        return value;
    }
    return full ? DefaultFullLineMapDays : DefaultLineMapDays;
}

export function withLineMapDays(prefs: unknown, dir: string, full: boolean, days: number): LineMapPrefs {
    const current = prefs != null && typeof prefs === "object" ? (prefs as LineMapPrefs) : {};
    return { ...current, [dir]: { ...current[dir], [full ? "fulldays" : "days"]: days } };
}
