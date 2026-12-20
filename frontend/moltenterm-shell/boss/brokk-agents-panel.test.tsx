// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's Agents panel by workspace (FR-BOSS-009, AC121 to AC130, #2091): the order and the fold of the workspaces, the main
// agents on two lines, their sub-agents folded, the search and the state filter. Synthetic sessions and workspaces only.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const infos = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { workspace: atom({ oid: "wsA" }) },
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
vi.mock("../agent-state-reads", () => ({ useSharedAgents: () => infos.current }));

import { globalStore } from "@/app/store/jotaiStore";
import { EmptyQueue } from "../agent-queue/agent-queue-model";
import { AgentQueue } from "../agent-queue/agent-queue-store";
import type { AgentStateInfo } from "../agent-state-model";
import type { DurableSession } from "../sessions/sessions-model";
import { DurableSessions } from "../sessions/sessions-store";
import { AgentsFoldMetaKey, AgentsFoldModel } from "./brokk-agents-fold";
import { AgentsPanel, type AgentsInitial } from "./brokk-agents-panel";
import type { BrokkActions } from "./use-brokk-actions";

const sessionsAtom = DurableSessions.getInstance().dataAtom as any;
const Now = Date.now();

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
        workspacename: "Atelier",
        startedat: Now - 5 * 60 * 1000,
        blockid: `block-${id}`,
        agent: "claude",
        agentname: "Claude Code",
        firstname: id,
        agentstate: "working",
        ...extra,
    };
}

