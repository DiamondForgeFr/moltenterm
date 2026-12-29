// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { AgentStateInfo } from "../agent-state-model";
import { CompanionSubagent, CompanionView } from "../companion/companion-model";
import { I18nModel } from "../i18n/i18n";
import { CiState } from "../mission/ci-model";
import { Milestone } from "../mission/github";
import { MissionGit, RunRecord, toTreeData } from "../mission/mission-model";
import { releaseState, treeRules } from "../mission/versions";
import {
    buildNowLine,
    commitKind,
    hasOverviewSteps,
    lastBuildLine,
    nextReleaseView,
    notesExcerpt,
    nowSubagents,
    pickMilestone,
    releaseBars,
    releaseNowLine,
    releasesView,
    runningRelease,
    trunkCiLine,
} from "./overview-cards-model";

const Now = new Date("2026-10-05T12:00:00Z").getTime();

function commits(...subjects: string[]) {
    return subjects.map((subject, i) => ({ sha: `c${i}`, date: "2026-10-01T10:00:00Z", subject }));
}

// develop holds 3 features, 2 fixes and 1 chore that main does not have (TC-MC-019's project).
const Pending = commits(
    "feat(#11): a welcome tour",
    "feat(#12): help pages",
    "feat(#13): dark editor",
    "fix(#14): tour skips a step",
    "fix(#15): links open twice",
    "chore(#16): bump dependencies"
);

function git(extra: Partial<MissionGit> = {}): MissionGit {
    return {
        trunk: "develop",
        release: "main",
        branches: [],
        tags: [],
        ahead: Pending,
        sincepublic: [],
        tagprefix: "v",
        ...extra,
    };
}

function stateOf(g: MissionGit) {
    const tree = toTreeData(g);
    return releaseState(tree.tags, g.ahead ?? [], treeRules(tree));
}

function milestone(title: string, open: number, closed: number, due?: string): Milestone {
    return {
        number: 1,
        title,
        open_issues: open,
        closed_issues: closed,
        due_on: due,
        html_url: `https://github.com/a/b/milestone/${title}`,
    };
}

describe("next public release card", () => {
    it("counts features, fixes and others by conventional type", () => {
        expect(commitKind("feat(#1): x")).toBe("feat");
        expect(commitKind("fix!: x")).toBe("fix");
        expect(commitKind("chore(release): v1.0.0")).toBe("other");
        expect(commitKind("Merge branch 'x'")).toBe("other");
        const { total, bars } = releaseBars(Pending);
        expect(total).toBe(6);
        expect(bars.map((b) => [b.label, b.count])).toEqual([
            ["features", 3],
            ["fixes", 2],
            ["others", 1],
        ]);
        expect(bars.map((b) => b.share)).toEqual([0.5, 2 / 6, 1 / 6]);
    });

    it("has empty bars and no division by zero when nothing waits", () => {
        const { total, bars } = releaseBars([]);
        expect(total).toBe(0);
        expect(bars.every((b) => b.count === 0 && b.share === 0)).toBe(true);
    });

    it("reads what waits on the trunk, without the next version (the header holds it)", () => {
        const g = git();
        const view = nextReleaseView(stateOf(g), g, [], "ok");
        expect(view.total).toBe(6);
        expect(view.scope).toBe("on develop, not yet on main");
        expect(view.milestone).toBeNull();
        expect(view.milestoneNote).toBe("No open milestone on GitHub.");
    });

    it("on a single-branch project, counts what came since the last public release", () => {
        const g = git({
            release: "main",
            trunk: "main",
            ahead: [],
            lastpublic: "v1.1.0",
            sincepublic: commits("feat: a", "fix: b"),
            tags: [{ name: "v1.1.0", sha: "t", date: "2026-09-01T10:00:00Z" }],
        });
        const view = nextReleaseView(stateOf(g), g, [], "ok");
        expect(view.scope).toBe("since v1.1.0");
        expect(view.bars.map((b) => b.count)).toEqual([1, 1, 0]);
    });

    it("picks the milestone of the next version, then its line, then the one due first", () => {
        const list = [
            milestone("Backlog", 9, 0),
            milestone("v1", 0, 12, "2026-12-01"),
            milestone("1.1.0", 2, 2, "2026-11-01"),
        ];
        expect(pickMilestone(list, "1.1.0").title).toBe("1.1.0");
        expect(pickMilestone(list, "1.4.2").title).toBe("v1");
        expect(pickMilestone(list, "2.0.0").title).toBe("1.1.0");
        expect(pickMilestone([milestone("Backlog", 1, 0)], null).title).toBe("Backlog");
        expect(pickMilestone([], "1.0.0")).toBeNull();
    });

    it("shows the milestone's progress and open count", () => {
        const g = git();
        const view = nextReleaseView(stateOf(g), g, [milestone("v1", 1, 3)], "ok");
        expect(view.milestone).toMatchObject({ title: "v1", percent: 75, open: 1, closed: 3 });
        expect(view.milestoneNote).toBeNull();
        const empty = nextReleaseView(stateOf(g), g, [milestone("v1", 0, 0)], "ok");
        expect(empty.milestone.percent).toBe(0);
    });

    it("draws the progress of the milestone the collector's proposal is, not one picked from a number of its own", () => {
        const g = git();
        const list = [
            { ...milestone("1.1.0", 2, 2, "2026-11-01"), number: 11 },
            { ...milestone("1.2.0", 1, 9), number: 12 },
        ];
        const reason = { channel: "public", how: "milestone" as const, base: "1.2.0", tag: "v1.2.0", reason: "" };
        const proposals = { public: reason, rc: reason, milestone: { ...list[1] } };
        const view = nextReleaseView(stateOf(g), g, list, "ok", proposals);
        expect(view.milestone).toMatchObject({ title: "1.2.0", percent: 90, open: 1, closed: 9 });
        const byVersion = nextReleaseView(stateOf(g), g, list, "ok", { public: reason, rc: reason });
        expect(byVersion.milestone.title).toBe("1.2.0");
    });

    it("says why there is no milestone on a project without GitHub", () => {
        const g = git();
        expect(nextReleaseView(stateOf(g), g, undefined, "norepo").milestoneNote).toBe(
            "Milestone progress needs the project on GitHub."
        );
        expect(nextReleaseView(stateOf(g), g, undefined, undefined).milestoneNote).toBe(
            "Milestone progress shows once GitHub has been read."
        );
    });

    it("waits while the history is not read", () => {
        expect(nextReleaseView(null, null, [], "ok")).toBeNull();
    });
});

