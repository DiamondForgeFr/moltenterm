// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Jobs tab by trigger (#2698, epic #2693): every job of the project filed once under how it starts
// (on a schedule, by hand, on an event), its row in words, and the filter and the summary over them. wavesrv reads the
// facts (the plan, pkg/molten/mission/cicd_plan.go); the words come from the existing rules (ci-jobs-model.ts) and the
// mc.jobs.page.* keys. Apart from the components so it can be tested without the app. Nothing here makes a description
// up: a job's text is its file's.

import { labelled, t, tCount } from "../i18n/i18n";
import { ago, duration, unit, when } from "../time-format";
import {
    andList,
    CatalogueWorkflow,
    conditionWords,
    cronWords,
    jobLabel,
    lastWorkflowRun,
    needsWords,
    stripExpression,
    triggerWords,
    WorkflowTrigger,
} from "./ci-jobs-model";
import { jobRunner, jobWhere, placeFits, type JobWhere } from "./ci-jobs-where-model";
import { CiJobRecord, ciRunLabel, CiRunRecord, CiStatus } from "./ci-model";
import type { CiRunners } from "./ci-runners-model";
import { cicdProgress, type CicdAction, type CicdJob, type CicdLast, type CicdTrigger } from "./cicd-live-client";
import { placeName } from "./cicd-where-model";
import { isProductionLike } from "./deploy-model";
import { nextRuns, parseCron, WorkflowRun } from "./github";
import type { CiPlacements } from "./mission-model";

export type JobFilter = "all" | "local" | "github";

export const JobFilters: readonly JobFilter[] = ["all", "local", "github"];

// The three blocks, in the developer's order, and the groups each one holds (a band head over its rows). A job of a
// schedule stands alone in its block: the band "all" has no head.
export type JobBandId = "all" | "local" | "pipeline" | "dispatch" | "pullrequests" | "tags" | "events";

export type JobBand = { id: JobBandId; jobs: CicdJob[] };

export type JobBlock = { trigger: CicdTrigger; bands: JobBand[]; count: number };

const BlockOrder: readonly CicdTrigger[] = ["schedule", "manual", "event"];

const BandOrder: Record<CicdTrigger, readonly JobBandId[]> = {
    schedule: ["all"],
    manual: ["local", "pipeline", "dispatch"],
    event: ["pullrequests", "tags", "events"],
};

// A schedule that runs at night is "every night"; the hours before this one are the night.
const NightEndsAtHour = 6;
const MinuteMs = 60_000;
const HoursPerDay = 24;
const MinutesPerHour = 60;
// A time ahead speaks in hours up to two days, then in days (as time-format's relative ages do).
const InHoursLimit = 48;
// A usual duration under this is said to the second, to the ten seconds up to ten minutes, then by the minute.
const UsualSecondsBelowMs = 60_000;
const UsualCoarseFromMs = 600_000;
const UsualRoundMs = 10_000;

// ---- Filing ----

// placements: where wavesrv puts each job of the local CI (#2984): a job that can go to the remote CI is under "GitHub" too.
export function jobMatches(job: CicdJob, query: string, filter: JobFilter, placements?: CiPlacements): boolean {
    if (!placeFits(job, filter, placements)) {
        return false;
    }
    const needle = (query ?? "").trim().toLowerCase();
    if (!needle) {
        return true;
    }
    const text = [
        job.name,
        job.key,
        job.group,
        job.workflow,
        job.file,
        job.lane,
        job.description,
        job.run,
        job.environment,
    ]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
    return needle.split(/\s+/).every((word) => text.includes(word));
}

export function filterJobs(
    jobs: readonly CicdJob[],
    query: string,
    filter: JobFilter,
    placements?: CiPlacements
): CicdJob[] {
    return (jobs ?? []).filter((job) => jobMatches(job, query, filter, placements));
}

function isTagPush(trigger: WorkflowTrigger): boolean {
    return trigger.event === "push" && (trigger.tags?.length ?? 0) > 0 && (trigger.branches?.length ?? 0) === 0;
}

