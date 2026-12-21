// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Jobs tab by trigger (#2698, epic #2693, mockup v5 "jobs") on invented data (the project orbit-notes): the
// page the tab draws (CiJobsPage) over a plan, a catalogue and the local runs, under a header like the panel's. The clock is
// fixed on a Wednesday at 22:00 on this computer, so "next in 6 h" and "next in 4 d" read the same every time.
// ?w=N the panel's width in px (default 1180; "fluid" follows the window, for moltenterm-jobs-toolbar-sweep.mjs), ?theme=light, ?lang=fr, ?query=text and ?filter=local|github narrow the list,
// ?agents=0 has no coding agent in the workspace, ?empty=1 a project with no job, ?problems=1 an unreadable workflow and a
// pipeline with problems, ?runner=label the jobs of ci.yml running on the project's own machine of that label.

import { Activity, Boxes, History, ListChecks } from "lucide-react";
import { useEffect, useState } from "react";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { CatalogueWorkflow, CiCatalogue, WorkflowTrigger } from "../../moltenterm-shell/mission/ci-jobs-model";
import type { JobFilter } from "../../moltenterm-shell/mission/ci-jobs-page-model";
import { CiJobsPage } from "../../moltenterm-shell/mission/ci-jobs-panel";
import type { PlacementApi, PlacementChange } from "../../moltenterm-shell/mission/ci-jobs-where";
import type { CiRunRecord } from "../../moltenterm-shell/mission/ci-model";
import { RemoteCiBlock, type CiRunnersState } from "../../moltenterm-shell/mission/ci-runners-block";
import type { CicdAction, CicdJob, CicdLast, CicdPlan } from "../../moltenterm-shell/mission/cicd-live-client";
import type { CiPlacements, PipelineDef } from "../../moltenterm-shell/mission/mission-model";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";
import { SegmentedControl } from "../../moltenterm-shell/suite/controls";
import { PanelToolbar } from "../../moltenterm-shell/suite/panel-toolbar";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Width = query.get("w") === "fluid" ? "100%" : Number(query.get("w")) || 1180;
const Dir = "/projects/orbit-notes";
const Now = new Date(2026, 0, 14, 22, 0, 0).getTime();
const Min = 60_000;
const Hour = 60 * Min;
const Day = 24 * Hour;

// A cron of a time on this computer's clock, which GitHub reads in UTC.
function dailyCron(hour: number): string {
    const run = new Date(2026, 0, 15, hour, 0);
    return `${run.getUTCMinutes()} ${run.getUTCHours()} * * *`;
}

function mondayCron(hour: number): string {
    const run = new Date(2026, 0, 19, hour, 0);
    return `${run.getUTCMinutes()} ${run.getUTCHours()} * * ${run.getUTCDay()}`;
}

const Pr: WorkflowTrigger = { event: "pull_request", branches: ["develop", "main"] };
const Push: WorkflowTrigger = { event: "push", branches: ["develop", "main"] };
const Tag: WorkflowTrigger = { event: "push", tags: ["v*"] };
const Dispatch: WorkflowTrigger = { event: "workflow_dispatch" };

const ended = (state: CicdLast["state"], ago: number): CicdLast => ({ state, finishedat: Now - ago, progress: -1 });
const running = (since: number, more: Partial<CicdLast> = {}): CicdLast => ({
    state: "running",
    startedat: Now - since,
    progress: -1,
    ...more,
});

function workflowJob(file: string, key: string, line: number, more: Partial<CicdJob>): CicdJob {
    return {
        id: `gh:${file}:${key}`,
        kind: "workflow",
        place: "github",
        file,
        key,
        line,
        group: file,
        triggers: [],
        trigger: "event",
        ...more,
    } as CicdJob;
}

function localJob(name: string, lane: string, order: number, line: number, more: Partial<CicdJob>): CicdJob {
    return {
        id: `local:${name}`,
        kind: "local",
        place: "local",
        key: name,
        name: more.name ?? name,
        line,
        lane,
        order,
        trigger: "manual",
        triggers: [],
        actionid: "ci",
        ...more,
    } as CicdJob;
}

