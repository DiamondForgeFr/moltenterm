// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "Reconnect and share" wired to wavesrv (#2724): the routes it calls and what it sends them, the agent's own state and
// link as the stores give them, the toasts of an outcome, and one request through the real coordinator. The routes and
// the stores are fakes; the clock is vitest's, driven by the test.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
    rpc: [] as { command: string; data: any; opts: any }[],
    send: [] as any[],
    control: [] as any[],
    toasts: [] as any[],
    answers: {} as Record<string, any>,
}));

vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: async (command: string, data: any, opts: any) => {
            calls.rpc.push({ command, data, opts });
            const answer = calls.answers[command];
            if (answer instanceof Error) {
                throw answer;
            }
            return typeof answer === "function" ? answer(data) : answer;
        },
    },
}));
vi.mock("../command-panel/agent-input-store", () => ({
    AgentInputs: {
        getInstance: () => ({
            send: async (req: any) => {
                calls.send.push(req);
                return calls.answers.send;
            },
        }),
    },
}));
vi.mock("../agent-state-store", async () => {
    const { atom } = await import("jotai");
    const info = atom(null);
    return { AgentStates: { getInstance: () => ({ blockAtom: () => info }) }, __info: info };
});
vi.mock("../agent-links/agent-links-store", async () => {
    const { atom } = await import("jotai");
    const block = atom(null);
    return {
        AgentLinks: {
            getInstance: () => ({
                blockAtom: () => block,
                control: async (blockId: string, key: string, action: string) => {
                    calls.control.push({ blockId, key, action });
                    if (calls.answers.control instanceof Error) {
                        throw calls.answers.control;
                    }
                },
            }),
        },
        __block: block,
    };
});
vi.mock("../toast-store", () => ({ showToast: (toast: any) => calls.toasts.push(toast) }));

import * as LinkStore from "../agent-links/agent-links-store";
import * as StateStore from "../agent-state-store";
import { browserReconnects, reconnectActionsFor, reconnectDeps } from "./browser-reconnect-wire";
import type { ShareAgent } from "./browser-share";

const infoAtom = (StateStore as any).__info;
const blockAtom = (LinkStore as any).__block;

const agent: ShareAgent = {
    blockId: "term-a",
    agentName: "Albane",
    agentId: "claude",
    paneTitle: "Atelier",
    link: "without",
    reconnect: "restart",
};

// The same flush the store's tests use: the promises of a call settle in a few microtasks.
async function settle(): Promise<void> {
    for (let i = 0; i < 40; i++) {
        await Promise.resolve();
    }
}

beforeEach(() => {
    vi.useFakeTimers();
    calls.rpc.length = 0;
    calls.send.length = 0;
    calls.control.length = 0;
    calls.toasts.length = 0;
    calls.answers = {};
    globalStore.set(infoAtom, null);
    globalStore.set(blockAtom, null);
});

afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
});

