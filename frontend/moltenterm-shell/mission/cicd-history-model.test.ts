// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the CI/CD panel's History tab computes (#2699, epic #2693): the three sources turned into rows of the live answer, the
// filters, the days the runs are grouped by, what can be done with a run, the trunk and release CI and the scheduled workflows.
// The words are the interface's (English here). Dates are built from the machine's own calendar, so the days hold in any zone.

import { describe, expect, it } from "vitest";
import type { BranchCiAnswer, BranchCiRun } from "./branch-ci";
import type { CiRunRecord, CiState } from "./ci-model";
import {
    ciHistoryRun,
    ciPipelineFact,
    dayLabel,
    filterHistory,
    githubHistoryRun,
    githubRunState,
    groupByDay,
    hasUnknownDuration,
    historyCanRerun,
    historyEmptyKey,
    historyGithubUrl,
    historyLogJob,
    historyRunForSha,
    historyRuns,
    historyTimeText,
    localHistoryRun,
    reusedJobs,
    reusedText,
    runAt,
    scheduledLines,
    trunkBranches,
    trunkContext,
    trunkPhases,
} from "./cicd-history-model";
import { describeCron, type WorkflowRun } from "./github";
import type { MissionGithub, PipelineReport, RunRecord } from "./mission-model";

const Min = 60_000;
const Hour = 60 * Min;
const at = (daysAgo: number, hour: number, minute = 0) => new Date(2026, 11, 1 - daysAgo, hour, minute).getTime();
const Now = at(0, 12);

function ciRun(id: string, over: Partial<CiRunRecord> = {}): CiRunRecord {
    return {
        id,
        dir: "/p",
        sha: "9f8e7d6aaaa",
        tree: "tree1234aaaa",
        branch: "develop",
        startedat: at(0, 9),
        finishedat: at(0, 9, 6),
        status: "success",
        jobs: [
            {
                name: "lint",
                title: "Lint",
                lane: "checks",
                status: "success",
                startedat: at(0, 9),
                finishedat: at(0, 9, 1),
            },
            {
                name: "vitest",
                title: "Vitest",
                lane: "front",
                status: "success",
                startedat: at(0, 9),
                finishedat: at(0, 9, 5),
            },
        ],
        ...over,
    };
}

function runRecord(id: string, over: Partial<RunRecord> = {}): RunRecord {
    return {
        id,
        dir: "/p",
        kind: "build",
        stepid: "gold",
        title: "Build gold",
        command: "npm run gold",
        startedat: at(2, 15),
        finishedat: at(2, 15, 9),
        state: "success",
        phases: [],
        commit: "7a6b5c4aaaa",
        logsize: 0,
        ...over,
    };
}

function ghRun(id: number, over: Partial<WorkflowRun> = {}): WorkflowRun {
    return {
        databaseId: id,
        workflowName: "CI",
        event: "push",
        status: "completed",
        conclusion: "success",
        headBranch: "develop",
        headSha: "9f8e7d6aaaa",
        displayTitle: "fix(#1): a thing",
        createdAt: new Date(at(1, 10)).toISOString(),
        updatedAt: new Date(at(1, 10, 9)).toISOString(),
        url: `https://github.com/acme/orbit/actions/runs/${id}`,
        ...over,
    };
}

