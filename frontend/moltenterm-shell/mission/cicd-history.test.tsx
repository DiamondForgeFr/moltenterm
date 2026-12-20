// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The History tab of the CI/CD panel (#2699, epic #2693), drawn from a list of runs and a stub of the commands: the days with
// their bands, a row's marks and its three actions, the filter, the empty states, the run detail of the local CI, the trunk
// and release CI and the scheduled workflows. It keeps every function of the CI local and CI remote tabs it replaces.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BranchCiAnswer, BranchCiRun } from "./branch-ci";
import type { CiRunRecord } from "./ci-model";
import { HistoryEnv, HistoryEnvProvider, HistoryView, HistoryViewProps } from "./cicd-history";
import { historyRuns, scheduledLines } from "./cicd-history-model";
import type { WorkflowRun } from "./github";
import type { MissionGithub, RunRecord } from "./mission-model";

const at = (daysAgo: number, hour: number, minute = 0) => new Date(2026, 11, 1 - daysAgo, hour, minute).getTime();
const Now = at(0, 12);
const Repo = "https://github.com/acme/orbit-notes";

const env: HistoryEnv = {
    useLog: (run, job) => ({
        text: run.source === "ci" ? `log of ${job}` : "github log line",
        shown: !(run.place === "github" && run.state === "running"),
        failedonly: run.place === "github" && run.state === "failure",
    }),
    rerun: async () => {},
    localCiRunning: false,
    open: () => {},
    showRelease: () => {},
};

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

function buildRecord(id: string, over: Partial<RunRecord> = {}): RunRecord {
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
        url: `${Repo}/actions/runs/${id}`,
        ...over,
    };
}

const github = {
    state: "ok",
    workflows: [{ name: "nightly.yml", text: "name: Nightly\non:\n  schedule:\n    - cron: '0 4 * * *'\n" }],
    runs: [
        ghRun(1),
        ghRun(2, {
            conclusion: "failure",
            workflowName: "Nightly",
            event: "schedule",
            createdAt: new Date(at(0, 3)).toISOString(),
            updatedAt: new Date(at(0, 3, 23)).toISOString(),
        }),
    ],
} as MissionGithub;

const runs = historyRuns(
    {
        runs: [ciRun("c1"), ciRun("c2", { status: "failure", startedat: at(1, 17), finishedat: at(1, 17, 2) })],
        branches: [],
    },
    [buildRecord("b1")],
    github
);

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
        url: `${Repo}/actions/runs/${id}`,
        attempt: 1,
        ci: { state: "success", success: 1, failure: 0, pending: 0 },
        jobs: [],
        ...over,
    };
}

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
                    usualms: 9 * 60_000,
                    awaitedby: "v1.0.0-4",
                    jobs: [
                        {
                            name: "Lint",
                            state: "success",
                            status: "completed",
                            startedat: "2026-12-01T10:00:00Z",
                            completedat: "2026-12-01T10:02:00Z",
                        },
                        {
                            name: "Perf budgets",
                            state: "pending",
                            status: "in_progress",
                            startedat: "2026-12-01T10:01:00Z",
                            usualms: 8 * 60_000,
                        },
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
    ],
};

function props(over: Partial<HistoryViewProps> = {}): HistoryViewProps {
    return {
        runs,
        filter: "all",
        onFilter: () => {},
        now: Now,
        github: Repo,
        pipelineFact: "ready",
        githubNote: "",
        trunk: { answer, error: null },
        scheduled: scheduledLines(github, new Date(Now)),
        ...over,
    };
}

function render(over: Partial<HistoryViewProps> = {}, value: HistoryEnv = env) {
    return renderToStaticMarkup(
        <HistoryEnvProvider value={value}>
            <HistoryView {...props(over)} />
        </HistoryEnvProvider>
    );
}

function tagOf(html: string, testId: string): string {
    return html.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";
}

// The history block alone: the trunk and release CI and the scheduled workflows come after it.
function historyOf(html: string): string {
    const end = html.indexOf('data-testid="ci-branches"');
    return end < 0 ? html : html.slice(0, end);
}

const loadingTrunk = { answer: null as BranchCiAnswer, error: null };

