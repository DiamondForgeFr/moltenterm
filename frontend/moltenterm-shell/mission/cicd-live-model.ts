// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the CI/CD panel's "En direct" tab shows (#2696, #2747, epic #2693), computed from the live answer of wavesrv
// (cicd-live-client.ts): the runs in the order the developer needs them, the summary line of each block (what runs, what
// waits, what ended), the row of each run (run-row.tsx), and the lines of the runs that wait or ended. Pure, so the rules are
// tested without the app: the words go through t(), and the components over this file only place them.

import { labelled, t, tCount } from "../i18n/i18n";
import { hasKey } from "../i18n/i18n-core";
import { serverText } from "../i18n/server-text";
import type { StateMarkKind } from "../state-mark";
import { summaryLine as line, type SummaryWords } from "../summary-line";
import { ago, duration } from "../time-format";
import { verifyLine } from "./builds-model";
import type { CicdLive, CicdPlace, CicdRun, CicdState, CicdStep } from "./cicd-live-client";
import { handedContext, handedSummary, servesContext, stepMeta, stepWhere } from "./cicd-where-model";
import { githubStateMessage, type MissionGithub } from "./mission-model";
import type { PhaseStatus } from "./release-run";
import { type BandRow, type RowPhase, type RowTone, saysOf } from "./run-row-model";

const MinuteMs = 60_000;

export function cicdIsRed(run: CicdRun): boolean {
    return run.state === "failure" || run.state === "interrupted";
}

export function cicdIsGoing(run: CicdRun): boolean {
    return run.state === "running" || run.state === "queued" || run.state === "waiting";
}

