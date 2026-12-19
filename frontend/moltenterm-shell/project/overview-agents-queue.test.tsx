// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project view's "Agents at work" lists the launches that wait for this computer to have room after the real agents,
// and counts them with the agents (FR-MC-056, #2995, AC-1 and AC-3). Synthetic agent states and launches only.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";

const m = vi.hoisted(() => ({ states: {} as Record<string, unknown> }));

vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: async () => ({ at: 1, available: 0, launches: [] }) },
}));
vi.mock("../ws-resubscribe", () => ({ onEventsResubscribed: () => {} }));
vi.mock("../agent-state-store", async () => {
    const { atom } = await import("jotai");
    return {
        AgentStates: {
            getInstance: () => ({ dataAtom: atom(() => ({ states: m.states, versions: {} })) }),
        },
    };
});
vi.mock("../companion/companion-follow", () => ({ useCompanionFollow: () => null }));
vi.mock("@/app/store/wos", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useWaveObjectValue: () => [null, false],
}));
vi.mock("../pane-status", () => ({ usePaneStatus: () => null }));
vi.mock("../reviews/reviews-batch-client", () => ({ useBatchRun: () => null }));

import { globalStore } from "@/app/store/jotaiStore";
import { EmptyQueue, QueueLaunch } from "../agent-queue/agent-queue-model";
import { AgentQueue } from "../agent-queue/agent-queue-store";
import { NowCard } from "./overview-cards";
import type { ProjectCardProps } from "./project-context";

const props = {
    project: { dir: "/p/orbit", workspace: { oid: "ws1" } },
    pipeline: null,
    runs: [],
    ci: null,
    startBuild: () => {},
    snapshot: null,
    releaseFollow: null,
} as unknown as ProjectCardProps;

const queue = AgentQueue.getInstance();
let at = 1000;

function agent(blockid: string, firstname: string, state: AgentStateInfo["state"] = "working"): AgentStateInfo {
    return {
        blockid,
        tabid: `t-${blockid}`,
        workspaceid: "ws1",
        agent: "claude",
        agentname: "Claude Code",
        firstname,
        state,
        version: 1,
    };
}

function launch(id: string, over: Partial<QueueLaunch> = {}): QueueLaunch {
    return {
        id,
        dir: "/p/orbit",
        ticket: 400,
        title: `Title of ${id}`,
        ticketurl: `https://github.test/orbit/issues/${id}`,
        provider: "claude",
        branch: "feature/400-x",
        priority: "normal",
        state: "waiting",
        why: "queue",
        ...over,
    };
}

function waiting(n: number, over: Partial<QueueLaunch> = {}): QueueLaunch[] {
    return Array.from({ length: n }, (_, i) =>
        launch(`w${i + 1}`, { ticket: 410 + i, position: i + 1, projectposition: i + 1, ...over })
    );
}

function look(...launches: QueueLaunch[]) {
    queue.apply({ at: ++at, available: 0, launches });
}

const render = () => renderToStaticMarkup(<NowCard {...props} />);
const count = (html: string, testId: string) => html.split(`data-testid="${testId}"`).length - 1;
const countOf = (html: string) =>
    (html.match(/data-testid="project-agents-count">(.*?)<\/span>/)?.[1] ?? "").replace(/<[^>]*>/g, "");

beforeEach(() => {
    m.states = {};
    globalStore.set(queue.snapshotAtom, { ...EmptyQueue, at: ++at });
});

describe("with nothing in line, the card is what it always was (AC-1)", () => {
    it("has the heading, the agents and no count", () => {
        m.states = { a1: agent("a1", "Flore"), a2: agent("a2", "Basile") };
        const html = render();
        expect(html).toContain("Agents");
        expect(count(html, "project-agent")).toBe(2);
        expect(html).not.toContain('data-testid="project-agents-count"');
        expect(html).not.toContain('data-testid="project-launch"');
    });

    it("says no agent works when none does", () => {
        expect(render()).toContain("No coding agent in this workspace");
    });
});