describe("releases card", () => {
    it("reads the last candidate and its notes from the git tags alone (no GitHub)", () => {
        const g = git({
            tags: [
                {
                    name: "v1.0.0-2",
                    sha: "b",
                    date: "2026-10-03T10:00:00Z",
                    notes: "# v1.0.0-2\n\nEvery page's help now ends by showing where that page is configured.\n\n## Fixes\n- The tour",
                },
                { name: "v1.0.0-1", sha: "a", date: "2026-09-20T10:00:00Z", notes: "# v1.0.0-1\n\nFirst." },
            ],
        });
        const proposal = { channel: "public", how: "decision" as const, base: "1.0.0", tag: "v1.0.0", reason: "" };
        const view = releasesView(stateOf(g), proposal);
        expect(view.rc).toMatchObject({ tag: "v1.0.0-2", date: "2026-10-03T10:00:00Z" });
        expect(view.rc.excerpt).toBe(
            "Every page's help now ends by showing where that page is configured.\n• The tour"
        );
        expect(view.public).toBeNull();
        expect(view.firstPublic).toBe("v1.0.0 will be the first.");
    });

    it("names no first public release of its own: without the collector's proposal there is none, and a refusal names none", () => {
        const g = git({ tags: [{ name: "v1.0.0-1", sha: "a", date: "2026-09-20T10:00:00Z" }] });
        expect(releasesView(stateOf(g)).firstPublic).toBe("");
        const refused = { channel: "public", how: "refused" as const, tag: "v1.0.0", reason: "nothing" };
        expect(releasesView(stateOf(g), refused).firstPublic).toBe("");
    });

    it("shows the last public release and the candidate after it", () => {
        const g = git({
            lastpublic: "v1.0.0",
            tags: [
                { name: "v1.1.0-1", sha: "c", date: "2026-10-04T10:00:00Z", notesinternal: "Internal notes only" },
                { name: "v1.0.0", sha: "b", date: "2026-09-30T10:00:00Z" },
                { name: "v1.0.0-1", sha: "a", date: "2026-09-20T10:00:00Z" },
            ],
        });
        const view = releasesView(stateOf(g));
        expect(view.rc.tag).toBe("v1.1.0-1");
        expect(view.rc.excerpt).toBe("Internal notes only");
        expect(view.public).toMatchObject({ tag: "v1.0.0", excerpt: "" });
        expect(view.firstPublic).toBe("");
    });

    it("has nothing to show before the first tag", () => {
        const view = releasesView(stateOf(git()));
        expect(view.rc).toBeNull();
        expect(view.public).toBeNull();
    });

    it("cuts long notes on a word", () => {
        const long = "word ".repeat(80).trim();
        const excerpt = notesExcerpt(long, 40);
        expect(excerpt.endsWith("…")).toBe(true);
        expect(excerpt.length).toBeLessThanOrEqual(41);
        expect(excerpt).not.toMatch(/ …$/);
        expect(notesExcerpt(null)).toBe("");
    });

    it("starts the excerpt after the notes' front matter", () => {
        const notes = "---\ndate: 2026-10-22\n---\n\n## What this version brings\n\nYou can validate a pull request.";
        expect(notesExcerpt(notes)).toBe("You can validate a pull request.");
        expect(notesExcerpt("---\ndate: 2026-10-22\n---\n")).toBe("");
    });
});