describe("what the window asks wavesrv for", () => {
    it("reads whether an unsent message may be in the prompt from the input route", async () => {
        const deps = reconnectDeps();
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: true };
        expect(await deps.hasDraft("term-a")).toBe(true);
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: false };
        expect(await deps.hasDraft("term-a")).toBe(false);
        calls.answers.moltenagentinputinfo = { blockid: "term-a" };
        expect(await deps.hasDraft("term-a")).toBe(false);
        expect(calls.rpc[0]).toMatchObject({
            command: "moltenagentinputinfo",
            data: { blockid: "term-a" },
            opts: { route: "molten:termupdate" },
        });
    });

    it("restarts through the route the Sessions view uses, with the agent's id and the minute wavesrv gives it", async () => {
        const deps = reconnectDeps();
        calls.answers.moltenagentrestart = { status: "restarted", message: "" };
        expect(await deps.restart("term-a", "claude")).toEqual({ kind: "done", guessed: false });
        expect(calls.rpc[0]).toMatchObject({
            command: "moltenagentrestart",
            data: { blockid: "term-a", agent: "claude" },
            opts: { route: "molten:termupdate", timeout: 70000 },
        });
        calls.answers.moltenagentrestart = { status: "agentbusy", message: "working" };
        expect((await deps.restart("term-a", "claude")).kind).toBe("busy");
    });

    it("types the reconnect through the guarded input, by its table's action and never as text", async () => {
        const deps = reconnectDeps();
        calls.answers.send = { result: "sent", message: "" };
        expect(await deps.typeReconnect("term-a", "claude")).toEqual({ kind: "done" });
        expect(calls.send).toEqual([{ blockid: "term-a", agent: "claude", action: "mcpreconnect" }]);
        calls.answers.send = { result: "refused", reason: "draft", message: "" };
        expect(await deps.typeReconnect("term-a", "claude")).toEqual({ kind: "draft" });
        calls.answers.send = null;
        expect((await deps.typeReconnect("term-a", "claude")).kind).toBe("failed");
    });

    it("asks the registry to reconnect a stopped link, typing nothing", async () => {
        const deps = reconnectDeps();
        expect(await deps.linkReconnect("term-a", "molten-browser:42")).toEqual({ kind: "done" });
        expect(calls.control).toEqual([{ blockId: "term-a", key: "molten-browser:42", action: "reconnect" }]);
        expect(calls.send).toEqual([]);
    });
});

describe("the agent's state and link as the stores give them", () => {
    it("reads the prompt state of the pane's agent, the main session's rather than its sub-agents'", () => {
        const deps = reconnectDeps();
        const state = deps.agentState("term-a");
        expect(deps.agentState("term-a")).toBe(state);
        expect(globalStore.get(state)).toBeUndefined();
        globalStore.set(infoAtom, { blockid: "term-a", state: "working", version: 1 });
        expect(globalStore.get(state)).toBe("working");
        globalStore.set(infoAtom, { blockid: "term-a", state: "working", background: true, version: 1 });
        expect(globalStore.get(state)).toBe("idle");
    });

    it("reads the state of the pane's molten-browser link", () => {
        const deps = reconnectDeps();
        const state = deps.linkState("term-a");
        expect(globalStore.get(state)).toBeUndefined();
        globalStore.set(blockAtom, {
            blockid: "term-a",
            version: "1",
            agents: [{ links: [{ key: "k", server: "molten-browser", state: "connected" }] }],
        });
        expect(globalStore.get(state)).toBe("connected");
    });
});

