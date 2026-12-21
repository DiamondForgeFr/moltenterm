// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's live answer (#2695, epic #2693): what the project's CI/CD runs on this computer and on GitHub, in
// one answer of wavesrv that every panel reads. The panel asks it every 15 s while it is shown (which tells wavesrv to
// read GitHub's active runs every 20 s) and takes the next ones from the event. The panel's rows are components over
// these types; nothing here draws.

import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { useEffect } from "react";
import type { ServerText } from "../i18n/server-text";
import { whileShown } from "../tab-activity";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import type { WorkflowTrigger } from "./ci-jobs-model";
import type { CiRemoteJob } from "./ci-model";
import { MissionRouteId } from "./mission-client";
import type { BuildVerify } from "./mission-model";
import { MissionRequests } from "./mission-requests";
import { useMissionScope } from "./mission-scope";
import type { ReleaseSession } from "./release-model";

// must match pkg/molten/mission/cicd_types.go
export const MissionCicdLiveCommand = "moltenmissioncicdlive";
export const MissionCicdDismissCommand = "moltenmissioncicddismiss";
export const MissionCicdPlanCommand = "moltenmissioncicdplan";
export const MissionCicdEvent = "molten:mission:cicd";

// A panel that shows the project asks this often: wavesrv reads a project as shown for three times as long (45 s).
const CicdLivePollMs = 15000;
const CicdRpcTimeoutMs = 15000;

// A run's state, the same words for every source. A local run is never queued or waiting.
export type CicdState =
    | "running"
    | "queued"
    | "waiting"
    | "success"
    | "failure"
    | "cancelled"
    | "interrupted"
    | "neutral";

export type CicdSource = "ci" | "build" | "step" | "sync" | "release" | "github";
export type CicdPlace = "local" | "github";

// A segment of a run's bar, in the words of the run row's phases.
export type CicdStepStatus = "todo" | "running" | "waiting" | "done" | "failed";

export type CicdSubstep = {
    number: number;
    name: string;
    status: CicdStepStatus;
    conclusion?: string;
    startedat?: number;
    finishedat?: number;
};

// Where a job of the local CI runs (#2984, FR-MC-053): on this computer, or handed to the remote CI.
export type CicdStepPlace = "local" | "remote";

// A job of the remote CI that gives a job of the local CI its verdict, and the step it is at while it runs: the workflow's
// file ("ci.yml"), the job's own name ("Backend") and its page on GitHub, as the run's record keeps them.
export type CicdRemote = CiRemoteJob & {
    sub?: string;
    subindex?: number;
    subtotal?: number;
};

// A job of the local CI, a phase of a build or a release step, a job of a GitHub run.
export type CicdStep = {
    id: string;
    name: string;
    status: CicdStepStatus;
    // The job's own result when it says more than the status: cancelled, skipped, timed_out, interrupted.
    conclusion?: string;
    // With the "reused" conclusion: the commit whose green verdict on the same tree a local CI job kept, when known (#2988).
    reusedfrom?: string;
    lane?: string;
    startedat?: number;
    finishedat?: number;
    // The median of the step's last green runs; absent while none was seen to end.
    usualms?: number;
    // What a build's phase does, as the pipeline declares it.
    text?: string;
    url?: string;
    // A GitHub job's own steps, in order.
    substeps?: CicdSubstep[];
    // A job of the local CI: where it runs and why (#2984). Back: it started remote and runs here now. For a remote one,
    // the run that runs it ("github-actions run 42"), the remote jobs that stand for it, and what it waits for: a job whose
    // remote run has not started is still to do, and wait says what for. runner is the label of the project's own machine
    // that ran it (#2982), when one did.
    place?: CicdStepPlace;
    why?: string;
    whytext?: ServerText;
    where?: string;
    runner?: string;
    wait?: string;
    waittext?: ServerText;
    back?: boolean;
    remote?: CicdRemote[];
};

// Where a running run is: its running step and, on GitHub, that job's running step.
export type CicdNow = {
    index: number;
    step: string;
    sub?: string;
    subindex?: number;
    subtotal?: number;
    since?: number;
};

