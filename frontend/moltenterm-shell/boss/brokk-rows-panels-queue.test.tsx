// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's Agents panel lists the launches that wait for this computer to have room under the real agents of their
// project's workspace, counts them beside the agents, and draws an agent that was a launch a moment ago in its place
// (FR-MC-056, #2995, AC-2 and AC-3). Synthetic sessions, workspaces and launches only.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { workspace: atom({ oid: "wsB" }) },
        getApi: () => ({ switchWorkspace: vi.fn() }),
    };
});
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: async () => ({ at: 1, available: 0, launches: [] }) },
}));
vi.mock("../ws-resubscribe", () => ({ onEventsResubscribed: () => {} }));
vi.mock("../sessions/sessions-store", async () => {
    const { atom } = await import("jotai");
    const dataAtom = atom(null);
    return { DurableSessions: { getInstance: () => ({ dataAtom }) } };
});
vi.mock("../project/project-tab", () => ({ showProjectTab: vi.fn() }));
vi.mock("./boss-card-actions", () => ({
    homeFolder: () => "/Users/me",
    openSessionsView: vi.fn(),
    startTerminal: vi.fn(),
}));
vi.mock("../downloads/downloads-view", () => ({ DownloadsList: () => <div data-testid="mock-downloads" /> }));
vi.mock("../agent-state-reads", () => ({ useSharedAgents: () => ({}) }));

import { globalStore } from "@/app/store/jotaiStore";
import { EmptyQueue, QueueLaunch } from "../agent-queue/agent-queue-model";
import { AgentQueue } from "../agent-queue/agent-queue-store";
import { DurableSession } from "../sessions/sessions-model";
import { DurableSessions } from "../sessions/sessions-store";
import { AgentsPanel } from "./brokk-agents-panel";
import { SessionsPanel } from "./brokk-rows-panels";
import type { BrokkActions } from "./use-brokk-actions";

const sessionsAtom = DurableSessions.getInstance().dataAtom as any;
const queue = AgentQueue.getInstance();
const Now = Date.now();
let at = 1000;

function session(id: string, extra: Partial<DurableSession> = {}): DurableSession {
    return {
        id,
        shortid: id.slice(0, 8),
        connection: "",
        connstate: "connected",
        workspaceorder: 0,
        shown: true,
        canshow: true,
        canend: true,
        workspaceid: "wsA",
        workspacename: "Alpha",
        startedat: Now - 5 * 60 * 1000,
        agent: "claude",
        agentname: "Claude Code",
        firstname: id,
        agentstate: "working",
        ...extra,
    };
}

function load(...sessions: DurableSession[]) {
    globalStore.set(sessionsAtom, { sessions, runningagents: sessions.filter((s) => s.agent).length, version: 1 });
}

function launch(id: string, over: Partial<QueueLaunch> = {}): QueueLaunch {
    return {
        id,
        dir: "/p/orbit",
        ticket: 400,
        title: `Title of ${id}`,
        provider: "claude",
        agentname: "Claude Code",
        branch: "feature/400-x",
        priority: "normal",
        state: "waiting",
        why: "queue",
        ...over,
    };
}

// Two projects carried by a workspace (Alpha: orbit, Beta, the window's own: forge), a third with no workspace.
const InLine = [
    launch("o1", { ticket: 410, position: 1, projectposition: 1 }),
    launch("f1", { ticket: 420, dir: "/p/forge", position: 2, projectposition: 1 }),
    launch("o2", { ticket: 411, position: 3, projectposition: 2 }),
    launch("n1", { ticket: 430, dir: "/p/nowhere", position: 4, projectposition: 1 }),
];

function look(...launches: QueueLaunch[]) {
    queue.apply({ at: ++at, available: 0, launches });
}

const Actions: BrokkActions = {
    busyId: null,
    problem: "",
    goToSession: vi.fn(),
    runTodo: vi.fn(),
    openIntegration: vi.fn(),
    reconnect: vi.fn(),
    archive: vi.fn(() => async () => {}),
};

