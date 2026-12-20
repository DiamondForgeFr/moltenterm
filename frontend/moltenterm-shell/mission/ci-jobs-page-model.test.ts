// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Jobs tab by trigger (#2698): how the jobs are filed under a schedule, by hand or on an event, how a cron and a trigger
// read in words, how the filter and the summary count, and what a row says of a job. The clock is fixed and the crons are
// written from local times, so the tests hold in any time zone.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { CatalogueWorkflow, WorkflowTrigger } from "./ci-jobs-model";
import {
    bandOf,
    cronLocalWords,
    filterJobs,
    groupJobs,
    inWords,
    isSecurityScan,
    jobMatches,
    jobRelations,
    jobRow,
    JobRowContext,
    lastStatus,
    localCiNote,
    localJobLasts,
    localStatus,
    nextScheduled,
    scheduleFacts,
    summarize,
    tagWorkflowFiles,
    triggerFacts,
    usualWords,
} from "./ci-jobs-page-model";
import { CiRunRecord } from "./ci-model";
import type { CicdJob, CicdLast } from "./cicd-live-client";

const Min = 60_000;
const Hour = 60 * Min;
const Day = 24 * Hour;
// Thursday 15 January 2026, noon on this computer's clock.
const Now = new Date(2026, 0, 15, 12, 0, 0).getTime();

// The cron of a time on this computer's clock (GitHub reads it in UTC): the local day of the week, hour and minute.
function cronAt(localDays: number[], hour: number, minute = 0): string {
    const runs = localDays.map((day) => new Date(2026, 0, day, hour, minute));
    const weekdays = [...new Set(runs.map((run) => run.getUTCDay()))].sort((a, b) => a - b);
    return `${runs[0].getUTCMinutes()} ${runs[0].getUTCHours()} * * ${localDays.length === 1 && localDays[0] === 0 ? "*" : weekdays.join(",")}`;
}

const DailyCron = (hour: number, minute = 0) => {
    const run = new Date(2026, 0, 15, hour, minute);
    return `${run.getUTCMinutes()} ${run.getUTCHours()} * * *`;
};

// Mon 19 Jan 2026 is a Monday.
const MondayCron = (hour: number) => cronAt([19], hour);

function job(partial: Partial<CicdJob> & Pick<CicdJob, "id" | "kind" | "trigger">): CicdJob {
    return {
        place: partial.kind === "workflow" ? "github" : "local",
        key: partial.id,
        triggers: [],
        ...partial,
    } as CicdJob;
}

const Pr: WorkflowTrigger = { event: "pull_request", branches: ["develop", "main"] };
const Push: WorkflowTrigger = { event: "push", branches: ["develop", "main"] };
const TagPush: WorkflowTrigger = { event: "push", tags: ["v*"] };
const Dispatch: WorkflowTrigger = { event: "workflow_dispatch" };

function wf(
    file: string,
    key: string,
    trigger: CicdJob["trigger"],
    triggers: WorkflowTrigger[],
    more: Partial<CicdJob> = {}
) {
    return job({
        id: `gh:${file}:${key}`,
        kind: "workflow",
        trigger,
        file,
        key,
        name: key,
        group: file,
        workflow: file,
        triggers,
        ...more,
    });
}

const Nightly = wf("nightly.yml", "full", "schedule", [{ event: "schedule", crons: [DailyCron(4)] }, Dispatch], {
    name: "Nightly · Full suites",
    workflow: "Nightly",
});
const Security = wf(
    "security.yml",
    "scan",
    "schedule",
    [
        { event: "schedule", crons: [MondayCron(7)] },
        { event: "pull_request", paths: ["package-lock.json", "go.sum"] },
    ],
    { name: "Scan", workflow: "Dependency security" }
);
const Lint = wf("ci.yml", "lint", "event", [Pr, Push], { name: "Lint", workflow: "CI" });
const Typecheck = wf("ci.yml", "typecheck", "event", [Pr, Push], {
    name: "Typecheck",
    needs: ["lint"],
    workflow: "CI",
});
const Build = wf("ci.yml", "build", "event", [Pr, Push], {
    name: "Build",
    needs: ["typecheck", "lint"],
    if: "github.event_name == 'push' && github.ref == 'refs/heads/develop'",
    workflow: "CI",
});
const Cla = wf("cla.yml", "check", "event", [{ event: "pull_request_target" }, { event: "issue_comment" }], {
    name: "CLA",
});
const ReleaseBuild = wf(
    "release.yml",
    "build",
    "event",
    [TagPush, { event: "pull_request", paths: ["release.yml"] }, Dispatch],
    {
        name: "Build and sign",
        workflow: "Release",
    }
);
const Chained = wf("after.yml", "notify", "event", [{ event: "workflow_run", workflows: ["CI"] }], { name: "Notify" });
const Dispatched = wf("backfill.yml", "run", "manual", [{ event: "workflow_dispatch", inputs: ["since"] }], {
    name: "Backfill",
});

