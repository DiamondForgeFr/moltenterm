// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Jobs tab's page (#2698): three blocks in the developer's order, the groups under band heads, a FactRow per job, the
// summary, the filter and the empty and problem states. The pixels are proven on the preview server (cicd-jobs); these read
// the markup, which is what a later change to the page breaks first.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import type { CatalogueWorkflow } from "./ci-jobs-model";
import { CiJobsPage, CiJobsPageProps } from "./ci-jobs-panel";
import type { CicdJob, CicdPlan } from "./cicd-live-client";

const Now = new Date(2026, 0, 14, 22, 0, 0).getTime();
const Dir = "/p";

function daily(hour: number): string {
    const run = new Date(2026, 0, 15, hour, 0);
    return `${run.getUTCMinutes()} ${run.getUTCHours()} * * *`;
}

function job(partial: Partial<CicdJob> & Pick<CicdJob, "id" | "kind" | "trigger" | "key">): CicdJob {
    return { place: partial.kind === "workflow" ? "github" : "local", triggers: [], ...partial } as CicdJob;
}

const Jobs: CicdJob[] = [
    job({
        id: "gh:nightly.yml:full",
        kind: "workflow",
        trigger: "schedule",
        key: "full",
        file: "nightly.yml",
        name: "Full suites",
        workflow: "Nightly",
        group: "Nightly",
        description: "Every suite, every night.",
        triggers: [{ event: "schedule", crons: [daily(4)] }],
        last: { state: "failure", finishedat: Now - 8 * 3_600_000, progress: -1 },
    }),
    job({
        id: "local:ledger",
        kind: "local",
        trigger: "manual",
        key: "ledger",
        name: "Ledger",
        lane: "checks",
        order: 1,
        line: 4,
    }),
    job({
        id: "local:vitest",
        kind: "local",
        trigger: "manual",
        key: "vitest",
        name: "Vitest",
        lane: "front",
        order: 1,
        description: "Front tests.",
    }),
    job({
        id: "build:gold",
        kind: "build",
        trigger: "manual",
        key: "gold",
        name: "Gold build",
        description: "Builds gold.",
        actionid: "build:gold",
    }),
    job({
        id: "release",
        kind: "release",
        trigger: "manual",
        key: "release",
        name: "Release",
        channels: ["rc"],
        actionid: "release",
    }),
    job({
        id: "gh:backfill.yml:run",
        kind: "workflow",
        trigger: "manual",
        key: "run",
        file: "backfill.yml",
        name: "Backfill",
        workflow: "Backfill",
        triggers: [{ event: "workflow_dispatch" }],
    }),
    job({
        id: "gh:ci.yml:lint",
        kind: "workflow",
        trigger: "event",
        key: "lint",
        file: "ci.yml",
        name: "Lint",
        workflow: "CI",
        description: "Lints.",
        triggers: [{ event: "pull_request" }, { event: "push", branches: ["develop"] }],
    }),
    job({
        id: "gh:release.yml:build",
        kind: "workflow",
        trigger: "event",
        key: "build",
        file: "release.yml",
        name: "Build and sign",
        workflow: "Release",
        triggers: [{ event: "push", tags: ["v*"] }],
    }),
];

const Plan: CicdPlan = { dir: Dir, at: Now, valid: true, present: true, actions: [], jobs: Jobs, statuses: "github" };

const Workflows: CatalogueWorkflow[] = ["nightly.yml", "ci.yml", "release.yml", "backfill.yml"].map(
    (file) => ({ file, path: `${Dir}/.github/workflows/${file}`, triggers: [], jobs: [] }) as CatalogueWorkflow
);

const Agent: AgentStateInfo = { blockid: "a1", agent: "claude", version: 1 };

function render(more: Partial<CiJobsPageProps> = {}): string {
    return renderToStaticMarkup(
        <CiJobsPage
            plan={Plan}
            catalogue={{ dir: Dir, workflows: Workflows }}
            ciRuns={[]}
            workflowRuns={[]}
            pipeline={null}
            pipelinePath={`${Dir}/.molten/project.json`}
            now={Now}
            agents={[Agent]}
            dir={Dir}
            blockId="b1"
            query=""
            filter="all"
            onQuery={() => {}}
            onFilter={() => {}}
            onRun={() => {}}
            {...more}
        />
    );
}