function pipelineJob(kind: CicdJob["kind"], id: string, key: string, name: string, more: Partial<CicdJob>): CicdJob {
    return {
        id,
        kind,
        place: "local",
        key,
        name,
        trigger: "manual",
        triggers: [],
        actionid: id,
        ...more,
    } as CicdJob;
}

const periodic: CicdJob[] = [
    workflowJob("nightly.yml", "full", 12, {
        name: "Nightly · Full suites",
        workflow: "Nightly",
        group: "Nightly",
        trigger: "schedule",
        triggers: [{ event: "schedule", crons: [dailyCron(4)] }, Dispatch],
        description: "Toutes les suites sur develop, chaque nuit : Vitest, tests Go et build complets.",
        usualms: 23 * Min,
        last: ended("failure", 8 * Hour),
    }),
    workflowJob("security.yml", "scan", 9, {
        name: "Dependency security · Scan",
        workflow: "Dependency security",
        group: "Dependency security",
        trigger: "schedule",
        triggers: [
            { event: "schedule", crons: [mondayCron(7)] },
            { event: "pull_request", paths: ["package-lock.json", "go.sum"] },
        ],
        description: "Cherche les dépendances npm et Go qui ont une faille connue.",
        usualms: 2 * Min,
        last: ended("success", 2 * Day),
    }),
];

const localCi: CicdJob[] = [
    localJob("ledger", "checks", 1, 12, {
        name: "Ledger",
        description: "Chaque fichier Wave modifié est inscrit au registre et marqué.",
        run: "node scripts/moltenterm-check-ledger.mjs",
        usualms: 20_000,
    }),
    localJob("lockfile", "checks", 2, 18, {
        name: "Lockfile",
        description: "npm install laisserait package-lock.json tel quel.",
        run: "node scripts/moltenterm-check-lockfile.mjs",
        usualms: 10_000,
    }),
    localJob("typecheck", "checks", 3, 24, {
        name: "Typecheck",
        description: "Les types TypeScript du front et d'Electron.",
        run: "task check:ts",
        usualms: 90_000,
    }),
    localJob("vitest", "front", 1, 30, {
        name: "Vitest",
        description: "Les tests front que la branche touche.",
        run: "node scripts/moltenterm-affected.mjs --run",
        usualms: 2 * Min,
    }),
    localJob("gotest", "back", 1, 36, {
        name: "Go tests",
        description: "Les tests Go que la branche touche.",
        run: "go test ./pkg/...",
        usualms: 3 * Min,
    }),
    localJob("build", "back", 2, 42, { name: "Build", run: "task build:backend", usualms: Min }),
];

const pipeline: CicdJob[] = [
    pipelineJob("build", "build:gold", "gold", "Build gold", {
        line: 52,
        description: "Compile et installe la version gold depuis develop.",
        run: "task package",
        verifies: "ci",
        usualms: 9 * Min,
        last: running(5 * Min, { progress: 0.6 }),
    }),
    pipelineJob("deploy", "step:deploy-preprod", "deploy-preprod", "Déployer en préproduction", {
        line: 70,
        description: "Envoie la branche extraite sur preprod.orbit.test.",
        environment: "preprod",
        usualms: 100_000,
        last: ended("success", 27 * Hour),
    }),
    pipelineJob("deploy", "step:deploy-prod", "deploy-prod", "Déployer en production", {
        line: 78,
        description: "Envoie la branche extraite sur orbit.test.",
        environment: "production",
        usualms: 2 * Min,
        last: ended("success", 3 * Day),
    }),
    pipelineJob("release", "release", "release", "Release", {
        line: 90,
        channels: ["rc", "public"],
        description: "Prépare les notes, coupe la branche, pousse le tag, attend release.yml, revient sur develop.",
        usualms: 45 * Min,
        last: running(31 * Min, { tag: "rc-1.0.0" }),
    }),
];