// Why a red run is red.
export type CicdFailure = { step?: string; sub?: string; detail?: string; detailtext?: ServerText };

export type CicdPr = { number: number; title?: string; url?: string };

// A finished GitHub run's failed jobs can be run again through githubRunRerun (mission-client.ts).
export type CicdRerunKey = { runid: number; failed?: boolean };

export type CicdRun = {
    // "ci:<run id>", "run:<run id>" or "gh:<run id>:<attempt>": one per run, the key of a row.
    id: string;
    source: CicdSource;
    place: CicdPlace;
    // The source's own id: the local run's, a GitHub run's number (as text).
    ref: string;
    // A build's or step's title, a workflow's name; empty for the local CI.
    name?: string;
    // The action of the plan that starts it again: "ci", "build:gold", "release", "step:deploy-prod", "sync:0".
    actionid?: string;
    state: CicdState;
    // A red run held in the queue until it is dismissed or the same run passes.
    pinned?: boolean;
    // A build still fetching, verifying or preparing in wavesrv: it has no phase yet.
    preparing?: boolean;
    branch?: string;
    detached?: boolean;
    sha?: string;
    // The GitHub event that started the run (push, pull_request, schedule, workflow_dispatch, a tag).
    event?: string;
    attempt?: number;
    // The release the run belongs to when it is the release followed's own.
    tag?: string;
    createdat?: number;
    startedat?: number;
    finishedat?: number;
    // How long the run usually takes; absent when there is no earlier green run to measure against.
    usualms?: number;
    steps: CicdStep[];
    now?: CicdNow;
    failure?: CicdFailure;
    // The pull request the run is of and its ticket: the PR's linked issue, else the number its branch names.
    pr?: CicdPr;
    ticket?: number;
    // The run's page on GitHub.
    url?: string;
    // What a GitHub run shows as its title: the pull request's or the commit's.
    title?: string;
    verify?: BuildVerify;
    error?: string;
    errortext?: ServerText;
    // Why a local CI run's jobs wait: their lane has no heavy-work slot yet (#2768). Absent once every lane has one.
    wait?: string;
    waittext?: ServerText;
    // A local run still going: stopped by missionCancel (a build, a step) or ciCancel (the CI).
    cancel?: boolean;
    rerun?: CicdRerunKey;
    // A GitHub run that gives verdicts to jobs of the local CI (#2984): their names.
    serves?: string[];
};

export type CicdSummary = {
    running: number;
    // Red runs held in the queue, not dismissed.
    failed: number;
    queued: number;
    // The last run that ended, dismissed or not: "at rest, last one 3 h ago".
    lastendat?: number;
    lastendstate?: string;
};

// The last run of an action. progress is the share of the usual time (0 to 1, -1 when it is not known) at the moment the
// answer was built: it does not make an answer news, so compute it again with cicdProgress as the clock moves.
export type CicdLast = {
    state: CicdState;
    runid?: string;
    source?: CicdSource;
    startedat?: number;
    finishedat?: number;
    tag?: string;
    step?: string;
    // How long the run usually takes; absent when it is not known.
    usualms?: number;
    progress: number;
};

export type CicdLive = {
    dir: string;
    // Grows with each change of the answer.
    rev: number;
    at: number;
    // GitHubState of the collector's snapshot ("ok", "nogh", "loggedout", "norepo", "error"), empty before it read it.
    githubstate?: string;
    githubmessage?: string;
    repo?: string;
    // GitHub's active runs are read every 20 s with their jobs and steps; false: they come from the collector's read.
    githublive: boolean;
    githubat?: number;
    // Red runs held first (newest first), then the runs going, the oldest start first.
    runs: CicdRun[];
    // GitHub's runs queued or waiting, oldest first.
    queued: CicdRun[];
    // The last four ends, newest first; a red run held or dismissed is not among them.
    recent: CicdRun[];
    summary: CicdSummary;
    // The release launched from the Project tab when one is on its way: its row reads the release's own facts.
    release?: ReleaseSession;
    // The last run of each action of the plan, by the action's id.
    lasts: Record<string, CicdLast>;
};