describe("a run of the local CI as a row of the live answer", () => {
    it("takes the branch, the code, the times and a segment per job, lane and title kept", () => {
        const run = ciHistoryRun(ciRun("20261201-1"));
        expect(run).toMatchObject({
            id: "ci:20261201-1",
            source: "ci",
            place: "local",
            ref: "20261201-1",
            state: "success",
            branch: "develop",
            sha: "9f8e7d6aaaa",
            tree: "tree1234aaaa",
            cancel: false,
        });
        expect(run.steps.map((s) => [s.id, s.name, s.lane, s.status])).toEqual([
            ["lint", "Lint", "checks", "done"],
            ["vitest", "Vitest", "front", "done"],
        ]);
        expect(run.failure).toBeUndefined();
    });

    it("says which job failed, and the run's own error", () => {
        const run = ciHistoryRun(
            ciRun("r2", {
                status: "failure",
                error: "pnpm install failed",
                jobs: [
                    { name: "lint", status: "success" },
                    { name: "vitest", title: "Vitest", status: "failure" },
                ],
            })
        );
        expect(run.state).toBe("failure");
        expect(run.failure).toMatchObject({ step: "Vitest", detail: "pnpm install failed" });
        expect(run.steps.map((s) => s.status)).toEqual(["done", "failed"]);
    });

    it("keeps an interrupted job failed and a cancelled one not run, each with its word", () => {
        const run = ciHistoryRun(
            ciRun("r3", {
                status: "interrupted",
                jobs: [
                    { name: "a", status: "interrupted" },
                    { name: "b", status: "cancelled" },
                    { name: "c", status: "queued" },
                    { name: "d", status: "running" },
                ],
            })
        );
        expect(run.state).toBe("interrupted");
        expect(run.steps.map((s) => [s.status, s.conclusion])).toEqual([
            ["failed", "interrupted"],
            ["todo", "cancelled"],
            ["todo", undefined],
            ["running", undefined],
        ]);
    });

    // #2988: a job green already on the same tree is done without running, and says the commit it was reused from.
    it("tells the jobs reused from the same tree, grouped by the commit they passed on", () => {
        const run = ciHistoryRun(
            ciRun("r6", {
                status: "success",
                sha: "ccccccc333",
                jobs: [
                    { name: "lint", status: "success", reused: true, reusedfrom: "aaaaaaa111" },
                    { name: "go", title: "Go tests", status: "success" },
                    { name: "unit", status: "success", reused: true, reusedfrom: "aaaaaaa111" },
                    { name: "e2e", status: "success", reused: true },
                    { name: "web", status: "success", reused: true, reusedfrom: "ccccccc333" },
                ],
            })
        );
        expect(run.steps.map((s) => [s.status, s.conclusion, s.reusedfrom])).toEqual([
            ["done", "reused", "aaaaaaa111"],
            ["done", undefined, undefined],
            ["done", "reused", "aaaaaaa111"],
            ["done", "reused", undefined],
            ["done", "reused", "ccccccc333"],
        ]);
        const groups = reusedJobs(run.steps);
        expect(groups).toEqual([
            { sha: "aaaaaaa111", jobs: ["lint", "unit"] },
            { sha: "", jobs: ["e2e"] },
            { sha: "ccccccc333", jobs: ["web"] },
        ]);
        // Another commit is named; an older verdict that kept none names none; this very commit says so.
        expect(groups.map((g) => reusedText(g, run.sha))).toEqual([
            "Not run again, same tree as aaaaaaa: lint, unit",
            "Not run again, green on the same tree: e2e",
            "Not run again, already green on this commit: web",
        ]);
        expect(reusedJobs(ciHistoryRun(ciRun("r7", {})).steps)).toEqual([]);
    });

    it("names the branch a detached run is at when only one is", () => {
        expect(ciHistoryRun(ciRun("r4", { branch: undefined, detached: true, heads: ["develop"] })).branch).toBe(
            "develop"
        );
        expect(
            ciHistoryRun(ciRun("r5", { branch: undefined, detached: true, heads: ["a", "b"] })).branch
        ).toBeUndefined();
    });

    it("lets a run that goes be cancelled and a queued one wait", () => {
        expect(ciHistoryRun(ciRun("r6", { status: "running", finishedat: undefined })).cancel).toBe(true);
        expect(ciHistoryRun(ciRun("r7", { status: "queued" })).state).toBe("queued");
    });
});

describe("a run of this computer's commands as a row of the live answer", () => {
    it("takes its title, its commit and its source by the kind of run", () => {
        const build = localHistoryRun(runRecord("b1"));
        expect(build).toMatchObject({
            id: "run:b1",
            source: "build",
            place: "local",
            name: "Build gold",
            sha: "7a6b5c4aaaa",
        });
        expect(localHistoryRun(runRecord("s1", { kind: "step", stepid: "deploy", title: "" })).name).toBe("deploy");
        expect(localHistoryRun(runRecord("s2", { kind: "step" })).source).toBe("step");
        expect(localHistoryRun(runRecord("y1", { kind: "sync" })).source).toBe("sync");
        expect(localHistoryRun(runRecord("l1", { kind: "release" })).source).toBe("release");
        expect(localHistoryRun(runRecord("o1", { kind: "other" })).source).toBe("step");
    });

    it("says a lost run was interrupted and why a stopped one stopped", () => {
        expect(localHistoryRun(runRecord("b2", { state: "lost" })).state).toBe("interrupted");
        expect(localHistoryRun(runRecord("b3", { state: "cancelled" })).state).toBe("cancelled");
        const stopped = localHistoryRun(runRecord("b4", { state: "failure", stopped: "time limit" }));
        expect(stopped.failure).toMatchObject({ detail: "time limit" });
        expect(localHistoryRun(runRecord("b5", { state: "success", stopped: "x" })).failure).toBeUndefined();
    });
});

