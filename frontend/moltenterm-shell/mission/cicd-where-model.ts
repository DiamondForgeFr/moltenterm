// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where each job of the local CI runs, and why, as the CI/CD panel says it (#2984, FR-MC-053): the live answer's steps carry
// the place, the reason and the remote jobs of each job of a run (cicd-live-client.ts), and this file turns them into the
// words of the rows: a Tag per place, the reasons grouped, the place and the progress beside each step. Pure, so the rules are
// tested without the app; the words go through t(), and cicd-where.tsx only places them.

import { t, tCount } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { duration } from "../time-format";
import type { CicdRemote, CicdRun, CicdStep } from "./cicd-live-client";
import type { PhaseWhere } from "./run-row-model";

// The code of the reason a job that needs this computer gives for staying here (pkg/molten/mission/ci_placement.go).
const PinnedWhyCode = "mission.ci.placement.needsComputer";

// The one place that names where a job handed to the remote CI runs: GitHub's own runners, or a machine of the project's own
// by its label (#2982). Every surface that says it calls this, so naming a place changes one function.
export function placeName(runner?: string): string {
    return runner || t("mc.cicd.live.github");
}

// The machine of the project's own that ran every one of the remote steps, when they all ran on the same one: what a line that
// speaks of several jobs at once (a run's tag, its summary) can say. When one ran on GitHub's runners, or on another machine, the
// line keeps the one name the remote CI has, and each step still names its own place.
export function sharedRunner(steps: readonly CicdStep[]): string | undefined {
    const remote = steps.filter((step) => step.place === "remote");
    const first = remote[0]?.runner;
    return first && remote.every((step) => step.runner === first) ? first : undefined;
}

function isCi(run: CicdRun): boolean {
    return run.source === "ci";
}

function remoteSteps(run: CicdRun): CicdStep[] {
    return isCi(run) ? (run.steps ?? []).filter((step) => step.place === "remote") : [];
}

export type RunPlaces = { here: number; remote: number };

// How many of a local CI run's jobs run on this computer and how many were handed to the remote CI. A job whose place the
// record does not say (a run from before it was kept, a job reused) is counted nowhere.
export function runPlaces(run: CicdRun): RunPlaces {
    const steps = isCi(run) ? (run.steps ?? []) : [];
    return {
        here: steps.filter((step) => step.place === "local").length,
        remote: steps.filter((step) => step.place === "remote").length,
    };
}

// A run with jobs on both sides says each with its count; one that is all on one side says it once, as today.
export function runIsMixed(run: CicdRun): boolean {
    const { here, remote } = runPlaces(run);
    return here > 0 && remote > 0;
}

export type PlaceCount = { place: "local" | "remote"; text: string };

// The Tags of a run, in order: this computer, then the remote CI. A run that is not the local CI has the one it had.
export function runPlaceTags(run: CicdRun): PlaceCount[] {
    const { here, remote } = runPlaces(run);
    const local = t("mc.cicd.live.here");
    const away = placeName(sharedRunner(remoteSteps(run)));
    if (here > 0 && remote > 0) {
        return [
            { place: "local", text: t("mc.cicd.live.place.count", { place: local, count: here }) },
            { place: "remote", text: t("mc.cicd.live.place.count", { place: away, count: remote }) },
        ];
    }
    if (remote > 0 || run.place === "github") {
        return [{ place: "remote", text: away }];
    }
    return [{ place: "local", text: local }];
}

// The jobs handed to the remote CI among the runs, for the block's summary line.
export function handedJobs(runs: readonly CicdRun[]): number {
    return (runs ?? []).reduce((sum, run) => sum + remoteSteps(run).length, 0);
}

// "3 jobs handed to GitHub": the summary line's part, left out when none was handed.
export function handedSummary(runs: readonly CicdRun[]): string | false {
    const handed = handedJobs(runs);
    const place = placeName(sharedRunner((runs ?? []).flatMap(remoteSteps)));
    return handed > 0 && tCount("mc.cicd.live.summary.handed", handed, { place });
}

// What a finished run's line says of the jobs handed away: "2 on GitHub".
export function handedContext(run: CicdRun): string {
    const steps = remoteSteps(run);
    return steps.length > 0
        ? t("mc.cicd.live.ctx.onPlace", { count: steps.length, place: placeName(sharedRunner(steps)) })
        : "";
}

// What a GitHub run says of the jobs of the local CI it gives a verdict to: "gives 3 verdicts to the local CI".
export function servesContext(run: CicdRun): string {
    const count = run.source === "github" ? (run.serves?.length ?? 0) : 0;
    return count > 0 ? tCount("mc.cicd.live.ctx.gives", count, { count }) : "";
}

// The reason a step gives for being where it is, in the interface language.
export function stepWhy(step: CicdStep): string {
    return step.why ? serverText(step.whytext, step.why) : "";
}

function remoteJobName(step: CicdStep): string {
    const remotes = step.remote ?? [];
    if (remotes.length === 0) {
        return "";
    }
    return remotes.length > 1 ? `${remotes[0].name} +${remotes.length - 1}` : remotes[0].name;
}