export type CicdActionKind = "ci" | "build" | "release" | "step" | "deploy" | "sync" | "workflow";

// Something the pipeline lets the developer start. The panel starts it with the commands that exist (ciRun, missionRun,
// releaseStart, the deploy and sync menus): the plan only names it.
export type CicdAction = {
    id: string;
    kind: CicdActionKind;
    place: CicdPlace;
    // The id the launching command takes: a build's or a step's id, a sync's step id, the workflow's file.
    targetid?: string;
    title?: string;
    description?: string;
    // The build kind (gold, rc) or the adapter step's section.
    variant?: string;
    // A deploy's environment; the window asks first when it is production-like or confirm.
    environment?: string;
    confirm?: boolean;
    // A release's channels the pipeline declares steps for: "rc", "public".
    channels?: string[];
    // A GitHub workflow: started by hand (workflow_dispatch), or only by events (nothing to launch).
    dispatch?: boolean;
    automatic?: boolean;
    file?: string;
    line?: number;
    last?: CicdLast;
};

// How a job starts: the one place the Jobs tab files it (schedule first, then events, then by hand).
export type CicdTrigger = "schedule" | "event" | "manual";
export type CicdJobKind = "workflow" | "local" | "build" | "release" | "step" | "deploy" | "sync";

export type CicdJob = {
    id: string;
    kind: CicdJobKind;
    place: CicdPlace;
    // The workflow's file, or the pipeline's.
    file?: string;
    // The job's key in its file: a workflow's job id, a local job's name, a build's or step's id.
    key: string;
    name?: string;
    group?: string;
    workflow?: string;
    description?: string;
    line?: number;
    run?: string;
    lane?: string;
    order?: number;
    environment?: string;
    if?: string;
    needs?: string[];
    uses?: string;
    // A workflow's job that asks for the project's own machine with runs-on (#2982): the machine's label. The Jobs tab says
    // it where it says GitHub.
    runner?: string;
    trigger: CicdTrigger;
    // Every event that starts it (a workflow's on:); a job started by hand has none.
    triggers: WorkflowTrigger[];
    // The job's soonest scheduled run (Unix ms).
    nextat?: number;
    // The median of the job's last green runs this computer knows.
    usualms?: number;
    // A build that waits for the CI before it is built says how: "ci" or "ci-local".
    verifies?: string;
    channels?: string[];
    // The action that starts it; empty for a GitHub workflow's job, the workflow is the action.
    actionid?: string;
    // The last run of what starts it: the local CI's for a local job, the workflow's for a workflow's job.
    last?: CicdLast;
};

export type CicdNext = { at: number; workflow: string; file: string; cron: string };

export type CicdPlan = {
    dir: string;
    at: number;
    valid: boolean;
    present: boolean;
    errors?: string[];
    actions: CicdAction[];
    jobs: CicdJob[];
    // The soonest scheduled run of any workflow.
    next?: CicdNext;
    // "github": the local CI's jobs publish their verdicts as commit statuses.
    statuses?: string;
    githubstate?: string;
};

function missionCall<T>(command: string, data: any): Promise<T> {
    return TabRpcClient.wshRpcCall(command, data, { route: MissionRouteId, timeout: CicdRpcTimeoutMs });
}

// passive: a read that does not tell wavesrv a panel shows the project (a status bar, a script).
export function missionCicdLive(dir: string, passive?: boolean): Promise<CicdLive> {
    return missionCall(MissionCicdLiveCommand, { dir, passive: passive || undefined });
}

// What the Actions bar and the Jobs tab read: what can be started, and every job with when it runs.
export function missionCicdPlan(dir: string): Promise<CicdPlan> {
    return missionCall(MissionCicdPlanCommand, { dir });
}

// Takes a red run off the project's queue; id is the run's id. The window confirms nothing: it is the developer's click.
export function missionCicdDismiss(dir: string, id: string): Promise<void> {
    return missionCall(MissionCicdDismissCommand, { dir, id });
}

