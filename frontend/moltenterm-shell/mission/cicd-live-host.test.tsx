// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The En direct tab with the pipeline's Actions plugged into its slot (#2697, #2747), rendered whole: the real host and tab over
// a plan and a live answer (the two reads of wavesrv are answered by the test), so the Actions block lands last after the live
// blocks, whatever the plan declares, and an action that runs shows no launch.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CicdAction, CicdLast, CicdLive, CicdPlan } from "./cicd-live-client";
import { CicdLiveHost } from "./cicd-live-host";

const Now = 1_000_000_000;
const Hour = 3_600_000;

const answers = vi.hoisted(() => ({
    live: null as CicdLive,
    plan: null as CicdPlan,
}));

vi.mock("./cicd-live-client", async (original) => ({
    ...(await original<typeof import("./cicd-live-client")>()),
    useCicdLive: () => ({ live: answers.live, reload: () => {} }),
    useCicdPlan: () => ({ plan: answers.plan, reload: () => {} }),
}));

vi.mock("./cicd-live-folds", async (original) => ({
    ...(await original<typeof import("./cicd-live-folds")>()),
    useCicdLiveFolds: () => ({ isOpen: () => true, onToggle: () => {} }),
}));

// What the Release action gives the Release menu: the real menu is drawn, and its props are kept.
const released = vi.hoisted(() => ({ props: [] as any[] }));

vi.mock("./release-menu", async (original) => {
    const real = await original<typeof import("./release-menu")>();
    const { createElement } = await import("react");
    return {
        ...real,
        ReleaseMenu: (props: any) => {
            released.props.push(props);
            return createElement(real.ReleaseMenu, props);
        },
    };
});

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

describe("the En direct tab with the pipeline's Actions (#2697, #2747)", () => {
    beforeEach(() => {
        answers.live = live({ "build:gold": last("running") });
        answers.plan = { dir: "/p", at: Now, valid: true, present: true, actions, jobs: [] };
    });

    it("draws the live blocks and then the Actions block, always open, with every action of the plan", () => {
        const html = host();
        const recent = html.indexOf('data-testid="cicd-live-block-recent"');
        const block = html.indexOf('data-testid="cicd-actions-block"');
        expect(recent).toBeGreaterThan(0);
        expect(block).toBeGreaterThan(recent);
        for (const action of actions) {
            expect(html.indexOf(`data-testid="cicd-action-${action.id}-row"`), action.id).toBeGreaterThan(block);
        }
    });

    it("has no bar on any block's line and no tool per action: the shortcut strip is gone", () => {
        const html = host();
        expect(html).not.toContain("cicd-actions-toggle");
        expect(html).not.toMatch(/data-testid="cicd-action-(ci|build:gold|step:deploy-prod|workflow:nightly\.yml)"/);
        expect(html).not.toContain("data-bar-place");
        expect(html).not.toContain('data-testid="cicd-live-pipeline"');
        expect(html).not.toContain('data-form="band"');
    });

    it("shows the running build's row as a way to its run, and the others' as launches or a way to the build", () => {
        const html = host();
        const button = (id: string) => {
            const from = html.indexOf(`data-testid="cicd-action-button-${id}"`);
            return html.slice(html.lastIndexOf("<button", from), html.indexOf("</button>", from));
        };
        expect(button("build:gold")).toContain('data-mode="follow"');
        expect(button("build:gold")).toContain("Follow");
        expect(button("ci")).toContain('data-mode="launch"');
        expect(button("ci")).toContain("molten-btn-wave");
        expect(button("step:deploy-prod")).toContain("Run…");
        expect(button("workflow:nightly.yml")).toContain('data-mode="github"');
        expect(button("workflow:nightly.yml")).not.toContain("molten-btn-wave");
    });

    it("shows the Actions block when the plan declares only workflows that events start", () => {
        answers.plan = { dir: "/p", at: Now, valid: true, present: true, actions: [actions[4]], jobs: [] };
        const html = host();
        expect(html).toContain('data-testid="cicd-actions-block"');
        expect(html).toContain('data-testid="cicd-action-workflow:ci.yml-row"');
    });

    it("has no Actions block when the project declares nothing to start, and the live blocks stay", () => {
        answers.plan = { dir: "/p", at: Now, valid: true, present: true, actions: [], jobs: [] };
        const html = host();
        expect(html).toContain('data-testid="cicd-live-block-running"');
        expect(html).not.toContain("cicd-actions-block");
        expect(html).not.toContain("Start an action from Actions");
    });

    it("is the En direct tab as before while the plan is not read yet", () => {
        answers.plan = null;
        const html = host();
        expect(html).toContain('data-testid="cicd-live-block-running"');
        expect(html).not.toContain("cicd-actions-block");
    });
});

describe("the Release action under an open RC (FR-REL-011, #2915)", () => {
    beforeEach(() => {
        answers.live = live({});
        answers.plan = {
            dir: "/p",
            at: Now,
            valid: true,
            present: true,
            actions: [{ id: "release", kind: "release", place: "local", channels: ["rc"] }],
            jobs: [],
        };
        released.props = [];
    });

    function hostWith(extra: object): string {
        return renderToStaticMarkup(
            <CicdLiveHost project={project} snapshot={{ ...(snapshot as object), ...extra } as never} />
        );
    }

    it("gives the Release menu the RC of the snapshot and the way to what it ships: it has a way out for the open tickets", () => {
        hostWith({ line: { version: "1.2.0", name: "rc-1.2.0" } });
        expect(released.props).toHaveLength(1);
        expect(released.props[0].line).toEqual({ version: "1.2.0", name: "rc-1.2.0" });
        expect(typeof released.props[0].onShowShips).toBe("function");
    });

    it("gives it neither when no RC is open", () => {
        hostWith({});
        expect(released.props).toHaveLength(1);
        expect(released.props[0].line).toBeUndefined();
        expect(released.props[0].onShowShips).toBeUndefined();
    });
});