function workspaces(): Map<string, Workspace> {
    return new Map<string, Workspace>([
        ["wsA", { oid: "wsA", name: "Alpha", color: "#ff7c0d", meta: { "molten:project": "/p/orbit" } } as any],
        ["wsB", { oid: "wsB", name: "Beta", color: "#4cc38a", meta: { "molten:project": "/p/forge" } } as any],
        ["wsC", { oid: "wsC", name: "Gamma", color: "#3b82f6", meta: { "molten:project": "/p/idle" } } as any],
    ]);
}

const agents = () =>
    renderToStaticMarkup(<AgentsPanel now={Now} workspaces={workspaces()} actions={Actions} onClose={() => {}} />);
const text = (html: string) => html.replace(/<[^>]*>/g, "");
const count = (html: string, testId: string) => html.split(`data-testid="${testId}"`).length - 1;
const countOf = (html: string) =>
    text(html.match(/data-testid="brokk-panel-count-agents"[^>]*>(.*?)<\/span>/)?.[1] ?? "");
const groupOf = (html: string, id: string) => {
    const start = html.lastIndexOf("<", html.indexOf(`data-group="${id}"`));
    const next = html.indexOf('data-testid="brokk-agents-ws"', start + 1);
    return html.slice(start, next === -1 ? undefined : next);
};

beforeEach(() => {
    globalStore.set(sessionsAtom, null);
    globalStore.set(queue.snapshotAtom, { ...EmptyQueue, at: ++at });
});

describe("with nothing in line, the panel is what it always was (AC-2)", () => {
    it("counts the agents alone, and every agent has its portrait", () => {
        load(session("zoe", { workspaceid: "wsB" }), session("jo"));
        const html = agents();
        expect(countOf(html)).toBe("2");
        expect(count(html, "brokk-launch-row")).toBe(0);
        expect(count(html, "agent-mini")).toBe(2);
    });
});

describe("the launches in line, under the agents (AC-2)", () => {
    it("counts every launch of this computer beside the agents of all the groups", () => {
        load(session("zoe", { workspaceid: "wsB" }), session("jo"));
        look(...InLine);
        expect(countOf(agents())).toBe("2 · 4 waiting");
    });

    it("puts the launches of a project under the agents of the workspace that carries it, in their start order", () => {
        load(session("zoe", { workspaceid: "wsB" }), session("jo"));
        look(...InLine);
        const html = agents();
        const alpha = groupOf(html, "wsA");
        expect(count(alpha, "brokk-agent-row")).toBe(1);
        expect(count(alpha, "brokk-launch-row")).toBe(2);
        expect(alpha.lastIndexOf('data-testid="brokk-agent-row"')).toBeLessThan(
            alpha.indexOf('data-testid="brokk-launch-row"')
        );
        expect(alpha.indexOf("Title of o1")).toBeLessThan(alpha.indexOf("Title of o2"));
        expect(alpha).not.toContain("Title of f1");
        expect(groupOf(html, "wsB")).toContain("Title of f1");
    });

    it("numbers each launch in the line of this computer, whatever its project", () => {
        load(session("zoe", { workspaceid: "wsB" }), session("jo"));
        look(...InLine);
        const html = text(agents());
        expect(html).toContain("In line · 1 of 4");
        expect(html).toContain("In line · 2 of 4");
        expect(html).toContain("In line · 3 of 4");
        expect(html).toContain("In line · 4 of 4");
    });

    it("says, in a group's head, how many launches it holds in line, beside its agents' states", () => {
        load(session("zoe", { workspaceid: "wsB" }), session("jo"));
        look(...InLine);
        const alpha = groupOf(agents(), "wsA");
        expect(text(alpha.slice(0, alpha.indexOf("brokk-agents-queue")))).toContain("2 in line");
        expect(alpha).toContain('data-testid="brokk-agents-ws-count-working"');
    });

    it("makes a group for a workspace that has launches and no agent, open, with the count of what waits", () => {
        load(session("jo"));
        look(launch("idle1", { dir: "/p/idle", position: 1, projectposition: 1, ticket: 440 }));
        const html = agents();
        const gamma = groupOf(html, "wsC");
        expect(gamma).toContain("Title of idle1");
        expect(text(gamma)).toContain("1 in line");
        expect(gamma).toContain('data-active=""');
    });

    it("opens a workspace whose agents all rest while a launch is in line, so that the launch is seen (AC122)", () => {
        load(session("jo", { agentstate: "idle" }));
        look(InLine[0]);
        const html = agents();
        expect(groupOf(html, "wsA")).toContain('data-testid="brokk-launch-row"');
    });

    it("keeps the launches of a project no workspace carries last, in a group that says how to link one", () => {
        load(session("jo"));
        look(...InLine);
        const html = agents();
        const none = groupOf(html, "queue-no-workspace");
        expect(none).toContain("Title of n1");
        expect(none).toContain("Not in a workspace");
        expect(none).toContain("Link a workspace to this project");
        expect(html.indexOf('data-group="queue-no-workspace"')).toBeGreaterThan(html.indexOf('data-group="wsA"'));
    });

    it("lists the launches and not the empty line when no agent runs yet", () => {
        load();
        look(...InLine);
        const html = agents();
        expect(html).not.toContain('data-testid="brokk-agents-empty"');
        expect(count(html, "brokk-launch-row")).toBe(4);
        expect(countOf(html)).toBe("0 · 4 waiting");
    });

    it("still says no agent runs when nothing runs and nothing waits", () => {
        load();
        expect(agents()).toContain('data-testid="brokk-agents-empty"');
    });
});

