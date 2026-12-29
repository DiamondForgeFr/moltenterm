// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The History and the Builds and releases tabs of the CI/CD panel (#2699, epic #2693, mockup v5) on invented data (the project
// orbit-notes): the panel's one-line header over the tab, drawn by the app's own components with the panel's data as props and
// a stub of the commands. ?tab=history|builds (default history), ?scene=default|local|failed|github|empty|loading|open-ci|
// open-github|open-trunk|open-trunk-red|open-build|notes|places|focus-header shows one state (places: runs that handed jobs
// to the remote CI, #2984, the first one unfolded; focus-header: what the terminal header's CI verdict opens, #2740, this
// computer's runs with the run of that commit unfolded), ?w=N the width of the panel in px (default 1180,
// "fluid" follows the window, for the gutter sweep), ?theme=light, ?lang=fr. The day is today at noon, whatever the clock says, so the groups are the same on every run.

import { useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { BranchCiAnswer, BranchCiRun } from "../../moltenterm-shell/mission/branch-ci";
import type { CiJobRecord, CiRemoteJob, CiRunRecord } from "../../moltenterm-shell/mission/ci-model";
import { BuildsEnv, BuildsEnvProvider, BuildsView } from "../../moltenterm-shell/mission/cicd-builds";
import { CicdHeader } from "../../moltenterm-shell/mission/cicd-header";
import { HistoryEnv, HistoryEnvProvider, HistoryView } from "../../moltenterm-shell/mission/cicd-history";
import { historyRuns, scheduledLines } from "../../moltenterm-shell/mission/cicd-history-model";
import {
    type CicdTabId,
    type HistoryFilter,
    type HistoryFocus,
    isHistoryFilter,
} from "../../moltenterm-shell/mission/cicd-tabs";
import type { WorkflowRun } from "../../moltenterm-shell/mission/github";
import type { MissionGithub, RunRecord } from "../../moltenterm-shell/mission/mission-model";
import type { RegistryRow } from "../../moltenterm-shell/mission/tag-registry";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Tab = (query.get("tab") === "builds" ? "builds" : "history") as CicdTabId;
const Scene = query.get("scene") ?? "default";
const Width = query.get("w") === "fluid" ? "100%" : Number(query.get("w")) || 1180;

const Noon = new Date();
Noon.setHours(12, 0, 0, 0);
const Now = Noon.getTime();
const Min = 60_000;
const Hour = 60 * Min;
const Day = 24 * Hour;
const Repo = "https://github.com/acme/orbit-notes";
const Dir = "/projects/orbit-notes";

// A moment `daysAgo` days before today at the given time.
function at(daysAgo: number, hour: number, minute = 0): number {
    const day = new Date(Now);
    day.setDate(day.getDate() - daysAgo);
    day.setHours(hour, minute, 0, 0);
    return day.getTime();
}

const iso = (ms: number) => new Date(ms).toISOString();

function ciRun(id: string, over: Partial<CiRunRecord>): CiRunRecord {
    return {
        id,
        dir: Dir,
        sha: "9f8e7d6aaaa",
        tree: "3c1d5e8b2a9f",
        branch: "develop",
        startedat: at(0, 9),
        finishedat: at(0, 9, 6),
        status: "success",
        jobs: [
            {
                name: "ledger",
                title: "Ledger",
                lane: "checks",
                status: "success",
                startedat: at(0, 9),
                finishedat: at(0, 9, 1),
            },
            {
                name: "lockfile",
                title: "Lockfile",
                lane: "checks",
                status: "success",
                startedat: at(0, 9, 1),
                finishedat: at(0, 9, 2),
            },
            {
                name: "typecheck",
                title: "Typecheck",
                lane: "checks",
                status: "success",
                startedat: at(0, 9, 2),
                finishedat: at(0, 9, 3),
            },
            {
                name: "vitest",
                title: "Vitest",
                lane: "front",
                status: "success",
                startedat: at(0, 9),
                finishedat: at(0, 9, 5),
            },
            {
                name: "gotest",
                title: "Go tests",
                lane: "back",
                status: "success",
                startedat: at(0, 9),
                finishedat: at(0, 9, 6),
            },
            {
                name: "build",
                title: "Build",
                lane: "back",
                status: "success",
                startedat: at(0, 9, 5),
                finishedat: at(0, 9, 6),
            },
        ],
        ...over,
    };
}

const ciRuns: CiRunRecord[] = [
    ciRun("20261201-2", {}),
    ciRun("20261130-4", {
        branch: "feature/1240-tags",
        sha: "5e4d3c2aaaa",
        startedat: at(1, 17, 38),
        finishedat: at(1, 17, 40),
        jobs: [
            { name: "lint", title: "Lint", status: "success", startedat: at(1, 17, 38), finishedat: at(1, 17, 39) },
            { name: "vitest", title: "Vitest", status: "success", startedat: at(1, 17, 39), finishedat: at(1, 17, 40) },
        ],
    }),
    ciRun("20261130-1", {
        branch: "fix/1234-export-csv",
        sha: "a1b2c3d4e5f",
        status: "failure",
        startedat: at(2, 10, 12),
        finishedat: at(2, 10, 19),
        jobs: [
            {
                name: "ledger",
                title: "Ledger",
                lane: "checks",
                status: "success",
                startedat: at(2, 10, 12),
                finishedat: at(2, 10, 13),
            },
            {
                name: "vitest",
                title: "Vitest",
                lane: "front",
                status: "failure",
                startedat: at(2, 10, 12),
                finishedat: at(2, 10, 18),
            },
            {
                name: "gotest",
                title: "Go tests",
                lane: "back",
                status: "success",
                startedat: at(2, 10, 12),
                finishedat: at(2, 10, 19),
            },
        ],
    }),
];

// Where each job of a local CI run ran, and why, as the run's record kept it (#2984, ?scene=places): a run that handed three jobs
// to the remote CI and failed on one of them, and a green run that handed two and took one back.
const RemoteRunUrl = `${Repo}/actions/runs/9154`;
const LoadedWhy = { why: "remote: this computer is loaded", whytext: { code: "mission.ci.overflow.loaded" } };
const PinnedWhy = {
    why: "local: this job needs this computer",
    whytext: { code: "mission.ci.placement.needsComputer" },
};

function placedJob(
    name: string,
    title: string,
    lane: string,
    status: CiJobRecord["status"],
    over: Partial<CiJobRecord> = {}
): CiJobRecord {
    return { name, title, lane, status, place: "local", startedat: at(0, 8), finishedat: at(0, 8, 4), ...over };
}

function handedJob(
    name: string,
    title: string,
    lane: string,
    status: CiJobRecord["status"],
    remote: CiRemoteJob[],
    over: Partial<CiJobRecord> = {}
): CiJobRecord {
    return placedJob(name, title, lane, status, {
        place: "remote",
        ...LoadedWhy,
        where: "github-actions run 9154",
        url: RemoteRunUrl,
        remote,
        ...over,
    });
}

function remoteOf(name: string, status: CiRemoteJob["status"], conclusion: string): CiRemoteJob {
    return { file: "ci.yml", name, runid: 9154, url: `${RemoteRunUrl}/job/${name}`, status, conclusion };
}

const placedRuns: CiRunRecord[] = [
    ciRun("20261201-8", {
        sha: "c3d4e5f6aaaa",
        status: "failure",
        startedat: at(0, 8),
        finishedat: at(0, 8, 7),
        jobs: [
            placedJob("ledger", "Ledger", "checks", "success"),
            placedJob("lockfile", "Lockfile", "checks", "success"),
            handedJob("typecheck", "Typecheck", "checks", "success", [remoteOf("Typecheck", "done", "success")]),
            handedJob("vitest", "Vitest", "front", "failure", [remoteOf("Frontend", "failed", "failure")], {
                why: "The remote job ci.yml / Frontend ended in failure in GitHub Actions run 9154.",
                whytext: {
                    code: "mission.ci.overflow.remoteRed",
                    vars: { job: "ci.yml / Frontend", conclusion: "failure", run: "9154" },
                },
            }),
            handedJob("gotest", "Go tests", "back", "success", [remoteOf("Backend", "done", "success")]),
            placedJob("build", "Build", "back", "cancelled", PinnedWhy),
        ],
    }),
    ciRun("20261201-7", {
        sha: "b4c5d6e7aaaa",
        startedat: at(0, 7),
        finishedat: at(0, 7, 9),
        jobs: [
            placedJob("ledger", "Ledger", "checks", "success"),
            placedJob("lockfile", "Lockfile", "checks", "success"),
            handedJob("typecheck", "Typecheck", "checks", "success", [remoteOf("Typecheck", "done", "success")]),
            handedJob("vitest", "Vitest", "front", "success", [remoteOf("Frontend", "done", "success")]),
            placedJob("gotest", "Go tests", "back", "success", {
                back: true,
                why: "local: no remote run ran ci.yml / Backend on b4c5d6e",
                whytext: { code: "mission.ci.overflow.notCovered", vars: { jobs: "ci.yml / Backend", sha: "b4c5d6e" } },
            }),
            placedJob("build", "Build", "back", "success", PinnedWhy),
        ],
    }),
];

function ghRun(id: number, over: Partial<WorkflowRun>): WorkflowRun {
    return {
        databaseId: id,
        workflowName: "CI",
        event: "push",
        status: "completed",
        conclusion: "success",
        headBranch: "develop",
        headSha: "9f8e7d6aaaa",
        displayTitle: "fix(#1233): filters keep their order",
        createdAt: iso(at(0, 9)),
        updatedAt: iso(at(0, 9, 9)),
        url: `${Repo}/actions/runs/${id}`,
        ...over,
    };
}

const ghRuns: WorkflowRun[] = [
    ghRun(9101, {
        workflowName: "Nightly",
        event: "schedule",
        conclusion: "failure",
        displayTitle: "Nightly",
        createdAt: iso(at(0, 3)),
        updatedAt: iso(at(0, 3, 23)),
    }),
    ghRun(9099, {
        event: "pull_request",
        conclusion: "failure",
        headBranch: "feature/1240-tags",
        headSha: "5e4d3c2aaaa",
        displayTitle: "feat(#1240): tags on notes",
        createdAt: iso(at(1, 9, 50)),
        updatedAt: iso(at(1, 9, 59)),
    }),
    ghRun(9060, {
        workflowName: "Release",
        headBranch: "main",
        displayTitle: "chore: 1.0.0-12",
        createdAt: iso(at(4, 10, 31)),
        updatedAt: iso(at(4, 11, 12)),
    }),
];

function runRecord(id: string, over: Partial<RunRecord>): RunRecord {
    return {
        id,
        dir: Dir,
        kind: "build",
        stepid: "gold",
        title: "Build gold",
        command: "npm run build:gold",
        startedat: at(4, 9, 0),
        finishedat: at(4, 9, 9),
        state: "success",
        phases: [],
        commit: "7a6b5c4aaaa",
        artifact: "/builds/orbit-notes-1.0.0-12/Orbit Notes.app",
        logsize: 0,
        ...over,
    };
}

const localRuns: RunRecord[] = [
    runRecord("deploy-1", {
        kind: "step",
        stepid: "deploy-preprod",
        title: "Deploy to preproduction",
        command: "./deploy.sh preprod",
        artifact: undefined,
        commit: "9f8e7d6aaaa",
        startedat: at(1, 18, 0),
        finishedat: at(1, 18, 2),
    }),
    runRecord("gold-0", {}),
];

const github = {
    state: "ok",
    url: Repo,
    prs: [],
    runs: ghRuns,
    workflows: [
        {
            name: "nightly.yml",
            text: "name: Nightly\non:\n  schedule:\n    - cron: '0 4 * * *'\n  workflow_dispatch:\n",
        },
    ],
    releases: [],
    milestones: [],
} as MissionGithub;

function branchRun(id: number, over: Partial<BranchCiRun>): BranchCiRun {
    return {
        databaseId: id,
        workflowName: "CI",
        event: "push",
        status: "completed",
        conclusion: "success",
        headBranch: "develop",
        headSha: "9f8e7d6aaaa",
        displayTitle: "fix(#1233): filters keep their order",
        createdAt: iso(Now - 4 * Min),
        updatedAt: iso(Now - Min),
        startedAt: iso(Now - 4 * Min),
        url: `${Repo}/actions/runs/${id}`,
        attempt: 1,
        ci: { state: "success", success: 1, failure: 0, pending: 0 },
        jobs: [],
        ...over,
    };
}

const trunkAnswer: BranchCiAnswer = {
    dir: Dir,
    state: "ok",
    branches: [
        {
            branch: "develop",
            roles: ["trunk"],
            runs: [
                branchRun(9120, {
                    status: "in_progress",
                    conclusion: "",
                    usualms: 6 * Min,
                    awaitedby: "v1.0.0-13",
                    ci: { state: "pending", success: 2, failure: 0, pending: 1 },
                    jobs: [
                        {
                            name: "Lint",
                            state: "success",
                            status: "completed",
                            startedat: iso(Now - 4 * Min),
                            completedat: iso(Now - 3 * Min),
                            usualms: 70_000,
                        },
                        {
                            name: "Frontend",
                            state: "success",
                            status: "completed",
                            startedat: iso(Now - 4 * Min),
                            completedat: iso(Now - 2 * Min),
                            usualms: 2 * Min,
                        },
                        {
                            name: "Backend",
                            state: "pending",
                            status: "in_progress",
                            startedat: iso(Now - 3 * Min),
                            usualms: 5 * Min,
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
                branchRun(9060, {
                    workflowName: "Release",
                    headBranch: "main",
                    displayTitle: "chore: 1.0.0-12",
                    usualms: 10 * Min,
                    createdAt: iso(at(4, 10, 31)),
                    startedAt: iso(at(4, 10, 31)),
                    updatedAt: iso(at(4, 11, 12)),
                    jobs: [
                        {
                            name: "Build (macos-14)",
                            state: "success",
                            status: "completed",
                            startedat: iso(at(4, 10, 32)),
                            completedat: iso(at(4, 10, 52)),
                            usualms: 18 * Min,
                        },
                        {
                            name: "Publish",
                            state: "success",
                            status: "completed",
                            startedat: iso(at(4, 10, 52)),
                            completedat: iso(at(4, 11, 12)),
                            usualms: 3 * Min,
                        },
                    ],
                }),
            ],
        },
    ],
};

const trunkRed: BranchCiAnswer = {
    ...trunkAnswer,
    branches: [
        trunkAnswer.branches[0],
        {
            branch: "main",
            roles: ["release"],
            runs: [
                branchRun(9061, {
                    conclusion: "failure",
                    headBranch: "main",
                    displayTitle: "chore: 1.0.0-13",
                    ci: { state: "failure", success: 0, failure: 1, pending: 0 },
                    jobs: [
                        {
                            name: "Backend tests",
                            state: "failure",
                            status: "completed",
                            startedat: iso(Now - 4 * Min),
                            completedat: iso(Now - Min),
                            failedsteps: ["go test ./pkg/sync"],
                        },
                    ],
                }),
            ],
        },
    ],
};

const vitestLog = [
    " RUN  v3.2.4 /projects/orbit-notes",
    " ✓ frontend/notes/export-csv.test.ts (14 tests) 212ms",
    " ✓ frontend/notes/editor.test.tsx (38 tests) 1.4s",
    " ❯ frontend/sync/conflict.test.ts (12 tests | 1 failed)",
    "   × merges two edits of one note 41ms",
    " Test Files  1 failed | 2 passed (3)",
].join("\n");

const historyEnv: HistoryEnv = {
    useLog: (run, job) => ({
        text:
            run.source === "ci"
                ? job === "vitest"
                    ? vitestLog
                    : "no output"
                : "##[group]Run npm test\n##[error]Process completed with exit code 1.",
        shown: !(run.place === "github" && run.state === "running"),
        failedonly: run.place === "github" && run.state === "failure",
    }),
    rerun: async () => {},
    localCiRunning: false,
    open: () => {},
    showRelease: () => {},
};

const buildsEnv: BuildsEnv = {
    useLog: () =>
        "▶ phase: prepare\n▶ phase: frontend\n▶ phase: wavesrv\n▶ phase: package\n▶ phase: install\nOrbit Notes 1.0.0-12 delivered",
    openPath: () => {},
    openLink: () => {},
};

const registry: RegistryRow[] = [
    {
        kind: "planned",
        tag: "v1.1.0",
        version: "1.1.0",
        date: iso(Now + 20 * Day),
        builds: [],
        milestone: { title: "Milestone v1.1.0", url: `${Repo}/milestone/3`, open: 7, closed: 12 },
    },
    {
        kind: "rc",
        tag: "v1.0.0-12",
        version: "1.0.0",
        date: iso(at(4, 11, 12)),
        builds: ["Gold"],
        github: { draft: false, latest: true, name: "v1.0.0-12" },
        notes: "Export notes as CSV.\n\n- Filters keep their order\n- Tags on notes",
    },
    {
        kind: "rc",
        tag: "v1.0.0-11",
        version: "1.0.0",
        date: iso(at(9, 15, 4)),
        builds: [],
        github: { draft: false, latest: false, name: "v1.0.0-11" },
    },
    { kind: "public", tag: "v0.9.0", version: "0.9.0", date: iso(at(40, 9, 30)), builds: [] },
];

const project = {
    workspace: { oid: "w1" } as Workspace,
    dir: Dir,
    facts: { name: "orbit-notes" } as never,
};
const snapshot = { git: { trunk: "develop" }, gitat: Now, githubat: Now } as never;

const OpenRuns: Record<string, string[]> = {
    "open-ci": ["ci:20261130-1"],
    "open-github": ["gh:9099"],
    "open-trunk": ["gh:9120:1", "gh:9060:1"],
    "open-trunk-red": ["gh:9061:1"],
    places: ["ci:20261201-8"],
};

// A caller's ask for a commit's local CI run (the header's CI verdict): the run of the red commit unfolds and comes into view.
// The panel is as tall as a panel of the app, so its body scrolls under its header, which is where the run is brought to.
const Focus: Record<string, HistoryFocus> = { "focus-header": { sha: "a1b2c3d4e5f", at: 1 } };
const FocusFrameHeight = 660;

function History({ filter, setFilter }: { filter: HistoryFilter; setFilter: (f: HistoryFilter) => void }) {
    const empty = Scene === "empty";
    const unreadable = Scene === "github";
    const sources = historyRuns(
        Scene === "loading"
            ? null
            : { runs: empty ? [] : Scene === "places" ? [...placedRuns, ...ciRuns] : ciRuns, branches: [] },
        empty ? [] : localRuns,
        unreadable ? null : empty ? ({ ...github, runs: [] } as MissionGithub) : github
    );
    const runs = Scene === "loading" ? null : sources;
    return (
        <HistoryEnvProvider value={historyEnv}>
            <HistoryView
                runs={runs}
                filter={filter}
                onFilter={setFilter}
                now={Now}
                github={Repo}
                pipelineFact="ready"
                githubNote={unreadable ? "gh is logged out: run gh auth login in a terminal." : ""}
                trunk={{ answer: Scene === "open-trunk-red" ? trunkRed : trunkAnswer, error: null }}
                scheduled={scheduledLines(empty ? ({ ...github, runs: [] } as MissionGithub) : github, new Date(Now))}
                unfolded={OpenRuns[Scene]}
                focus={Focus[Scene]}
            />
        </HistoryEnvProvider>
    );
}

function Builds() {
    const empty = Scene === "empty";
    return (
        <BuildsEnvProvider value={buildsEnv}>
            <BuildsView
                runs={
                    empty
                        ? []
                        : [
                              runRecord("gold-1", {
                                  state: "running",
                                  finishedat: undefined,
                                  startedat: Now - 5 * Min,
                                  artifact: undefined,
                                  commit: "9f8e7d6aaaa",
                              }),
                              ...localRuns.filter((r) => r.kind === "build"),
                          ]
                }
                declared
                now={Now}
                rows={empty ? [] : registry}
                repoUrl={Repo}
                githubNote=""
                githubOk
                unfolded={Scene === "open-build" ? ["gold-1"] : Scene === "notes" ? ["v1.0.0-12"] : undefined}
            />
        </BuildsEnvProvider>
    );
}

export default function CicdTabsPreview() {
    const [tab, setTab] = useState<CicdTabId>(Tab);
    const initial = query.get("filter");
    const [filter, setFilter] = useState<HistoryFilter>(
        isHistoryFilter(initial)
            ? initial
            : Scene === "local" || Scene === "focus-header"
              ? "local"
              : Scene === "failed"
                ? "failed"
                : "all"
    );
    return (
        <div
            className="@container flex flex-col overflow-hidden tabular-nums bg-(--block-bg-color) text-foreground"
            style={{ width: Width, height: Scene === "focus-header" ? FocusFrameHeight : undefined }}
            data-testid="cicd-tabs-frame"
        >
            <CicdHeader project={project} snapshot={snapshot} refresh={() => {}} tab={tab} setTab={setTab} />
            <div className="df-tile-room flex min-h-0 flex-1 flex-col gap-6 overflow-auto py-5">
                {tab === "history" ? <History filter={filter} setFilter={setFilter} /> : null}
                {tab === "builds" ? <Builds /> : null}
            </div>
        </div>
    );
}