describe("a GitHub run as a row of the live answer", () => {
    it("says its state in the words of every source", () => {
        const states: [string, string, string][] = [
            ["completed", "success", "success"],
            ["completed", "failure", "failure"],
            ["completed", "timed_out", "failure"],
            ["completed", "startup_failure", "failure"],
            ["completed", "cancelled", "cancelled"],
            ["completed", "skipped", "neutral"],
            ["completed", "neutral", "neutral"],
            ["completed", "action_required", "waiting"],
            ["in_progress", "", "running"],
            ["queued", "", "queued"],
            ["requested", "", "queued"],
            ["pending", "", "queued"],
            ["waiting", "", "waiting"],
            ["action_required", "", "waiting"],
            ["something_new", "", "queued"],
        ];
        for (const [status, conclusion, state] of states) {
            expect(githubRunState(status, conclusion), `${status}/${conclusion}`).toBe(state);
        }
        expect(githubRunState("COMPLETED", "SUCCESS")).toBe("success");
    });

    it("starts when it was created and ends when it was last updated, a run that goes having no end", () => {
        const done = githubHistoryRun(ghRun(10));
        expect(done).toMatchObject({
            id: "gh:10",
            ref: "10",
            place: "github",
            name: "CI",
            branch: "develop",
            event: "push",
        });
        expect(done.startedat).toBe(at(1, 10));
        expect(done.finishedat).toBe(at(1, 10, 9));
        const going = githubHistoryRun(ghRun(11, { status: "in_progress", conclusion: "" }));
        expect(going.state).toBe("running");
        expect(going.finishedat).toBeUndefined();
    });

    it("can run again its failed jobs when it failed, and the whole run otherwise", () => {
        expect(githubHistoryRun(ghRun(12, { conclusion: "failure" })).rerun).toEqual({ runid: 12, failed: true });
        expect(githubHistoryRun(ghRun(13)).rerun).toEqual({ runid: 13, failed: false });
    });
});

describe("the history: every run the panel knows, the newest first", () => {
    const ci: CiState = {
        runs: [ciRun("c1"), ciRun("c0", { startedat: at(3, 17), finishedat: at(3, 17, 2) })],
        branches: [],
    };
    const runs = [runRecord("b1")];
    const github = {
        state: "ok",
        runs: [
            ghRun(5),
            ghRun(4, { createdAt: new Date(at(0, 3)).toISOString(), updatedAt: new Date(at(0, 3, 23)).toISOString() }),
        ],
        workflows: [],
    } as MissionGithub;

    it("merges the local CI, this computer's runs and GitHub's, by when each ended", () => {
        expect(historyRuns(ci, runs, github).map((r) => r.id)).toEqual(["ci:c1", "gh:4", "gh:5", "run:b1", "ci:c0"]);
    });

    it("keeps a stable order for two runs that ended together, by id", () => {
        const same = { runs: [ciRun("a"), ciRun("b")], branches: [] } as CiState;
        expect(historyRuns(same, [], null).map((r) => r.id)).toEqual(["ci:b", "ci:a"]);
    });

    it("is empty before anything is read", () => {
        expect(historyRuns(null, null, null)).toEqual([]);
    });

    it("stands a run where it ended, else where it started", () => {
        expect(runAt(ciHistoryRun(ciRun("x")))).toBe(at(0, 9, 6));
        expect(runAt(ciHistoryRun(ciRun("y", { status: "running", finishedat: undefined })))).toBe(at(0, 9));
    });
});