describe("now card", () => {
    const ciRun = (id: string, branch: string, status: any, startedat: number, finishedat?: number) => ({
        id,
        dir: "/p",
        sha: "s",
        tree: "t",
        branch,
        startedat,
        finishedat,
        status,
        jobs: [
            { name: "lint", status: "success" as const },
            { name: "test", status: status === "running" ? ("running" as const) : status },
        ],
    });

    it("says the CI running on the trunk is running, see above: it is a row of the band with its jobs (#2613)", () => {
        const ci: CiState = { runs: [ciRun("r1", "develop", "running", Now - 134_000)], running: "r1", branches: [] };
        expect(trunkCiLine(ci, "develop", Now)).toMatchObject({
            label: "CI on develop",
            text: "running, see above",
            tone: "running",
            title: "1 of 2 jobs done",
        });
    });

    it("is back to its flat state line when the CI ends", () => {
        const ended = ciRun("r1", "develop", "success", Now - 134_000, Now - 10_000);
        expect(trunkCiLine({ runs: [ended], branches: [] }, "develop", Now)).toMatchObject({
            text: "passed · just now",
            tone: "success",
        });
    });

    it("ignores a CI running on another branch and shows the trunk's last result", () => {
        const ci: CiState = {
            runs: [
                ciRun("r2", "feature/3", "running", Now - 5_000),
                ciRun("r1", "develop", "failure", Now - 3_600_000, Now - 3_000_000),
            ],
            running: "r2",
            branches: [],
        };
        expect(trunkCiLine(ci, "develop", Now)).toMatchObject({ text: "failed · 50 minutes ago", tone: "failure" });
    });

    it("follows the trunk's head, as the status bar does on a checkout of it (#234)", () => {
        const head = (verdict: any) => [{ name: "develop", sha: "new", date: 0, verdict }];
        const older = ciRun("r1", "develop", "success", Now - 7_200_000, Now - 7_000_000);
        expect(trunkCiLine({ runs: [older], branches: head("missing") }, "develop", Now)).toMatchObject({
            text: "not run on the latest commit",
            tone: "neutral",
            title: "Last run, on s: passed · 2 hours ago",
        });
        // Same code under a new commit (a merge that changed nothing): the verdict on the code holds.
        expect(trunkCiLine({ runs: [older], branches: head("success") }, "develop", Now)).toMatchObject({
            text: "passed",
            tone: "success",
        });
        const current = { ...older, sha: "new" };
        expect(trunkCiLine({ runs: [current], branches: head("success") }, "develop", Now)).toMatchObject({
            text: "passed · 2 hours ago",
        });
    });

    it("falls back to the kept verdict, then to not run", () => {
        const verdict: CiState = { runs: [], branches: [{ name: "develop", sha: "s", date: 0, verdict: "success" }] };
        expect(trunkCiLine(verdict, "develop", Now)).toMatchObject({ text: "passed", tone: "success" });
        expect(trunkCiLine({ runs: [], branches: [] }, "develop", Now)).toMatchObject({
            text: "not run",
            tone: "neutral",
        });
        expect(trunkCiLine(null, "develop", Now).text).toBe("not run");
        expect(trunkCiLine(null, "", Now)).toBeNull();
    });

    it("shows the last local build's result and when", () => {
        const build = {
            id: "b1",
            dir: "/p",
            kind: "build",
            stepid: "gold",
            title: "Gold",
            command: "x",
            startedat: Now - 7_200_000,
            finishedat: Now - 7_000_000,
            state: "success",
            phases: [],
            commit: "0123456789",
        } as RunRecord;
        expect(lastBuildLine(build, Now)).toMatchObject({
            label: "Gold",
            text: "succeeded · 2 hours ago",
            tone: "success",
            title: "Commit 0123456",
        });
        expect(
            lastBuildLine({ ...build, state: "running", finishedat: 0, startedat: Now - 65_000 }, Now)
        ).toMatchObject({
            text: "running · 1:05",
            tone: "running",
        });
        expect(lastBuildLine({ ...build, state: "failure" }, Now).tone).toBe("failure");
        expect(lastBuildLine(null, Now)).toMatchObject({ label: "No local build yet", tone: "neutral" });
    });
});