describe("the launches in line, after the real agents (AC-1)", () => {
    it("lists the project's launches after its agents, with the count of both", () => {
        m.states = { a1: agent("a1", "Flore"), a2: agent("a2", "Basile") };
        look(...waiting(3));
        const html = render();
        expect(countOf(html)).toBe("2 at work · 3 waiting");
        expect(count(html, "project-launch")).toBe(3);
        expect(html.lastIndexOf('data-testid="project-agent"')).toBeLessThan(
            html.indexOf('data-testid="project-launch"')
        );
        expect(html).toContain("#410");
        expect(html).toContain("Title of w1");
        expect(html.indexOf("Title of w1")).toBeLessThan(html.indexOf("Title of w3"));
    });

    it("lists no launch of another project", () => {
        m.states = { a1: agent("a1", "Flore") };
        look(...waiting(1), launch("elsewhere", { dir: "/p/other", position: 2, projectposition: 1 }));
        const html = render();
        expect(count(html, "project-launch")).toBe(1);
        expect(html).not.toContain("Title of elsewhere");
        expect(countOf(html)).toBe("1 at work · 1 waiting");
    });

    it("lists the launches when no agent works yet, and never says there is no agent", () => {
        look(...waiting(2));
        const html = render();
        expect(countOf(html)).toBe("0 at work · 2 waiting");
        expect(count(html, "project-launch")).toBe(2);
        expect(html).not.toContain("No coding agent in this workspace");
    });

    it("counts the launches that wait for the developer as waiting too", () => {
        m.states = { a1: agent("a1", "Flore") };
        look(...waiting(1), launch("held", { state: "held", errorcode: "worktree", error: "boom" }));
        expect(countOf(render())).toBe("1 at work · 2 waiting");
    });

    it("folds the launches past the fifth behind a line that says how many wait and offers them all", () => {
        m.states = { a1: agent("a1", "Flore") };
        look(...waiting(7));
        const html = render();
        expect(count(html, "project-launch")).toBe(5);
        expect(html).toContain("and 2 more waiting");
        expect(html).toContain('data-testid="project-launches-toggle"');
        expect(html).toContain("Show all");
        expect(countOf(html)).toBe("1 at work · 7 waiting");
    });

    it("has no fold for five launches or fewer", () => {
        look(...waiting(5));
        expect(render()).not.toContain('data-testid="project-launches-more"');
    });
});

describe("a launch that is not an agent yet looks like it (AC-3)", () => {
    it("has an empty seat in the launch's line and a portrait in the agent's", () => {
        m.states = { a1: agent("a1", "Flore") };
        look(...waiting(1));
        const html = render();
        expect(count(html, "launch-seat")).toBe(1);
        expect(count(html, "agent-mini")).toBe(1);
    });
});

describe("a launch that started turns into its agent in place (AC-3)", () => {
    const started = (id: string, over: Partial<QueueLaunch> = {}) =>
        launch(id, { state: "started", blockid: "a2", startedat: Date.now(), ...over });

    it("keeps the launch's row, drawn as being started, while its terminal is not an agent of the window", () => {
        m.states = { a1: agent("a1", "Flore") };
        look(started("w1"));
        const html = render();
        expect(count(html, "project-launch")).toBe(1);
        expect(html).toContain("Opening its worktree and its terminal");
        expect(countOf(html)).toBe("1 at work · 1 waiting");
    });

    it("draws the agent in its place, over the seat the launch had, once the terminal is an agent", () => {
        m.states = { a1: agent("a1", "Flore") };
        look(...waiting(1, { dir: "/p/orbit" }));
        m.states = { a1: agent("a1", "Flore"), a2: agent("a2", "Basile") };
        look(started("w1"));
        const html = render();
        expect(count(html, "project-launch")).toBe(0);
        expect(count(html, "project-agent")).toBe(2);
        expect(html).toContain('data-testid="launch-arrival"');
        expect(html).toContain("mt-q-arrived");
        expect(html).toContain('data-motion-key="w1"');
        expect(countOf(html)).toBe("");
    });

    it("shows an agent that was never in line as it is, with no transition", () => {
        m.states = { a1: agent("a1", "Flore"), a2: agent("a2", "Basile") };
        look(started("never-seen"));
        const html = render();
        expect(html).not.toContain('data-testid="launch-arrival"');
        expect(html).not.toContain("mt-q-arrived");
    });
});
