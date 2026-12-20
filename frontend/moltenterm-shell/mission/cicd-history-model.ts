// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the CI/CD panel's History tab shows (#2699, epic #2693), computed from what the panel already reads: the local CI's
// runs, this computer's other runs (builds, release and adapter steps, syncs) and the GitHub runs of the snapshot. Each is
// turned into the live answer's own row type (CicdRun), so a run is named and worded in the History as it is in Live
// ("Local CI · develop", "Nightly", "CI · PR #1240") and the same compact row draws both. Then the rules of the tab: the
// filters, the days the runs are grouped by, the trunk and release branches' latest runs and the scheduled workflows. Pure,
// so the rules are tested without the app: the words go through t(), and the components over this file only place them.

import { t } from "../i18n/i18n";
import { dayAge, duration, when } from "../time-format";
import { BranchCiAnswer, BranchCiJob, BranchCiRun, jobElapsedMs, runElapsedMs } from "./branch-ci";
import { CiPrepareJob, shortSha, type CiJobRecord, type CiRunRecord, type CiState, type CiStatus } from "./ci-model";
import type { CicdRun, CicdState, CicdStep } from "./cicd-live-client";
import { cicdIsGoing, cicdIsRed } from "./cicd-live-model";
import type { HistoryFilter } from "./cicd-tabs";
import { runPlaces } from "./cicd-where-model";
import { githubOnlySchedules, nextRuns, scheduledWorkflows, type WorkflowRun } from "./github";
import type { MissionGithub, PipelineReport, RunRecord, RunState } from "./mission-model";
import type { PhaseStatus } from "./release-run";
import { saysOf, type RowPhase } from "./run-row-model";

// A run of the history: the live answer's row, and for a run of the local CI the code it ran on (the verdicts are kept per
// tree).
export type HistoryRun = CicdRun & { tree?: string };

const DayMs = 86_400_000;
const NextScheduledRuns = 3;

// ---- This computer's runs, as rows of the live answer ----

const CiRunStates: Record<CiStatus, CicdState> = {
    running: "running",
    success: "success",
    failure: "failure",
    cancelled: "cancelled",
    interrupted: "interrupted",
    queued: "queued",
};

// A job of the local CI as a segment of its run's bar, as wavesrv draws it for the live answer: a cancelled job did not
// run, an interrupted one did not end.
function ciJobStep(job: CiJobRecord): CicdStep {
    const rtn: CicdStep = {
        id: job.name,
        name: job.title || job.name,
        status: "todo",
        lane: job.lane,
        startedat: job.startedat,
        finishedat: job.finishedat,
        // Where the job ran and why, as the record kept it (#2984): the row of a finished run says it as the live one does.
        place: job.place,
        why: job.why,
        whytext: job.whytext,
        where: job.where,
        url: job.url,
        back: job.back,
        remote: job.remote,
    };
    switch (job.status) {
        case "running":
            rtn.status = "running";
            break;
        case "success":
            rtn.status = "done";
            if (job.reused) {
                rtn.conclusion = "reused";
                rtn.reusedfrom = job.reusedfrom;
            }
            break;
        case "failure":
            rtn.status = "failed";
            break;
        case "interrupted":
            rtn.status = "failed";
            rtn.conclusion = "interrupted";
            break;
        case "cancelled":
            rtn.conclusion = "cancelled";
            break;
    }
    return rtn;
}

export function ciHistoryRun(rec: CiRunRecord): HistoryRun {
    const state = CiRunStates[rec.status] ?? "neutral";
    const steps = (rec.jobs ?? []).map(ciJobStep);
    const red = state === "failure" || state === "interrupted";
    return {
        id: `ci:${rec.id}`,
        source: "ci",
        place: "local",
        ref: rec.id,
        actionid: "ci",
        state,
        // A detached run says the branch it is at when only one is.
        branch: rec.branch || (rec.detached && rec.heads?.length === 1 ? rec.heads[0] : undefined),
        detached: rec.detached,
        sha: rec.sha,
        tree: rec.tree,
        createdat: rec.startedat,
        startedat: rec.startedat,
        finishedat: rec.finishedat,
        steps,
        cancel: state === "running",
        error: rec.error,
        errortext: rec.errortext,
        failure: red
            ? { step: steps.find((s) => s.status === "failed")?.name, detail: rec.error, detailtext: rec.errortext }
            : undefined,
    };
}