describe("the history, by day (#2699)", () => {
    it("heads each day with a band, today first, the language's own words, each with how many runs it holds", () => {
        const html = render();
        const days = [
            ...html.matchAll(
                /data-testid="cicd-history-day"[^>]*>.*?<span class="df-group-title">([^<]*)<span class="df-group-count">([^<]*)</g
            ),
        ];
        expect(days.map((m) => [m[1], m[2]])).toEqual([
            ["today", " · 2"],
            ["yesterday", " · 2"],
            [expect.stringContaining("29 November"), " · 1"],
        ]);
    });

    it("lists the runs of this computer and of GitHub together, each with its place, its mark named and its three actions", () => {
        const html = render();
        expect(historyOf(html).match(/data-testid="cicd-history-run"/g)).toHaveLength(5);
        expect(html).toContain("Local CI · develop");
        expect(html).toContain("Build gold");
        expect(html).toContain("Nightly");
        // Every run has its Log, the two of the trunk and release CI included.
        expect(html.match(/data-testid="cicd-history-log-toggle"/g)).toHaveLength(5 + 2);
        // The place of each run: this computer for the CI and the build, GitHub for the workflows.
        expect(html.match(/>This computer</g)?.length).toBeGreaterThanOrEqual(3);
        expect(html).toContain('aria-label="passed"');
        expect(html).toContain('aria-label="failed"');
    });

    it("puts the place tag of each run in the name's line, right after the name, as the live tab does (#2747)", () => {
        const rows = historyOf(render()).split('data-testid="cicd-history-run"').slice(1);
        expect(rows).toHaveLength(5);
        for (const row of rows) {
            const name = row.indexOf('data-testid="run-row-name"');
            const place = row.indexOf('data-testid="run-row-place"');
            expect(name, row.slice(0, 80)).toBeGreaterThan(-1);
            expect(place).toBeGreaterThan(name);
            expect(place).toBeLessThan(row.indexOf('data-testid="run-row-time"'));
            expect(row.match(/class="df-tag"/g)).toHaveLength(1);
            expect(row.slice(place, row.indexOf("</span></span>", place))).toMatch(/This computer|GitHub/);
        }
    });

    it("says a finished run's time and when it ended, in the app's time words, never 0 s", () => {
        const flat = historyRuns({ runs: [], branches: [] }, [], {
            state: "ok",
            workflows: [],
            runs: [ghRun(5, { updatedAt: new Date(at(1, 10)).toISOString() })],
        } as MissionGithub);
        const html = render({ runs: flat });
        expect(html).toContain(">unknown<");
        expect(html).not.toContain(">0 s<");
        expect(render()).toContain(">6 min 00<");
    });

    it("keeps the filter's four choices in order, the chosen one marked, with words on a wide panel and icons named for assistive technologies on a narrow one", () => {
        const html = render({ filter: "failed" });
        const words = html.slice(
            html.indexOf('data-testid="cicd-history-filter-words"'),
            html.indexOf('data-testid="cicd-history-filter-icons"')
        );
        expect(
            [...words.matchAll(/role="radio" aria-checked="(true|false)"[^>]*>([^<]*)</g)].map((m) => [m[2], m[1]])
        ).toEqual([
            ["All", "false"],
            ["This computer", "false"],
            ["GitHub", "false"],
            ["Failures", "true"],
        ]);
        const icons = html.slice(html.indexOf('data-testid="cicd-history-filter-icons"'));
        expect(
            [...icons.matchAll(/role="radio" aria-checked="(true|false)" aria-label="([^"]*)"/g)]
                .map((m) => [m[2], m[1]])
                .slice(0, 4)
        ).toEqual([
            ["All", "false"],
            ["This computer", "false"],
            ["GitHub", "false"],
            ["Failures", "true"],
        ]);
        expect(tagOf(html, "cicd-history-filter-words")).toContain("hidden");
        expect(tagOf(html, "cicd-history-filter-icons")).toContain("@min-[40rem]:hidden");
    });

    it("shows only what the filter asks: this computer's runs, GitHub's, or the failures", () => {
        const count = (html: string) => html.match(/data-testid="cicd-history-run"/g)?.length ?? 0;
        const history = (html: string) => html.slice(0, html.indexOf('data-testid="ci-branches"'));
        expect(count(history(render({ filter: "local" })))).toBe(3);
        expect(count(history(render({ filter: "github" })))).toBe(2);
        const failed = history(render({ filter: "failed" }));
        expect(count(failed)).toBe(2);
        expect(failed).toContain("Nightly");
        expect(failed).not.toContain("Build gold");
    });

    it("says why the list is empty: the pipeline for this computer's runs, a plain sentence for the others", () => {
        const none = historyRuns({ runs: [], branches: [] }, [], {
            state: "ok",
            workflows: [],
            runs: [],
        } as MissionGithub);
        expect(render({ runs: none, filter: "all" })).toContain("No run yet.");
        expect(render({ runs: none, filter: "local", pipelineFact: "none" })).toContain("connect the pipeline first");
        expect(render({ runs: none, filter: "local", pipelineFact: "nojob" })).toContain("declares no CI job");
        expect(render({ runs: none, filter: "local" })).toContain("No run on this computer yet");
        expect(render({ runs: none, filter: "github" })).toContain("No run on GitHub yet.");
        expect(render({ runs, filter: "failed", githubNote: "" })).not.toContain("No run failed.");
        expect(render({ runs: runs.filter((r) => r.state !== "failure"), filter: "failed" })).toContain(
            "No run failed."
        );
    });

    it("loads while the panel reads the runs, with the kit's loading state", () => {
        const html = historyOf(render({ runs: null }));
        expect(html).toContain('data-testid="cicd-history-loading"');
        expect(html).not.toContain('data-testid="cicd-history-run"');
    });
});