const events: CicdJob[] = [
    workflowJob("ci.yml", "lint", 14, {
        name: "Lint",
        workflow: "CI",
        group: "CI",
        triggers: [Pr, Push],
        description: "ESLint et Prettier sur le code modifié.",
        usualms: Min,
        last: ended("success", 12 * Min),
    }),
    workflowJob("ci.yml", "typecheck", 24, {
        name: "Typecheck",
        workflow: "CI",
        group: "CI",
        triggers: [Pr, Push],
        needs: ["lint"],
        description: "Vérifie les types TypeScript du front et d'Electron.",
        usualms: 2 * Min,
        last: ended("success", 10 * Min),
    }),
    workflowJob("ci.yml", "vitest", 34, {
        name: "Vitest",
        workflow: "CI",
        group: "CI",
        triggers: [Pr, Push],
        needs: ["lint"],
        description: "Les tests front touchés par la pull request ; toutes les suites sur develop.",
        usualms: 4 * Min,
        last: ended("success", 9 * Min),
    }),
    workflowJob("ci.yml", "gotest", 44, {
        name: "Go tests",
        workflow: "CI",
        group: "CI",
        triggers: [Pr, Push],
        needs: ["lint"],
        description: "Les tests Go des paquets touchés.",
        usualms: 5 * Min,
        last: running(2 * Min + 10_000),
    }),
    workflowJob("ci.yml", "build", 56, {
        name: "Build",
        workflow: "CI",
        group: "CI",
        triggers: [Pr, Push],
        needs: ["typecheck", "vitest", "gotest"],
        if: "github.event_name == 'push' && github.ref == 'refs/heads/develop'",
        usualms: 6 * Min,
        last: ended("success", 3 * Hour),
    }),
    workflowJob("cla.yml", "check", 8, {
        name: "CLA",
        workflow: "CLA",
        group: "CLA",
        triggers: [{ event: "pull_request_target" }, { event: "issue_comment", types: ["created"] }],
        description: "Vérifie que l'auteur de la pull request a signé l'accord de contribution.",
        usualms: 20_000,
        last: ended("success", 2 * Day),
    }),
    workflowJob("release.yml", "build", 20, {
        name: "Release · Build et signature",
        workflow: "Release",
        group: "Release",
        triggers: [Tag],
        description: "Compile, signe et notarise l'application pour macOS et Linux.",
        usualms: 38 * Min,
        last: running(24 * Min, { step: "notarize" }),
    }),
    workflowJob("release.yml", "publish", 90, {
        name: "Release · Publication",
        workflow: "Release",
        group: "Release",
        triggers: [Tag],
        needs: ["build"],
        description: "Publie la release GitHub avec ses fichiers et ses notes.",
        usualms: 3 * Min,
        last: ended("success", 3 * Day),
    }),
];

// ?runner=label names a machine of the project's own on the jobs of ci.yml (#2982): the place tag shows its label.
const runner = query.get("runner") ?? "";
const jobs: CicdJob[] = [...periodic, ...localCi, ...pipeline, ...events].map((job) =>
    runner && job.kind === "workflow" && job.file === "ci.yml" ? { ...job, runner } : job
);

const actions: CicdAction[] = [
    { id: "step:deploy-prod", kind: "deploy", place: "local", targetid: "deploy-prod", environment: "production" },
    { id: "release", kind: "release", place: "local", channels: ["rc", "public"] },
];

const workflowFiles = ["nightly.yml", "security.yml", "ci.yml", "cla.yml", "release.yml"];

const catalogue: CiCatalogue = {
    dir: Dir,
    workflows: workflowFiles.map(
        (file) =>
            ({
                file,
                path: `${Dir}/.github/workflows/${file}`,
                name: file,
                triggers: [],
                jobs: [],
            }) as CatalogueWorkflow
    ),
};

const CiRun = (jobsOfRun: CiRunRecord["jobs"]): CiRunRecord =>
    ({
        id: "run-2",
        dir: Dir,
        sha: "a1b2c3d4e5f6",
        tree: "t",
        branch: "fix/1234-export-csv",
        startedat: Now - 4 * Min - 12_000,
        status: "running",
        jobs: jobsOfRun,
    }) as CiRunRecord;

