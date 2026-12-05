// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Actions as the last block of the live tab (#2697, #2747), drawn from a plan and the answer's last runs
// with a stub of what starts an action. The rule they show: an action that runs has no launch control, only one that shows
// its run; and a launch is the primary button of its row.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import * as Actions from "./cicd-actions";
import { ActionTriggerProps, CicdActionsBlock, CicdActionsEnvContext } from "./cicd-actions";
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
    { id: "sync:2", kind: "sync", place: "local", title: "orbit-core" },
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

const stub = {
    Trigger: ({ view, render }: ActionTriggerProps) => (
        <>
            {render({
                onClick: () => {},
                opens: view.mode === "launch" && view.asks === "menu" ? { open: false } : undefined,
            })}
        </>
    ),
};

function block(lasts: Record<string, CicdLast> = {}, error?: string, shown: CicdAction[] = actions) {
    const views = cicdActionViews({ ...plan, actions: shown }, lasts, Repo);
    return renderToStaticMarkup(
        <CicdActionsEnvContext.Provider value={stub}>
            <CicdActionsBlock views={views} live={live(lasts)} now={Now} error={error} onDismissError={() => {}} />
        </CicdActionsEnvContext.Provider>
    );
}

function button(html: string, id: string): string {
    const from = html.indexOf(`data-testid="cicd-action-button-${id}"`);
    const start = html.lastIndexOf("<button", from);
    return html.slice(start, html.indexOf("</button>", from));
}

function summaryOf(html: string): string {
    return html.match(/class="df-block-summary" data-tip="[^"]*">([^<]*)</)?.[1] ?? "";
}

describe("the Actions block (#2747)", () => {
    it("is a suite block with its brass tile, its count and its summary, and no band over its rows", () => {
        const html = block({ ci: last("running"), release: last("running") });
        expect(html).toContain('class="df-block"');
        expect(html).toContain('data-testid="cicd-actions-block"');
        expect(html).toContain("df-icon-tile");
        expect(html).toContain("lucide-clipboard-check");
        expect(html).toMatch(/df-chip-text[^>]*>Actions</);
        expect(html).toMatch(/class="df-count">8</);
        expect(summaryOf(html)).toBe("6 on this computer · 2 on GitHub · 2 running");
        expect(html).not.toContain('data-form="band"');
        expect(html).not.toContain("cicd-actions-band");
    });

    it("never folds: no fold toggle, no chevron, and its rows are always drawn", () => {
        const html = block();
        expect(html).not.toContain("data-fold");
        expect(html).not.toContain("df-chip-fold");
        expect(html).not.toMatch(/class="df-block-body"[^>]*hidden/);
        expect(html).toContain('data-testid="cicd-actions-rows"');
    });

    it("leaves a part of the summary out when it has nothing to say", () => {
        expect(summaryOf(block())).toBe("6 on this computer · 2 on GitHub");
        expect(summaryOf(block({}, undefined, actions.slice(0, 2)))).toBe("2 on this computer");
        expect(summaryOf(block({}, undefined, actions.slice(6)))).toBe("2 on GitHub");
    });

    it("draws no shortcut strip: no bar on its line, no tool per action, no chevron", () => {
        const html = block();
        expect(html).not.toContain('class="df-bar"');
        expect(html).not.toContain("cicd-actions-toggle");
        expect(html).not.toContain("data-bar-place");
        expect(html).not.toMatch(/data-testid="cicd-action-(ci|build:gold|release)"/);
    });

    it("no longer exports the bar or the section", () => {
        expect(Object.keys(Actions)).not.toContain("CicdActionsBar");
        expect(Object.keys(Actions)).not.toContain("CicdActionsSection");
    });

    it("has one row per action, the workflows only events start included, each with where it runs", () => {
        const html = block();
        for (const action of actions) {
            expect(html).toContain(`data-testid="cicd-action-${action.id}-row"`);
        }
        expect(html.match(/This computer/g)).toHaveLength(6);
        expect(html.match(/>GitHub</g)).toHaveLength(2);
        expect(html.match(/class="df-tag"/g)?.length).toBeGreaterThanOrEqual(8);
    });

    it("puts this computer's rows in one column and GitHub's in the other from 60 rem", () => {
        const html = block();
        const row = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-${id}-row"`);
            return html.slice(html.lastIndexOf("<div", from), from);
        };
        expect(row("ci")).toContain("@min-[60rem]:col-start-1");
        expect(row("workflow:nightly.yml")).toContain("@min-[60rem]:col-start-2");
        expect(html).toContain("@min-[60rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]");
        expect(row("workflow:nightly.yml")).toContain("@min-[60rem]:border-t-0");
    });

    it("keeps a single column when the project has no workflow", () => {
        const html = block({}, undefined, actions.slice(0, 5));
        expect(html).not.toContain("@min-[60rem]:grid-cols-");
        expect(html).not.toContain("@min-[60rem]:border-r");
    });

    it("says each action's last run in words and gives the running ones the Follow button, never Run", () => {
        const html = block({ ci: last("running", { progress: 0.6 }), "step:deploy-preprod": last("success") });
        expect(html).toContain("running · 60 %");
        expect(html).toContain("succeeded 1 h ago");
        expect(html).toContain("never run");
        expect(button(html, "ci")).toContain("Follow");
        expect(button(html, "ci")).not.toContain("Run");
        expect(button(html, "step:deploy-preprod")).toContain("Run");
        expect(button(html, "step:deploy-prod")).toContain("Run…");
        expect(button(html, "build:gold")).toContain("Build");
    });

    it("opens a GitHub workflow on GitHub, and tells an automatic one has nothing to launch", () => {
        const html = block();
        expect(button(html, "workflow:nightly.yml")).toContain("On GitHub");
        expect(html).toContain("Automatic");
        expect(html).toContain("Started by GitHub&#x27;s own events: nothing to launch from here");
    });

    it("says why a launch did not start, in the block above the rows, with a way to dismiss it", () => {
        const html = block({}, "Gold did not start: a build is running");
        expect(html).toContain('data-testid="cicd-actions-error"');
        expect(html).toContain("Gold did not start: a build is running");
        expect(html).toContain('data-testid="cicd-actions-error-dismiss"');
        expect(html.indexOf("cicd-actions-error")).toBeLessThan(html.indexOf("cicd-actions-rows"));
        expect(html.indexOf("cicd-actions-error")).toBeGreaterThan(html.indexOf('data-testid="cicd-actions-block"'));
        expect(block()).not.toContain("cicd-actions-error");
    });
});