describe("the local CI's run of a commit, which the header's CI verdict is about (#2740)", () => {
    const Sha = "3f9c2a1d5e7b8c04a6f1d2e3b4c5d6e7f8091a2b";
    const ci: CiState = {
        runs: [
            ciRun("old", { sha: Sha, status: "failure", startedat: at(1, 11), finishedat: at(1, 11, 6) }),
            ciRun("new", { sha: Sha, startedat: at(0, 9), finishedat: at(0, 9, 6) }),
            ciRun("other", { sha: "b81e07d00000000", startedat: at(0, 10), finishedat: at(0, 10, 6) }),
        ],
        branches: [],
    };
    const github = {
        state: "ok",
        runs: [ghRun(7, { headSha: Sha, createdAt: new Date(at(0, 11)).toISOString() })],
        workflows: [],
    } as MissionGithub;
    const history = historyRuns(ci, [runRecord("b1", { commit: Sha })], github);

    it("is the newest run of the local CI on that commit", () => {
        expect(historyRunForSha(history, Sha).id).toBe("ci:new");
        expect(historyRunForSha([...history].reverse(), Sha).id).toBe("ci:new");
    });

    it("leaves GitHub's runs and this computer's builds of the same commit to themselves", () => {
        expect(
            historyRunForSha(
                history.filter((r) => r.source !== "ci"),
                Sha
            )
        ).toBeNull();
    });

    it("takes a short sha for the commit it begins, from seven characters", () => {
        expect(historyRunForSha(history, "3f9c2a1").id).toBe("ci:new");
        expect(historyRunForSha(history, Sha.slice(0, 12)).id).toBe("ci:new");
        expect(historyRunForSha(history, "3f9c2a")).toBeNull();
    });

    it("is null when the CI has not run on the commit, or when there is no commit", () => {
        expect(historyRunForSha(history, "0123456789abcdef")).toBeNull();
        expect(historyRunForSha(history, "")).toBeNull();
        expect(historyRunForSha(history, undefined)).toBeNull();
        expect(historyRunForSha(null, Sha)).toBeNull();
    });

    it("never takes a run with no commit for the commit asked", () => {
        const bare = historyRuns({ runs: [ciRun("x", { sha: "" })], branches: [] }, [], null);
        expect(historyRunForSha(bare, "")).toBeNull();
        expect(historyRunForSha(bare, Sha)).toBeNull();
    });
});

describe("the filters", () => {
    const all = historyRuns(
        {
            runs: [ciRun("ok"), ciRun("red", { status: "failure" }), ciRun("cut", { status: "interrupted" })],
            branches: [],
        },
        [runRecord("b1")],
        {
            state: "ok",
            workflows: [],
            runs: [ghRun(1), ghRun(2, { conclusion: "failure" }), ghRun(3, { conclusion: "cancelled" })],
        } as MissionGithub
    );

    it("show everything, this computer's runs, GitHub's runs, or what failed", () => {
        expect(filterHistory(all, "all")).toHaveLength(7);
        expect(
            filterHistory(all, "local")
                .map((r) => r.id)
                .sort()
        ).toEqual(["ci:cut", "ci:ok", "ci:red", "run:b1"]);
        expect(
            filterHistory(all, "github")
                .map((r) => r.id)
                .sort()
        ).toEqual(["gh:1", "gh:2", "gh:3"]);
    });

    it("count a failed and an interrupted run as failures, a cancelled one not", () => {
        expect(
            filterHistory(all, "failed")
                .map((r) => r.id)
                .sort()
        ).toEqual(["ci:cut", "ci:red", "gh:2"]);
    });
});

describe("the days the runs are grouped by", () => {
    it("write today and yesterday in the language's own words, then the weekday and the date", () => {
        expect(dayLabel(at(0, 0), Now)).toBe("today");
        expect(dayLabel(at(1, 0), Now)).toBe("yesterday");
        expect(dayLabel(at(2, 0), Now)).toContain("29 November");
        expect(dayLabel(at(2, 0), Now)).not.toContain("2026");
    });

    it("say the year of a day of another year", () => {
        expect(dayLabel(new Date(2025, 11, 31).getTime(), Now)).toContain("2025");
    });

    it("keep the runs of a day together and the newest day first, each run in its order", () => {
        const sorted = historyRuns(
            { runs: [ciRun("c1"), ciRun("c2", { startedat: at(0, 8), finishedat: at(0, 8, 5) })], branches: [] },
            [runRecord("b1"), runRecord("b2", { startedat: at(2, 9), finishedat: at(2, 9, 4) })],
            { state: "ok", workflows: [], runs: [ghRun(7)] } as MissionGithub
        );
        const days = groupByDay(sorted, Now);
        expect(days.map((d) => [d.label, d.runs.map((r) => r.id)])).toEqual([
            ["today", ["ci:c1", "ci:c2"]],
            ["yesterday", ["gh:7"]],
            [dayLabel(at(2, 0), Now), ["run:b1", "run:b2"]],
        ]);
    });

    it("cut the day at the machine's midnight", () => {
        const late = ciHistoryRun(ciRun("late", { startedat: at(1, 23, 59), finishedat: at(1, 23, 59) }));
        const early = ciHistoryRun(ciRun("early", { startedat: at(0, 0, 1), finishedat: at(0, 0, 1) }));
        expect(groupByDay([early, late], Now).map((d) => d.runs.map((r) => r.ref))).toEqual([["early"], ["late"]]);
    });

    it("hold no day for no run", () => {
        expect(groupByDay([], Now)).toEqual([]);
        expect(groupByDay(null, Now)).toEqual([]);
    });
});

