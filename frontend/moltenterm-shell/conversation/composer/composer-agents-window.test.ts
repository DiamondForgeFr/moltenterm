// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents an "@" names, from what the window holds (#842): wavesrv's agents in the workspaces of the rail, those of the
// window's context offered, the window's own workspace first, and nothing said of who runs before it is read. Invented agents
// and workspaces.

import { globalStore } from "@/app/store/jotaiStore";
import { PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentStateInfo, type AgentStatesData, EmptyAgentStates } from "../../agent-state-model";
import type { WorkspaceRailSource } from "../../workspace-rail-model";
import type { MentionAgents } from "./composer-agents";
import { mentionSourcesAtom, windowMentionAgents } from "./composer-agents-window";

const Window = vi.hoisted(() => ({
    data: null as unknown,
    loaded: null as unknown,
    workspace: null as unknown,
    client: null as unknown,
    listeners: new Set<(sources: unknown) => void>(),
    read: null as unknown as () => Promise<unknown>,
}));

vi.mock("@/app/store/global", async (importOriginal) => {
    const { atom: makeAtom } = await import("jotai");
    Window.workspace = makeAtom(null as object);
    return {
        ...(await importOriginal<typeof import("@/app/store/global")>()),
        atoms: { workspace: Window.workspace },
    };
});
vi.mock("@/app/store/client-model", async () => {
    const { atom: makeAtom } = await import("jotai");
    Window.client = makeAtom(null as object);
    return { ClientModel: { getInstance: () => ({ clientAtom: Window.client }) } };
});
vi.mock("../../agent-state-store", async () => {
    const { atom: makeAtom } = await import("jotai");
    Window.data = makeAtom(null as object);
    Window.loaded = makeAtom(false);
    return { AgentStates: { getInstance: () => ({ dataAtom: Window.data, loadedAtom: Window.loaded }) } };
});
vi.mock("../../workspace-sources", () => ({
    subscribeWorkspaceSources: (listener: (sources: unknown) => void) => {
        Window.listeners.add(listener);
        return () => Window.listeners.delete(listener);
    },
    readWorkspaceSources: () => Window.read(),
}));

const data = Window.data as PrimitiveAtom<AgentStatesData>;
const loaded = Window.loaded as PrimitiveAtom<boolean>;
const active = Window.workspace as PrimitiveAtom<Workspace>;
const client = Window.client as PrimitiveAtom<{ meta: Record<string, unknown> }>;

function info(blockid: string, workspaceid: string, firstname: string, patch: Partial<AgentStateInfo> = {}) {
    return {
        blockid,
        workspaceid,
        firstname,
        agent: "claude",
        agentname: "Claude Code",
        state: "idle",
        started: 1,
        version: 1,
        ...patch,
    } as AgentStateInfo;
}

const agentsOf = (...infos: AgentStateInfo[]): AgentStatesData => ({
    states: Object.fromEntries(infos.map((one) => [one.blockid, one])),
    versions: {},
});

const workspace = (oid: string, name: string, context = "") =>
    ({ oid, name, icon: "box", color: "#58c142", meta: { "molten:context": context } }) as unknown as Workspace;
const source = (ws: Workspace): WorkspaceRailSource => ({ workspace: ws, windowId: "" });
const tell = (...sources: WorkspaceRailSource[]) => Window.listeners.forEach((listener) => listener(sources));

const Docs = workspace("ws-docs", "Docs");
const Shop = workspace("ws-shop", "Demo shop");
const Away = workspace("ws-away", "Away", "studio");

let leave: () => void = () => {};
let told: MentionAgents[] = [];

// Followed as the open list follows them.
function follow() {
    const agents = windowMentionAgents("b-jules");
    told = [];
    leave = globalStore.sub(agents, () => told.push(globalStore.get(agents)));
    return () => globalStore.get(agents);
}

beforeEach(() => {
    globalStore.set(mentionSourcesAtom, null);
    globalStore.set(data, EmptyAgentStates);
    globalStore.set(loaded, true);
    globalStore.set(active, Docs);
    globalStore.set(client, { meta: { "molten:contexts": [{ id: "workshop" }, { id: "studio", name: "Studio" }] } });
    Window.read = () => new Promise(() => {});
});

afterEach(() => {
    leave();
    leave = () => {};
});

describe("the agents of the window", () => {
    it("are not known before both the agents and the workspaces are read", () => {
        globalStore.set(loaded, false);
        const now = follow();
        expect(now()).toEqual({ known: false, agents: [] });
        tell(source(Docs));
        expect(now().known).toBe(false);
        globalStore.set(loaded, true);
        expect(now()).toEqual({ known: true, agents: [] });
    });

    it("are offered from the window's context, its own workspace first, and known from the others", () => {
        globalStore.set(
            data,
            agentsOf(
                info("b-zoe", "ws-shop", "Zoé"),
                info("b-marius", "ws-docs", "Marius"),
                info("b-jules", "ws-docs", "Jules"),
                info("b-ambre", "ws-away", "Ambre")
            )
        );
        const now = follow();
        tell(source(Shop), source(Docs), source(Away));
        const { agents } = now();
        expect(agents.filter((agent) => agent.listed)).toMatchObject([
            { name: "Marius", workspace: "Docs", own: true },
            { name: "Zoé", workspace: "Demo shop", own: false, colour: "#58c142" },
        ]);
        expect(
            agents
                .filter((agent) => !agent.listed)
                .map((agent) => agent.name)
                .sort()
        ).toEqual(["Ambre", "Jules"]);
    });

    it("follow the name the workspace on screen has now", () => {
        globalStore.set(data, agentsOf(info("b-marius", "ws-docs", "Marius")));
        const now = follow();
        tell(source(Docs));
        globalStore.set(active, workspace("ws-docs", "Handbook"));
        expect(now().agents).toMatchObject([{ workspace: "Handbook", own: true }]);
    });

    it("tell their readers what changed, and nothing when an event says the same", () => {
        globalStore.set(data, agentsOf(info("b-zoe", "ws-shop", "Zoé")));
        follow();
        tell(source(Docs), source(Shop));
        const before = told.length;
        globalStore.set(data, agentsOf(info("b-zoe", "ws-shop", "Zoé", { version: 2 })));
        expect(told).toHaveLength(before);
        globalStore.set(data, agentsOf(info("b-zoe", "ws-shop", "Zoé", { version: 3, state: "waiting" })));
        expect(told).toHaveLength(before + 1);
        expect(told[before].agents[0].state).toBe("waiting");
    });

    it("are there all the same when the workspaces cannot be read", async () => {
        globalStore.set(data, agentsOf(info("b-zoe", "ws-shop", "Zoé"), info("b-marius", "ws-docs", "Marius")));
        Window.read = () => Promise.reject(new Error("down"));
        const now = follow();
        await vi.waitFor(() => expect(now().known).toBe(true));
        // The window knows the workspace it shows, and says nothing of the other one.
        expect(now().agents).toMatchObject([
            { name: "Marius", workspace: "Docs" },
            { name: "Zoé", workspace: "", listed: true },
        ]);
    });

    it("stop being followed with the last reader", () => {
        follow();
        expect(Window.listeners.size).toBe(1);
        leave();
        leave = () => {};
        expect(Window.listeners.size).toBe(0);
    });
});