describe("a row's actions (the Logs, Rerun and GitHub of the old tabs)", () => {
    it("rerun the local CI on its branch, and a GitHub run once it is over, each behind a question", () => {
        const html = render({ trunk: loadingTrunk });
        const buttons = [...html.matchAll(/<button[^>]*data-testid="cicd-history-rerun"[^>]*>/g)].map((m) => m[0]);
        // The two local CI runs and the two GitHub runs; the build has no rerun here (the project's menus start builds).
        expect(buttons).toHaveLength(4);
        expect(buttons.every((b) => !b.includes("disabled"))).toBe(true);
        expect(html).toContain('aria-label="Rerun the failed jobs"');
    });

    it("hold the local CI's rerun while a run goes: one run at a time", () => {
        const html = render({}, { ...env, localCiRunning: true });
        const local = [...html.matchAll(/<button[^>]*data-testid="cicd-history-rerun"[^>]*>/g)]
            .map((m) => m[0])
            .filter((b) => b.includes("Rerun (once the run under way ends)"));
        expect(local).toHaveLength(2);
        expect(local.every((b) => b.includes("disabled"))).toBe(true);
    });

    it("hold a GitHub run's rerun while it goes", () => {
        const going = historyRuns({ runs: [], branches: [] }, [], {
            state: "ok",
            workflows: [],
            runs: [ghRun(6, { status: "in_progress", conclusion: "" })],
        } as MissionGithub);
        const html = render({ runs: going, trunk: loadingTrunk });
        expect(tagOf(html, "cicd-history-rerun")).toContain("disabled");
        expect(tagOf(html, "cicd-history-rerun")).toContain("Rerun (once the run ends)");
    });

    it("open a GitHub run's page and a local run's commit, and say when a run is not on GitHub", () => {
        const html = render();
        expect(html).toContain('aria-label="Open on GitHub"');
        expect(html).toContain('aria-label="Open the commit on GitHub"');
        const noRepo = render({ github: "" });
        expect(noRepo).toContain('aria-label="Not on GitHub"');
        expect(tagOf(noRepo, "cicd-history-github")).toContain("disabled");
    });

    it("leaves a build's and a step's rerun to the Actions and the project's menus, and every run its Log", () => {
        const only = historyRuns({ runs: [], branches: [] }, [buildRecord("b9")], {
            state: "ok",
            workflows: [],
            runs: [],
        } as MissionGithub);
        const html = render({ runs: only, trunk: loadingTrunk });
        expect(html).not.toContain('data-testid="cicd-history-rerun"');
        expect(html).toContain('data-testid="cicd-history-log-toggle"');
    });
});

