// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A machine of the project's own as a runner of its remote CI (#2982, FR-MC-051): what the backend answers of each machine
// the project names, and the words of the Remote CI block of the Jobs tab. The state is read by the backend alone, through
// the developer's own `gh` (GitHub's runners of the repository, which needs the admin role): the renderer asks the backend
// and never GitHub, and holds a label, never an address, a user, a key or a token (AC-4).

import type { ServerText } from "../i18n/server-text";
import { dateLocale } from "../time-format";
import { projectFilePath } from "../workspace-project";

// must match RunnerOnline, RunnerBusy, RunnerOffline and RunnerUnknown in pkg/molten/remoteci/runners.go
export const RunnerStates = ["online", "busy", "offline", "unknown"] as const;
export type RunnerState = (typeof RunnerStates)[number];

// must match RunnerFromPipeline and RunnerFromManifest in pkg/molten/runner.go
export type RunnerFrom = "pipeline" | "manifest";

export type CiRunnerJob = { name: string; title?: string };
export type CiRunnerFile = { file: string; line?: number };
export type CiRunnerHanded = { run: string; job: string; title?: string; page?: string };

// must match CiRunner in pkg/molten/mission/ci_runners.go
export type CiRunner = {
    label: string;
    from: RunnerFrom;
    file: string;
    // The field that names the label in `file` ("ci.runner"), on the wire as "field".
    field: string;
    line?: number;
    state: RunnerState;
    registered: number;
    // When this computer first read this state (Unix ms): GitHub gives no date of its own.
    since?: number;
    reason?: string;
    reasontext?: ServerText;
    jobs: CiRunnerJob[];
    files: CiRunnerFile[];
    unused?: boolean;
    // The workflow file to open when no workflow runs on the label.
    open?: string;
    // The jobs a pull request can start on the machine, which a fork's pull request would run there: those with no condition
    // on the job and, on a public repository, those with one too (a fork's pull request runs its own copy of the workflow).
    exposed?: string[];
    handed: CiRunnerHanded[];
};

// must match CiRunners in pkg/molten/mission/ci_runners.go
export type CiRunners = {
    dir: string;
    at?: number;
    saasfoundry: boolean;
    problems: number;
    // The repository's visibility, read only when a pull request can start a job on a machine: "public", "private" or
    // "internal", "unknown" when gh could not say, absent when it was not read.
    visibility?: string;
    runners: CiRunner[];
};

export type CiRunnersRequest = { dir: string; refresh?: boolean };

// The counts the block's line carries: its rows (GitHub's hosted runners are always one), what is offline or unknown, and
// what to fix (a label no workflow runs on, a job a pull request from a fork can start).
export type RunnersTally = { rows: number; offline: number; unknown: number; fix: number };

export function tallyRunners(answer: CiRunners): RunnersTally {
    const runners = answer?.runners ?? [];
    return {
        rows: 1 + runners.length,
        offline: runners.filter((runner) => runner.state === "offline").length,
        unknown: runners.filter((runner) => runner.state === "unknown").length,
        fix: runners.filter((runner) => runner.unused || (runner.exposed?.length ?? 0) > 0).length,
    };
}

// The mark of a state: online is the ready dot, offline and unknown the grey dotted one (nothing failed), and busy the
// dominoes the app uses for work in progress.
export type RunnerMark = "ready" | "draft" | "dominos";

export function runnerMark(state: RunnerState): RunnerMark {
    switch (state) {
        case "online":
            return "ready";
        case "busy":
            return "dominos";
        default:
            return "draft";
    }
}

// The job this computer handed to the machine that its run says is going now: the title the developer knows it by.
export function handedJobName(runner: CiRunner): string {
    const handed = runner.handed?.[0];
    return handed ? handed.title || handed.job : "";
}

// The jobs of the local CI that run on the machine, by their titles, for a sentence.
export function runnerJobTitles(runner: CiRunner): string[] {
    return (runner.jobs ?? []).map((job) => job.title || job.name);
}

// The field's place in its file, as the row shows it: "path > field".
export function runnerSource(runner: CiRunner): string {
    return `${runner.file} › ${runner.field}`;
}

// A job of a workflow that a pull request can start on the machine: "ci.yml › Backend" for the sentence.
export function exposedNames(runner: CiRunner): string[] {
    return (runner.exposed ?? []).map((entry) => entry.replace(/^[^›]*\//, ""));
}

// How open the repository is to a fork's pull request, which can drop any condition of a workflow: "closed" for a private or
// internal repository, whose warning is the softer note; "public" for a public one, whose warning is the strong one; and
// "unknown" for a visibility that could not be read, which counts as public (the strong warning, saying it could not be read):
// a public repository must never show no warning, or the soft one, because gh could not say.
export type RepositoryExposure = "closed" | "public" | "unknown";

export function repositoryExposure(answer: CiRunners): RepositoryExposure {
    switch (answer?.visibility) {
        case "private":
        case "internal":
            return "closed";
        case "public":
            return "public";
        default:
            return "unknown";
    }
}

// "A, B and C" in the interface language's way of listing. Intl.ListFormat is in every engine MoltenTerm runs on, not yet in
// the TypeScript library the project targets.
type ListFormatter = { format: (items: string[]) => string };

export function listWords(items: string[]): string {
    try {
        const ListFormat = (Intl as unknown as { ListFormat: new (locale: string, opts: object) => ListFormatter })
            .ListFormat;
        return new ListFormat(dateLocale(), { style: "long", type: "conjunction" }).format(items);
    } catch {
        return items.join(", ");
    }
}

// The workflow file of the repository to open for a path the backend names (".github/workflows/ci.yml"): the catalogue's
// own path when it lists the file, else the path under the project's folder.
export function workflowPathOf(file: string, workflows: { file: string; path: string }[], dir: string): string {
    const found = (workflows ?? []).find((wf) => file === wf.file || file.endsWith(`/${wf.file}`));
    return found?.path || projectFilePath(dir, file) || "";
}