// The answer to keep when two come: events can arrive out of order, and wavesrv's counter starts again after it
// restarts, so a lower revision is old only when it is not newer in time either.
export function newestCicdLive(current: CicdLive, next: CicdLive): CicdLive {
    if (next == null) {
        return current;
    }
    if (current == null || current.dir !== next.dir) {
        return next;
    }
    return next.rev < current.rev && next.at <= current.at ? current : next;
}

// The share of a run's usual time it has gone through at `now`, from the run's (or an action's last run's) start and usual
// time, as the answer does when it is built, so that a bar moves with the clock without a new answer: 0.02 to 0.98 while
// the usual time is known (a share is an estimate, it never says done or not started), else the answer's own progress, -1
// when that is not known either.
export function cicdProgress(
    run: { state: CicdState; startedat?: number; usualms?: number; progress?: number },
    now: number
): number {
    if (run.state !== "running") {
        return -1;
    }
    if (run.usualms > 0 && run.startedat > 0) {
        return Math.min(0.98, Math.max(0.02, (now - run.startedat) / run.usualms));
    }
    return run.progress ?? -1;
}

export type CicdLiveState = { live: CicdLive; reload: () => void };

// The project's live answer: asked when the panel opens and every 15 s while it is shown, kept current by wavesrv's
// event. null until the first answer.
export function useCicdLive(dir: string): CicdLiveState {
    const panelId = usePanelBlockId();
    const { scope, value: live, setValue, reload } = useMissionScope<CicdLive>(JSON.stringify([dir, panelId]), null);
    useEffect(() => {
        setValue(null);
        if (!dir) {
            return;
        }
        const requests = new MissionRequests();
        const take = (answer: CicdLive) => setValue((current) => newestCicdLive(current, answer));
        const ask = () => {
            const request = requests.begin();
            if (!request) {
                return;
            }
            fireAndForget(async () => {
                try {
                    const answer = await missionCicdLive(dir);
                    if (requests.accepts(request) && answer?.dir === dir) {
                        take(answer);
                    }
                } catch (e) {
                    console.log("CI/CD live answer:", e?.message ?? e);
                }
            });
        };
        scope.reload = ask;
        const unsubscribe = waveEventSubscribeSingle({
            eventType: MissionCicdEvent as WaveEventName,
            scope: dir,
            handler: (event) => {
                const answer = event.data as CicdLive;
                if (answer?.dir === dir && requests.hear()) {
                    take(answer);
                }
            },
        });
        ask();
        const stop = everyInPanel(panelId, whileShown(CicdLivePollMs), ask, "mission-cicd-live");
        return () => {
            requests.dispose();
            scope.reload = () => {};
            unsubscribe();
            stop();
        };
    }, [dir, scope, setValue, panelId]);
    return { live, reload };
}

export type CicdPlanState = { plan: CicdPlan; reload: () => void };

// The plan of the project, read when the panel opens and again when `stamp` moves: the snapshot's workflowsstamp, with
// the live answer's summary.lastendat when the last runs matter too (a run ended); never its revision, which moves with
// every step of every run.
export function useCicdPlan(dir: string, stamp?: string | number): CicdPlanState {
    const { scope, value: plan, setValue, reload } = useMissionScope<CicdPlan>(dir, null);
    useEffect(() => {
        if (!dir) {
            setValue(null);
            return;
        }
        const requests = new MissionRequests();
        const load = () => {
            const request = requests.begin();
            if (!request) {
                return;
            }
            fireAndForget(async () => {
                try {
                    const answer = await missionCicdPlan(dir);
                    if (requests.accepts(request) && answer?.dir === dir) {
                        setValue(answer);
                    }
                } catch (e) {
                    console.log("CI/CD plan:", e?.message ?? e);
                }
            });
        };
        scope.reload = load;
        load();
        return () => {
            requests.dispose();
            scope.reload = () => {};
        };
    }, [dir, stamp, scope, setValue]);
    return { plan, reload };
}
