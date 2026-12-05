// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The store's per-key atoms (#2842): the agent of a block, a workspace's most urgent agent and its count of working
// agents, and a tab's most urgent agent. Each reads the agents it is about and none other, so the event of another agent
// neither renders its readers nor runs the atoms that depend on it.

import { atom, Atom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "./agent-state-model";
import { AgentStates } from "./agent-state-store";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: () => Promise.resolve([]) } }));
vi.mock("@/util/util", () => ({
    fireAndForget: (f: () => Promise<void>) => {
        void f();
    },
}));

import { globalStore } from "@/app/store/jotaiStore";

let version = 0;

function agent(
    blockid: string,
    workspaceid: string,
    state: AgentStateInfo["state"],
    extra: Partial<AgentStateInfo> = {}
) {
    return {
        blockid,
        workspaceid,
        tabid: `tab-${blockid}`,
        agent: "claude",
        state,
        message: "m0",
        version: ++version,
        ...extra,
    } as AgentStateInfo;
}

function change(blockId: string, extra: Partial<AgentStateInfo>) {
    const info = { ...globalStore.get(agents().dataAtom).states[blockId], ...extra, version: ++version };
    agents().apply([info]);
}

const agents = () => AgentStates.getInstance();

// A component's render: the atom it reads gives another value.
function mount<T>(read: Atom<T>) {
    const reader = { renders: 0, value: globalStore.get(read) };
    globalStore.sub(read, () => {
        reader.renders++;
        reader.value = globalStore.get(read);
    });
    return reader;
}

// A derived atom made to count how many times it runs.
function counted<T, R>(read: Atom<T>, use: (value: T) => R) {
    const runs = { n: 0 };
    const derived = atom((get) => {
        runs.n++;
        return use(get(read));
    });
    return { runs, derived };
}

beforeEach(() => {
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "hidden" }));
    (AgentStates as unknown as { instance: AgentStates }).instance = null;
    agents().apply([
        agent("a", "w1", "working"),
        agent("b", "w1", "waiting"),
        agent("c", "w2", "working"),
        agent("d", "w2", "idle"),
    ]);
});

describe("the agent of a block", () => {
    it("is the one of the shared map, then Brokk's own session, else null", () => {
        agents().apply([agent("own", "w1", "working", { own: true })]);
        expect(globalStore.get(agents().blockAtom("a")).blockid).toBe("a");
        expect(globalStore.get(agents().blockAtom("own")).blockid).toBe("own");
        expect(globalStore.get(agents().blockAtom("nobody"))).toBeNull();
        expect(globalStore.get(agents().blockAtom(null))).toBeNull();
        expect(globalStore.get(agents().dataAtom).states.own).toBeUndefined();
    });

    it("does not render, nor run what depends on it, for the event of another agent", () => {
        const a = mount(agents().blockAtom("a"));
        const downstream = counted(agents().blockAtom("a"), (info) => info.message);
        mount(downstream.derived);
        const runs = downstream.runs.n;
        change("b", { message: "m1" });
        change("c", { state: "error" });
        expect(a.renders).toBe(0);
        expect(downstream.runs.n).toBe(runs);
        change("a", { message: "m2" });
        expect(a.renders).toBe(1);
        expect(downstream.runs.n).toBe(runs + 1);
    });

    it("is the same atom for the same block, and comes back to a block that is closed and opened again", () => {
        expect(agents().blockAtom("a")).toBe(agents().blockAtom("a"));
        const a = mount(agents().blockAtom("a"));
        agents().apply([{ blockid: "a", version: ++version, cleared: true }]);
        expect(a.value).toBeNull();
        agents().apply([agent("a", "w1", "done")]);
        expect(a.value.state).toBe("done");
    });
});

describe("a workspace", () => {
    it("shows its most urgent agent, and renders for no event of another workspace", () => {
        const w1 = mount(agents().workspaceAtom("w1"));
        const w2 = mount(agents().workspaceAtom("w2"));
        expect(w1.value.blockid).toBe("b");
        expect(w2.value.blockid).toBe("c");
        change("c", { message: "w2 only" });
        expect(w1.renders).toBe(0);
        expect(w2.renders).toBe(1);
        change("b", { state: "idle" });
        expect(w1.value.blockid).toBe("a");
        expect(w1.renders).toBe(1);
        expect(w2.renders).toBe(1);
    });

    it("counts its working agents, and does not run what reads the count for anything else", () => {
        const working = counted(agents().workspaceWorkingAtom("w1"), (n) => `${n} working`);
        const reader = mount(working.derived);
        expect(reader.value).toBe("1 working");
        const runs = working.runs.n;
        change("a", { message: "m1", since: 5, subagents: 3 });
        change("b", { message: "m2" });
        change("c", { state: "idle" });
        expect(working.runs.n).toBe(runs);
        expect(reader.renders).toBe(0);
        change("b", { state: "working" });
        expect(reader.value).toBe("2 working");
        expect(working.runs.n).toBe(runs + 1);
    });
});

describe("a tab", () => {
    it("shows the most urgent agent among the blocks the tab holds now, and no other event renders it", () => {
        const blocks = atom(["a", "b", "nobody"]);
        const tab = mount(agents().tabAtom(blocks));
        expect(tab.value.blockid).toBe("b");
        change("c", { state: "error" });
        change("d", { message: "m1" });
        expect(tab.renders).toBe(0);
        change("b", { state: "done" });
        expect(tab.value.blockid).toBe("a");
        globalStore.set(blocks, ["c"]);
        expect(tab.value.blockid).toBe("c");
    });
});