const Ledger = job({
    id: "local:ledger",
    kind: "local",
    trigger: "manual",
    key: "ledger",
    name: "Ledger",
    lane: "checks",
    order: 1,
});
const Lockfile = job({
    id: "local:lockfile",
    kind: "local",
    trigger: "manual",
    key: "lockfile",
    name: "Lockfile",
    lane: "checks",
    order: 2,
});
const TypecheckLocal = job({
    id: "local:typecheck",
    kind: "local",
    trigger: "manual",
    key: "typecheck",
    name: "Typecheck",
    lane: "checks",
    order: 3,
});
const Vitest = job({
    id: "local:vitest",
    kind: "local",
    trigger: "manual",
    key: "vitest",
    name: "Vitest",
    lane: "front",
    order: 1,
});
const Gold = job({
    id: "build:gold",
    kind: "build",
    trigger: "manual",
    key: "gold",
    name: "Build gold",
    verifies: "ci",
    actionid: "build:gold",
});
const Preprod = job({
    id: "step:deploy-preprod",
    kind: "deploy",
    trigger: "manual",
    key: "deploy-preprod",
    name: "Deploy to preprod",
    environment: "preprod",
    actionid: "step:deploy-preprod",
});
const Prod = job({
    id: "step:deploy-prod",
    kind: "deploy",
    trigger: "manual",
    key: "deploy-prod",
    name: "Deploy to production",
    environment: "production",
    actionid: "step:deploy-prod",
});
const Release = job({
    id: "release",
    kind: "release",
    trigger: "manual",
    key: "release",
    name: "",
    channels: ["rc", "public"],
    actionid: "release",
});
const Step = job({
    id: "step:lint-fix",
    kind: "step",
    trigger: "manual",
    key: "lint-fix",
    name: "Fix lint",
    actionid: "step:lint-fix",
});
const Sync = job({
    id: "sync:0",
    kind: "sync",
    trigger: "manual",
    key: "sync-0",
    name: "design-kit",
    actionid: "sync:0",
});

const AllJobs = [
    Nightly,
    Security,
    Lint,
    Typecheck,
    Build,
    Cla,
    ReleaseBuild,
    Chained,
    Dispatched,
    Ledger,
    Lockfile,
    TypecheckLocal,
    Vitest,
    Gold,
    Preprod,
    Prod,
    Release,
    Step,
    Sync,
];

function context(more: Partial<JobRowContext> = {}): JobRowContext {
    return {
        now: Now,
        jobs: AllJobs,
        actions: [],
        workflows: new Map(),
        workflowRuns: [],
        locals: new Map(),
        pipelinePath: "/p/.molten/project.json",
        securityChecks: [],
        hasRelease: true,
        ...more,
    };
}

describe("the grouping by trigger", () => {
    it("files every job once, in the order periodic, manual, on event", () => {
        const blocks = groupJobs(AllJobs);
        expect(blocks.map((b) => [b.trigger, b.count])).toEqual([
            ["schedule", 2],
            ["manual", 11],
            ["event", 6],
        ]);
        expect(blocks.reduce((sum, b) => sum + b.bands.reduce((n, band) => n + band.jobs.length, 0), 0)).toBe(
            AllJobs.length
        );
    });

    it("puts a schedule's job in one band with no head, whatever else its workflow listens to", () => {
        const [periodic] = groupJobs(AllJobs);
        expect(periodic.bands.map((b) => b.id)).toEqual(["all"]);
        expect(periodic.bands[0].jobs.map((j) => j.key)).toEqual(["full", "scan"]);
    });

    it("splits what someone starts into the local CI, the pipeline's own jobs and the workflows started by hand", () => {
        const manual = groupJobs(AllJobs)[1];
        expect(manual.bands.map((b) => [b.id, b.jobs.map((j) => j.key)])).toEqual([
            ["local", ["ledger", "lockfile", "typecheck", "vitest"]],
            ["pipeline", ["gold", "deploy-preprod", "deploy-prod", "release", "lint-fix", "sync-0"]],
            ["dispatch", ["run"]],
        ]);
    });

    it("splits the events into pull requests and merges, version tags and the rest, a tag before a pull request", () => {
        const events = groupJobs(AllJobs)[2];
        expect(events.bands.map((b) => [b.id, b.jobs.map((j) => j.key)])).toEqual([
            ["pullrequests", ["lint", "typecheck", "build", "check"]],
            ["tags", ["build"]],
            ["events", ["notify"]],
        ]);
        expect(bandOf(ReleaseBuild)).toBe("tags");
        expect(bandOf(wf("a.yml", "x", "event", [{ event: "release", types: ["published"] }]))).toBe("tags");
        expect(bandOf(wf("a.yml", "x", "event", [{ event: "push", branches: ["main"], tags: ["v*"] }]))).toBe(
            "pullrequests"
        );
        expect(bandOf(wf("a.yml", "x", "event", [{ event: "push" }]))).toBe("pullrequests");
        expect(bandOf(wf("a.yml", "x", "event", [{ event: "merge_group" }]))).toBe("pullrequests");
    });

    it("leaves out a block with no job and a band with none", () => {
        expect(groupJobs([Lint]).map((b) => b.trigger)).toEqual(["event"]);
        expect(groupJobs([Lint])[0].bands.map((b) => b.id)).toEqual(["pullrequests"]);
        expect(groupJobs([])).toEqual([]);
    });
});