// Where a step runs, beside its text: "here", "here · needs this computer", "GitHub · Typecheck". A step with no place (a build's
// phase, a job from before the place was kept) says nothing.
export function stepWhere(step: CicdStep): PhaseWhere | undefined {
    if (!step.place) {
        return undefined;
    }
    const tip = stepWhy(step);
    if (step.place === "remote") {
        const job = remoteJobName(step);
        const place = placeName(step.runner);
        return { kind: "remote", text: job ? t("mc.cicd.live.step.remote", { place, job }) : place, tip };
    }
    if (step.whytext?.code === PinnedWhyCode) {
        return { kind: "pinned", text: t("mc.cicd.live.step.pinned"), tip };
    }
    return { kind: step.back ? "back" : "here", text: t("mc.cicd.live.step.here"), tip };
}

function remoteProgress(remotes: readonly CicdRemote[]): string {
    const at = remotes.find((remote) => remote.subtotal > 0);
    return at ? `${at.subindex}/${at.subtotal}` : "";
}

// What a step says on its right, when the rows' usual rule (how long the running one has gone) is not all of it: the step of
// the remote job it is at ("4/7"), that its remote job is queued or its run not started, or how long a remote job took. Empty
// when the usual rule stands, which is every job that runs here.
export function stepMeta(step: CicdStep, now: number): string {
    if (step.place === "remote") {
        if (step.status === "todo" && step.wait && !step.where) {
            return t("mc.cicd.live.step.notStarted");
        }
        if (step.status === "running") {
            const remotes = step.remote ?? [];
            const progress = remoteProgress(remotes);
            if (progress) {
                return progress;
            }
            if (remotes.length > 0 && remotes.every((remote) => remote.status === "todo")) {
                return t("mc.cicd.live.step.queuedRemote", { place: placeName(step.runner) });
            }
            return step.startedat > 0 ? duration(now - step.startedat) : "";
        }
        if (step.status === "done" && step.startedat > 0 && step.finishedat > step.startedat) {
            return duration(step.finishedat - step.startedat);
        }
        return "";
    }
    return "";
}

// What a run waits for with nothing of it started: its jobs were handed over and the remote run has not begun. The run's
// timeline says it in its head, in the quiet colour (the run is not waiting for the developer).
export function waitsForRemote(run: CicdRun): boolean {
    return remoteSteps(run).some((step) => step.status === "todo" && !!step.wait && !step.where);
}

export type WhyGroup = {
    kind: PhaseWhere["kind"];
    // The jobs the reason is for, as the steps name them.
    names: string[];
    // The engine's own sentence, in the interface language.
    reason: string;
};

function whyKey(step: CicdStep): string {
    return `${step.place}|${step.back ? "back" : ""}|${step.whytext?.code ?? step.why}|${JSON.stringify(step.whytext?.vars ?? {})}`;
}

// The reasons of a run that handed jobs over or took them back, once each, with the jobs each one is for (#2984): the line under
// the run says it, and the detail of a job stays in its step's tip. A run that kept every job here has none to give. The
// reason a red run already says as its failure (a remote job that ended red) is not said twice.
export function runWhyGroups(run: CicdRun): WhyGroup[] {
    const steps = isCi(run) ? (run.steps ?? []) : [];
    if (!steps.some((step) => step.place === "remote" || step.back)) {
        return [];
    }
    const said = run.failure?.detail ? serverText(run.failure.detailtext, run.failure.detail) : "";
    const groups = new Map<string, WhyGroup>();
    for (const step of steps) {
        const reason = stepWhy(step);
        if (!reason || reason === said) {
            continue;
        }
        const key = whyKey(step);
        const group = groups.get(key) ?? { kind: stepWhere(step)?.kind ?? "here", names: [], reason };
        group.names.push(step.name);
        groups.set(key, group);
    }
    return [...groups.values()];
}

// The page of the remote job a step ran as: the one that failed, else the first.
export function remoteJobPage(step: CicdStep): string {
    const remotes = step.remote ?? [];
    return (remotes.find((remote) => remote.status === "failed") ?? remotes[0])?.url || step.url || "";
}

export type RemoteRunLink = { runid: number; url: string; runner?: string };

// The remote run a step's log belongs to, for the log's footer ("Run 9154 on GitHub"). null for a step that ran here.
export function remoteRunOf(step: CicdStep): RemoteRunLink {
    if (step?.place !== "remote") {
        return null;
    }
    const remote = (step.remote ?? []).find((job) => job.runid > 0);
    const url = remoteJobPage(step);
    return remote && url ? { runid: remote.runid, url, runner: step.runner || undefined } : null;
}

function failedRemoteStep(run: CicdRun): CicdStep | undefined {
    return isCi(run) ? (run.steps ?? []).find((s) => s.status === "failed" && s.place === "remote") : undefined;
}

// The page of the remote job that failed a red local CI run: it opens as "Remote log".
export function failedRemotePage(run: CicdRun): string {
    const step = failedRemoteStep(run);
    return step ? remoteJobPage(step) : "";
}

// The machine of the project's own that ran the remote job that failed the run, when one did.
export function failedRemoteRunner(run: CicdRun): string | undefined {
    return failedRemoteStep(run)?.runner || undefined;
}
