// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the CI/CD panel's "En direct" tab shows (#2696, epic #2693), computed from the live answer of wavesrv
// (cicd-live-client.ts): the pill on the Pipeline block's line, the runs in the order the developer needs them, the row of
// each run (run-row.tsx), and the lines of the runs that wait or ended. Pure, so the rules are tested without the app: the
// words go through t(), and the components over this file only place them.

import { labelled, t, tCount } from "../i18n/i18n";
import { hasKey } from "../i18n/i18n-core";
import { serverText } from "../i18n/server-text";
import type { StateMarkKind } from "../state-mark";
import { ago, duration } from "../time-format";
import { verifyLine } from "./builds-model";
import type { CicdLive, CicdPlace, CicdRun, CicdState, CicdStep, CicdSummary } from "./cicd-live-client";
import { githubStateMessage, type MissionGithub } from "./mission-model";
import type { PhaseStatus } from "./release-run";
import { type BandRow, type RowPhase, type RowTone, saysOf } from "./run-row-model";

// What the pipeline is doing, for the pill on the block's line: runs going or a red one held ("busy"), runs that only wait,
// or nothing at all ("rest").
export type CicdPillKind = "busy" | "waiting" | "rest";

export type CicdPill = {
    kind: CicdPillKind;
    running: number;
    failed: number;
    queued: number;
    // The last run that ended, 0 when none did: "at rest, last one 3 h ago".
    lastendat: number;
};

// Waiting runs are said only when nothing else is: the pill counts what needs the developer's eye first, and the
// waiting band has its own count.
export function cicdPill(summary: CicdSummary): CicdPill {
    const running = summary?.running ?? 0;
    const failed = summary?.failed ?? 0;
    const queued = summary?.queued ?? 0;
    const kind: CicdPillKind = running > 0 || failed > 0 ? "busy" : queued > 0 ? "waiting" : "rest";
    return { kind, running, failed, queued, lastendat: summary?.lastendat ?? 0 };
}

// The pill's tip: the same facts as sentences, with their plurals.
export function cicdPillTip(pill: CicdPill): string {
    if (pill.kind === "rest") {
        return t("mc.cicd.live.pill.tip.rest");
    }
    if (pill.kind === "waiting") {
        return tCount("mc.cicd.live.pill.tip.waiting", pill.queued, { count: pill.queued });
    }
    return [
        pill.running > 0 ? tCount("mc.cicd.live.pill.tip.running", pill.running, { count: pill.running }) : "",
        pill.failed > 0 ? tCount("mc.cicd.live.pill.tip.failed", pill.failed, { count: pill.failed }) : "",
    ]
        .filter((part) => part)
        .join(", ");
}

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
    pill: CicdPill;
    runs: CicdRun[];
    queued: CicdRun[];
    recent: CicdRun[];
    // Nothing goes and no red run is held: the block says so, in place of the runs.
    empty: boolean;
    githubNote: string;
};

export function cicdLiveView(live: CicdLive): CicdLiveView {
    const runs = orderedRuns(live?.runs);
    return {
        pill: cicdPill(live?.summary),
        runs,
        queued: live?.queued ?? [],
        recent: live?.recent ?? [],
        empty: runs.length === 0,
        githubNote: cicdGithubNote(live),
    };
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

// What a run goes on, under its name: where it runs and on what.
export function cicdRunContext(run: CicdRun): string {
    switch (run.source) {
        case "ci":
            return joined([t("mc.cicd.live.here"), shortSha(run.sha)]);
        case "github":
            return joined([
                t("mc.cicd.live.github"),
                eventWord(run.event),
                run.pr != null && !isScheduledOrByHand(run) ? run.branch : whereOf(run),
            ]);
        case "release":
            return joined([
                run.branch ? t("mc.cicd.live.ctx.branch", { branch: run.branch }) : "",
                run.tag ? t("mc.cicd.live.ctx.tag", { tag: run.tag }) : "",
            ]);
        default:
            return joined([t("mc.cicd.live.here"), whereOf(run)]);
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
        let progress = "";
        if (running) {
            progress = runningProgress(run, step, index, now);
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
        return joined([shortSha(run.sha), jobsGreen(run)]);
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