describe("the filter", () => {
    it("keeps the jobs of one place", () => {
        expect(filterJobs(AllJobs, "", "local").every((j) => j.place === "local")).toBe(true);
        expect(filterJobs(AllJobs, "", "github").every((j) => j.place === "github")).toBe(true);
        expect(filterJobs(AllJobs, "", "local").length + filterJobs(AllJobs, "", "github").length).toBe(AllJobs.length);
        expect(filterJobs(AllJobs, "", "all")).toHaveLength(AllJobs.length);
    });

    it("searches the name, the id in its file, the lane, the file and the description, every word, in any case", () => {
        const keys = (query: string, place: "all" | "local" | "github" = "all") =>
            filterJobs(AllJobs, query, place).map((j) => j.id);
        expect(keys("NIGHTLY")).toEqual(["gh:nightly.yml:full"]);
        expect(keys("ci.yml lint")).toEqual(["gh:ci.yml:lint"]);
        expect(keys("checks")).toEqual(["local:ledger", "local:lockfile", "local:typecheck"]);
        expect(keys("typecheck", "github")).toEqual(["gh:ci.yml:typecheck"]);
        expect(keys("preprod")).toEqual(["step:deploy-preprod"]);
        expect(keys("nothing like this")).toEqual([]);
        expect(
            jobMatches(
                job({ id: "a", kind: "workflow", trigger: "event", description: "Scans the lockfile" }),
                "lockfile scans",
                "all"
            )
        ).toBe(true);
    });

    it("trims the query and keeps everything for an empty one", () => {
        expect(filterJobs(AllJobs, "   ", "all")).toHaveLength(AllJobs.length);
        expect(filterJobs(AllJobs, "  lint  ", "github").map((j) => j.key)).toEqual(["lint"]);
    });
});

describe("the summary", () => {
    it("counts every job by trigger and names the next scheduled run", () => {
        const summary = summarize(AllJobs, AllJobs.length, Now);
        expect(summary.jobs).toBe("19 jobs");
        expect(summary.parts).toEqual(["2 periodic", "6 on event", "11 manual"]);
        expect(summary.next?.label).toBe("next scheduled run:");
        expect(summary.next?.value).toBe("Nightly in 16 h");
    });

    it("says how many of all when a filter or a search narrows them", () => {
        const shown = filterJobs(AllJobs, "", "local");
        const summary = summarize(shown, AllJobs.length, Now);
        expect(summary.jobs).toBe("10 of 19 jobs");
        expect(summary.parts).toEqual(["0 periodic", "0 on event", "10 manual"]);
        expect(summary.next).toBeUndefined();
    });

    it("says a single job in the singular and skips the next run when no job is scheduled", () => {
        expect(summarize([Lint], 1, Now).jobs).toBe("1 job");
        expect(nextScheduled([Lint, Build], Now)).toBeNull();
    });

    it("picks the soonest of the schedules, a job's own crons included", () => {
        const twice = wf("two.yml", "a", "schedule", [{ event: "schedule", crons: [MondayCron(7), DailyCron(14)] }], {
            workflow: "Twice",
        });
        const next = nextScheduled([Security, twice], Now);
        expect(next?.workflow).toBe("Twice");
        expect(next?.at).toBe(new Date(2026, 0, 15, 14, 0).getTime());
    });
});

