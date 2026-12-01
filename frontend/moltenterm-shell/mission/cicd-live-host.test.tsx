// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The En direct tab with the pipeline's Actions plugged into its slots (#2697), rendered whole: the real host and tab over a
// plan and a live answer (the two reads of wavesrv are answered by the test), so the bar lands on the Pipeline block's line,
// the section above the runs while it is unfolded, and an action that runs shows no launch.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CicdAction, CicdLast, CicdLive, CicdPlan } from "./cicd-live-client";
import { CicdLiveHost } from "./cicd-live-host";

const Now = 1_000_000_000;
const Hour = 3_600_000;

const answers = vi.hoisted(() => ({
    live: null as CicdLive,
    plan: null as CicdPlan,
    open: false,
}));

vi.mock("./cicd-live-client", async (original) => ({
    ...(await original<typeof import("./cicd-live-client")>()),
    useCicdLive: () => ({ live: answers.live, reload: () => {} }),
    useCicdPlan: () => ({ plan: answers.plan, reload: () => {} }),
}));

vi.mock("./cicd-actions-fold", async (original) => ({
    ...(await original<typeof import("./cicd-actions-fold")>()),
    useCicdActionsOpen: () => [answers.open, () => {}],
}));

const actions: CicdAction[] = [
    { id: "ci", kind: "ci", place: "local" },
    { id: "build:gold", kind: "build", place: "local", targetid: "gold", title: "Gold" },
    {
        id: "step:deploy-prod",
        kind: "deploy",
        place: "local",
        targetid: "deploy-prod",
        title: "Deploy",
        environment: "production",
    },
    {
        id: "workflow:nightly.yml",
        kind: "workflow",
        place: "github",
        targetid: "nightly.yml",
        title: "Nightly",
        file: "nightly.yml",
        dispatch: true,
    },
];

function last(state: CicdLast["state"]): CicdLast {
    return { state, progress: -1, startedat: Now - Hour, finishedat: state === "running" ? undefined : Now - Hour };
}

function live(lasts: Record<string, CicdLast>): CicdLive {
    return {
        dir: "/p",
        rev: 1,
        at: Date.now(),
        githublive: true,
        runs: [],
        queued: [],
        recent: [],
        summary: { running: 0, failed: 0, queued: 0 },
        lasts,
    };
}

const project = { workspace: { oid: "w" } as Workspace, dir: "/p", facts: { name: "orbit-notes" } as never };
const snapshot = {
    git: { trunk: "develop" },
    github: { url: "https://github.com/acme/orbit-notes" },
    gitat: Now,
} as never;

function host(): string {
    return renderToStaticMarkup(<CicdLiveHost project={project} snapshot={snapshot} />);
}

describe("the En direct tab with the pipeline's Actions (#2697)", () => {
    beforeEach(() => {
        answers.live = live({ "build:gold": last("running") });
        answers.plan = { dir: "/p", at: Now, valid: true, present: true, actions, jobs: [] };
        answers.open = false;
    });

    it("puts the bar on the Pipeline block's line, one tool per action started from here and the chevron last", () => {
        const html = host();
        expect(html).toContain('data-testid="cicd-live-pipeline"');
        const line = html.indexOf("df-bar");
        expect(line).toBeGreaterThan(0);
        for (const id of ["ci", "build:gold", "step:deploy-prod", "workflow:nightly.yml"]) {
            expect(html.indexOf(`data-testid="cicd-action-${id}"`), id).toBeGreaterThan(line);
        }
        expect(html.indexOf('data-testid="cicd-actions-toggle"')).toBeGreaterThan(
            html.indexOf('data-testid="cicd-action-workflow:nightly.yml"')
        );
    });

    it("keeps the section folded by default, so the block is as the En direct tab draws it", () => {
        const html = host();
        expect(html).not.toContain('data-testid="cicd-actions-band"');
        expect(html).not.toContain('data-testid="cicd-live-band-running"');
        expect(html).toContain('aria-expanded="false"');
    });

    it("unfolds the Actions section above the runs, which take their band back", () => {
        answers.open = true;
        const html = host();
        const band = html.indexOf('data-testid="cicd-actions-band"');
        expect(band).toBeGreaterThan(0);
        expect(html.indexOf('data-testid="cicd-live-band-running"')).toBeGreaterThan(band);
        expect(html).toContain('data-testid="cicd-action-workflow:nightly.yml-row"');
        expect(html).toContain('aria-expanded="true"');
    });

    it("shows the running build's tool and row as a way to its run, and the others' as launches or a way to the build", () => {
        answers.open = true;
        const html = host();
        const tool = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-${id}"`);
            return html.slice(html.lastIndexOf("<button", from), from);
        };
        expect(tool("build:gold")).toContain('data-mode="follow"');
        expect(tool("ci")).toContain('data-mode="launch"');
        expect(tool("workflow:nightly.yml")).toContain('data-mode="github"');
        const button = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-button-${id}"`);
            return html.slice(from, html.indexOf("</button>", from));
        };
        expect(button("build:gold")).toContain("Follow");
        expect(button("step:deploy-prod")).toContain("Run…");
    });

    it("has no bar and no section when the project declares nothing to start", () => {
        answers.plan = { dir: "/p", at: Now, valid: true, present: true, actions: [], jobs: [] };
        answers.open = true;
        const html = host();
        expect(html).toContain('data-testid="cicd-live-pipeline"');
        expect(html).not.toContain("cicd-actions-toggle");
        expect(html).not.toContain("cicd-actions-band");
    });

    it("is the En direct tab as before while the plan is not read yet", () => {
        answers.plan = null;
        const html = host();
        expect(html).toContain('data-testid="cicd-live-pipeline"');
        expect(html).not.toContain("cicd-actions-toggle");
    });
});