const ciRuns: CiRunRecord[] = [
    CiRun([
        { name: "ledger", status: "success", startedat: Now - 4 * Min, finishedat: Now - 3 * Min },
        { name: "lockfile", status: "success", startedat: Now - 4 * Min, finishedat: Now - 3 * Min },
        {
            name: "typecheck",
            status: "success",
            startedat: Now - 3 * Min,
            finishedat: Now - 2 * Min,
            place: "remote",
            url: "https://github.com/acme/orbit-notes/actions/runs/9154",
            remote: [{ file: "ci.yml", name: "Typecheck", runid: 9154, status: "done", conclusion: "success" }],
        },
        {
            name: "vitest",
            status: "running",
            startedat: Now - 111_000,
            place: "remote",
            where: "github-actions run 9154",
            url: "https://github.com/acme/orbit-notes/actions/runs/9154",
            remote: [{ file: "ci.yml", name: "Frontend", runid: 9154, status: "running" }],
        },
        { name: "gotest", status: "queued" },
        { name: "build", status: "queued" },
    ]),
];

const pipelineDef = {
    schema: 1,
    name: "orbit-notes",
    ci: { jobs: [], statuses: "github", security: { checks: ["Dependency security / Scan"] } },
    release: { rc: [{ id: "cut" }], public: [{ id: "cut" }] },
    steps: [],
} as unknown as PipelineDef;

const plan: CicdPlan = {
    dir: Dir,
    at: Now,
    valid: true,
    present: true,
    actions,
    jobs: query.get("empty") === "1" ? [] : jobs,
    statuses: "github",
    errors: query.get("problems") === "1" ? ["ci.jobs[2].run is empty"] : undefined,
};

const withProblems =
    query.get("problems") === "1"
        ? {
              ...catalogue,
              workflows: [
                  ...catalogue.workflows,
                  {
                      file: "broken.yml",
                      path: `${Dir}/.github/workflows/broken.yml`,
                      triggers: [],
                      jobs: [],
                      error: "unreadable YAML: line 4",
                  },
              ],
          }
        : catalogue;

// Where each job of the local CI goes (#2984): the answer of wavesrv's ciPlacements for a private repository, a project that
// is not a SaaSFoundryAI one, so the repository's visibility is the default. ?where=0 leaves it out, ?changed=gotest shows the
// row that follows a change of that job, written in a worktree of the project.
const ByPrivate = { code: "mission.ci.placement.byPrivate" };
const placements: CiPlacements = {
    dir: Dir,
    default: "visibility",
    visibility: "private",
    jobs: [
        {
            name: "ledger",
            effective: "local",
            source: "noremotejobs",
            note: "no remote job runs this job's commands",
            notetext: { code: "mission.ci.placement.noRemoteJobs" },
        },
        {
            name: "lockfile",
            effective: "local",
            source: "noremotejobs",
            note: "no remote job runs this job's commands",
            notetext: { code: "mission.ci.placement.noRemoteJobs" },
        },
        {
            name: "typecheck",
            remotejobs: [".github/workflows/ci.yml / Typecheck"],
            effective: "loaded",
            source: "visibility",
            note: "the repository is not public: on the remote CI while this computer is loaded",
            notetext: ByPrivate,
        },
        {
            name: "vitest",
            placement: "remote",
            remotejobs: [".github/workflows/ci.yml / Frontend"],
            effective: "remote",
            source: "placement",
            note: "placed on the remote CI",
            notetext: { code: "mission.ci.placement.placedRemote" },
        },
        {
            name: "gotest",
            remotejobs: [".github/workflows/ci.yml / Backend"],
            effective: "loaded",
            source: "visibility",
            note: "the repository is not public: on the remote CI while this computer is loaded",
            notetext: ByPrivate,
        },
        {
            name: "build",
            needscomputer: true,
            remotejobs: [],
            effective: "local",
            source: "needscomputer",
            note: "this job needs this computer",
            notetext: { code: "mission.ci.placement.needsComputer" },
        },
    ],
};