describe("a cron in words of this computer's time", () => {
    it("says a time of every day, and a night before six", () => {
        expect(cronLocalWords(DailyCron(4), Now)).toBe("Every night at 04:00");
        expect(cronLocalWords(DailyCron(5, 30), Now)).toBe("Every night at 05:30");
        expect(cronLocalWords(DailyCron(6), Now)).toBe("Every day at 06:00");
        expect(cronLocalWords(DailyCron(18, 5), Now)).toBe("Every day at 18:05");
    });

    it("says the local day of a weekly cron, which the UTC day may not be", () => {
        expect(cronLocalWords(MondayCron(7), Now)).toBe("Every Monday at 07:00");
        expect(cronLocalWords(MondayCron(0), Now)).toBe("Every Monday at 00:00");
        expect(cronLocalWords(MondayCron(23), Now)).toBe("Every Monday at 23:00");
    });

    it("says weekdays, and a list of days from Monday", () => {
        expect(cronLocalWords(cronAt([19, 20, 21, 22, 23], 7), Now)).toBe("Every weekday at 07:00");
        expect(cronLocalWords(cronAt([21, 19], 7), Now)).toBe("Every Monday and Wednesday at 07:00");
    });

    it("keeps the UTC words for the shapes it cannot move to the local clock", () => {
        expect(cronLocalWords("*/15 * * * *", Now)).toBe("every 15 minutes");
        expect(cronLocalWords("0 4 1 * *", Now)).toBe("on day 1 of every month at 04:00 UTC");
        expect(cronLocalWords("0 */6 * * *", Now)).toBe("every 6 hours at minute 0 (UTC)");
        expect(cronLocalWords("not a cron", Now)).toBe('cron "not a cron"');
    });

    it("says how far ahead a run is", () => {
        expect(inWords(20_000)).toBe("in less than a minute");
        expect(inWords(5 * Min)).toBe("in 5 min");
        expect(inWords(6 * Hour)).toBe("in 6 h");
        expect(inWords(59.6 * Min)).toBe("in 1 h");
        expect(inWords(47 * Hour)).toBe("in 47 h");
        expect(inWords(4 * Day)).toBe("in 4 d");
    });

    it("gives a schedule's line its next run, and its tip the cron and the next run's moment", () => {
        const [line] = scheduleFacts(Nightly, Now);
        expect(line.text).toBe("Every night at 04:00 · next in 16 h");
        expect(line.symbol).toBe("schedule");
        expect(line.tip).toContain(`cron ${DailyCron(4)}, read in UTC.`);
        expect(line.tip).toContain("next run");
        expect(scheduleFacts(Lint, Now)).toEqual([]);
    });

    it("reads a tab left open: the next run moves on with the clock", () => {
        const [line] = scheduleFacts(Nightly, new Date(2026, 0, 16, 3, 30).getTime());
        expect(line.text).toBe("Every night at 04:00 · next in 30 min");
    });
});

describe("in French", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("says the schedules and the summary in French", () => {
        expect(cronLocalWords(DailyCron(4), Now)).toBe("Chaque nuit à 04:00");
        expect(cronLocalWords(DailyCron(18), Now)).toBe("Chaque jour à 18:00");
        expect(cronLocalWords(cronAt([19, 20, 21, 22, 23], 7), Now)).toBe("Chaque jour de semaine à 07:00");
        expect(cronLocalWords(MondayCron(7), Now)).toBe("Chaque lundi à 07:00");
        expect(scheduleFacts(Nightly, Now)[0].text).toBe("Chaque nuit à 04:00 · prochaine dans 16 h");
        expect(inWords(4 * Day)).toBe("dans 4 j");
    });

    it("counts in French, a no-break space before the colon of the next run", () => {
        const summary = summarize(AllJobs, AllJobs.length, Now);
        expect(summary.jobs).toBe("19 jobs");
        expect(summary.parts).toEqual(["2 périodiques", "6 sur événement", "11 manuels"]);
        expect(summary.next?.label).toBe("prochaine exécution planifiée :");
        expect(summarize([Nightly], 19, Now).jobs).toBe("1 job sur 19");
        expect(summarize([Nightly, Security], 19, Now).jobs).toBe("2 jobs sur 19");
        expect(summarize([Nightly], 1, Now).parts[0]).toBe("1 périodique");
    });

    it("words a job's last result and what starts it in French", () => {
        const last: CicdLast = { state: "success", finishedat: Now - 2 * Day, progress: -1 };
        expect(lastStatus(last, Now).text).toBe("réussi il y a 2 j");
        expect(lastStatus(null, Now).text).toBe("jamais lancé");
        expect(triggerFacts(Gold, Now).map((f) => f.text)).toEqual([
            "À la main, depuis Actions ou l'en-tête du Projet",
        ]);
        expect(triggerFacts(Prod, Now, { confirm: true } as never)[0].text).toBe("À la main, après confirmation");
    });
});