describe("a run unfolded", () => {
    it("shows a GitHub run's log, and says whether it is the whole log or the steps that failed", () => {
        const red = runs.find((r) => r.id === "gh:2");
        const html = render({ unfolded: [red.id] });
        expect(html).toContain('data-testid="cicd-history-log"');
        expect(html).toContain("The failed steps");
        const green = runs.find((r) => r.id === "gh:1");
        expect(render({ unfolded: [green.id] })).toContain("The whole log");
    });

    it("says when a GitHub job still runs that its log comes once it ended", () => {
        const going = historyRuns({ runs: [], branches: [] }, [], {
            state: "ok",
            workflows: [],
            runs: [ghRun(6, { status: "in_progress", conclusion: "" })],
        } as MissionGithub);
        const html = render({ runs: going, unfolded: ["gh:6"] });
        expect(html).toContain('data-testid="cicd-history-no-log"');
        expect(html).toContain("GitHub gives the log of a job once it has ended.");
    });

    it("opens a local CI run on its jobs as steps, the log of the job it picks, the code and the run's id (the old run detail)", () => {
        const failing = historyRuns(
            {
                runs: [
                    ciRun("c9", {
                        status: "failure",
                        jobs: [
                            { name: "lint", title: "Lint", status: "success" },
                            { name: "vitest", title: "Vitest", status: "failure" },
                        ],
                    }),
                ],
                branches: [],
            },
            [],
            null
        );
        const html = render({ runs: failing, unfolded: ["ci:c9"] });
        expect(html).toContain('data-testid="run-row-steps"');
        // The job that failed is where the run opens: its log, named.
        expect(html).toContain("log of vitest");
        expect(html).toContain("Log of Vitest");
        expect(html).toContain("tree tree123");
        expect(html).toContain("c9");
        // One segment per job, the prepare step first, the opened one marked.
        const picks = [...html.matchAll(/<button[^>]*class="df-step-pick"[^>]*aria-label="([^"]*)"[^>]*>/g)].map(
            (m) => m[1]
        );
        expect(picks).toEqual(["Prepare: done", "Lint: done", "Vitest: failed"]);
        expect(tagOf(html, "cicd-history-job-vitest")).toContain('aria-pressed="true"');
        expect(tagOf(html, "cicd-history-job-lint")).toContain('aria-pressed="false"');
    });

    it("opens a run that failed to start on its prepare step and shows its error", () => {
        const broken = historyRuns(
            { runs: [ciRun("c8", { status: "failure", error: "pnpm install failed", jobs: [] })], branches: [] },
            [],
            null
        );
        const html = render({ runs: broken, unfolded: ["ci:c8"] });
        expect(html).toContain("pnpm install failed");
        expect(html).toContain("log of prepare");
        expect(html).toContain("Log of Prepare");
    });

    it("shows a build's or a step's log, and nothing of the CI's steps", () => {
        const html = render({ unfolded: ["run:b1"] });
        expect(html).toContain("github log line");
        expect(html).not.toContain('data-testid="run-row-steps"');
    });
});