const agent: AgentStateInfo = {
    blockid: "agent-1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Lucie",
    version: 1,
};

const Tabs = [
    { value: "live", label: "En direct", icon: Activity },
    { value: "jobs", label: "Jobs", icon: ListChecks },
    { value: "history", label: "Historique", icon: History },
    { value: "builds", label: "Builds et releases", icon: Boxes },
];

const remoteState: CiRunnersState = {
    answer: {
        dir: Dir,
        at: Now - 20_000,
        saasfoundry: false,
        problems: 0,
        runners: [
            {
                label: runner,
                from: "pipeline",
                file: ".molten/project.json",
                field: "ci.runner",
                line: 7,
                state: "online",
                registered: 1,
                since: Now - 12 * Min,
                jobs: ["lint", "typecheck", "vitest", "gotest", "build"].map((name) => ({ name })),
                files: [{ file: ".github/workflows/ci.yml", line: 14 }],
                handed: [],
            },
        ],
    },
    error: null,
    reading: false,
    refresh: () => {},
};

function writtenInWorktree(job: string): PlacementChange {
    return {
        result: {
            dir: Dir,
            job,
            placement: "remote",
            changed: true,
            file: `${Dir}/.claude/worktrees/feature-418/.molten/project.json`,
            folder: Dir,
            inproject: false,
        },
    };
}

function Panel() {
    const [text, setText] = useState(query.get("query") ?? "");
    const [filter, setFilter] = useState<JobFilter>((query.get("filter") as JobFilter) ?? "all");
    const changedJob = query.get("changed");
    const [changes, setChanges] = useState<Record<string, PlacementChange>>(
        changedJob ? { [changedJob]: writtenInWorktree(changedJob) } : {}
    );
    const placement: PlacementApi | undefined =
        query.get("where") === "0"
            ? undefined
            : {
                  placements,
                  changes,
                  busy: "",
                  choose: (job) => setChanges((current) => ({ ...current, [job]: writtenInWorktree(job) })),
              };
    return (
        <div
            className="@container flex w-full flex-col overflow-hidden tabular-nums bg-(--block-bg-color) text-foreground"
            style={{ maxWidth: Width, width: Width }}
            data-testid="cicd-jobs-preview"
        >
            <PanelToolbar layout="line" density="roomy" className="min-w-0 flex-nowrap gap-2">
                <span className="min-w-0 flex-1 truncate text-12 text-secondary">orbit-notes · develop</span>
                <SegmentedControl
                    variant="tabs"
                    label="CI/CD"
                    compact
                    selected="jobs"
                    onSelect={() => {}}
                    className="shrink-0"
                    segments={Tabs.map((tab) => ({
                        value: tab.value,
                        label: tab.label,
                        mark: <tab.icon className="size-3.5 shrink-0" aria-hidden />,
                    }))}
                />
            </PanelToolbar>
            <CiJobsPage
                plan={plan}
                catalogue={withProblems}
                ciRuns={ciRuns}
                workflowRuns={[]}
                pipeline={pipelineDef}
                pipelinePath={`${Dir}/.molten/project.json`}
                now={Now}
                agents={query.get("agents") === "0" ? [] : [agent]}
                dir={Dir}
                blockId="preview-block"
                query={text}
                filter={filter}
                onQuery={setText}
                onFilter={setFilter}
                onRun={() => {}}
                remote={
                    runner ? (
                        <RemoteCiBlock
                            state={remoteState}
                            dir={Dir}
                            blockId="preview-block"
                            now={Now}
                            pipelinePath={`${Dir}/.molten/project.json`}
                            workflows={[{ file: "ci.yml", path: `${Dir}/.github/workflows/ci.yml` }]}
                        />
                    ) : undefined
                }
                placement={placement}
                runners={runner ? remoteState.answer : undefined}
            />
        </div>
    );
}

export default function CicdJobsPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    return ready ? <Panel /> : null;
}