describe("what starts a job, in words", () => {
    it("says a periodic job's other triggers after its schedule", () => {
        expect(triggerFacts(Nightly, Now).map((f) => [f.symbol, f.text])).toEqual([
            ["schedule", "Every night at 04:00 · next in 16 h"],
            ["manual", "also by hand"],
        ]);
        expect(triggerFacts(Security, Now).map((f) => [f.symbol, f.text])).toEqual([
            ["schedule", "Every Monday at 07:00 · next in 4 d"],
            ["pullrequest", "also on pull requests, only when package-lock.json or go.sum change"],
        ]);
    });

    it("says each event of an event job, and its condition when it has one", () => {
        expect(triggerFacts(Lint, Now).map((f) => [f.symbol, f.text])).toEqual([
            ["pullrequest", "On pull requests to develop or main"],
            ["push", "On push to develop or main"],
        ]);
        const facts = triggerFacts(Build, Now);
        expect(facts[facts.length - 1]).toEqual({
            symbol: "condition",
            text: "Only if: on a push and on the branch develop",
        });
        expect(triggerFacts(ReleaseBuild, Now).map((f) => [f.symbol, f.text])).toEqual([
            ["tag", "On push of tags v*"],
            ["pullrequest", "On pull requests, only when release.yml change"],
            ["manual", "also by hand"],
        ]);
    });

    it("shows a condition it cannot read as the expression itself", () => {
        const odd = wf("a.yml", "x", "event", [Pr], { if: "${{ github.event.number > 3 }}" });
        const fact = triggerFacts(odd, Now).pop();
        expect(fact).toEqual({ symbol: "condition", text: "Only if", code: "github.event.number > 3" });
    });

    it("says how a workflow started by hand asks for its inputs", () => {
        expect(triggerFacts(Dispatched, Now).map((f) => [f.symbol, f.text])).toEqual([
            ["manual", "By hand (Run workflow on GitHub), asking for since"],
        ]);
    });

    it("says what starts the pipeline's own jobs, and asks first for a deploy that does", () => {
        expect(triggerFacts(Gold, Now)[0].text).toBe("By hand, from Actions or the Project's header");
        expect(triggerFacts(Step, Now)[0].text).toBe("By hand, from Actions");
        expect(triggerFacts(Release, Now)[0].text).toBe("By hand, each step after the preparation on a click");
        expect(triggerFacts(Sync, Now)[0].text).toBe("By hand, when the dependency is behind");
        expect(triggerFacts(Preprod, Now)[0].text).toBe("By hand");
        expect(triggerFacts(Prod, Now)[0].text).toBe("By hand, after confirmation");
        expect(triggerFacts(Preprod, Now, { confirm: true } as never)[0].text).toBe("By hand, after confirmation");
    });

    it("leaves the local CI's jobs without a trigger of their own: their band says how a run goes", () => {
        expect(triggerFacts(Ledger, Now)).toEqual([]);
    });
});

describe("what a job waits for and what waits for it", () => {
    const base = { jobs: AllJobs, securityChecks: [] as string[], hasRelease: true };

    it("says the jobs of its workflow a job waits for, by the names the workflow gives them", () => {
        expect(jobRelations(Typecheck, base).map((r) => r.text)).toEqual(["after Lint"]);
        expect(jobRelations(Build, base).map((r) => r.text)).toEqual(["after Typecheck and Lint"]);
        expect(jobRelations(Lint, base)).toEqual([]);
    });

    it("says the job before it in its lane, and the whole lane in the tip", () => {
        expect(jobRelations(Ledger, base)).toEqual([]);
        const [after] = jobRelations(TypecheckLocal, base);
        expect(after.text).toBe("after Lockfile");
        expect(after.tip).toBe("In the checks lane, after Ledger and Lockfile: a failure stops the rest of the lane.");
        expect(jobRelations(Vitest, base)).toEqual([]);
    });

    it("says a reusable workflow it calls, with its path in the tip", () => {
        const caller = wf("ci.yml", "build", "event", [Pr], { uses: "./.github/workflows/build.yml@main" });
        expect(jobRelations(caller, base)).toEqual([
            { symbol: "call", text: "calls build.yml", tip: "./.github/workflows/build.yml@main" },
        ]);
    });

    it("says a pipeline's security scan from ci.security, by name or as workflow / job, with a star for any text", () => {
        expect(isSecurityScan(Security, ["Dependency security / Scan"])).toBe(true);
        expect(isSecurityScan(Security, ["Dependency security / *"])).toBe(true);
        expect(isSecurityScan(Security, ["Scan"])).toBe(true);
        expect(isSecurityScan(Security, ["dependency security / scan"])).toBe(true);
        expect(isSecurityScan(Security, ["Other / Scan"])).toBe(false);
        expect(isSecurityScan(Security, [])).toBe(false);
        expect(isSecurityScan(Gold, ["*"])).toBe(false);
        expect(
            jobRelations(Security, { ...base, securityChecks: ["Dependency security / Scan"] }).map((r) => r.symbol)
        ).toEqual(["security"]);
    });

    it("says the release waits for the workflows a tag starts, when the project has a release", () => {
        expect(jobRelations(ReleaseBuild, base).map((r) => r.text)).toEqual(["the release waits for it"]);
        expect(jobRelations(ReleaseBuild, { ...base, hasRelease: false })).toEqual([]);
        expect(jobRelations(Lint, base)).toEqual([]);
        expect(tagWorkflowFiles(AllJobs)).toEqual(["release.yml"]);
        expect(jobRelations(Release, base)).toEqual([
            { symbol: "tag", text: "pushes the tag that starts release.yml" },
        ]);
        expect(jobRelations(Release, { ...base, jobs: [Release] })).toEqual([]);
    });

    it("says a build that checks with the CI first, and how", () => {
        expect(jobRelations(Gold, base)[0]).toMatchObject({ symbol: "ci", text: "checks with the CI first" });
        const local = job({ ...Gold, verifies: "ci-local" });
        expect(jobRelations(local, base)[0]).toMatchObject({ text: "checks with the local CI first" });
        expect(jobRelations(job({ ...Gold, verifies: "" }), base)).toEqual([]);
    });
});