function load(...sessions: DurableSession[]) {
    globalStore.set(sessionsAtom, { sessions, runningagents: sessions.length, version: 1 });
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

function workspaces(meta: Record<string, Record<string, unknown>> = {}): Map<string, Workspace> {
    return new Map<string, Workspace>([
        [
            "wsA",
            {
                oid: "wsA",
                name: "Atelier",
                color: "#d9822b",
                meta: { "molten:project": "/p/atelier", ...(meta.wsA ?? {}) },
            } as any,
        ],
        ["wsB", { oid: "wsB", name: "Billing", color: "#4c8fd9", meta: meta.wsB ?? {} } as any],
        ["wsC", { oid: "wsC", name: "Site", color: "#5fae6e", meta: meta.wsC ?? {} } as any],
    ]);
}

const panel = (initial?: AgentsInitial, meta?: Record<string, Record<string, unknown>>) =>
    renderToStaticMarkup(
        <AgentsPanel now={Now} workspaces={workspaces(meta)} actions={Actions} onClose={() => {}} initial={initial} />
    );
const text = (html: string) => html.replace(/<[^>]*>/g, "");
const count = (html: string, testId: string) => html.split(`data-testid="${testId}"`).length - 1;
const wsHtml = (html: string, id: string) => {
    const start = html.lastIndexOf("<", html.indexOf(`data-group="${id}"`));
    const next = html.indexOf('data-testid="brokk-agents-ws"', start + 1);
    return html.slice(start, next === -1 ? undefined : next);
};
const headCount = (html: string) =>
    text(html.match(/data-testid="brokk-panel-count-agents"[^>]*>(.*?)<\/span>/)?.[1] ?? "");
// The opening tag that holds a test id, whatever order its attributes are written in.
const tagOf = (html: string, testId: string, from = 0) => {
    const at = html.indexOf(`data-testid="${testId}"`, from);
    if (at < 0) {
        return "";
    }
    return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
};
const chipCount = (html: string, bucket: string) =>
    text(html.match(new RegExp(`data-testid="brokk-agents-filter-count-${bucket}"[^>]*>(.*?)</span>`))?.[1] ?? "");

// Atelier is the window's own with two agents at work and one waiting, Billing has one at rest, Site has two at rest.
function Everything() {
    load(
        session("Basile", { agentstate: "waiting", context: { ticket: 415, prtitle: "Retry the upload" } }),
        session("Clara", { context: { ticket: 412, prtitle: "Release line" } }),
        session("Léonie", { workspaceid: "wsB", workspacename: "Billing", agentstate: "idle" }),
        session("Hugo", { workspaceid: "wsC", workspacename: "Site", agentstate: "done" }),
        session("Maël", { workspaceid: "wsC", workspacename: "Site", agentstate: "idle" })
    );
}

beforeEach(() => {
    infos.current = {};
    AgentsFoldModel.resetInstance();
    globalStore.set(sessionsAtom, null);
    globalStore.set(AgentQueue.getInstance().snapshotAtom, { ...EmptyQueue, at: 1 });
});

describe("the workspaces: order, fold and head (AC121, AC122)", () => {
    it("opens the workspace that has something to look at and folds the one at rest, saying how many rest", () => {
        Everything();
        const html = panel();
        const atelier = wsHtml(html, "wsA");
        expect(atelier).toContain('aria-expanded="true"');
        expect(count(atelier, "brokk-agent-row")).toBe(2);
        const billing = wsHtml(html, "wsB");
        expect(billing).toContain('aria-expanded="false"');
        expect(count(billing, "brokk-agent-row")).toBe(0);
        expect(text(billing)).toContain("1 idle");
        expect(text(wsHtml(html, "wsC"))).toContain("2 idle");
    });

    it("puts the window's workspace first, then the active ones, then the ones at rest, and names the current one", () => {
        load(
            session("Site1", { workspaceid: "wsC", agentstate: "idle" }),
            session("Bill1", { workspaceid: "wsB", agentstate: "working" }),
            session("Own1", { workspaceid: "wsA", agentstate: "idle" })
        );
        const html = panel();
        const order = ["wsA", "wsB", "wsC"].map((id) => html.indexOf(`data-group="${id}"`));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(wsHtml(html, "wsA")).toContain("· this workspace");
        expect(wsHtml(html, "wsB")).not.toContain("this workspace");
    });

    it("says what is in each state in the head of an active workspace, with the suite's marks, and nothing for a state at zero", () => {
        Everything();
        const atelier = wsHtml(panel(), "wsA");
        expect(atelier).toContain('data-testid="brokk-agents-ws-count-waiting"');
        expect(atelier).toContain('data-testid="brokk-agents-ws-count-working"');
        expect(atelier).not.toContain('data-testid="brokk-agents-ws-count-failed"');
        expect(atelier).toContain('data-testid="workspace-dot"');
        expect(atelier).toContain("background:#d9822b");
    });

    it("takes the choice the developer made on a workspace over the rule, in both ways", () => {
        Everything();
        const html = panel(undefined, {
            wsA: { [AgentsFoldMetaKey]: "folded" },
            wsB: { [AgentsFoldMetaKey]: "open" },
        });
        expect(wsHtml(html, "wsA")).toContain('aria-expanded="false"');
        expect(count(wsHtml(html, "wsA"), "brokk-agent-row")).toBe(0);
        expect(wsHtml(html, "wsB")).toContain('aria-expanded="true"');
        expect(count(wsHtml(html, "wsB"), "brokk-agent-row")).toBe(1);
    });

    it("shows a choice made since the window opened before the one the workspace held then", () => {
        Everything();
        AgentsFoldModel.getInstance().set("wsB", true, false);
        expect(wsHtml(panel(), "wsB")).toContain('aria-expanded="true"');
    });

    it("counts every agent in the header, and the launches that wait beside it", () => {
        Everything();
        expect(headCount(panel())).toBe("5");
    });

    it("says in one line when no agent runs", () => {
        load();
        expect(panel()).toContain('data-testid="brokk-agents-empty"');
    });
});

describe("a main agent on two lines (AC124)", () => {
    it("orders a workspace's agents: waiting, then working, then at rest", () => {
        load(
            session("Idle1", { agentstate: "idle" }),
            session("Work1", { agentstate: "working" }),
            session("Wait1", { agentstate: "waiting" })
        );
        const html = panel();
        const at = (id: string) => html.indexOf(`data-session="${id}"`);
        expect(at("Wait1")).toBeLessThan(at("Work1"));
        expect(at("Work1")).toBeLessThan(at("Idle1"));
    });

    it("shows a failed agent with the portrait of the blocked state, the words and why, in its own message", () => {
        load(session("Hugo", { agentstate: "error", context: { ticket: 88, prtitle: "VAT rounding" } }));
        infos.current = { "block-Hugo": { message: "Local CI failed: 2 tests in pkg/vat" } as AgentStateInfo };
        const html = panel();
        expect(html).toContain('data-tile-heat="blocked"');
        expect(html).toMatch(/data-testid="boss-card-state">Failed</);
        expect(html).toContain("Local CI failed: 2 tests in pkg/vat");
    });

    it("keeps the brass portrait for every state that is not a failure", () => {
        Everything();
        expect(panel()).not.toContain("data-tile-heat");
    });

    it("says an agent that finished is done, and one at rest idle", () => {
        load(session("Hugo", { agentstate: "done" }), session("Maël", { agentstate: "idle" }));
        const html = panel(undefined, { wsA: { [AgentsFoldMetaKey]: "open" } });
        expect(html).toMatch(/data-testid="boss-card-state">Done</);
        expect(html).toMatch(/data-testid="boss-card-state">Idle</);
    });

    it("reads Go to, and Show it for an agent no pane shows", () => {
        load(session("Lost", { shown: false }));
        expect(panel()).toContain(">Show it<");
    });
});

describe("sub-agents, folded under their main agent (AC124, AC125)", () => {
    const WithSubs = () => {
        load(
            session("Clara", { context: { ticket: 412, prtitle: "Release line" } }),
            session("Zoé", {
                parentid: "Clara",
                agentstate: "error",
                context: { ticket: 412, prtitle: "Fix the tests" },
            })
        );
        infos.current = {
            "block-Clara": {
                work: [
                    { id: "w1", description: "#412 plan the freeze record" },
                    { id: "w2", description: "review of the line sync" },
                ],
                subagents: 2,
            } as AgentStateInfo,
        };
    };

    it("lists none of them while the row is folded, and says how many there are, a failed one in place of the count", () => {
        WithSubs();
        const html = panel();
        expect(count(html, "brokk-agent-subs")).toBe(0);
        expect(count(html, "brokk-agent-row")).toBe(1);
        expect(html).toMatch(/data-testid="brokk-agent-subs-alert">1 sub-agent failed</);
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('aria-label="Show the sub-agents of Clara"');
    });

    it("lists them one line each under the agent once it is open, a failed one first", () => {
        WithSubs();
        const html = panel({ open: ["Clara"] });
        expect(count(html, "brokk-agent-sub")).toBe(3);
        expect(html).toContain('aria-label="Hide the sub-agents of Clara"');
        expect(tagOf(html, "brokk-agent-sub")).toContain('data-bucket="failed"');
        expect(text(html)).toContain("#412 plan the freeze record");
        expect(text(html)).toContain("review of the line sync");
    });

    it("counts them when none failed or waits", () => {
        load(session("Clara"));
        infos.current = {
            "block-Clara": { work: [{ id: "w1", description: "a" }], subagents: 3 } as AgentStateInfo,
        };
        expect(panel()).toMatch(/data-testid="brokk-agent-subs-count">3 sub-agents</);
    });

    it("leaves the open state out of what is remembered: a new visit starts folded", () => {
        WithSubs();
        panel({ open: ["Clara"] });
        expect(count(panel(), "brokk-agent-subs")).toBe(0);
    });
});

describe("search and state filter (AC126, AC127, AC128)", () => {
    it("shows the search field, the four states with their counts, and nothing to clear before anything is on", () => {
        Everything();
        const html = panel();
        expect(html).toContain('data-testid="brokk-agents-search"');
        for (const bucket of ["working", "waiting", "failed", "idle"]) {
            expect(html).toContain(`data-testid="brokk-agents-filter-${bucket}"`);
        }
        expect(chipCount(html, "waiting")).toBe("1");
        expect(chipCount(html, "working")).toBe("1");
        expect(chipCount(html, "failed")).toBe("0");
        expect(chipCount(html, "idle")).toBe("3");
        expect(html).not.toContain('data-testid="brokk-agents-filter-clear"');
        expect(html).not.toContain("data-keeps-escape");
    });

    it("finds a first name without its accent, opens the folded workspace that holds it and marks the words", () => {
        Everything();
        const html = panel({ query: "leonie" });
        expect(wsHtml(html, "wsB")).toContain('aria-expanded="true"');
        expect(count(html, "brokk-agent-row")).toBe(1);
        expect(html).toMatch(/<mark[^>]*data-testid="brokk-agents-mark">Léonie<\/mark>/);
        expect(headCount(html)).toBe("1 of 5");
        expect(html).toContain("data-keeps-escape");
    });

    it("marks the first result, where Enter goes", () => {
        Everything();
        const html = panel({ query: "a" });
        expect(html).toContain("data-hit");
        expect(html).toContain("Go to ↵");
    });

    it("finds an agent by its ticket and by its tool", () => {
        Everything();
        expect(count(panel({ query: "#415" }), "brokk-agent-row")).toBe(1);
        expect(count(panel({ query: "claude" }), "brokk-agent-row")).toBe(5);
    });

    it("keeps a workspace's agents when its name is found, folded or not", () => {
        Everything();
        const html = panel({ query: "site" });
        expect(count(html, "brokk-agent-row")).toBe(2);
        expect(html).toMatch(/<mark[^>]*>Site<\/mark>/);
    });

    it("filters by state, a pressed state saying so, with a way to clear them", () => {
        Everything();
        const html = panel({ filters: ["waiting", "working"] });
        expect(count(html, "brokk-agent-row")).toBe(2);
        expect(tagOf(html, "brokk-agents-filter-waiting")).toContain('aria-pressed="true"');
        expect(tagOf(html, "brokk-agents-filter-idle")).toContain('aria-pressed="false"');
        expect(html).toContain('data-testid="brokk-agents-filter-clear"');
        expect(headCount(html)).toBe("2 of 5");
    });

    it("counts in a workspace's head what the search keeps, and leaves out the launches it does not list", () => {
        Everything();
        AgentQueue.getInstance().apply({
            at: 5000,
            available: 0,
            launches: [
                {
                    id: "l1",
                    dir: "/p/atelier",
                    ticket: 9,
                    title: "A launch",
                    provider: "claude",
                    agentname: "Claude Code",
                    branch: "feature/9-x",
                    priority: "normal",
                    state: "waiting",
                    why: "queue",
                    position: 1,
                    projectposition: 1,
                },
            ],
        } as any);
        const quiet = wsHtml(panel(), "wsA");
        expect(quiet).toContain('data-testid="brokk-agents-ws-inline"');
        const html = panel({ filters: ["working"] });
        const atelier = wsHtml(html, "wsA");
        expect(atelier).toContain('data-testid="brokk-agents-ws-count-working"');
        expect(atelier).not.toContain('data-testid="brokk-agents-ws-count-waiting"');
        expect(atelier).not.toContain('data-testid="brokk-agents-ws-inline"');
        expect(atelier).not.toContain('data-testid="brokk-agents-queue"');
    });

    it("opens a main agent for a sub-agent that was found", () => {
        load(session("Clara", { context: { ticket: 412, prtitle: "Release line" } }));
        infos.current = {
            "block-Clara": {
                work: [{ id: "w1", description: "#412 plan the freeze record" }],
                subagents: 1,
            } as AgentStateInfo,
        };
        const html = panel({ query: "freeze" });
        expect(count(html, "brokk-agent-row")).toBe(1);
        expect(html).toContain('aria-expanded="true"');
        expect(html).toMatch(/<mark[^>]*>freeze<\/mark>/);
    });

    it("says nothing matches, names the search and the filter, and offers to clear them", () => {
        Everything();
        const html = panel({ query: "gemini", filters: ["waiting"] });
        expect(count(html, "brokk-agent-row")).toBe(0);
        expect(html).toContain('data-testid="brokk-agents-nomatch"');
        expect(text(html)).toContain("No agent matches “gemini” while waiting.");
        expect(text(html)).toContain("Search covers first names, workspaces, agents and tickets.");
        expect(html).toContain('data-testid="brokk-agents-clear-all"');
        expect(headCount(html)).toBe("0 of 5");
    });
});

// The switch between Agents and Queue above the tree is a control of its own, with its own tab stop (FR-MC-055).
const inTree = (html: string) => html.slice(html.lastIndexOf("<", html.indexOf('role="tree"')));

describe("the keyboard (AC129)", () => {
    it("is one tree with one tab stop, on the first line, and the arrows' lines say what they hold", () => {
        Everything();
        const html = panel();
        expect(html).toContain('role="tree"');
        const tree = inTree(html);
        expect(tree.match(/tabindex="0"/g)).toHaveLength(1);
        expect(tree.indexOf('tabindex="0"')).toBeLessThan(tree.indexOf('data-testid="brokk-agent-row"'));
        expect(html).toContain('aria-level="1"');
        expect(html).toContain('aria-level="2"');
    });

    it("keeps the switch between Agents and Queue out of the tree, with one tab stop of its own", () => {
        Everything();
        const html = panel();
        expect(html.slice(0, html.lastIndexOf("<", html.indexOf('role="tree"'))).match(/tabindex="0"/g)).toHaveLength(1);
    });

    it("gives the tab stop to the line that held the keyboard", () => {
        Everything();
        const html = panel({ focus: "a:Clara" });
        const row = html.split('data-session="Clara"')[0];
        expect(row.slice(row.lastIndexOf("<div")).includes('tabindex="0"')).toBe(true);
        expect(inTree(html).match(/tabindex="0"/g)).toHaveLength(1);
    });
});