const PullRequestSide = ["pull_request", "pull_request_target", "merge_group", "push"];

// The family of an event job: a tag (a version's cut) before pull requests and merges, whatever else the workflow
// listens to, since a release workflow also checks itself on pull requests; every other event apart.
function eventBand(triggers: readonly WorkflowTrigger[]): JobBandId {
    const events = (triggers ?? []).filter((tr) => tr.event !== "schedule" && tr.event !== "workflow_dispatch");
    if (events.some((tr) => isTagPush(tr) || tr.event === "release")) {
        return "tags";
    }
    if (events.some((tr) => PullRequestSide.includes(tr.event))) {
        return "pullrequests";
    }
    return "events";
}

export function bandOf(job: CicdJob): JobBandId {
    switch (job.trigger) {
        case "schedule":
            return "all";
        case "manual":
            return job.kind === "local" ? "local" : job.kind === "workflow" ? "dispatch" : "pipeline";
    }
    return eventBand(job.triggers);
}

// Every job once: under a schedule when its workflow has one, else under an event, else under what someone starts.
export function groupJobs(jobs: readonly CicdJob[]): JobBlock[] {
    const blocks: JobBlock[] = [];
    for (const trigger of BlockOrder) {
        const own = (jobs ?? []).filter((job) => job.trigger === trigger);
        if (own.length === 0) {
            continue;
        }
        const bands = BandOrder[trigger]
            .map((id) => ({ id, jobs: own.filter((job) => bandOf(job) === id) }))
            .filter((band) => band.jobs.length > 0);
        blocks.push({ trigger, bands, count: own.length });
    }
    return blocks;
}

export type JobCounts = { total: number; schedule: number; event: number; manual: number };

export function countJobs(jobs: readonly CicdJob[]): JobCounts {
    const counts: JobCounts = { total: 0, schedule: 0, event: 0, manual: 0 };
    for (const job of jobs ?? []) {
        counts.total++;
        if (job.trigger in counts) {
            counts[job.trigger]++;
        }
    }
    return counts;
}

// ---- Schedules ----

function localClock(at: Date): string {
    return when(at, "clock");
}

// A cron in words of this computer's time: "Every night at 04:00", "Every Monday at 07:00". GitHub reads crons in UTC, so
// a time of day is moved to the local clock of its next run; every other shape keeps the words of cronWords (UTC).
export function cronLocalWords(expression: string, now: number): string {
    const cron = parseCron(expression ?? "");
    if (
        cron == null ||
        cron.minutes.length !== 1 ||
        cron.hours.length !== 1 ||
        cron.days != null ||
        cron.months.length !== 12
    ) {
        return cronWords(expression);
    }
    const runs = nextRuns(expression, new Date(now), cron.weekdays?.length ?? 1);
    if (runs.length === 0) {
        return cronWords(expression);
    }
    const at = localClock(runs[0]);
    if (cron.weekdays == null) {
        const key = runs[0].getHours() < NightEndsAtHour ? "everyNight" : "everyDay";
        return t(`mc.jobs.page.schedule.${key}`, { at });
    }
    const days = [...new Map(runs.map((run) => [run.getDay(), run])).values()].sort(
        (a, b) => ((a.getDay() + 6) % 7) - ((b.getDay() + 6) % 7)
    );
    if (days.map((d) => d.getDay()).join() === "1,2,3,4,5") {
        return t("mc.jobs.page.schedule.everyWeekday", { at });
    }
    return t("mc.jobs.page.schedule.everyDays", { days: andList(days.map((d) => when(d, "weekday"))), at });
}

// "in 6 h", "in 4 d": how far ahead a time is, in the units of the Jobs list.
export function inWords(ms: number): string {
    const minutes = Math.round(ms / MinuteMs);
    let time: string;
    if (ms < MinuteMs) {
        time = t("time.lessThanMinute");
    } else if (minutes < MinutesPerHour) {
        time = unit(minutes, "minute");
    } else if (minutes < InHoursLimit * MinutesPerHour) {
        time = unit(Math.round(minutes / MinutesPerHour), "hour");
    } else {
        time = unit(Math.round(minutes / (MinutesPerHour * HoursPerDay)), "day");
    }
    return t("mc.jobs.page.in", { time });
}