describe("what an empty list says", () => {
    it("explains this computer's runs with the pipeline, and the others with a plain sentence", () => {
        expect(historyEmptyKey("local", "none")).toBe("mc.cicd.connectFirst");
        expect(historyEmptyKey("local", "nojob")).toBe("mc.cicd.noJob");
        expect(historyEmptyKey("local", "ready")).toBe("mc.cicd.history.empty.local");
        expect(historyEmptyKey("local", "unknown")).toBe("mc.cicd.history.empty.local");
        expect(historyEmptyKey("github", "ready")).toBe("mc.cicd.history.empty.github");
        expect(historyEmptyKey("failed", "none")).toBe("mc.cicd.history.empty.failed");
        expect(historyEmptyKey("all", "nojob")).toBe("mc.cicd.history.empty.all");
    });

    it("reads the pipeline's fact for the local CI", () => {
        const report = (over: Partial<PipelineReport>) =>
            ({
                valid: true,
                present: true,
                pipeline: { ci: { jobs: [{ name: "a", run: "x" }] } },
                ...over,
            }) as PipelineReport;
        expect(ciPipelineFact(null)).toBe("unknown");
        expect(ciPipelineFact(report({ valid: false }))).toBe("none");
        expect(ciPipelineFact(report({ pipeline: undefined }))).toBe("none");
        expect(ciPipelineFact(report({ pipeline: { ci: { jobs: [] } } as PipelineReport["pipeline"] }))).toBe("nojob");
        expect(ciPipelineFact(report({ pipeline: {} as PipelineReport["pipeline"] }))).toBe("nojob");
        expect(ciPipelineFact(report({}))).toBe("ready");
    });
});

describe("what can be done with a run", () => {
    it("runs the local CI again on its branch, one run at a time", () => {
        const done = ciHistoryRun(ciRun("a"));
        expect(historyCanRerun(done, false)).toBe(true);
        expect(historyCanRerun(done, true)).toBe(false);
        expect(historyCanRerun({ ...done, branch: undefined }, false)).toBe(false);
        expect(historyCanRerun(ciHistoryRun(ciRun("b", { status: "running" })), false)).toBe(false);
    });

    it("runs a GitHub run again once it is over, and leaves this computer's other runs to the project's menus", () => {
        expect(historyCanRerun(githubHistoryRun(ghRun(1)), false)).toBe(true);
        expect(historyCanRerun(githubHistoryRun(ghRun(2, { status: "in_progress", conclusion: "" })), false)).toBe(
            false
        );
        expect(historyCanRerun(githubHistoryRun(ghRun(3, { status: "queued", conclusion: "" })), false)).toBe(false);
        expect(historyCanRerun(localHistoryRun(runRecord("b")), false)).toBe(false);
    });

    it("finds a run on GitHub: its page, or its commit for a run of this computer", () => {
        const repo = "https://github.com/acme/orbit";
        expect(historyGithubUrl(githubHistoryRun(ghRun(9)), repo)).toBe("https://github.com/acme/orbit/actions/runs/9");
        expect(historyGithubUrl(ciHistoryRun(ciRun("a")), repo)).toBe(`${repo}/commit/9f8e7d6aaaa`);
        expect(historyGithubUrl(ciHistoryRun(ciRun("a")), "")).toBe("");
        expect(historyGithubUrl(ciHistoryRun(ciRun("a", { sha: "" })), repo)).toBe("");
    });

    it("picks the job whose log goes beside a run's steps: the one chosen, the run's error, a failed job, the running one, the first", () => {
        const jobs = [
            { name: "a", status: "success" as const },
            { name: "b", status: "failure" as const },
            { name: "c", status: "running" as const },
        ];
        const run = ciHistoryRun(ciRun("a", { status: "failure", jobs }));
        expect(historyLogJob(run, "c")).toBe("c");
        expect(historyLogJob(run, "prepare")).toBe("prepare");
        expect(historyLogJob(run, "nope")).toBe("b");
        expect(historyLogJob(run, null)).toBe("b");
        expect(historyLogJob(ciHistoryRun(ciRun("a", { error: "boom", jobs })), null)).toBe("prepare");
        expect(
            historyLogJob(
                ciHistoryRun(
                    ciRun("a", {
                        jobs: [
                            { name: "a", status: "running" },
                            { name: "b", status: "queued" },
                        ],
                    })
                ),
                null
            )
        ).toBe("a");
        expect(
            historyLogJob(
                ciHistoryRun(
                    ciRun("a", {
                        jobs: [
                            { name: "x", status: "success" },
                            { name: "y", status: "success" },
                        ],
                    })
                ),
                null
            )
        ).toBe("x");
        expect(historyLogJob(ciHistoryRun(ciRun("a", { jobs: [] })), null)).toBe("prepare");
    });
});