const count = (html: string, text: string) => html.split(text).length - 1;

describe("the Jobs tab's page (#2698)", () => {
    it("draws three blocks in the order periodic, manual, on event, each with its pill and its note", () => {
        const html = render();
        const blocks = [...html.matchAll(/data-testid="ci-jobs-block-(\w+)"/g)].map((m) => m[1]);
        expect(blocks).toEqual(["schedule", "manual", "event"]);
        expect(html).toContain("Periodic");
        expect(html).toContain("Manual");
        expect(html).toContain("On event");
        expect(html).toContain("They start on their own at a set time. Local times; GitHub may start them late.");
        expect(html.indexOf("Periodic")).toBeLessThan(html.indexOf("Manual"));
        expect(html.indexOf("Manual")).toBeLessThan(html.indexOf("On event"));
    });

    it("draws a job once, as a FactRow", () => {
        const html = render();
        expect(count(html, 'data-testid="ci-job"')).toBe(Jobs.length);
        expect(count(html, 'class="df-fact-row"')).toBe(Jobs.length);
    });

    it("names the project's own machine where a workflow job would say GitHub, and draws the Remote CI block first (#2982)", () => {
        const onMachine = Jobs.map((j) => (j.id === "gh:ci.yml:lint" ? { ...j, runner: "vps-atelier" } : j));
        const html = render({ plan: { ...Plan, jobs: onMachine }, remote: <section data-testid="remote-ci" /> });
        const row = html.split('data-testid="ci-job"').find((part) => part.includes('df-fact-title">Lint'));
        expect(row).toContain("vps-atelier");
        expect(row).not.toMatch(/>GitHub</);
        expect(html.indexOf('data-testid="remote-ci"')).toBeLessThan(
            html.indexOf('data-testid="ci-jobs-block-schedule"')
        );
        expect(render()).not.toContain("vps-atelier");
    });

    it("heads the groups of the manual and event blocks with band heads, and not the periodic one", () => {
        const html = render();
        const bands = [
            ...html.matchAll(
                /data-form="band"[^>]*><span class="df-group-title">([^<]*)<span class="df-group-count">([^<]*)</g
            ),
        ].map((m) => `${m[1]}${m[2]}`);
        expect(bands).toEqual([
            "Local CI · 2",
            "Builds, deploys and release · 2",
            "Workflows started by hand on GitHub · 1",
            "Pull requests and merges · 1",
            "Version tag · 1",
        ]);
        expect(count(html, 'data-form="band"')).toBe(5);
    });

    it("tells how a local CI run goes under its band, and only there", () => {
        const html = render();
        expect(count(html, 'data-testid="ci-jobs-local-note"')).toBe(1);
        expect(html).toContain("A run starts the 2 jobs in 2 lanes side by side");
    });

    it("says the summary: counts by trigger and the next scheduled run", () => {
        const html = render();
        expect(html).toContain('<span class="font-semibold text-primary">8 jobs</span>');
        expect(html).toContain(" · 1 periodic · 2 on event · 5 manual · next scheduled run: ");
        expect(html).toContain("Nightly in 6 h");
    });

    it("offers a search and the filter of where a job runs, whose chosen segment is the filter", () => {
        const html = render({ filter: "github" });
        expect(html).toContain('aria-label="Search a job"');
        expect(html).toContain('placeholder="Search a job"');
        expect(html).toMatch(/aria-checked="true"[^>]*>(?:<[^>]*>)*GitHub/);
    });

    // #2744: the track sat in a compact control's host, which takes only the room its row leaves it; in a row as wide as
    // its content that room is nothing, so the track spilled leftwards over the field. The field and the track are now
    // side by side in a row that wraps, and the row follows the counts instead of being pushed to the right.
    // moltenterm-jobs-toolbar-sweep.mjs checks the same in pixels, at every width of the preview.
    it("lays the search field and the track side by side in a row that wraps, never one over the other (#2744)", () => {
        const html = render();
        const find = html.match(/<span[^>]*data-testid="ci-jobs-find"[^>]*>/)?.[0];
        expect(find).toBeDefined();
        expect(find).toContain("flex-wrap");
        expect(find).toContain("gap-2");
        expect(find).not.toContain("ml-auto");
        expect(html).toMatch(/data-testid="ci-jobs-find"[^>]*><div class="df-search[^"]*"/);
        expect(html).not.toContain("df-seg-host");
        expect(html).toMatch(/<span class="[^"]*\bgrow\b[^"]*" data-testid="ci-jobs-counts"/);
    });

    it("keeps only the jobs of one place when filtered, with the counts of what shows", () => {
        const github = render({ filter: "github" });
        expect(count(github, 'data-testid="ci-job"')).toBe(4);
        expect(github).not.toContain("Local CI");
        expect(github).not.toContain("Builds, deploys and release");
        expect(github).toContain("4 of 8 jobs");
        const local = render({ filter: "local" });
        expect(count(local, 'data-testid="ci-job"')).toBe(4);
        expect(local).not.toContain("Pull requests and merges");
        expect(local).not.toContain('data-testid="ci-jobs-block-event"');
        expect(local).not.toContain('data-testid="ci-jobs-block-schedule"');
    });

    it("narrows by what is searched, and says so when nothing matches", () => {
        const lint = render({ query: "lint" });
        expect(count(lint, 'data-testid="ci-job"')).toBe(1);
        expect(lint).toContain("1 of 8 jobs");
        const none = render({ query: "zzzz" });
        expect(count(none, 'data-testid="ci-job"')).toBe(0);
        expect(none).toContain("No job matches.");
        expect(none).not.toContain('data-form="band"');
    });

    it("says a project with no job has none, and never draws an empty block", () => {
        const html = render({ plan: { ...Plan, jobs: [] } });
        expect(html).toContain("This project declares no job");
        expect(html).not.toContain('data-testid="ci-jobs-block-');
    });

    it("lets what someone starts be run, and nothing else", () => {
        const html = render();
        expect(count(html, 'data-testid="ci-job-run"')).toBe(2);
        expect(html).toContain("Run…");
    });

    it("opens a job at its line when its file is known, and not otherwise", () => {
        const openers = (html: string) =>
            [...html.matchAll(/<button[^>]*data-testid="ci-job-open"[^>]*>/g)].map((m) => m[0]);
        expect(openers(render())).toHaveLength(Jobs.length);
        expect(openers(render()).filter((tag) => tag.includes("disabled"))).toEqual([]);
        const closed = openers(render({ catalogue: { dir: Dir, workflows: [] }, pipelinePath: "" }));
        expect(closed).toHaveLength(Jobs.length);
        expect(closed.filter((tag) => tag.includes("disabled"))).toHaveLength(Jobs.length);
    });

    it("offers the agent to describe a job with no description, and says when there is no agent", () => {
        const html = render();
        expect(count(html, 'data-testid="ci-job-ask"')).toBe(3);
        expect(html).toContain("No description yet");
        expect(html).not.toContain("No coding agent in this workspace");
        const none = render({ agents: [] });
        expect(none).toContain("No coding agent in this workspace");
    });

    it("says an unreadable workflow file and a pipeline with problems", () => {
        const html = render({
            catalogue: {
                dir: Dir,
                workflows: [{ file: "bad.yml", path: "", triggers: [], jobs: [], error: "unreadable YAML" }],
            },
            plan: { ...Plan, valid: false, errors: ["ci.jobs[1].run is empty"] },
        });
        expect(html).toContain("Unreadable file: bad.yml: unreadable YAML");
        expect(html).toContain("ci.jobs[1].run is empty");
    });

    it("sticks the summary bar to the top of the panel and leaves the rows room for the blocks' tiles", () => {
        const html = render();
        expect(html).toContain("sticky top-0");
        expect(html).toContain("df-tile-room");
    });
});