describe("a job's last result", () => {
    const ended = (state: CicdLast["state"]): CicdLast => ({ state, finishedat: Now - 12 * Min, progress: -1 });

    it("says each state with a mark and when it ended", () => {
        expect(lastStatus(ended("success"), Now)).toMatchObject({ kind: "ready", text: "passed 12 min ago" });
        expect(lastStatus(ended("failure"), Now)).toMatchObject({ kind: "blocked", text: "failed 12 min ago" });
        expect(lastStatus(ended("cancelled"), Now)).toMatchObject({ kind: "draft", text: "cancelled 12 min ago" });
        expect(lastStatus(ended("interrupted"), Now)).toMatchObject({
            kind: "waiting",
            text: "interrupted 12 min ago",
        });
        expect(lastStatus(ended("neutral"), Now)).toMatchObject({
            kind: "draft",
            text: "ended without a verdict 12 min ago",
        });
        expect(lastStatus(ended("queued"), Now)).toMatchObject({ kind: "waiting", text: "queued" });
        expect(lastStatus(ended("waiting"), Now)).toMatchObject({ kind: "waiting", text: "waiting" });
        expect(lastStatus(null, Now)).toEqual({ kind: "draft", text: "never run" });
    });

    it("says a run that goes on by its progress, its step, its release or how long it has run", () => {
        const running = (more: Partial<CicdLast>): CicdLast => ({
            state: "running",
            startedat: Now - 111_000,
            progress: -1,
            ...more,
        });
        expect(lastStatus(running({ progress: 0.6 }), Now)).toMatchObject({ kind: "running", text: "running · 60 %" });
        // The share moves with the clock when the usual time is known, whatever the answer said when it was built.
        expect(lastStatus(running({ progress: 0.1, startedat: Now - 5 * Min, usualms: 10 * Min }), Now).text).toBe(
            "running · 50 %"
        );
        expect(lastStatus(running({ step: "notarize" }), Now).text).toBe("running · notarize");
        expect(lastStatus(running({ tag: "rc-1.0.0" }), Now).text).toBe("rc-1.0.0 running");
        expect(lastStatus(running({}), Now).text).toBe("running · 1 min 51");
        expect(lastStatus(running({ startedat: 0 }), Now).text).toBe("running");
    });

    it("carries the tip and the run's address it was given", () => {
        expect(lastStatus(ended("success"), Now, "tip", "https://github.test/run/1")).toMatchObject({
            tip: "tip",
            url: "https://github.test/run/1",
        });
    });

    it("says a usual duration to the second under a minute, to ten seconds under ten minutes, then by the minute", () => {
        expect(usualWords(20_000)).toBe("~20 s");
        expect(usualWords(90_000)).toBe("~1 min 30");
        expect(usualWords(100_000)).toBe("~1 min 40");
        expect(usualWords(120_000)).toBe("~2 min");
        expect(usualWords(9 * Min)).toBe("~9 min");
        expect(usualWords(45 * Min)).toBe("~45 min");
        expect(usualWords(0)).toBe("");
        expect(usualWords(undefined)).toBe("");
    });
});