describe("the run a caller asks for (the header's CI verdict, #2740)", () => {
    // c1 and c2 ran on the same commit, c1 the newer; GitHub's gh:1 ran on it too.
    const Sha = "9f8e7d6aaaa";

    function expanded(html: string): string[] {
        return [...html.matchAll(/<button[^>]*aria-expanded="true"[^>]*data-testid="cicd-history-log-toggle"/g)].map(
            (m) => m[0]
        );
    }

    it("unfolds the local CI's newest run of the commit, on its jobs as steps and the code it ran on", () => {
        const html = render({ filter: "local", focus: { sha: Sha, at: 1 } });
        expect(expanded(html)).toHaveLength(1);
        const facts = html.match(/data-testid="cicd-history-facts"[^>]*>(.*?)<\/p>/)?.[1] ?? "";
        expect(facts).toContain("tree tree123");
        expect(facts).toMatch(/· c1$/);
        expect(html).toContain('data-testid="run-row-steps"');
    });

    it("unfolds no other run: not the older run of the commit, not GitHub's run of it, not a build", () => {
        const html = render({ filter: "all", focus: { sha: Sha, at: 1 } });
        expect(expanded(html)).toHaveLength(1);
        expect(html.match(/data-testid="cicd-history-facts"/g)).toHaveLength(1);
        expect(html).not.toContain("github log line");
    });

    it("takes the commit by its short sha", () => {
        const html = render({ filter: "local", focus: { sha: Sha.slice(0, 7), at: 1 } });
        expect(expanded(html)).toHaveLength(1);
    });

    it("leaves every row folded when the CI has not run on the commit, or when the ask is for a part of the tab", () => {
        expect(expanded(render({ filter: "local", focus: { sha: "0123456789abcdef", at: 1 } }))).toEqual([]);
        expect(expanded(render({ filter: "local", focus: { section: "trunk", at: 1 } }))).toEqual([]);
        expect(expanded(render({ filter: "local" }))).toEqual([]);
    });

    it("does not unfold a run the filter leaves out", () => {
        const html = render({ filter: "github", focus: { sha: Sha, at: 1 } });
        expect(expanded(html)).toEqual([]);
    });
});

describe("the trunk and release branches' CI", () => {
    it("heads each branch with a band naming it and its roles, then its latest run of each workflow", () => {
        const html = render();
        expect(html).toContain('data-testid="ci-branches"');
        const bands = [
            ...html.matchAll(
                /data-testid="ci-branch" data-branch="([^"]*)"[^>]*>.*?<span class="df-group-title">([^<]*)</g
            ),
        ].map((m) => [m[1], m[2]]);
        expect(bands).toEqual([
            ["develop", "develop · trunk"],
            ["main", "main · release"],
        ]);
        expect(html.indexOf('data-branch="develop"')).toBeLessThan(html.indexOf('data-branch="main"'));
        expect(html).toContain("fix(#799): codex terminals");
    });

    it("says how long a run usually takes and the release that waits for it, with a button to that release", () => {
        const html = render();
        expect(html).toContain("usually ~9 min 00");
        expect(html).toContain("Awaited by the release v1.0.0-4");
        expect(html.match(/data-testid="ci-branch-awaited"/g)).toHaveLength(1);
    });

    it("unfolds a run's jobs as steps with each one's time, a running job against its usual time and the steps that failed", () => {
        const html = render({ unfolded: ["gh:30:1", "gh:40:1"] });
        expect(html).toContain("Perf budgets");
        expect(html).toContain("usually ~8 min 00");
        expect(html).toContain("Failed: go test");
    });

    it("says a branch has no run yet, or why it could not be read, and the whole answer's error", () => {
        const empty: BranchCiAnswer = {
            dir: "/p",
            state: "ok",
            branches: [
                { branch: "main", roles: ["release"], runs: [] },
                { branch: "rc", roles: ["release"], runs: [], error: "branch not found" },
            ],
        };
        const html = render({ trunk: { answer: empty, error: null } });
        expect(html).toContain("No run on main yet.");
        expect(html).toContain("branch not found");
        expect(render({ trunk: { answer: null, error: new Error("gh timed out") } })).toContain("gh timed out");
    });

    it("loads while the branches' CI is read", () => {
        const html = render({ trunk: { answer: null, error: null } });
        expect(html).toContain('data-testid="cicd-history-trunk-loading"');
    });
});