describe("how long a run took", () => {
    it("is unknown, never 0 s, for a finished run that took no time or whose times are missing (FR-SHELL-100)", () => {
        const flat = githubHistoryRun(ghRun(1, { updatedAt: new Date(at(1, 10)).toISOString() }));
        expect(hasUnknownDuration(flat)).toBe(true);
        expect(historyTimeText(flat, Now, undefined, undefined)).toBe("unknown");
        const noTimes = githubHistoryRun(ghRun(2, { createdAt: "", updatedAt: "" }));
        expect(hasUnknownDuration(noTimes)).toBe(true);
        expect(hasUnknownDuration(githubHistoryRun(ghRun(3)))).toBe(false);
        expect(historyTimeText(githubHistoryRun(ghRun(3)), Now, undefined, undefined)).toBeUndefined();
    });

    it("leaves the clock to a run that goes, and says how a run that waits waits", () => {
        const going = githubHistoryRun(ghRun(4, { status: "in_progress", conclusion: "" }));
        expect(hasUnknownDuration(going)).toBe(false);
        expect(historyTimeText(going, Now, undefined, undefined)).toBeUndefined();
        expect(
            historyTimeText(githubHistoryRun(ghRun(5, { status: "queued", conclusion: "" })), Now, undefined, "queued")
        ).toBe("queued");
    });
});

function branchRun(id: number, over: Partial<BranchCiRun> = {}): BranchCiRun {
    return {
        databaseId: id,
        workflowName: "CI",
        event: "push",
        status: "completed",
        conclusion: "success",
        headBranch: "develop",
        headSha: "abc1234def",
        displayTitle: "fix(#799): codex terminals",
        createdAt: "2026-12-01T10:00:00Z",
        updatedAt: "2026-12-01T10:09:00Z",
        startedAt: "2026-12-01T10:00:00Z",
        url: `https://github.com/acme/orbit/actions/runs/${id}`,
        attempt: 1,
        ci: { state: "success", success: 1, failure: 0, pending: 0 },
        jobs: [],
        ...over,
    };
}