describe("a local job's last result", () => {
    const run = (
        id: string,
        status: CiRunRecord["status"],
        jobs: [string, CiRunRecord["jobs"][number]["status"]][],
        more: Partial<CiRunRecord> = {}
    ) =>
        ({
            id,
            dir: "/p",
            sha: "a1b2c3d4",
            tree: "t",
            branch: "fix/1234-export-csv",
            startedat: Now - Hour,
            status,
            jobs: jobs.map(([name, jobStatus]) => ({ name, status: jobStatus, startedat: Now - 111_000 })),
            ...more,
        }) as CiRunRecord;

    it("takes the newest run that ran the job, and a job that waits only in a run that goes on", () => {
        const runs = [
            run("2", "running", [
                ["ledger", "success"],
                ["vitest", "running"],
                ["gotest", "queued"],
            ]),
            run("1", "failure", [
                ["ledger", "success"],
                ["vitest", "failure"],
                ["gotest", "queued"],
            ]),
            run("0", "success", [["gotest", "success"]]),
        ];
        const lasts = localJobLasts(runs);
        expect(lasts.get("ledger")?.run.id).toBe("2");
        expect(lasts.get("vitest")?.status).toBe("running");
        expect(lasts.get("gotest")?.status).toBe("queued");
        expect(lasts.get("gotest")?.run.id).toBe("2");
        const afterwards = localJobLasts(runs.slice(1));
        expect(afterwards.get("gotest")?.status).toBe("success");
        expect(afterwards.get("gotest")?.run.id).toBe("0");
        expect(localJobLasts(null).size).toBe(0);
    });

    it("says green or red on the branch it ran on, and how long a running job has run", () => {
        const lasts = localJobLasts([
            run("2", "running", [
                ["ledger", "success"],
                ["vitest", "running"],
                ["gotest", "queued"],
            ]),
            run("1", "failure", [
                ["lint", "failure"],
                ["build", "cancelled"],
                ["docs", "interrupted"],
            ]),
        ]);
        expect(localStatus(lasts.get("ledger"), Now)).toMatchObject({
            kind: "ready",
            text: "green on fix/1234-export-csv",
        });
        expect(localStatus(lasts.get("vitest"), Now)).toEqual({ kind: "running", text: "running · 1 min 51" });
        expect(localStatus(lasts.get("gotest"), Now)).toEqual({ kind: "draft", text: "waiting" });
        expect(localStatus(lasts.get("lint"), Now)).toMatchObject({
            kind: "blocked",
            text: "red on fix/1234-export-csv",
        });
        expect(localStatus(lasts.get("build"), Now)).toMatchObject({
            kind: "draft",
            text: "cancelled on fix/1234-export-csv",
        });
        expect(localStatus(lasts.get("docs"), Now)).toMatchObject({
            kind: "waiting",
            text: "interrupted on fix/1234-export-csv",
        });
        expect(localStatus(undefined, Now)).toEqual({ kind: "draft", text: "never run" });
    });
});

describe("the local CI's note", () => {
    const local = [Ledger, Lockfile, TypecheckLocal, Vitest];

    it("says how a run goes, who starts it and where the verdicts go", () => {
        expect(localCiNote(local, AllJobs, true)).toBe(
            "A run starts the 4 jobs in 2 lanes side by side, those of a lane in order; only the jobs not yet green for this code run again. Started from here, by an agent (molten ci run) or before the gold build; each verdict is published on GitHub (local-<job>)."
        );
    });

    it("leaves out the builds and the verdicts when there are none, and one lane runs one after the other", () => {
        expect(localCiNote([Ledger, Lockfile], [Ledger, Lockfile], false)).toBe(
            "A run starts the jobs one after the other; only the jobs not yet green for this code run again. Started from here or by an agent (molten ci run)."
        );
    });
});