// #2188: what runs is a row of the "In progress" band, and Now keeps one flat line for each thing.
describe("the Now card's flat lines (#2188)", () => {
    const build = {
        id: "b1",
        dir: "/p",
        kind: "build",
        stepid: "gold",
        title: "Gold",
        command: "x",
        startedat: Now - 700_000,
        finishedat: Now - 660_000,
        state: "success",
        phases: [],
    } as RunRecord;

    it("says a build in the band is running, see above, whatever its elapsed time", () => {
        expect(buildNowLine({ ...build, state: "running", finishedat: 0 }, true, Now)).toEqual({
            label: "Gold",
            text: "running, see above",
            tone: "running",
        });
        expect(buildNowLine({ ...build, state: "failure" }, true, Now)).toMatchObject({
            text: "failed, see above",
            tone: "failure",
        });
    });

    it("says a build that left the band as it ended, a minute or more ago", () => {
        expect(buildNowLine(build, false, Now)).toMatchObject({ text: "succeeded · 11 minutes ago", tone: "success" });
        expect(buildNowLine(null, false, Now)).toMatchObject({ label: "No local build yet", tone: "neutral" });
    });

    const tag = (name: string, date: string) => ({ name, sha: "s", date, notes: null, notesInternal: null });
    const state = (lastRc: any, lastPublic: any) => ({ lastRc, lastPublic }) as any;

    it("says the release in the band is running, see above", () => {
        expect(releaseNowLine(state(null, null), { tag: "v1.0.0-12" }, Now)).toEqual({
            label: "Release v1.0.0-12",
            text: "running, see above",
            tone: "running",
        });
    });

    it("says a release that failed is failed, see above", () => {
        expect(releaseNowLine(state(null, null), { tag: "v1.0.0-12", failed: true }, Now)).toEqual({
            label: "Release v1.0.0-12",
            text: "failed, see above",
            tone: "failure",
        });
    });

    const ghRelease = (tagName: string, publishedAt: string, isDraft = false) =>
        ({
            tagName,
            name: tagName,
            isDraft,
            isPrerelease: false,
            isLatest: false,
            publishedAt,
            createdAt: publishedAt,
        }) as any;

    it("says when the latest release was published, a candidate or a public one, once its GitHub release exists", () => {
        const rc = tag("v1.0.0-12", new Date(Now - 4 * 60_000).toISOString());
        const pub = tag("v0.9.0", new Date(Now - 5 * 86_400_000).toISOString());
        const releases = [ghRelease("v1.0.0-12", rc.date), ghRelease("v0.9.0", pub.date)];
        expect(releaseNowLine(state(rc, pub), null, Now, releases)).toMatchObject({
            label: "Release v1.0.0-12",
            text: "published 4 minutes ago",
            tone: "success",
        });
        expect(releaseNowLine(state(null, pub), null, Now, releases)).toMatchObject({
            label: "Release v0.9.0",
            text: "published 5 days ago",
        });
        expect(releaseNowLine(state(pub, rc), null, Now, releases).label).toBe("Release v1.0.0-12");
    });

    // #2368: v1.0.0-12's build failed, so GitHub has no release of it; the tag alone never says published.
    it("says tag pushed while the tag has no GitHub release, or the releases were not read", () => {
        const rc = tag("v1.0.0-12", new Date(Now - 2 * 3_600_000).toISOString());
        const older = [ghRelease("v1.0.0-11", new Date(Now - 86_400_000).toISOString())];
        expect(releaseNowLine(state(rc, null), null, Now, older)).toMatchObject({
            label: "Release v1.0.0-12",
            text: "tag pushed 2 hours ago",
            tone: "neutral",
        });
        expect(releaseNowLine(state(rc, null), null, Now)).toMatchObject({ text: "tag pushed 2 hours ago" });
        expect(releaseNowLine(state(rc, null), null, Now, [ghRelease("v1.0.0-12", "", true)])).toMatchObject({
            text: "draft release, not published yet",
            tone: "neutral",
        });
    });

    it("says where the release in the band is: building, failed or published", () => {
        expect(releaseNowLine(state(null, null), { tag: "v1.0.0-12", building: true }, Now).text).toBe(
            "building, see above"
        );
        expect(releaseNowLine(state(null, null), { tag: "v1.0.0-12", published: true }, Now).text).toBe(
            "published, see above"
        );
        const phases = (build: string, publish: string) =>
            [
                { id: "prepare", status: "done" },
                { id: "cut", status: "done" },
                { id: "build", status: build },
                { id: "publish", status: publish },
                { id: "back", status: "todo" },
            ] as any;
        expect(runningRelease({ tag: "v1.0.0-12", current: "build", phases: phases("failed", "todo") })).toEqual({
            tag: "v1.0.0-12",
            failed: true,
            building: true,
            published: false,
        });
        expect(runningRelease({ tag: "v1.0.0-12", current: "back", phases: phases("done", "done") })).toMatchObject({
            failed: false,
            building: false,
            published: true,
        });
    });

    it("has no release line for a project that never released", () => {
        expect(releaseNowLine(state(null, null), null, Now)).toBeNull();
        expect(releaseNowLine(null, null, Now)).toBeNull();
    });

    it("lists Project steps only when the pipeline declares a step in the overview section", () => {
        const pipeline = (section: string) => ({ steps: [{ id: "s", section }] }) as any;
        expect(hasOverviewSteps(pipeline("timeline"))).toBe(true);
        expect(hasOverviewSteps(pipeline("cd"))).toBe(false);
        expect(hasOverviewSteps({ steps: [] } as any)).toBe(false);
        expect(hasOverviewSteps(null)).toBe(false);
    });
});