// What needs the developer first: the red runs held, the newest first, then the runs going, the one that started first on
// top. wavesrv sends them in this order; the same rule here keeps the tab right when a list is built from two answers.
export function orderedRuns(runs: readonly CicdRun[]): CicdRun[] {
    const red = (runs ?? []).filter((run) => run.state !== "running");
    const going = (runs ?? []).filter((run) => run.state === "running");
    red.sort((a, b) => (b.finishedat ?? 0) - (a.finishedat ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    going.sort((a, b) => (a.startedat ?? 0) - (b.startedat ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return [...red, ...going];
}

// Why GitHub's runs are not in the tab, in words ("" when GitHub can be read or has not been yet).
export function cicdGithubNote(live: CicdLive): string {
    if (!live?.githubstate || live.githubstate === "ok") {
        return "";
    }
    return githubStateMessage({ state: live.githubstate, message: live.githubmessage } as MissionGithub) ?? "";
}

export type CicdLiveView = {
    runs: CicdRun[];
    queued: CicdRun[];
    recent: CicdRun[];
    // The last run that ended, 0 when none did: the running block says it at rest and while things go.
    lastendat: number;
    // Nothing goes and no red run is held: the block says so, in place of the runs.
    empty: boolean;
    githubNote: string;
};

export function cicdLiveView(live: CicdLive): CicdLiveView {
    const runs = orderedRuns(live?.runs);
    return {
        runs,
        queued: live?.queued ?? [],
        recent: live?.recent ?? [],
        lastendat: live?.summary?.lastendat ?? 0,
        empty: runs.length === 0,
        githubNote: cicdGithubNote(live),
    };
}

// Where a list of runs stands, in words: "2 on this computer · 1 on GitHub". A place with none is left out.
function placesLine(w: SummaryWords, runs: readonly CicdRun[]): (string | false)[] {
    const here = runs.filter((run) => run.place === "local").length;
    const github = runs.filter((run) => run.place === "github").length;
    return [
        here > 0 && w.tc("mc.cicd.live.summary.here", here),
        github > 0 && w.tc("mc.cicd.live.summary.github", github),
        handedSummary(runs),
    ];
}

// EN COURS: the failure held first (the one thing the count does not say), where the runs are, and when the last run ended.
export function cicdRunningSummary(w: SummaryWords, view: CicdLiveView, now: number): string | undefined {
    const failed = view.runs.filter(cicdIsRed).length;
    const ended = ago(view.lastendat, now, "compact");
    return line([
        failed > 0 && w.tc("mc.cicd.live.summary.failed", failed),
        ...placesLine(w, view.runs),
        ended !== "" && w.t("mc.cicd.live.summary.lastEnded", { age: ended }),
    ]);
}

// EN ATTENTE: where the waiting runs are, and how long the oldest has waited (not said under a minute: "for now" is no age).
export function cicdWaitingSummary(w: SummaryWords, view: CicdLiveView, now: number): string | undefined {
    const since = view.queued.map((run) => run.createdat ?? 0).filter((at) => at > 0);
    const oldest = since.length > 0 ? Math.min(...since) : 0;
    return line([
        ...placesLine(w, view.queued),
        oldest > 0 &&
            now - oldest >= MinuteMs &&
            w.t("mc.cicd.live.summary.waitingOldest", { age: ago(oldest, now, "short") }),
    ]);
}

// TERMINÉS RÉCEMMENT: how many passed, how many failed, and when the last one ended.
export function cicdRecentSummary(w: SummaryWords, view: CicdLiveView, now: number): string | undefined {
    const succeeded = view.recent.filter((run) => run.state === "success").length;
    const failed = view.recent.filter(cicdIsRed).length;
    const ended = ago(Math.max(0, ...view.recent.map((run) => run.finishedat ?? 0)), now, "compact");
    return line([
        succeeded > 0 && w.tc("mc.cicd.live.summary.succeeded", succeeded),
        failed > 0 && w.tc("mc.cicd.live.summary.failed", failed),
        ended !== "" && w.t("mc.cicd.live.summary.lastFinished", { age: ended }),
    ]);
}

// The text of the empty state: both places when GitHub is read, this computer alone when it cannot be.
export function cicdEmptyText(view: CicdLiveView): string {
    return view.githubNote ? t("mc.cicd.live.emptyLocal") : t("mc.cicd.live.empty");
}

const ShaLength = 7;

function shortSha(sha: string): string {
    return (sha ?? "").slice(0, ShaLength);
}

// "develop @ 9f8e7d6", "develop" or "9f8e7d6": where the run is, from what it knows.
function whereOf(run: CicdRun): string {
    const sha = shortSha(run.sha);
    if (run.branch && sha) {
        return t("mc.cicd.live.ctx.branchSha", { branch: run.branch, sha });
    }
    return run.branch || sha;
}

function isScheduledOrByHand(run: CicdRun): boolean {
    return run.event === "schedule" || run.event === "workflow_dispatch";
}

// A GitHub event in the app's words when it has some (schedule, push, pull_request…), GitHub's own otherwise.
export function eventWord(event: string): string {
    const key = `mc.github.event.${event}`;
    return event && hasKey(key) ? t(key) : (event ?? "");
}

// The name of a run on its row while it goes: what it is, as the developer calls it.
export function cicdRunName(run: CicdRun): string {
    if (run.source === "ci") {
        const where = run.branch || shortSha(run.sha);
        return where ? t("mc.cicd.live.name.ci", { where }) : t("mc.cicd.live.name.ciBare");
    }
    if (run.source === "github") {
        if (run.pr != null && !isScheduledOrByHand(run)) {
            return t("mc.cicd.live.name.githubPr", { workflow: run.name, number: run.pr.number });
        }
        if (isScheduledOrByHand(run) || !run.branch) {
            return run.name;
        }
        return t("mc.cicd.live.name.githubBranch", { workflow: run.name, branch: run.branch });
    }
    if (run.name) {
        return run.name;
    }
    return run.tag ? t("project.band.release", { tag: run.tag }) : run.ref;
}

// The name of a run on a compact row (it waits or ended): the same, with the event that started a GitHub run.
export function cicdCompactName(run: CicdRun): string {
    if (run.source !== "github") {
        return cicdRunName(run);
    }
    if (run.pr != null && !isScheduledOrByHand(run)) {
        return t("mc.cicd.live.name.compactPr", { workflow: run.name, number: run.pr.number });
    }
    if (isScheduledOrByHand(run) || !run.branch) {
        return run.name;
    }
    return t("mc.cicd.live.name.compactEvent", {
        workflow: run.name,
        branch: run.branch,
        event: eventWord(run.event),
    });
}

// The word that heads a run's unfolded steps ("CI locale · 3 / 6"): what the run is, not where it is.
export function cicdStepsTitle(run: CicdRun): string {
    if (run.source === "ci") {
        return t("mc.cicd.live.name.ciBare");
    }
    return run.source === "github" ? run.name : cicdRunName(run);
}

export type CicdRunLink = { kind: "pr" | "ticket"; number: number; url: string };

// The pull request or the ticket a run belongs to, as one button: a GitHub run names its pull request, a run of this
// computer its ticket (the pull request when it has none). github is the repository's address, empty when it has none.
export function cicdRunLink(run: CicdRun, github: string): CicdRunLink {
    const pr: CicdRunLink = run.pr?.url ? { kind: "pr", number: run.pr.number, url: run.pr.url } : null;
    const ticket: CicdRunLink =
        run.ticket > 0 && github ? { kind: "ticket", number: run.ticket, url: `${github}/issues/${run.ticket}` } : null;
    return run.place === "github" ? (pr ?? ticket) : (ticket ?? pr);
}

function joined(parts: string[]): string {
    return parts.filter((part) => part).join(" · ");
}

// What a run goes on, under its name: what started it and on what. Where it runs is the place tag beside the name (#2747).
export function cicdRunContext(run: CicdRun): string {
    switch (run.source) {
        case "ci":
            return shortSha(run.sha);
        case "github":
            return joined([
                eventWord(run.event),
                run.pr != null && !isScheduledOrByHand(run) ? run.branch : whereOf(run),
                servesContext(run),
            ]);
        case "release":
            return joined([
                run.branch ? t("mc.cicd.live.ctx.branch", { branch: run.branch }) : "",
                run.tag ? t("mc.cicd.live.ctx.tag", { tag: run.tag }) : "",
            ]);
        default:
            return whereOf(run);
    }
}

// Why a red run is red, in one line: the step, and what it says about itself ("Full suites : 3 Go tests failed").
export function cicdFailureLine(run: CicdRun): string {
    const failure = run.failure;
    const detail = failure?.detail ? serverText(failure.detailtext, failure.detail) : "";
    if (failure?.step && detail) {
        return labelled(failure.step, detail);
    }
    if (detail) {
        return detail;
    }
    if (failure?.step && failure.sub) {
        return labelled(failure.step, t("mc.cicd.live.failedSub", { sub: failure.sub }));
    }
    if (failure?.step) {
        return t("mc.cicd.live.failedStep", { step: failure.step });
    }
    if (run.error) {
        return serverText(run.errortext, run.error);
    }
    return t(run.state === "interrupted" ? "mc.cicd.live.interrupted" : "mc.cicd.live.failedGeneric");
}

function noteOf(run: CicdRun): string {
    if (cicdIsRed(run)) {
        return cicdFailureLine(run);
    }
    if (run.state === "cancelled") {
        return t("mc.cicd.live.cancelled");
    }
    if (run.wait && run.state === "running") {
        return serverText(run.waittext, run.wait);
    }
    return run.preparing ? t("mc.cicd.live.preparing") : "";
}

const MinShare = 0.02;
const MaxShare = 0.98;
const IndeterminateFill = 0.4;

// How far the step that runs is. A job of the local CI says how long it has gone, as the CI's own tab does; another source
// says its share of the step's usual time when it knows it, else the step of the job it is at (GitHub), else how long it
// has gone.
function runningProgress(run: CicdRun, step: CicdStep, index: number, now: number): string {
    const started = step.startedat ?? 0;
    if (run.source !== "ci" && step.usualms > 0 && started > 0) {
        const share = Math.min(Math.max((now - started) / step.usualms, MinShare), MaxShare);
        return t("project.band.percent", { percent: Math.round(share * 100) });
    }
    const at = run.now;
    if (run.source === "github" && at?.index === index && at.subtotal > 0) {
        return `${at.subindex}/${at.subtotal}`;
    }
    return started > 0 ? duration(now - started) : "";
}

export function cicdPhases(run: CicdRun, now: number): RowPhase[] {
    return (run.steps ?? []).map((step, index): RowPhase => {
        const status = step.status as PhaseStatus;
        const running = status === "running";
        const current = running || status === "failed" || status === "waiting";
        const meta = run.source === "ci" ? stepMeta(step, now) : "";
        let progress = "";
        if (running) {
            progress = meta || runningProgress(run, step, index, now);
        } else if (current) {
            progress = saysOf(status);
        }
        return {
            id: step.id,
            label: step.name,
            status,
            fill: status === "done" || status === "failed" ? 1 : running ? IndeterminateFill : 0,
            current,
            progress,
            says: saysOf(status),
            lane: run.source === "ci" ? step.lane || undefined : undefined,
            where: run.source === "ci" ? stepWhere(step) : undefined,
            meta: meta || undefined,
        };
    });
}

function toneOf(run: CicdRun): RowTone {
    if (cicdIsRed(run)) {
        return "failed";
    }
    return run.state === "queued" || run.state === "waiting" ? "waiting" : "working";
}

// The row of a run, in the shape the Project band's rows have, so the same RunRow draws both.
export function cicdBandRow(run: CicdRun, now: number, compact?: boolean): BandRow {
    const going = cicdIsGoing(run);
    return {
        id: run.id,
        kind: run.source === "build" ? "build" : run.source === "release" ? "release" : "work",
        tone: toneOf(run),
        name: compact ? cicdCompactName(run) : cicdRunName(run),
        context: compact ? cicdCompactContext(run) : cicdRunContext(run),
        note: compact ? "" : noteOf(run),
        verification: !compact && run.source === "build" && run.verify ? verifyLine(run.verify) : undefined,
        phases: compact ? [] : cicdPhases(run, now),
        startedat: run.startedat ?? 0,
        endedat: going ? 0 : (run.finishedat ?? 0),
        estimateMs: going ? (run.usualms ?? 0) : 0,
    };
}

function jobsGreen(run: CicdRun): string {
    const done = (run.steps ?? []).filter((step) => step.status === "done").length;
    return done > 0 ? tCount("mc.cicd.live.jobsGreen", done, { count: done }) : "";
}

// What a run that waits or ended says under its name: where it ran and how it ended, or what it is for.
function cicdCompactContext(run: CicdRun): string {
    if (run.state === "queued" || run.state === "waiting") {
        return run.title || run.branch || "";
    }
    if (cicdIsRed(run)) {
        return joined([run.source === "ci" ? shortSha(run.sha) : whereOf(run), cicdFailureLine(run)]);
    }
    if (run.state === "cancelled") {
        return joined([whereOf(run), t("mc.cicd.live.cancelled")]);
    }
    if (run.source === "ci") {
        return joined([shortSha(run.sha), jobsGreen(run), handedContext(run)]);
    }
    return joined([whereOf(run), run.source === "github" ? (run.title ?? "") : ""]);
}

const StateMarks: Record<CicdState, StateMarkKind> = {
    running: "running",
    queued: "waiting",
    waiting: "waiting",
    success: "ready",
    failure: "blocked",
    interrupted: "blocked",
    cancelled: "draft",
    neutral: "draft",
};

export function cicdStateMark(state: CicdState): StateMarkKind {
    return StateMarks[state] ?? "draft";
}

export type CicdCompactRow = {
    run: CicdRun;
    row: BandRow;
    mark: StateMarkKind;
    place: CicdPlace;
    // How a waiting run waits ("queued", "needs approval"); a run that ended says its time itself.
    timeText?: string;
    // When it ended, or for how long it has waited.
    age: string;
};

// The line of a run that waits or ended.
export function cicdCompactRow(run: CicdRun, now: number): CicdCompactRow {
    const waiting = run.state === "queued" || run.state === "waiting";
    const since = ago(run.createdat, now, "short");
    return {
        run,
        row: cicdBandRow(run, now, true),
        mark: cicdStateMark(run.state),
        place: run.place,
        timeText: waiting ? t(run.state === "queued" ? "mc.cicd.live.queued" : "mc.cicd.live.approval") : undefined,
        age: waiting ? (since ? t("mc.cicd.live.since", { age: since }) : "") : ago(run.finishedat, now, "compact"),
    };
}
