// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Actions as the bar on the Pipeline block's line and the unfolded section (#2697), drawn from a plan and
// the answer's last runs with a stub of what starts an action. The rule they show: an action that runs has no launch control,
// only one that shows its run.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import {
    ActionControl,
    ActionTriggerProps,
    CicdActionsBar,
    CicdActionsEnvContext,
    CicdActionsSection,
} from "./cicd-actions";
import { cicdActionViews } from "./cicd-actions-model";
import type { CicdAction, CicdLast, CicdLive, CicdPlan } from "./cicd-live-client";

const Now = 1_000_000_000;
const Hour = 3_600_000;
const Repo = "https://github.com/acme/orbit-notes";

const actions: CicdAction[] = [
    { id: "ci", kind: "ci", place: "local" },
    {
        id: "build:gold",
        kind: "build",
        place: "local",
        targetid: "gold",
        title: "Gold",
        description: "Builds the gold app.",
    },
    { id: "release", kind: "release", place: "local", channels: ["rc", "public"] },
    {
        id: "step:deploy-preprod",
        kind: "deploy",
        place: "local",
        targetid: "deploy-preprod",
        title: "Deploy to preprod",
        environment: "preprod",
    },
    {
        id: "step:deploy-prod",
        kind: "deploy",
        place: "local",
        targetid: "deploy-prod",
        title: "Deploy to production",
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
    {
        id: "workflow:ci.yml",
        kind: "workflow",
        place: "github",
        targetid: "ci.yml",
        title: "CI",
        file: "ci.yml",
        automatic: true,
    },
];

const plan: CicdPlan = { dir: "/p", at: Now, valid: true, present: true, actions, jobs: [] };

function last(state: CicdLast["state"], over: Partial<CicdLast> = {}): CicdLast {
    return {
        state,
        progress: -1,
        startedat: Now - Hour,
        finishedat: state === "running" ? undefined : Now - Hour,
        ...over,
    };
}

function live(lasts: Record<string, CicdLast> = {}): CicdLive {
    return {
        dir: "/p",
        rev: 1,
        at: Now,
        githublive: true,
        runs: [],
        queued: [],
        recent: [],
        summary: { running: 0, failed: 0, queued: 0 },
        lasts,
    };
}

// The controls the stub trigger was asked to draw, by action id.
function stub(controls: Record<string, ActionControl>) {
    return {
        Trigger: ({ view, render }: ActionTriggerProps) => {
            const control: ActionControl = {
                onClick: () => {},
                opens: view.mode === "launch" && view.asks === "menu" ? { open: false } : undefined,
            };
            controls[view.id] = control;
            return <>{render(control)}</>;
        },
    };
}

function bar(lasts: Record<string, CicdLast> = {}, open = false, github = Repo) {
    const answer = live(lasts);
    const views = cicdActionViews(plan, lasts, github);
    const controls: Record<string, ActionControl> = {};
    const html = renderToStaticMarkup(
        <CicdActionsEnvContext.Provider value={stub(controls)}>
            <CicdActionsBar views={views} live={answer} now={Now} open={open} onToggle={() => {}} />
        </CicdActionsEnvContext.Provider>
    );
    return { html, controls };
}

function section(lasts: Record<string, CicdLast> = {}, error?: string) {
    const answer = live(lasts);
    const views = cicdActionViews(plan, lasts, Repo);
    return renderToStaticMarkup(
        <CicdActionsEnvContext.Provider value={stub({})}>
            <CicdActionsSection views={views} live={answer} now={Now} error={error} onDismissError={() => {}} />
        </CicdActionsEnvContext.Provider>
    );
}

describe("the bar on the Pipeline block's line (#2697)", () => {
    it("carries one tool per action started from here, this computer's first and then GitHub's workflows started by hand", () => {
        const { html } = bar();
        const order = [
            "ci",
            "build:gold",
            "release",
            "step:deploy-preprod",
            "step:deploy-prod",
            "workflow:nightly.yml",
        ].map((id) => html.indexOf(`data-testid="cicd-action-${id}"`));
        expect(order.every((at) => at > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(html).not.toContain("cicd-action-workflow:ci.yml");
    });

    it("marks where the tools after each place mark act, and keeps the marks readable for assistive technology", () => {
        const { html } = bar();
        expect(html.match(/data-bar-place/g)).toHaveLength(2);
        expect(html).toContain('aria-label="On this computer"');
        expect(html).toContain('aria-label="On GitHub"');
    });

    it("gives each tool its name and the last run in a tip, and a short label the bar can give up", () => {
        const { html } = bar({ "build:gold": last("running", { step: "Package" }) });
        expect(html).toContain('aria-label="Gold"');
        expect(html).toContain('data-tip="Gold · running · Package · Click to show its run"');
        expect(html).toContain('data-tip="Local CI · never run · Click to choose and start it"');
        expect(html.match(/data-bar-label=""/g)).toHaveLength(6);
    });

    it("draws the dominoes for an action that runs and a dot for the last run of the others", () => {
        const { html } = bar({
            ci: last("running"),
            "step:deploy-preprod": last("success"),
            "step:deploy-prod": last("failure"),
            "workflow:nightly.yml": last("cancelled"),
        });
        const tool = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-${id}"`);
            return html.slice(from, html.indexOf("</button>", from));
        };
        expect(tool("ci")).toContain("df-domino-loader");
        expect(tool("step:deploy-preprod")).toContain('data-state="ready"');
        expect(tool("step:deploy-prod")).toContain('data-state="blocked"');
        expect(tool("workflow:nightly.yml")).toContain('data-state="draft"');
        expect(tool("release")).toContain('data-state="draft"');
        expect(tool("release")).not.toContain("df-domino-loader");
    });

    it("opens a card under a tool that chooses first, and nothing under one that runs", () => {
        const idle = bar();
        expect(idle.controls["ci"].opens).toEqual({ open: false });
        expect(idle.controls["build:gold"].opens).toEqual({ open: false });
        expect(idle.controls["release"].opens).toEqual({ open: false });
        expect(idle.controls["step:deploy-preprod"].opens).toBeUndefined();
        const going = bar({ ci: last("running"), "build:gold": last("running"), release: last("running") });
        expect(going.controls["ci"].opens).toBeUndefined();
        expect(going.controls["build:gold"].opens).toBeUndefined();
        expect(going.controls["release"].opens).toBeUndefined();
        expect(going.html).toMatch(/data-mode="follow"[^>]*data-testid="cicd-action-ci"/);
        expect(going.html).not.toMatch(/data-mode="launch"[^>]*data-testid="cicd-action-ci"/);
    });

    it("says a tool shows the run that holds it when another build runs", () => {
        const second: CicdAction = { id: "build:rc", kind: "build", place: "local", targetid: "rc", title: "RC" };
        const views = cicdActionViews(
            { ...plan, actions: [actions[1], second] },
            { "build:gold": last("running") },
            Repo
        );
        const html = renderToStaticMarkup(
            <CicdActionsEnvContext.Provider value={stub({})}>
                <CicdActionsBar views={views} live={live()} now={Now} open={false} onToggle={() => {}} />
            </CicdActionsEnvContext.Provider>
        );
        expect(html).toContain('data-tip="RC · never run · Gold is running: click to show its run"');
    });

    it("ends with the chevron that unfolds the section, turned up and pressed once it is", () => {
        const folded = bar().html;
        expect(folded).toContain('aria-label="Show the actions"');
        expect(folded).toMatch(/data-testid="cicd-actions-toggle"/);
        expect(folded).toContain('aria-expanded="false"');
        const unfolded = bar({}, true).html;
        expect(unfolded).toContain('aria-label="Fold the actions"');
        expect(unfolded).toContain('aria-expanded="true"');
    });

    it("is said in French", () => {
        const model = I18nModel.getInstance();
        model.setLanguageSetting("fr");
        try {
            const { html } = bar();
            expect(html).toContain('aria-label="Sur cet ordinateur"');
            expect(html).toContain('aria-label="CI locale"');
            expect(html).toContain('aria-label="Afficher les actions"');
        } finally {
            model.setLanguageSetting("en");
        }
    });
});

describe("the unfolded Actions section (#2697)", () => {
    it("heads its rows with a band that says its name only, flush under the block's line", () => {
        const html = section();
        expect(html).toContain('data-testid="cicd-actions-band"');
        expect(html).toContain('data-form="band"');
        expect(html).toContain("data-first");
        expect(html).toMatch(/Actions<\/span>/);
        expect(html).not.toContain("df-group-count");
    });

    it("has one row per action, the workflows only events start included, each with where it runs", () => {
        const html = section();
        for (const action of actions) {
            expect(html).toContain(`data-testid="cicd-action-${action.id}-row"`);
        }
        expect(html.match(/This computer/g)).toHaveLength(5);
        expect(html.match(/>GitHub</g)).toHaveLength(2);
    });

    it("puts this computer's rows in one column and GitHub's in the other from 60 rem", () => {
        const html = section();
        const row = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-${id}-row"`);
            return html.slice(html.lastIndexOf("<div", from), from);
        };
        expect(row("ci")).toContain("@min-[60rem]:col-start-1");
        expect(row("workflow:nightly.yml")).toContain("@min-[60rem]:col-start-2");
        expect(html).toContain("@min-[60rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]");
        expect(row("workflow:nightly.yml")).toContain("@min-[60rem]:border-t-0");
    });

    it("says each action's last run in words and gives the running ones the Follow button, never Run", () => {
        const html = section({ ci: last("running", { progress: 0.6 }), "step:deploy-preprod": last("success") });
        expect(html).toContain("running · 60 %");
        expect(html).toContain("succeeded 1 h ago");
        expect(html).toContain("never run");
        const button = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-button-${id}"`);
            return html.slice(from, html.indexOf("</button>", from));
        };
        expect(button("ci")).toContain("Follow");
        expect(button("ci")).not.toContain("Run");
        expect(button("step:deploy-preprod")).toContain("Run");
        expect(button("step:deploy-prod")).toContain("Run…");
        expect(button("build:gold")).toContain("Build");
    });

    it("opens a GitHub workflow on GitHub, and tells an automatic one has nothing to launch", () => {
        const html = section();
        const from = html.indexOf('data-testid="cicd-action-button-workflow:nightly.yml"');
        expect(html.slice(from, html.indexOf("</button>", from))).toContain("On GitHub");
        expect(html).toContain("Automatic");
        expect(html).toContain("Started by GitHub&#x27;s own events: nothing to launch from here");
    });

    it("says why a launch did not start, above the rows, with a way to dismiss it", () => {
        const html = section({}, "Gold did not start: a build is running");
        expect(html).toContain('data-testid="cicd-actions-error"');
        expect(html).toContain("Gold did not start: a build is running");
        expect(html).toContain('data-testid="cicd-actions-error-dismiss"');
        expect(html.indexOf("cicd-actions-error")).toBeLessThan(html.indexOf("cicd-actions-rows"));
        expect(section()).not.toContain("cicd-actions-error");
    });

    it("keeps a single column when the project has no workflow", () => {
        const views = cicdActionViews({ ...plan, actions: actions.slice(0, 5) }, {}, Repo);
        const html = renderToStaticMarkup(
            <CicdActionsEnvContext.Provider value={stub({})}>
                <CicdActionsSection views={views} live={live()} now={Now} />
            </CicdActionsEnvContext.Provider>
        );
        expect(html).not.toContain("@min-[60rem]:grid-cols-");
        expect(html).not.toContain("@min-[60rem]:border-r");
    });
});