function cronsOf(job: CicdJob): string[] {
    return (job.triggers ?? []).flatMap((tr) => (tr.event === "schedule" ? (tr.crons ?? []) : []));
}

function nextRunOf(cron: string, now: number): number {
    return nextRuns(cron, new Date(now), 1)[0]?.getTime() ?? 0;
}

// The soonest run of a job's schedules after now, read from the crons so a tab left open stays right; the plan's own
// answer when no cron can be read here.
export function nextRunAt(job: CicdJob, now: number): number {
    const times = cronsOf(job)
        .map((cron) => nextRunOf(cron, now))
        .filter((at) => at > 0);
    if (times.length > 0) {
        return Math.min(...times);
    }
    return job.nextat > now ? job.nextat : 0;
}

export type NextScheduled = { at: number; workflow: string };

export function nextScheduled(jobs: readonly CicdJob[], now: number): NextScheduled {
    let best: NextScheduled = null;
    for (const job of jobs ?? []) {
        const at = job.trigger === "schedule" ? nextRunAt(job, now) : 0;
        if (at > 0 && (best == null || at < best.at)) {
            best = { at, workflow: job.workflow || job.group || job.file || "" };
        }
    }
    return best;
}

// ---- A row ----

export type FactSymbol =
    | "schedule"
    | "manual"
    | "pullrequest"
    | "push"
    | "tag"
    | "comment"
    | "workflow"
    | "event"
    | "condition"
    | "here"
    | "pinned"
    | "remote";

export type RelationSymbol = "after" | "call" | "security" | "release" | "tag" | "ci" | "verdict";

// code: an expression the words cannot say, shown after the text as it is.
export type JobFact = { symbol: FactSymbol; text: string; tip?: string; code?: string };

export type JobRelation = { symbol: RelationSymbol; text: string; tip?: string };

export type StatusKind = "running" | "ready" | "blocked" | "waiting" | "draft";

// url: the run it speaks of, on GitHub.
export type JobStatus = { kind: StatusKind; text: string; tip?: string; url?: string };

export type JobLaunch = "build" | "step" | "deploy" | "sync" | "release";

export type JobAsk = { kind: "workflow" | "local"; file?: string; job: string };

export type JobRowModel = {
    id: string;
    title: string;
    // A local job's lane, before its name.
    lane?: string;
    // Where it runs, as a tag after the name: a local CI job's place is `where`'s.
    place?: "local" | "github";
    // The label of the project's own machine the job runs on (#2982): the tag says it where it would say GitHub.
    runner?: string;
    // A local CI job's place, where that comes from and the choices of its menu (#2984).
    where?: JobWhere;
    idText: string;
    idTip?: string;
    description?: string;
    // The job can be described by the workspace's agent when it has no description.
    ask?: JobAsk;
    facts: JobFact[];
    relations: JobRelation[];
    status: JobStatus;
    usual?: string;
    launch?: JobLaunch;
    // The launch asks first (a deploy to production), so its button says "Run…".
    launchAsks?: boolean;
    open?: { path: string; line: number };
    compact: boolean;
};

function lowerFirst(text: string): string {
    if (text.length < 2 || text[1] === text[1].toUpperCase()) {
        return text;
    }
    return text[0].toLowerCase() + text.slice(1);
}

function eventIcon(trigger: WorkflowTrigger): FactSymbol {
    switch (trigger.event) {
        case "schedule":
            return "schedule";
        case "workflow_dispatch":
            return "manual";
        case "pull_request":
        case "pull_request_target":
        case "merge_group":
            return "pullrequest";
        case "push":
            return isTagPush(trigger) ? "tag" : "push";
        case "release":
        case "create":
        case "delete":
            return "tag";
        case "issues":
        case "issue_comment":
        case "pull_request_review":
        case "pull_request_review_comment":
        case "discussion":
            return "comment";
        case "workflow_run":
        case "workflow_call":
            return "workflow";
    }
    return "event";
}