describe("the trunk and release branches' latest CI", () => {
    const answer: BranchCiAnswer = {
        dir: "/p",
        state: "ok",
        branches: [
            {
                branch: "develop",
                roles: ["trunk"],
                runs: [
                    branchRun(30, {
                        status: "in_progress",
                        conclusion: "",
                        usualms: 9 * Min,
                        awaitedby: "v1.0.0-4",
                        jobs: [
                            {
                                name: "Lint",
                                state: "success",
                                status: "completed",
                                startedat: "2026-12-01T10:00:00Z",
                                completedat: "2026-12-01T10:02:00Z",
                                usualms: 3 * Min,
                            },
                            {
                                name: "Perf budgets",
                                state: "pending",
                                status: "in_progress",
                                startedat: "2026-12-01T10:01:00Z",
                                usualms: 8 * Min,
                            },
                            { name: "Package", state: "pending", status: "queued" },
                        ],
                    }),
                ],
            },
            {
                branch: "main",
                roles: ["release"],
                runs: [
                    branchRun(40, {
                        conclusion: "failure",
                        jobs: [
                            {
                                name: "Backend tests",
                                state: "failure",
                                status: "completed",
                                startedat: "2026-12-01T10:00:00Z",
                                completedat: "2026-12-01T10:09:00Z",
                                failedsteps: ["go test"],
                            },
                        ],
                    }),
                ],
            },
            { branch: "rc-1.0", roles: ["release"], runs: [], error: "branch not found" },
        ],
    };
    const NowTrunk = Date.parse("2026-12-01T10:04:30Z");

    it("is a row of the live answer per run, each branch with its roles, its error or its runs", () => {
        const branches = trunkBranches(answer);
        expect(branches.map((b) => [b.branch, b.roles, b.lines.length, b.error])).toEqual([
            ["develop", ["trunk"], 1, undefined],
            ["main", ["release"], 1, undefined],
            ["rc-1.0", ["release"], 0, "branch not found"],
        ]);
        const [running] = branches[0].lines;
        expect(running.run).toMatchObject({
            id: "gh:30:1",
            state: "running",
            name: "CI",
            branch: "develop",
            usualms: 9 * Min,
        });
        expect(branches[1].lines[0].run).toMatchObject({ state: "failure", failure: { step: "Backend tests" } });
        expect(trunkBranches(null)).toEqual([]);
    });

    it("says under a run's name its commit, how long it usually takes and the release that waits for it", () => {
        const [running] = trunkBranches(answer)[0].lines;
        expect(trunkContext(running)).toBe(
            "fix(#799): codex terminals · usually ~9 min 00 · Awaited by the release v1.0.0-4"
        );
        const [failed] = trunkBranches(answer)[1].lines;
        expect(trunkContext(failed)).toBe("fix(#799): codex terminals");
    });

    it("unfolds a run's jobs as steps: a running job against its usual time, a finished one's time, the steps that failed", () => {
        const [running] = trunkBranches(answer)[0].lines;
        const phases = trunkPhases(running.branchRun, NowTrunk);
        expect(phases.map((p) => [p.label, p.status])).toEqual([
            ["Lint", "done"],
            ["Perf budgets", "running"],
            ["Package", "todo"],
        ]);
        expect(phases[0].progress).toBe("2 min 00 (usually ~3 min 00)");
        expect(phases[1].progress).toBe("3 min 30, usually ~8 min 00");
        expect(phases[2].progress).toBe("");
        const [failed] = trunkBranches(answer)[1].lines;
        const [job] = trunkPhases(failed.branchRun, NowTrunk);
        expect(job).toMatchObject({ status: "failed", current: true });
        expect(job.progress).toBe("9 min 00 · Failed: go test");
    });

    it("never says a finished job took 0 s: its time is unknown (FR-SHELL-100)", () => {
        const [job] = trunkPhases(
            branchRun(50, {
                jobs: [{ name: "x", state: "success", status: "completed", startedat: "0001-01-01T00:00:00Z" }],
            }),
            NowTrunk
        );
        expect(job.progress).toBe("Unknown duration");
    });

    it("takes the span of a finished run's jobs for its time when its own times are missing", () => {
        const flat = branchRun(60, {
            updatedAt: "2026-12-01T10:00:00Z",
            startedAt: "",
            jobs: [
                {
                    name: "x",
                    state: "success",
                    status: "completed",
                    startedat: "2026-12-01T10:00:00Z",
                    completedat: "2026-12-01T10:07:00Z",
                },
            ],
        });
        const [line] = trunkBranches({
            dir: "/p",
            branches: [{ branch: "develop", roles: ["trunk"], runs: [flat] }],
        })[0].lines;
        expect(historyTimeText(line.run, NowTrunk, line, undefined)).toBe("7 min 00");
        const bare = { ...line, branchRun: { ...flat, jobs: [] } };
        expect(historyTimeText(bare.run, NowTrunk, bare, undefined)).toBe("unknown");
    });
});