// The jobs of a local CI run that did not run because their tree had passed them already (#2988), grouped by the commit
// whose verdict they kept ("" when an older verdict did not keep it), in the order the run lists them.
export function reusedJobs(steps: CicdStep[]): { sha: string; jobs: string[] }[] {
    const rtn: { sha: string; jobs: string[] }[] = [];
    for (const step of steps ?? []) {
        if (step.conclusion !== "reused") {
            continue;
        }
        const sha = step.reusedfrom ?? "";
        const group = rtn.find((g) => g.sha === sha);
        if (group) {
            group.jobs.push(step.name);
            continue;
        }
        rtn.push({ sha, jobs: [step.name] });
    }
    return rtn;
}

// The words of a group of reused jobs: the commit they passed on, this very commit, or the tree alone.
export function reusedText(group: { sha: string; jobs: string[] }, runSha: string): string {
    const jobs = group.jobs.join(", ");
    if (!group.sha) {
        return t("mc.cicd.history.reusedTree", { jobs });
    }
    if (group.sha === runSha) {
        return t("mc.cicd.history.reusedSame", { jobs });
    }
    return t("mc.cicd.history.reused", { sha: shortSha(group.sha), jobs });
}

const RunStates: Record<RunState, CicdState> = {
    running: "running",
    success: "success",
    failure: "failure",
    cancelled: "cancelled",
    lost: "interrupted",
};

function localSource(kind: string): CicdRun["source"] {
    return kind === "build" || kind === "sync" || kind === "release" ? kind : "step";
}

// A build, a release or an adapter step, a sync: a run of a command the project declares.
export function localHistoryRun(rec: RunRecord): HistoryRun {
    const state = RunStates[rec.state] ?? "neutral";
    const red = state === "failure" || state === "interrupted" || state === "cancelled";
    return {
        id: `run:${rec.id}`,
        source: localSource(rec.kind),
        place: "local",
        ref: rec.id,
        name: rec.title || rec.stepid,
        state,
        preparing: rec.preparing,
        sha: rec.commit,
        branch: rec.branch,
        createdat: rec.startedat,
        startedat: rec.startedat,
        finishedat: rec.finishedat,
        steps: [],
        verify: rec.verify,
        cancel: state === "running",
        failure: red && rec.stopped ? { detail: rec.stopped, detailtext: rec.stoppedtext } : undefined,
    };
}

// ---- GitHub's runs, as rows of the live answer ----

// A run's state in the words of every source, as wavesrv says it (cicdGhRunState).
export function githubRunState(status: string, conclusion: string): CicdState {
    switch ((status ?? "").toLowerCase()) {
        case "in_progress":
            return "running";
        case "waiting":
        case "action_required":
            return "waiting";
        case "completed":
            break;
        default:
            return "queued";
    }
    switch ((conclusion ?? "").toLowerCase()) {
        case "success":
            return "success";
        case "failure":
        case "timed_out":
        case "startup_failure":
            return "failure";
        case "cancelled":
            return "cancelled";
        case "action_required":
            return "waiting";
    }
    return "neutral";
}

function timeOf(text: string): number {
    if (!text || text.startsWith("0001-")) {
        return 0;
    }
    const at = Date.parse(text);
    return Number.isNaN(at) ? 0 : at;
}

function isGoing(state: CicdState): boolean {
    return state === "running" || state === "queued" || state === "waiting";
}

// A run of the snapshot's list. The list holds no jobs and no start time: a run started when it was created, and ended when
// it was last updated.
export function githubHistoryRun(run: WorkflowRun): HistoryRun {
    const state = githubRunState(run.status, run.conclusion);
    const created = timeOf(run.createdAt);
    return {
        id: `gh:${run.databaseId}`,
        source: "github",
        place: "github",
        ref: String(run.databaseId),
        name: run.workflowName,
        state,
        branch: run.headBranch,
        sha: run.headSha,
        event: run.event,
        createdat: created,
        startedat: created,
        finishedat: isGoing(state) ? undefined : timeOf(run.updatedAt),
        url: run.url,
        title: run.displayTitle,
        steps: [],
        rerun: { runid: run.databaseId, failed: state === "failure" },
    };
}