describe("the launch buttons are primary (#2747)", () => {
    it("carry the molten call to action and its wave: Run, Run…, Build, Sync and the menus", () => {
        const html = block();
        for (const id of ["ci", "build:gold", "release", "step:deploy-preprod", "step:deploy-prod", "sync:2"]) {
            const launch = button(html, id);
            expect(launch, id).toContain('data-mode="launch"');
            expect(launch, id).toMatch(/class="molten-btn molten-btn-sm/);
            expect(launch, id).not.toContain("molten-btn-secondary");
            expect(launch, id).toContain('<i class="molten-btn-wave"');
        }
    });

    it("leave Follow, On GitHub and the Automatic tag as they were: secondary, with no wave", () => {
        const html = block({ ci: last("running"), release: last("running") });
        for (const id of ["ci", "release", "workflow:nightly.yml", "workflow:ci.yml"]) {
            const calm = button(html, id);
            expect(calm, id).not.toContain('data-mode="launch"');
            expect(calm, id).toContain("molten-btn-secondary");
            expect(calm, id).not.toContain("molten-btn-wave");
        }
        expect(button(html, "ci")).toContain("Follow");
        expect(html).toContain("Automatic");
    });

    it("keep the primary look while held, disabled", () => {
        const views = cicdActionViews(plan, { "build:gold": last("running") }, Repo);
        const html = renderToStaticMarkup(
            <CicdActionsEnvContext.Provider
                value={{
                    Trigger: ({ render }: ActionTriggerProps) => <>{render({ onClick: () => {}, disabled: true })}</>,
                }}
            >
                <CicdActionsBlock views={views} live={live()} now={Now} />
            </CicdActionsEnvContext.Provider>
        );
        const held = button(html, "ci");
        expect(held).toContain("molten-btn molten-btn-sm");
        expect(held).toContain("disabled");
        expect(held).toContain("molten-btn-wave");
    });
});

describe("in French", () => {
    it("words the block, its summary and its buttons with the interface's language", () => {
        const model = I18nModel.getInstance();
        model.setLanguageSetting("fr");
        try {
            const html = block({ ci: last("running"), release: last("running") });
            expect(html).toMatch(/df-chip-text[^>]*>Actions</);
            expect(summaryOf(html)).toBe("6 sur cet ordinateur · 2 sur GitHub · 2 en cours");
            expect(button(html, "step:deploy-preprod")).toContain("Lancer");
            expect(button(html, "build:gold")).toContain("Construire");
            expect(button(html, "sync:2")).toContain("Synchroniser");
            expect(html).toContain("Cet ordinateur");
        } finally {
            model.setLanguageSetting("en");
        }
    });
});