describe("the scheduled workflows", () => {
    const nightly = "name: Nightly\non:\n  schedule:\n    - cron: '0 4 * * *'\n";

    it("list a file's workflow with its cron in words and its next three runs, soonest first", () => {
        const github = { state: "ok", runs: [], workflows: [{ name: "nightly.yml", text: nightly }] } as MissionGithub;
        const [line] = scheduledLines(github, new Date(Now));
        expect(line).toMatchObject({
            key: "nightly.yml",
            name: "Nightly",
            file: "nightly.yml",
            githubOnly: false,
            crons: ["0 4 * * *"],
        });
        // The words are the row's, when it is drawn: the model keeps the expression.
        expect(describeCron(line.crons[0])).toBe("every day at 04:00 UTC");
        // A cron is in UTC: the runs are 04:00 UTC, whatever the machine's zone says of them.
        expect(line.next.map((d) => [d.getUTCHours(), d.getUTCMinutes()])).toEqual([
            [4, 0],
            [4, 0],
            [4, 0],
        ]);
        expect(line.next.map((d) => d.getTime())).toEqual([...line.next.map((d) => d.getTime())].sort((a, b) => a - b));
        expect(line.next[0].getTime()).toBeGreaterThan(Now);
        expect(line.next[1].getTime() - line.next[0].getTime()).toBe(24 * Hour);
        expect(line.last).toBeUndefined();
    });

    it("carry the workflow's last scheduled run", () => {
        const last = ghRun(70, { workflowName: "Nightly", event: "schedule" });
        const github = {
            state: "ok",
            runs: [ghRun(71), last],
            workflows: [{ name: "nightly.yml", text: nightly }],
        } as MissionGithub;
        expect(scheduledLines(github, new Date(Now))[0].last).toBe(last);
    });

    it("say a workflow GitHub ran on a schedule that no local file declares, first", () => {
        const remote = ghRun(80, { workflowName: "Nightly e2e", event: "schedule" });
        const github = {
            state: "ok",
            runs: [remote],
            workflows: [{ name: "nightly.yml", text: nightly }],
        } as MissionGithub;
        const lines = scheduledLines(github, new Date(Now));
        expect(lines.map((l) => [l.key, l.githubOnly])).toEqual([
            ["github:Nightly e2e", true],
            ["nightly.yml", false],
        ]);
        expect(lines[0]).toMatchObject({ name: "Nightly e2e", next: [], last: remote });
    });

    it("hold nothing for a project with no schedule, or while GitHub is not read", () => {
        expect(scheduledLines({ state: "ok", runs: [], workflows: [] } as MissionGithub, new Date(Now))).toEqual([]);
        expect(scheduledLines(null, new Date(Now))).toEqual([]);
    });
});

describe("where each job of a finished run ran (#2984)", () => {
    const RunUrl = "https://github.com/acme/orbit/actions/runs/9154";

    function placed(over: Partial<CiRunRecord> = {}): CiRunRecord {
        return ciRun("20261201-7", {
            status: "failure",
            jobs: [
                { name: "lint", title: "Lint", status: "success", place: "local" },
                {
                    name: "vitest",
                    title: "Vitest",
                    status: "failure",
                    place: "remote",
                    why: "remote: this computer is loaded",
                    whytext: { code: "mission.ci.overflow.loaded" },
                    where: "github-actions run 9154",
                    url: RunUrl,
                    remote: [
                        { file: "ci.yml", name: "Frontend", runid: 9154, url: `${RunUrl}/job/7`, status: "failed" },
                    ],
                },
                { name: "gotest", title: "Go tests", status: "success", place: "local", back: true, why: "local: x" },
            ],
            ...over,
        });
    }

    it("keeps, per job, where it ran, why, the remote run and whether it came back", () => {
        const steps = ciHistoryRun(placed()).steps;
        expect(steps.map((s) => [s.id, s.place, s.back ?? false])).toEqual([
            ["lint", "local", false],
            ["vitest", "remote", false],
            ["gotest", "local", true],
        ]);
        expect(steps[1]).toMatchObject({
            why: "remote: this computer is loaded",
            where: "github-actions run 9154",
            url: RunUrl,
            remote: [{ name: "Frontend", runid: 9154 }],
        });
    });

    it("files a run with jobs on both sides under this computer and under GitHub", () => {
        const mixed = ciHistoryRun(placed());
        expect(filterHistory([mixed], "local")).toHaveLength(1);
        expect(filterHistory([mixed], "github")).toHaveLength(1);
    });

    it("files a run that handed every job over under GitHub only, and a run that kept every job here under this computer", () => {
        const away = ciHistoryRun(
            placed({ jobs: [{ name: "vitest", status: "success", place: "remote", remote: [] }] })
        );
        const kept = ciHistoryRun(placed({ jobs: [{ name: "lint", status: "success", place: "local" }] }));
        expect(filterHistory([away], "local")).toHaveLength(0);
        expect(filterHistory([away], "github")).toHaveLength(1);
        expect(filterHistory([kept], "local")).toHaveLength(1);
        expect(filterHistory([kept], "github")).toHaveLength(0);
    });

    it("files a run from before the place was kept, and a GitHub run, as it was", () => {
        const old = ciHistoryRun(ciRun("20261130-1"));
        const github = githubHistoryRun(ghRun(7));
        expect(filterHistory([old, github], "local")).toEqual([old]);
        expect(filterHistory([old, github], "github")).toEqual([github]);
    });
});