// ---- The list: filters and days ----

// When a run ended, else when it started: where it stands in the list.
export function runAt(run: CicdRun): number {
    return run.finishedat || run.startedat || run.createdat || 0;
}

// Every run of the project the panel knows, the newest first.
export function historyRuns(ci: CiState, runs: readonly RunRecord[], github: MissionGithub): HistoryRun[] {
    const all = [
        ...(ci?.runs ?? []).map(ciHistoryRun),
        ...(runs ?? []).map(localHistoryRun),
        ...(github?.runs ?? []).map(githubHistoryRun),
    ];
    return all.sort((a, b) => runAt(b) - runAt(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

// A short sha stands for the commit it begins: seven characters tell one from another in a project's history.
const ShaPrefixMin = 7;

function sameCommit(a: string, b: string): boolean {
    if (!a || !b) {
        return false;
    }
    return a === b || (Math.min(a.length, b.length) >= ShaPrefixMin && (a.startsWith(b) || b.startsWith(a)));
}

// The local CI's newest run of a commit: what the header's CI verdict is about (#2740). null when the CI has not run on it
// (the verdict may come from another commit of the same code).
export function historyRunForSha<T extends CicdRun>(runs: readonly T[], sha: string): T {
    let newest: T = null;
    for (const run of runs ?? []) {
        if (run.source !== "ci" || !sameCommit(run.sha, sha)) {
            continue;
        }
        if (newest == null || runAt(run) > runAt(newest)) {
            newest = run;
        }
    }
    return newest;
}

// A run of the local CI that handed jobs to the remote CI is under GitHub too, and it stays under this computer while it ran
// a job here, or handed none: a run with jobs on both sides is in both (#2984).
export function runMatches(run: CicdRun, filter: HistoryFilter): boolean {
    const { here, remote } = runPlaces(run);
    switch (filter) {
        case "local":
            return run.place === "local" && (here > 0 || remote === 0);
        case "github":
            return run.place === "github" || remote > 0;
        case "failed":
            return cicdIsRed(run);
        default:
            return true;
    }
}

export function filterHistory<T extends CicdRun>(runs: readonly T[], filter: HistoryFilter): T[] {
    return (runs ?? []).filter((run) => runMatches(run, filter));
}

function startOfDay(at: number): number {
    const day = new Date(at);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
}

// The head of a day: the language's own words for today and yesterday, the weekday and the date after. A day of another year
// says the year.
export function dayLabel(dayStart: number, now: number): string {
    const ago = Math.round((startOfDay(now) - dayStart) / DayMs);
    if (ago === 0 || ago === 1) {
        return dayAge(ago);
    }
    const sameYear = new Date(dayStart).getFullYear() === new Date(now).getFullYear();
    return when(dayStart, sameYear ? "weekdayLongDay" : "weekdayLongDayYear");
}

export type HistoryDay<T extends CicdRun = CicdRun> = { day: number; label: string; runs: T[] };

// The runs by the day they stand in, the newest day first. A day is the machine's local one. The runs keep their order.
export function groupByDay<T extends CicdRun>(runs: readonly T[], now: number): HistoryDay<T>[] {
    const days: HistoryDay<T>[] = [];
    for (const run of runs ?? []) {
        const day = startOfDay(runAt(run));
        const last = days[days.length - 1];
        if (last != null && last.day === day) {
            last.runs.push(run);
            continue;
        }
        days.push({ day, label: dayLabel(day, now), runs: [run] });
    }
    return days;
}

// What the pipeline says about the local CI, which an empty list explains.
export type CiPipelineFact = "unknown" | "none" | "nojob" | "ready";

export function ciPipelineFact(report: PipelineReport): CiPipelineFact {
    if (report == null) {
        return "unknown";
    }
    if (!report.valid || report.pipeline == null) {
        return "none";
    }
    return (report.pipeline.ci?.jobs ?? []).length === 0 ? "nojob" : "ready";
}

// The key of the words an empty list says, by what the list was asked for: this computer's runs explain themselves with the
// pipeline (the old local CI tab's), the others with a plain sentence.
export function historyEmptyKey(filter: HistoryFilter, fact: CiPipelineFact): string {
    switch (filter) {
        case "local":
            return fact === "none"
                ? "mc.cicd.connectFirst"
                : fact === "nojob"
                  ? "mc.cicd.noJob"
                  : "mc.cicd.history.empty.local";
        case "github":
            return "mc.cicd.history.empty.github";
        case "failed":
            return "mc.cicd.history.empty.failed";
        default:
            return "mc.cicd.history.empty.all";
    }
}

// ---- What can be done with a run ----

// Whether a run can start again. The local CI runs on the branch it ran on, one run at a time; a GitHub run that is over runs
// again (its failed jobs when it failed); the other runs of this computer start from the Actions and the Project's menus.
export function historyCanRerun(run: CicdRun, localCiRunning: boolean): boolean {
    if (run.source === "ci") {
        return !localCiRunning && !!run.branch && run.state !== "running";
    }
    return run.place === "github" && run.rerun != null && !cicdIsGoing(run);
}

// Where the run is on GitHub: the run's page, or its commit for a run of this computer. "" when there is none.
export function historyGithubUrl(run: CicdRun, github: string): string {
    if (run.place === "github") {
        return run.url ?? "";
    }
    return github && run.sha ? `${github}/commit/${run.sha}` : "";
}

// The job whose log goes beside a local CI run's steps: the one the developer picked, else where the local CI tab opened a run
// (#2699 keeps it): the prepare step when the run has an error of its own, a failed job, the job that runs, the first one.
export function historyLogJob(run: CicdRun, picked: string): string {
    const steps = run.steps ?? [];
    if (picked && (picked === CiPrepareJob || steps.some((step) => step.id === picked))) {
        return picked;
    }
    if (run.error) {
        return CiPrepareJob;
    }
    return (
        steps.find((step) => step.status === "failed")?.id ??
        steps.find((step) => step.status === "running")?.id ??
        steps[0]?.id ??
        CiPrepareJob
    );
}

// A finished run that took no time, or whose times are missing, has an unknown duration, never "0 s" (FR-SHELL-100).
export function hasUnknownDuration(run: CicdRun): boolean {
    if (cicdIsGoing(run)) {
        return false;
    }
    return !((run.finishedat ?? 0) > (run.startedat ?? 0) && (run.startedat ?? 0) > 0);
}

// What a row says it took, in place of its own clock: a finished run with no time says it is unknown, never "0 s"; a trunk
// run takes the span of its jobs when its own times are missing (FR-SHELL-100). A run that waits says how (rowText, "queued").
// undefined leaves the row's own clock, which runs while the run goes and stops when it ended.
export function historyTimeText(run: CicdRun, now: number, line: TrunkLine, rowText: string): string {
    if (cicdIsGoing(run)) {
        return rowText;
    }
    if (line != null) {
        const ms = runElapsedMs(line.branchRun, now);
        return ms == null ? t("mc.cicd.history.durationUnknown") : duration(ms);
    }
    return hasUnknownDuration(run) ? t("mc.cicd.history.durationUnknown") : undefined;
}

// ---- The trunk and release branches' CI ----

export type TrunkLine = { branchRun: BranchCiRun; run: HistoryRun };

export type TrunkBranch = {
    branch: string;
    roles: BranchCiAnswer["branches"][number]["roles"];
    error?: string;
    lines: TrunkLine[];
};

// The latest run of a workflow on a branch as a row of the live answer. Its jobs are in branchRun: the row unfolds them.
export function trunkHistoryRun(run: BranchCiRun): HistoryRun {
    const state = githubRunState(run.status, run.conclusion);
    const created = timeOf(run.createdAt);
    const started = timeOf(run.startedAt) || created;
    const failedJob = run.jobs?.find((job) => job.state === "failure");
    return {
        id: `gh:${run.databaseId}:${run.attempt ?? 1}`,
        source: "github",
        place: "github",
        ref: String(run.databaseId),
        name: run.workflowName,
        state,
        branch: run.headBranch,
        sha: run.headSha,
        event: run.event,
        attempt: run.attempt,
        createdat: created,
        startedat: started,
        finishedat: isGoing(state) ? undefined : timeOf(run.updatedAt),
        usualms: run.usualms,
        url: run.url,
        title: run.displayTitle,
        steps: [],
        failure: state === "failure" ? { step: failedJob?.name } : undefined,
        rerun: { runid: run.databaseId, failed: state === "failure" },
    };
}

export function trunkBranches(answer: BranchCiAnswer): TrunkBranch[] {
    return (answer?.branches ?? []).map((branch) => ({
        branch: branch.branch,
        roles: branch.roles,
        error: branch.error,
        lines: (branch.runs ?? []).map((branchRun) => ({ branchRun, run: trunkHistoryRun(branchRun) })),
    }));
}

function joined(parts: string[]): string {
    return parts.filter((part) => part).join(" · ");
}

// What a trunk run says under its name: the commit it ran for, how long it usually takes and the release that waits on it.
export function trunkContext(line: TrunkLine): string {
    const { branchRun } = line;
    return joined([
        branchRun.displayTitle,
        branchRun.usualms > 0 ? t("mc.cicd.history.trunk.usually", { usual: duration(branchRun.usualms) }) : "",
        branchRun.awaitedby ? t("mc.remote.awaitedBy", { tag: branchRun.awaitedby }) : "",
    ]);
}

// A job's timing as the trunk's unfolded steps say it: how long it has gone or took, against its usual time.
export function jobTimingText(elapsed: number, usual: number, active: boolean): string {
    if (elapsed == null) {
        return active ? "" : t("mc.remote.unknownDuration");
    }
    const spent = duration(elapsed);
    if (!usual) {
        return spent;
    }
    return t(active ? "mc.remote.elapsedUsually" : "mc.remote.tookUsually", { elapsed: spent, usual: duration(usual) });
}

function jobPhaseStatus(job: BranchCiJob): PhaseStatus {
    switch (job.status) {
        case "in_progress":
            return "running";
        case "waiting":
            return "waiting";
        case "completed":
            return job.state === "failure" ? "failed" : "done";
    }
    return "todo";
}

// A run's jobs as the phases of its steps: each says how long it took against its usual time, a failed one the steps that
// failed in it.
export function trunkPhases(branchRun: BranchCiRun, now: number): RowPhase[] {
    return (branchRun.jobs ?? []).map((job): RowPhase => {
        const status = jobPhaseStatus(job);
        const active = job.status !== "completed";
        const timing = job.status === "queued" ? "" : jobTimingText(jobElapsedMs(job, now), job.usualms, active);
        const failed = job.failedsteps?.length
            ? t("mc.remote.failedStepsList", { steps: job.failedsteps.join(", ") })
            : "";
        return {
            id: job.name,
            label: job.name,
            status,
            fill: status === "todo" ? 0 : 1,
            current: status === "running" || status === "failed",
            progress: joined([timing, failed]),
            says: saysOf(status),
        };
    });
}

// ---- The scheduled workflows ----

export type ScheduledLine = {
    key: string;
    name: string;
    // The workflow's file, for one a local file declares.
    file?: string;
    // When it runs, as the cron expressions its file declares: the row words them as it is drawn, in the language then.
    crons: string[];
    // Its next runs.
    next: Date[];
    // Its last run on a schedule.
    last?: WorkflowRun;
    // GitHub ran it on a schedule and no local file declares it.
    githubOnly: boolean;
};

// The workflows GitHub scheduled that no local file declares first, then the ones the files declare, with their next runs.
export function scheduledLines(github: MissionGithub, now: Date): ScheduledLine[] {
    const files = github?.workflows ?? [];
    const runs = github?.runs ?? [];
    const remote = githubOnlySchedules(runs, files).map(
        (last): ScheduledLine => ({
            key: `github:${last.workflowName}`,
            name: last.workflowName,
            crons: [],
            next: [],
            last,
            githubOnly: true,
        })
    );
    const local = scheduledWorkflows(files).map(
        (workflow): ScheduledLine => ({
            key: workflow.file,
            name: workflow.name,
            file: workflow.file,
            crons: workflow.crons,
            next: workflow.crons
                .flatMap((cron) => nextRuns(cron, now, NextScheduledRuns))
                .sort((a, b) => a.getTime() - b.getTime())
                .slice(0, NextScheduledRuns),
            last: runs.find((run) => run.event === "schedule" && run.workflowName === workflow.name),
            githubOnly: false,
        })
    );
    return [...remote, ...local];
}