describe("a job's row", () => {
    const workflow = {
        file: "ci.yml",
        path: "/p/.github/workflows/ci.yml",
        name: "CI",
        description: "The checks of a pull request.",
        triggers: [],
        jobs: [],
    } as CatalogueWorkflow;

    it("words a workflow job: its name, id, trigger, relations, last result and the file to open", () => {
        const last: CicdLast = { state: "success", finishedat: Now - 12 * Min, progress: -1 };
        const lint = { ...Lint, line: 14, description: "ESLint\nand Prettier.", usualms: Min, last };
        const row = jobRow(lint, context({ workflows: new Map([["ci.yml", workflow]]) }));
        expect(row).toMatchObject({
            title: "Lint",
            idText: "ci.yml › lint",
            idTip: "CI\nThe checks of a pull request.",
            place: "github",
            description: "ESLint and Prettier.",
            usual: "~1 min",
            compact: false,
            open: { path: "/p/.github/workflows/ci.yml", line: 14 },
        });
        expect(row.status).toMatchObject({ kind: "ready", text: "passed 12 min ago" });
        expect(row.status.tip).toBe("Last run of the workflow CI");
        expect(row.ask).toBeUndefined();
        expect(row.launch).toBeUndefined();
        expect(row.facts).toHaveLength(2);
    });

    it("links the last run of the workflow and names it in the tip", () => {
        const last: CicdLast = { state: "success", finishedat: Now - 12 * Min, progress: -1 };
        const row = jobRow(
            { ...Lint, workflow: "CI", last },
            context({
                workflowRuns: [
                    {
                        databaseId: 1,
                        workflowName: "CI",
                        createdAt: "2026-01-15T10:00:00Z",
                        url: "https://github.test/run/1",
                        displayTitle: "fix: export",
                    } as never,
                ],
            })
        );
        expect(row.status.url).toBe("https://github.test/run/1");
        expect(row.status.tip).toBe("Last run of the workflow CI\nLast run: fix: export");
    });

    it("names the project's own machine on a workflow job that runs on it, and no other row (#2982)", () => {
        expect(jobRow({ ...Lint, runner: "vps-atelier" }, context())).toMatchObject({
            place: "github",
            runner: "vps-atelier",
        });
        expect(jobRow(Lint, context()).runner).toBeUndefined();
        expect(jobRow({ ...Ledger, runner: "vps-atelier" }, context()).runner).toBeUndefined();
    });

    it("offers the agent a job of a workflow or of the local CI with no description, and no other", () => {
        expect(jobRow(Lint, context()).ask).toEqual({ kind: "workflow", file: "ci.yml", job: "lint" });
        expect(jobRow(Ledger, context()).ask).toEqual({ kind: "local", file: undefined, job: "ledger" });
        expect(jobRow(Gold, context()).ask).toBeUndefined();
        expect(jobRow(Prod, context()).ask).toBeUndefined();
        expect(jobRow({ ...Lint, description: "Lints." }, context()).ask).toBeUndefined();
    });

    it("words a local job in its compact row, its lane before its name and its last result from the local runs", () => {
        const locals = localJobLasts([
            {
                id: "1",
                dir: "/p",
                sha: "a",
                tree: "t",
                branch: "fix/1234",
                startedat: Now,
                status: "success",
                jobs: [{ name: "ledger", status: "success" }],
            } as CiRunRecord,
        ]);
        const row = jobRow({ ...Ledger, line: 9, usualms: 20_000 }, context({ locals }));
        expect(row).toMatchObject({ title: "Ledger", lane: "checks", idText: "ledger", compact: true, usual: "~20 s" });
        expect(row.place).toBeUndefined();
        expect(row.status).toMatchObject({ kind: "ready", text: "green on fix/1234" });
        expect(row.open).toEqual({ path: "/p/.molten/project.json", line: 9 });
        expect(row.launch).toBeUndefined();
    });

    it("lets what someone starts be run: a build, a step, a deploy that may ask, a sync and the release", () => {
        const confirm = { id: "step:deploy-preprod", confirm: true } as never;
        expect(jobRow(Gold, context())).toMatchObject({ launch: "build", idText: "builds › gold", place: "local" });
        expect(jobRow(Step, context())).toMatchObject({ launch: "step", idText: "steps › lint-fix" });
        expect(jobRow(Preprod, context())).toMatchObject({ launch: "deploy", launchAsks: false });
        expect(jobRow(Prod, context())).toMatchObject({ launch: "deploy", launchAsks: true });
        expect(jobRow(Preprod, context({ actions: [confirm] }))).toMatchObject({ launchAsks: true });
        expect(jobRow(Sync, context())).toMatchObject({ launch: "sync", idText: "dependson › design-kit" });
        expect(jobRow(Release, context())).toMatchObject({
            launch: "release",
            launchAsks: true,
            idText: "release › rc, public",
        });
        expect(jobRow(Nightly, context()).launch).toBeUndefined();
        expect(jobRow(Dispatched, context()).launch).toBeUndefined();
    });

    it("cannot open a workflow job whose file the catalogue did not give", () => {
        expect(jobRow(Lint, context()).open).toBeUndefined();
    });

    it("says never run for a job whose action never ran", () => {
        expect(jobRow(Gold, context()).status).toEqual({ kind: "draft", text: "never run" });
        const last: CicdLast = { state: "running", startedat: Now - 5 * Min, progress: 0.6 };
        expect(jobRow({ ...Gold, last }, context()).status).toMatchObject({ kind: "running", text: "running · 60 %" });
    });
});