// #967 (TC-MC-041): the developer's screenshot, an agent on develop with four background sub-agents in their own
// worktrees. The Now card lists them under the agent as the companion does.
describe("the Now card's sub-agents", () => {
    const sub = (ticket: number, description: string, branch: string, started: number): CompanionSubagent => ({
        id: `call-${ticket}`,
        description,
        kind: "general-purpose",
        branch,
        ticket,
        complexity: "medium",
        background: true,
        state: "running",
        started,
    });
    const view = {
        blockid: "b",
        agentname: "Claude Code",
        subagents: [
            sub(963, "#963 Reviews Launch", "feature/963-reviews-launch", Now - 4000),
            sub(962, "#962 browser test context", "feature/962-browser-test-context", Now - 3000),
            sub(961, "#961 status bar detached", "fix/961-status-bar-detached-head", Now - 2000),
            sub(960, "#960 merged PR history", "feature/960-merged-history", Now - 1000),
            { ...sub(959, "#959 done", "feature/959-x", Now - 9000), state: "done" as const },
        ],
    } as CompanionView;
    const agent = { blockid: "b", agent: "claude", state: "working" } as AgentStateInfo;

    it("shows the first three running sub-agents with their ticket and branch, the rest behind +N", () => {
        const shown = nowSubagents(view, agent, false, Now);
        expect(shown.rows.map((r) => [r.name, r.ticket, r.branch, r.stateLabel])).toEqual([
            ["#960 merged PR history", "#960", "feature/960-merged-history", "running"],
            ["#961 status bar detached", "#961", "fix/961-status-bar-detached-head", "running"],
            ["#962 browser test context", "#962", "feature/962-browser-test-context", "running"],
        ]);
        expect(shown.hidden).toBe(1);
        expect(shown.moreLabel).toBe("+1 sub-agent");
        const all = nowSubagents(view, agent, true, Now);
        expect(all.rows.map((r) => r.ticket)).toEqual(["#960", "#961", "#962", "#963"]);
        expect(all.hidden).toBe(0);
    });

    it("lists nothing without a companion view or once the agent exited", () => {
        expect(nowSubagents(null, agent, false, Now).rows).toEqual([]);
        expect(nowSubagents({ ...view, ended: true }, agent, false, Now).rows).toEqual([]);
    });

    it("speaks French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            const shown = nowSubagents(
                { ...view, subagents: [...view.subagents, sub(958, "#958", "", Now)] },
                agent,
                false,
                Now
            );
            expect(shown.moreLabel).toBe("+2 sous-agents");
            expect(shown.rows[0].stateLabel).not.toBe("running");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });
});