describe("the scheduled workflows", () => {
    it("list a workflow with its file, its cron in words, its next three runs and its last run", () => {
        const html = render();
        const row = html.slice(html.indexOf('data-testid="cicd-history-scheduled"'));
        expect(row).toContain("Nightly");
        expect(row).toContain("nightly.yml");
        expect(row).toContain('data-testid="ci-scheduled"');
        expect(row.match(/class="df-tag"/g)?.length).toBe(3);
        expect(row).toContain("last ");
    });

    it("say a workflow GitHub ran on a schedule that no local file declares", () => {
        const remote = {
            ...github,
            workflows: [],
            runs: [ghRun(9, { workflowName: "Nightly e2e", event: "schedule" })],
        } as MissionGithub;
        const html = render({ scheduled: scheduledLines(remote, new Date(Now)) });
        expect(html).toContain('data-testid="ci-scheduled-github-only"');
        expect(html).toContain("Scheduled on GitHub, no local file");
        expect(html).not.toContain("No scheduled workflow.");
    });

    it("say there is none, or load while GitHub is read", () => {
        expect(render({ scheduled: [] })).toContain("No scheduled workflow.");
        expect(render({ scheduled: null })).toContain('data-testid="cicd-history-scheduled-loading"');
    });
});

describe("when GitHub cannot be read", () => {
    it("says why in the history, keeps this computer's runs, and leaves out the two blocks that are GitHub's", () => {
        const local = historyRuns({ runs: [ciRun("c1")], branches: [] }, [], null);
        const html = render({ runs: local, githubNote: "gh is logged out: run gh auth login in a terminal." });
        expect(html).toContain('data-testid="cicd-history-github-note"');
        expect(html).toContain("gh is logged out");
        expect(html).toContain("Local CI · develop");
        expect(html).not.toContain('data-testid="ci-branches"');
        expect(html).not.toContain('data-testid="cicd-history-scheduled"');
    });
});

describe("where each job of a finished run ran (#2984)", () => {
    const RunUrl = `${Repo}/actions/runs/9154`;
    const handed = historyRuns(
        {
            runs: [
                ciRun("c7", {
                    status: "failure",
                    jobs: [
                        { name: "lint", title: "Lint", lane: "checks", status: "success", place: "local" },
                        {
                            name: "vitest",
                            title: "Vitest",
                            lane: "front",
                            status: "failure",
                            place: "remote",
                            why: "remote: this computer is loaded",
                            whytext: { code: "mission.ci.overflow.loaded" },
                            where: "github-actions run 9154",
                            url: RunUrl,
                            remote: [
                                {
                                    file: "ci.yml",
                                    name: "Frontend",
                                    runid: 9154,
                                    url: `${RunUrl}/job/2`,
                                    status: "failed",
                                },
                            ],
                        },
                        {
                            name: "gotest",
                            title: "Go tests",
                            lane: "back",
                            status: "success",
                            place: "local",
                            back: true,
                            why: "local: no remote run ran ci.yml / Backend on 9f8e7d6",
                            whytext: {
                                code: "mission.ci.overflow.notCovered",
                                vars: { jobs: "ci.yml / Backend", sha: "9f8e7d6" },
                            },
                        },
                    ],
                }),
            ],
            branches: [],
        },
        [],
        null
    );

    it("tags a run that ran in both places once per place, and says how many jobs went to GitHub", () => {
        const html = historyOf(render({ runs: handed }));
        const tags = [...html.matchAll(/data-testid="cicd-live-place"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)</g)].map(
            (m) => m[1]
        );
        expect(tags).toEqual(["This computer · 2", "GitHub · 1"]);
    });

    it("keeps, per job, where it ran and why, and links the remote log of the job that went there", () => {
        const html = render({ runs: handed, unfolded: ["ci:c7"] });
        expect(html).toContain("log of vitest");
        expect(html).toContain('data-testid="cicd-live-remote-run"');
        expect(html).toContain("Run 9154 on GitHub");
        const trails = [...html.matchAll(/data-testid="run-row-step-where" data-where="(\w+)"/g)].map((m) => m[1]);
        expect(trails).toEqual(["here", "remote", "back"]);
        const why = html.match(/data-testid="cicd-live-why".*?<\/div>/)?.[0] ?? "";
        expect(why).toContain("Remote: this computer is loaded.");
        expect(why).toContain("Here: no remote run ran ci.yml / Backend on 9f8e7d6.");
    });

    it("files the run under this computer and under GitHub in the filter", () => {
        for (const filter of ["local", "github"] as const) {
            const html = historyOf(render({ runs: handed, filter }));
            expect(html).toContain('data-testid="cicd-history-day"');
            expect(html).not.toContain('data-testid="cicd-history-empty"');
        }
    });
});