describe("a request through the window's coordinator", () => {
    const panel = () => ({
        panelBlockId: "web-1",
        tabId: "t1",
        sessions: vi.fn(async () => [{ blockid: "term-a", sessionid: "s-new", agentname: "Claude Code" }]),
        share: vi.fn(),
    });

    it("restarts the agent, finds its session and shares the tab with it, then says so in a toast", async () => {
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: false };
        calls.answers.moltenagentrestart = { status: "restarted", message: "" };
        const web = panel();
        const actions = reconnectActionsFor(web);
        actions.start(agent, "restart");
        await settle();
        expect(calls.rpc.map((c) => c.command)).toEqual(["moltenagentinputinfo", "moltenagentrestart"]);
        expect(web.share).toHaveBeenCalledTimes(1);
        expect(web.share).toHaveBeenCalledWith(agent, "s-new", false);
        expect(globalStore.get(actions.live("term-a"))).toMatchObject({
            request: { state: "shared", sessionId: "s-new" },
        });
        expect(calls.toasts).toEqual([
            { kind: "info", title: "Shared with Albane after its reconnection", message: undefined },
        ]);
    });

    it("asks in a toast before a restart that would lose the agent's options, and sends back what was agreed to", async () => {
        const losses = ["run:200:4000", "option:--strict-mcp-config"];
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: false };
        calls.answers.moltenagentrestart = (req: any) =>
            req.accepted == null
                ? { status: "needconfirm", message: "It loses --strict-mcp-config.", losses }
                : { status: "restarted", message: "" };
        const web = panel();
        const actions = reconnectActionsFor(web);
        actions.start(agent, "restart");
        await settle();
        expect(web.share).not.toHaveBeenCalled();
        expect(calls.toasts).toHaveLength(1);
        expect(calls.toasts[0]).toMatchObject({
            kind: "warning",
            title: "Restart Albane?",
            message: "It loses --strict-mcp-config.",
            actions: [{ label: "Restart anyway" }],
        });
        calls.toasts[0].actions[0].run();
        await settle();
        const restarts = calls.rpc.filter((c) => c.command === "moltenagentrestart");
        expect(restarts.map((c) => c.data)).toEqual([
            { blockid: "term-a", agent: "claude" },
            { blockid: "term-a", agent: "claude", accepted: losses },
        ]);
        expect(web.share).toHaveBeenCalledWith(agent, "s-new", false);
    });

    it("answers each question's toast for what that toast told, also when a later one is there", async () => {
        const run = "run:200:4000";
        const more = [run, "option:--strict-mcp-config", "option:--disallowedTools"];
        let losses = more.slice(0, 2);
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: false };
        // As wavesrv does: it goes on only when every loss of now was agreed to.
        calls.answers.moltenagentrestart = (req: any) =>
            losses.every((loss) => req.accepted?.includes(loss))
                ? { status: "restarted", message: "" }
                : { status: "needconfirm", message: `It loses ${losses.slice(1).join(" and ")}.`, losses };
        const web = panel();
        const actions = reconnectActionsFor(web);
        actions.start(agent, "restart");
        await settle();
        // The agent was started again meanwhile, with one more limit: the answer given on the menu's row brings a second toast.
        losses = more;
        actions.accept(agent, globalStore.get(actions.live("term-a")).request.losses);
        await settle();
        expect(calls.toasts.map((toast) => toast.message)).toEqual([
            "It loses option:--strict-mcp-config.",
            "It loses option:--strict-mcp-config and option:--disallowedTools.",
        ]);
        expect(calls.toasts[0].id).toBe(calls.toasts[1].id);
        const restarts = () => calls.rpc.filter((c) => c.command === "moltenagentrestart").map((c) => c.data.accepted);

        calls.toasts[0].actions[0].run();
        await settle();
        expect(restarts().at(-1)).toEqual(more.slice(0, 2));
        expect(web.share).not.toHaveBeenCalled();
        expect(calls.toasts).toHaveLength(3);

        calls.toasts[1].actions[0].run();
        await settle();
        expect(restarts().at(-1)).toEqual(more);
        expect(web.share).toHaveBeenCalledTimes(1);
    });

    it("says a failure in a toast with Try again, which runs the request once more", async () => {
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: true };
        const web = panel();
        const actions = reconnectActionsFor(web);
        actions.start(agent, "restart");
        await settle();
        expect(web.share).not.toHaveBeenCalled();
        expect(calls.rpc.map((c) => c.command)).toEqual(["moltenagentinputinfo"]);
        expect(calls.toasts).toHaveLength(1);
        expect(calls.toasts[0]).toMatchObject({
            kind: "warning",
            title: "Albane was not reconnected",
            message: "A message not sent yet is in its prompt: send it or clear it",
        });
        calls.answers.moltenagentinputinfo = { blockid: "term-a", draft: false };
        calls.answers.moltenagentrestart = { status: "restarted", message: "" };
        calls.toasts[0].actions[0].run();
        await settle();
        expect(web.share).toHaveBeenCalledWith(agent, "s-new", false);
    });

    it("follows the agent's state in the row's atom, and is one atom per agent", () => {
        const actions = reconnectActionsFor(panel());
        const live = actions.live("term-b");
        expect(actions.live("term-b")).toBe(live);
        expect(globalStore.get(live)).toEqual({ request: undefined, agentState: undefined });
        globalStore.set(infoAtom, { blockid: "term-b", state: "waiting", version: 1 });
        expect(globalStore.get(live).agentState).toBe("waiting");
        expect(browserReconnects()).toBe(browserReconnects());
    });

    it("shares with Share and tell by the same share, with the tell flag", () => {
        const web = panel();
        reconnectActionsFor(web).tell(agent, "s-new");
        expect(web.share).toHaveBeenCalledWith(agent, "s-new", true);
    });
});