// Another way a job with a schedule, or on events, also starts: "also by hand", "also on pull requests…".
function alsoFact(trigger: WorkflowTrigger): JobFact {
    if (trigger.event === "workflow_dispatch") {
        const text = trigger.inputs?.length
            ? t("mc.jobs.page.alsoByHandInputs", { inputs: andList(trigger.inputs) })
            : t("mc.jobs.page.alsoByHand");
        return { symbol: "manual", text };
    }
    return { symbol: eventIcon(trigger), text: t("mc.jobs.page.also", { what: lowerFirst(triggerWords(trigger)) }) };
}

// A schedule's line: its words, when it runs next, and in the tip the cron itself with its time in UTC.
export function scheduleFacts(job: CicdJob, now: number): JobFact[] {
    return cronsOf(job).map((cron) => {
        const next = nextRuns(cron, new Date(now), 1)[0];
        const words = cronLocalWords(cron, now);
        const text = next
            ? t("mc.jobs.page.schedule.line", { when: words, next: inWords(next.getTime() - now) })
            : words;
        const tip = [
            t("mc.jobs.page.schedule.tip", { cron }),
            next ? t("mc.jobs.page.schedule.tipNext", { next: when(next, "weekdayDayClock") }) : "",
        ]
            .filter(Boolean)
            .join(" · ");
        return { symbol: "schedule", text, tip };
    });
}

// What starts a job that someone starts, by kind: the pipeline's builds, steps, deploys, release and syncs.
function manualFact(job: CicdJob, action: CicdAction): JobFact {
    switch (job.kind) {
        case "build":
            return { symbol: "manual", text: t("mc.jobs.page.manual.build") };
        case "release":
            return { symbol: "manual", text: t("mc.jobs.page.manual.release") };
        case "sync":
            return { symbol: "manual", text: t("mc.jobs.page.manual.sync") };
        case "deploy":
            return {
                symbol: "manual",
                text: t(deployAsks(job, action) ? "mc.jobs.page.manual.deployAsks" : "mc.jobs.page.manual.deploy"),
            };
    }
    return { symbol: "manual", text: t("mc.jobs.page.manual.step") };
}

function deployAsks(job: CicdJob, action: CicdAction): boolean {
    return action?.confirm === true || isProductionLike(job.environment);
}

export function triggerFacts(job: CicdJob, now: number, action?: CicdAction): JobFact[] {
    if (job.kind !== "workflow") {
        return job.kind === "local" ? [] : [manualFact(job, action)];
    }
    const facts: JobFact[] = [];
    const triggers = job.triggers ?? [];
    if (job.trigger === "schedule") {
        facts.push(...scheduleFacts(job, now));
        facts.push(...triggers.filter((tr) => tr.event !== "schedule").map(alsoFact));
    } else if (job.trigger === "event") {
        for (const tr of triggers) {
            facts.push(
                tr.event === "workflow_dispatch" ? alsoFact(tr) : { symbol: eventIcon(tr), text: triggerWords(tr) }
            );
        }
    } else {
        facts.push(...triggers.map((tr) => ({ symbol: eventIcon(tr), text: triggerWords(tr) })));
    }
    if (job.if) {
        const words = conditionWords(job.if);
        const label = t("mc.jobs.page.onlyIf");
        facts.push(
            words
                ? { symbol: "condition", text: labelled(label, words) }
                : { symbol: "condition", text: label, code: stripExpression(job.if) }
        );
    }
    return facts;
}