describe("a launch in line is not an agent (AC-3)", () => {
    it("has an empty seat in place of the portrait, and no live state of an agent", () => {
        load(session("jo"));
        look(InLine[0]);
        const row = agents().split('data-testid="brokk-launch-row"')[1];
        expect(row).toContain('data-seat="waiting"');
        expect(row).not.toContain('data-testid="agent-mini"');
        expect(row).not.toContain('data-testid="boss-card-state"');
    });

    it("has the move, remove and start now controls of the engine's queue (AC-4)", () => {
        load(session("jo"));
        look(InLine[0], InLine[2]);
        const html = agents();
        for (const id of ["launch-up", "launch-down", "launch-remove", "launch-start-now"]) {
            expect(count(html, id), id).toBe(2);
        }
    });
});

describe("a launch that started turns into its agent in place (AC-3)", () => {
    const started = (over: Partial<QueueLaunch> = {}) =>
        launch("o1", { state: "started", blockid: "blk-new", startedat: Date.now(), ...over });

    it("keeps its row, drawn as being started, until the terminal is an agent of the window", () => {
        load(session("jo"));
        look(started());
        const html = agents();
        expect(count(html, "brokk-launch-row")).toBe(1);
        expect(text(html)).toContain("Starting");
    });

    it("gives its row to the agent once the terminal shows, with the seat's outline filling into the portrait", () => {
        load(session("jo"));
        look(InLine[0]);
        load(session("jo"), session("new", { blockid: "blk-new", firstname: "Basile" }));
        look(started());
        const html = agents();
        expect(count(html, "brokk-launch-row")).toBe(0);
        expect(count(html, "brokk-agent-row")).toBe(2);
        expect(html).toContain('data-testid="launch-arrival"');
        expect(html).toContain("mt-q-arrived");
        expect(html).toContain('data-motion-key="o1"');
        expect(countOf(html)).toBe("2");
    });

    it("shows an agent that was never seen in line as it is, with no transition", () => {
        load(session("jo"), session("new", { blockid: "blk-new" }));
        look(started({ id: "never-seen" }));
        const html = agents();
        expect(html).not.toContain('data-testid="launch-arrival"');
        expect(html).not.toContain("mt-q-arrived");
    });
});

describe("the other panels are untouched", () => {
    it("lists no launch in the Sessions panel", () => {
        load(session("jo"), session("zsh", { agent: undefined, command: "zsh" }));
        look(...InLine);
        const html = renderToStaticMarkup(
            <SessionsPanel
                now={Now}
                workspaces={workspaces()}
                actions={Actions}
                onLeave={() => {}}
                onClose={() => {}}
            />
        );
        expect(html).not.toContain('data-testid="brokk-launch-row"');
    });
});