// A glob of ci.security's checks: `*` stands for any text.
function globMatches(glob: string, text: string): boolean {
    const pattern = glob
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${pattern}$`, "i").test(text.trim());
}

// ci.security names the checks that are the pipeline's dependency or security scan, as "workflow / job" or by name.
export function isSecurityScan(job: CicdJob, checks: readonly string[]): boolean {
    if (job.kind !== "workflow" || !checks?.length) {
        return false;
    }
    const label = jobLabel({ id: job.key, name: job.name, line: 0 });
    const names = [
        label,
        job.key,
        `${job.workflow || job.group} / ${label}`,
        `${job.workflow || job.group} / ${job.key}`,
    ];
    return checks.some((check) => names.some((name) => globMatches(check, name)));
}

function isTagWorkflow(job: CicdJob): boolean {
    return job.kind === "workflow" && (job.triggers ?? []).some((tr) => isTagPush(tr) || tr.event === "release");
}

// The files of the workflows a pushed tag starts, which a release waits for.
export function tagWorkflowFiles(jobs: readonly CicdJob[]): string[] {
    return [...new Set((jobs ?? []).filter(isTagWorkflow).map((job) => job.file))];
}

function usesName(uses: string): string {
    const path = (uses ?? "").split("@")[0];
    return path.split("/").pop() || uses;
}

export type JobRowContext = {
    now: number;
    jobs: readonly CicdJob[];
    actions: readonly CicdAction[];
    // The catalogue's workflows by file: the file's path and the header comment.
    workflows: ReadonlyMap<string, CatalogueWorkflow>;
    workflowRuns: readonly WorkflowRun[];
    // The last result of each local job, by its name (localJobLasts).
    locals: ReadonlyMap<string, LocalJobLast>;
    pipelinePath: string;
    // ci.security's checks.
    securityChecks: readonly string[];
    hasRelease: boolean;
    // Where each job of the local CI goes (#2984); absent while it is not read.
    placements?: CiPlacements;
    // The machines of the project's own and the jobs of the local CI that run on each (#2982): a job that goes remote on one is
    // named by its label; absent while it is not read.
    runners?: CiRunners;
};

// The job before this one in its lane: a lane's jobs run in order and a failure stops the rest of it.
function laneBefore(job: CicdJob, jobs: readonly CicdJob[]): CicdJob[] {
    return jobs
        .filter((j) => j.kind === "local" && j.lane === job.lane && (j.order ?? 0) < (job.order ?? 0))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function jobRelations(
    job: CicdJob,
    ctx: Pick<JobRowContext, "jobs" | "securityChecks" | "hasRelease">
): JobRelation[] {
    const relations: JobRelation[] = [];
    if (job.kind === "workflow") {
        const siblings = ctx.jobs
            .filter((j) => j.kind === "workflow" && j.file === job.file)
            .map((j) => ({ id: j.key, name: j.name, line: 0 }));
        const after = needsWords(job.needs, siblings);
        if (after) {
            relations.push({ symbol: "after", text: t("mc.jobs.page.after", { jobs: after }) });
        }
        if (job.uses) {
            relations.push({
                symbol: "call",
                text: t("mc.jobs.page.calls", { workflow: usesName(job.uses) }),
                tip: job.uses,
            });
        }
        if (isSecurityScan(job, ctx.securityChecks)) {
            relations.push({
                symbol: "security",
                text: t("mc.jobs.page.security"),
                tip: t("mc.jobs.page.securityTip"),
            });
        }
        if (ctx.hasRelease && isTagWorkflow(job)) {
            relations.push({
                symbol: "release",
                text: t("mc.jobs.page.releaseWaits"),
                tip: t("mc.jobs.page.releaseWaitsTip"),
            });
        }
    }
    if (job.kind === "local") {
        const before = laneBefore(job, ctx.jobs);
        if (before.length > 0) {
            relations.push({
                symbol: "after",
                text: t("mc.jobs.page.after", { jobs: before[before.length - 1].name }),
                tip: t("mc.jobs.page.laneTip", { lane: job.lane, jobs: andList(before.map((j) => j.name)) }),
            });
        }
    }
    if (job.kind === "build" && job.verifies) {
        const local = job.verifies === "ci-local";
        relations.push({
            symbol: "ci",
            text: t(local ? "mc.jobs.page.verifiesLocal" : "mc.jobs.page.verifies"),
            tip: t(local ? "mc.jobs.page.verifiesLocalTip" : "mc.jobs.page.verifiesTip"),
        });
    }
    if (job.kind === "release") {
        const files = tagWorkflowFiles(ctx.jobs);
        if (files.length > 0) {
            relations.push({ symbol: "tag", text: t("mc.jobs.page.pushesTag", { workflows: andList(files) }) });
        }
    }
    return relations;
}

// ---- A job's last result ----

const UsualPrefix = "mc.jobs.page.status.usual";

// "~20 s", "~1 min 40", "~9 min", "~45 min": an estimate, so to the ten seconds under ten minutes.
export function usualWords(ms: number): string {
    if (!(ms > 0)) {
        return "";
    }
    let time: string;
    if (ms < UsualSecondsBelowMs) {
        time = duration(ms, "precise");
    } else if (ms < UsualCoarseFromMs) {
        const tens = Math.round(ms / UsualRoundMs) * UsualRoundMs;
        time = duration(tens, tens % MinuteMs === 0 ? "coarse" : "precise");
    } else {
        time = duration(ms, "coarse");
    }
    return t(UsualPrefix, { time });
}

function endedWords(key: string, last: CicdLast, now: number): string {
    return t(`mc.jobs.page.status.${key}`, { when: ago(last.finishedat || last.startedat, now, "compact") }).trim();
}

// What the last run of a job's action or workflow says: a state mark and words.
export function lastStatus(last: CicdLast, now: number, tip?: string, url?: string): JobStatus {
    if (last == null) {
        return { kind: "draft", text: t("mc.jobs.page.status.never") };
    }
    const base = { tip, url };
    switch (last.state) {
        case "running": {
            const running = t("mc.jobs.page.status.running");
            if (last.tag) {
                return { kind: "running", text: t("mc.jobs.page.status.runningTag", { tag: last.tag }), ...base };
            }
            // The answer's progress is the share at the moment it was built: the clock moves it on.
            const progress = cicdProgress(last, now);
            const detail =
                progress >= 0
                    ? `${Math.round(progress * 100)} %`
                    : last.step || (last.startedat ? duration(now - last.startedat, "precise") : "");
            return { kind: "running", text: detail ? `${running} · ${detail}` : running, ...base };
        }
        case "queued":
            return { kind: "waiting", text: t("mc.jobs.page.status.queued"), ...base };
        case "waiting":
            return { kind: "waiting", text: t("mc.jobs.page.status.waiting"), ...base };
        case "success":
            return { kind: "ready", text: endedWords("success", last, now), ...base };
        case "failure":
            return { kind: "blocked", text: endedWords("failure", last, now), ...base };
        case "cancelled":
            return { kind: "draft", text: endedWords("cancelled", last, now), ...base };
        case "interrupted":
            return { kind: "waiting", text: endedWords("interrupted", last, now), ...base };
    }
    return { kind: "draft", text: endedWords("neutral", last, now), ...base };
}

// The status each local job ended with in the most recent run that ran it. A job that has not started is "waiting" only
// in a run that goes on: a finished run that stopped before it says nothing about it, so the run before speaks.
export type LocalJobLast = {
    status: CiStatus;
    run: CiRunRecord;
    startedat?: number;
    finishedat?: number;
    // The record of the job in that run: where it ran, and the remote run that gave its verdict (#2984).
    job?: CiJobRecord;
};

export function localJobLasts(runs: readonly CiRunRecord[]): Map<string, LocalJobLast> {
    const out = new Map<string, LocalJobLast>();
    for (const run of runs ?? []) {
        const going = run.status === "running" || run.status === "queued";
        for (const job of run.jobs ?? []) {
            if (out.has(job.name) || (job.status === "queued" && !going)) {
                continue;
            }
            out.set(job.name, { status: job.status, run, startedat: job.startedat, finishedat: job.finishedat, job });
        }
    }
    return out;
}

// Where a job's last run ran, in the words of "green on …": the branch for a job that ran here, the remote CI and its run for
// one that was handed over (#2984).
function ranOn(last: LocalJobLast): string {
    if (last.job?.place !== "remote") {
        return ciRunLabel(last.run, t);
    }
    const run = last.job.remote?.find((remote) => remote.runid > 0)?.runid;
    const place = placeName(last.job.runner);
    return run ? t("mc.jobs.page.status.onRun", { place, run }) : place;
}

export function localStatus(last: LocalJobLast, now: number): JobStatus {
    if (last == null) {
        return { kind: "draft", text: t("mc.jobs.page.status.never") };
    }
    const on = ranOn(last);
    const url = last.job?.place === "remote" ? last.job.url || undefined : undefined;
    const tip = last.finishedat ? ago(last.finishedat, now, "compact") : undefined;
    switch (last.status) {
        case "running": {
            const running =
                last.job?.place === "remote"
                    ? t("mc.jobs.page.status.runningOn", { place: placeName(last.job.runner) })
                    : t("mc.jobs.page.status.running");
            return {
                kind: "running",
                text: last.startedat ? `${running} · ${duration(now - last.startedat, "precise")}` : running,
                url,
            };
        }
        case "queued":
            return { kind: "draft", text: t("mc.jobs.page.status.waiting") };
        case "success":
            return { kind: "ready", text: t("mc.jobs.page.status.localGreen", { on }), tip, url };
        case "failure":
            return { kind: "blocked", text: t("mc.jobs.page.status.localRed", { on }), tip, url };
        case "cancelled":
            return { kind: "draft", text: t("mc.jobs.page.status.localCancelled", { on }), tip, url };
    }
    return { kind: "waiting", text: t("mc.jobs.page.status.localInterrupted", { on }), tip, url };
}

// ---- The row ----

function oneLine(text: string): string {
    return (text ?? "").replace(/\s+/g, " ").trim();
}

function idOf(job: CicdJob): string {
    switch (job.kind) {
        case "workflow":
            return `${job.file} › ${job.key}`;
        case "local":
            return job.key;
        case "build":
            return `builds › ${job.key}`;
        case "release":
            return `release › ${(job.channels ?? []).join(", ")}`;
        case "sync":
            return `dependson › ${job.name || job.key}`;
    }
    return `steps › ${job.key}`;
}

const LaunchKinds: Record<string, JobLaunch> = {
    build: "build",
    step: "step",
    deploy: "deploy",
    sync: "sync",
    release: "release",
};

const WhereFactSymbols: Record<JobWhere["kind"], FactSymbol> = {
    here: "here",
    pinned: "pinned",
    remote: "remote",
    loaded: "remote",
};

// The line that says where the placement of a local CI job comes from; its symbol is the place the job goes to.
function whereFacts(where: JobWhere | undefined): JobFact[] {
    if (where == null) {
        return [];
    }
    return [{ symbol: WhereFactSymbols[where.kind], text: where.fact.text, tip: where.fact.tip }];
}

function whereRelations(where: JobWhere | undefined): JobRelation[] {
    return (where?.verdicts ?? []).map((text) => ({
        symbol: "verdict",
        text: t("mc.jobs.page.where.verdict", { job: text }),
        tip: t("mc.jobs.page.where.verdictTip", { place: placeName(where?.runner) }),
    }));
}

export function jobRow(job: CicdJob, ctx: JobRowContext): JobRowModel {
    const workflow = job.kind === "workflow" ? ctx.workflows.get(job.file) : undefined;
    const action = ctx.actions.find((a) => a.id === job.actionid);
    const describable = job.kind === "workflow" || job.kind === "local";
    const description = oneLine(job.description);
    const title = job.kind === "workflow" ? jobLabel({ id: job.key, name: job.name, line: 0 }) : job.name || job.key;
    let status: JobStatus;
    if (job.kind === "local") {
        status = localStatus(ctx.locals.get(job.key), ctx.now);
    } else if (job.kind === "workflow") {
        const run = lastWorkflowRun(ctx.workflowRuns, { file: job.file, name: job.workflow });
        const tip = job.last
            ? [
                  t("mc.jobs.page.status.workflowTip", { workflow: job.workflow || job.file }),
                  run?.displayTitle ? t("mc.jobs.ui.lastRunTitle", { title: run.displayTitle }) : "",
              ]
                  .filter(Boolean)
                  .join("\n")
            : undefined;
        status = lastStatus(job.last, ctx.now, tip, run?.url);
    } else {
        status = lastStatus(job.last, ctx.now);
    }
    const launch = job.trigger === "manual" ? LaunchKinds[job.kind] : undefined;
    const where = jobWhere(job, ctx.placements, jobRunner(job, ctx.runners));
    const path = job.kind === "workflow" ? workflow?.path : ctx.pipelinePath;
    const idTip = [
        workflow?.name && workflow.name !== job.file ? workflow.name : "",
        oneLine(workflow?.description),
        job.run,
    ]
        .filter(Boolean)
        .join("\n");
    return {
        id: job.id,
        title,
        lane: job.kind === "local" ? job.lane : undefined,
        place: job.kind === "local" ? undefined : job.place,
        runner: job.kind === "workflow" ? job.runner || undefined : undefined,
        where,
        idText: idOf(job),
        idTip: idTip || undefined,
        description: description || undefined,
        ask:
            describable && !description
                ? { kind: job.kind as "workflow" | "local", file: job.file, job: job.key }
                : undefined,
        facts: [...whereFacts(where), ...triggerFacts(job, ctx.now, action)],
        relations: [...jobRelations(job, ctx), ...whereRelations(where)],
        status,
        usual: usualWords(job.usualms) || undefined,
        launch,
        launchAsks: launch === "deploy" ? deployAsks(job, action) : launch === "release" ? true : undefined,
        open: path ? { path, line: job.line > 0 ? job.line : 0 } : undefined,
        compact: job.kind === "local",
    };
}

// ---- The page ----

// One sentence for the local CI band: how a run goes, who starts it, where the verdicts go.
export function localCiNote(
    localJobs: readonly CicdJob[],
    jobs: readonly CicdJob[],
    statusesOnGithub: boolean
): string {
    const lanes = new Set((localJobs ?? []).map((job) => job.lane || "main")).size;
    const count = tCount("mc.jobs.page.localCi.jobs", localJobs?.length ?? 0);
    const how =
        lanes > 1
            ? t("mc.jobs.page.localCi.lanes", { jobs: count, lanes: tCount("mc.jobs.page.localCi.laneCount", lanes) })
            : t("mc.jobs.page.localCi.oneLane", { jobs: count });
    const builds = (jobs ?? []).filter((job) => job.kind === "build" && job.verifies).map((job) => job.key);
    const started = builds.length
        ? t("mc.jobs.page.localCi.startedBuilds", { builds: andList(builds) })
        : t("mc.jobs.page.localCi.started");
    const verdicts = statusesOnGithub ? `; ${t("mc.jobs.page.localCi.verdicts")}` : "";
    return `${how} ${started}${verdicts}.`;
}

export type JobsSummary = {
    jobs: string;
    parts: string[];
    // The next scheduled run: its label, then what it says.
    next?: { label: string; value: string };
};

// "22 jobs · 2 periodic · 8 on event · 10 manual · next scheduled run: Nightly in 6 h", over the jobs shown. Filtered, the
// first part says how many of all there are.
export function summarize(shown: readonly CicdJob[], total: number, now: number): JobsSummary {
    const counts = countJobs(shown);
    const next = nextScheduled(shown, now);
    return {
        jobs:
            counts.total === total
                ? tCount("mc.jobs.page.summary.jobs", counts.total)
                : tCount("mc.jobs.page.summary.shown", counts.total, { total }),
        parts: [
            tCount("mc.jobs.page.summary.periodic", counts.schedule),
            t("mc.jobs.page.summary.event", { count: counts.event }),
            tCount("mc.jobs.page.summary.manual", counts.manual),
        ],
        next: next
            ? {
                  label: t("mc.jobs.page.summary.next"),
                  value: [next.workflow, inWords(next.at - now)].filter(Boolean).join(" "),
              }
            : undefined,
    };
}
