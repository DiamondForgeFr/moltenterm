// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The slices of the agents' map (#2842): a reader of one agent, of one workspace or of a count is woken by the events of
// the agents it shows and by no other, and a derived atom that reads a slice does not run again for the rest.

import { atom, createStore, type Atom, type PrimitiveAtom } from "jotai";
import { describe, expect, it } from "vitest";
import {
    AgentStateInfo,
    AgentStatesData,
    applyAgentStates,
    EmptyAgentStates,
    mostUrgentAgentState,
} from "./agent-state-model";
import {
    activityOfWorkspaces,
    activityOfWorkspacesAtom,
    agentBlockIdsAtom,
    agentFirstNamesAtom,
    agentOfBlockAtom,
    agentsOfWorkspaceAtom,
    agentsReadAtom,
    allAgentsAtom,
    handlingAgentsAtom,
    readAgentsOfBlocks,
    sameAgentList,
    sameAgentSlice,
    sameStrings,
    sliceOfAgents,
    stateCountOfWorkspaceAtom,
    trackedAgentStates,
    urgentOfWorkspaceAtom,
    waitingAgentsAtom,
} from "./agent-state-slices";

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
        agentname: "Claude Code",
        firstname: blockid.toUpperCase(),
        state,
        message: "m0",
        version: ++version,
        ...extra,
    } as AgentStateInfo;
}

// A window's store with the data atom the agents' store fills: events go through applyAgentStates, as in the app.
function makeScene(initial: AgentStateInfo[] = []) {
    const store = createStore();
    const dataAtom = atom(EmptyAgentStates) as PrimitiveAtom<AgentStatesData>;
    const send = (...infos: AgentStateInfo[]) => store.set(dataAtom, applyAgentStates(store.get(dataAtom), infos));
    send(...initial);
    // A component's render: it happens when the atom it reads gives another value.
    const mount = <T>(read: Atom<T>) => {
        const reader = { renders: 0, value: store.get(read) };
        store.sub(read, () => {
            reader.renders++;
            reader.value = store.get(read);
        });
        return reader;
    };
    // A derived atom made to count how many times it runs.
    const counted = <T, R>(read: Atom<T>, use: (value: T) => R) => {
        const runs = { n: 0 };
        const derived = atom((get) => {
            runs.n++;
            return use(get(read));
        });
        return { runs, derived };
    };
    return { store, dataAtom, send, mount, counted };
}

function change(info: AgentStateInfo, extra: Partial<AgentStateInfo>): AgentStateInfo {
    return { ...info, ...extra, version: ++version };
}

describe("the equalities", () => {
    it("tells a slice of the same agents from another by the agent objects, not by their count", () => {
        const a = agent("a", "w1", "working");
        const b = agent("b", "w1", "idle");
        const slice = (...infos: AgentStateInfo[]) =>
            sliceOfAgents(applyAgentStates(EmptyAgentStates, infos), () => true);
        expect(sameAgentSlice(slice(a, b), slice(a, b))).toBe(true);
        expect(sameAgentSlice(slice(a, b), slice(a))).toBe(false);
        expect(sameAgentSlice(slice(a, b), slice(a, change(b, { message: "m1" })))).toBe(false);
    });

    it("compares lists of agents and of text by their items", () => {
        const a = agent("a", "w1", "working");
        expect(sameAgentList([a], [a])).toBe(true);
        expect(sameAgentList([a], [{ ...a }])).toBe(false);
        expect(sameAgentList(null, [])).toBe(false);
        expect(sameStrings(["x", "y"], ["x", "y"])).toBe(true);
        expect(sameStrings(["x"], ["x", "y"])).toBe(false);
    });

    it("keeps the very agent objects of the map in a slice, and no version", () => {
        const a = agent("a", "w1", "working");
        const data = applyAgentStates(EmptyAgentStates, [a, agent("b", "w2", "idle")]);
        const slice = sliceOfAgents(data, (info) => info.workspaceid === "w1");
        expect(Object.keys(slice.states)).toEqual(["a"]);
        expect(slice.states.a).toBe(a);
        expect(slice.versions).toEqual({});
    });
});

describe("one agent", () => {
    it("is not read again, nor does its reader render, for the event of another agent", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w1", "working")]);
        const a = scene.mount(agentOfBlockAtom(scene.dataAtom, "a"));
        const downstream = scene.counted(agentOfBlockAtom(scene.dataAtom, "a"), (info) => info?.message);
        scene.mount(downstream.derived);
        const before = downstream.runs.n;
        scene.send(change(scene.store.get(scene.dataAtom).states.b, { message: "other agent" }));
        expect(a.renders).toBe(0);
        expect(downstream.runs.n).toBe(before);
    });

    it("renders for its own event, and answers null once the agent is gone", () => {
        const scene = makeScene([agent("a", "w1", "working")]);
        const a = scene.mount(agentOfBlockAtom(scene.dataAtom, "a"));
        scene.send(change(a.value, { message: "m1" }));
        expect(a.renders).toBe(1);
        expect(a.value.message).toBe("m1");
        scene.send({ blockid: "a", version: ++version, cleared: true });
        expect(a.renders).toBe(2);
        expect(a.value).toBeNull();
    });

    it("answers null, as a block that has none, for no block at all", () => {
        const scene = makeScene();
        expect(scene.store.get(agentOfBlockAtom(scene.dataAtom, null))).toBeNull();
        expect(scene.store.get(agentOfBlockAtom(scene.dataAtom, "nobody"))).toBeNull();
    });

    it("is the same atom for the same block, so that a component's render finds it again", () => {
        const scene = makeScene();
        expect(agentOfBlockAtom(scene.dataAtom, "a")).toBe(agentOfBlockAtom(scene.dataAtom, "a"));
        expect(agentOfBlockAtom(scene.dataAtom, "a")).not.toBe(agentOfBlockAtom(makeScene().dataAtom, "a"));
    });

    it("gives the agents of a tab's blocks in the order of the blocks, and depends on those blocks only", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w1", "done"), agent("c", "w1", "idle")]);
        const blocks = atom(["b", "x", "a"]);
        const tab = atom((get) => readAgentsOfBlocks(get, scene.dataAtom, get(blocks)).map((info) => info.blockid));
        const counted = scene.counted(tab, (ids) => ids.join());
        const reader = scene.mount(counted.derived);
        expect(reader.value).toBe("b,a");
        const runs = counted.runs.n;
        scene.send(change(scene.store.get(scene.dataAtom).states.c, { message: "outside the tab" }));
        expect(counted.runs.n).toBe(runs);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { state: "waiting" }));
        expect(reader.renders).toBe(0);
        expect(counted.runs.n).toBe(runs + 1);
    });
});

describe("the agents of a workspace", () => {
    it("renders for an event of its own agents only", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w1", "idle"), agent("c", "w2", "working")]);
        const w1 = scene.mount(agentsOfWorkspaceAtom(scene.dataAtom, "w1"));
        const w2 = scene.mount(agentsOfWorkspaceAtom(scene.dataAtom, "w2"));
        scene.send(change(scene.store.get(scene.dataAtom).states.c, { message: "w2 only" }));
        expect(w1.renders).toBe(0);
        expect(w2.renders).toBe(1);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { message: "w1 only" }));
        expect(w1.renders).toBe(1);
        expect(w2.renders).toBe(1);
    });

    it("renders when an agent comes into the workspace or leaves it, and holds the same agents otherwise", () => {
        const scene = makeScene([agent("a", "w1", "working")]);
        const w1 = scene.mount(agentsOfWorkspaceAtom(scene.dataAtom, "w1"));
        const first = w1.value;
        scene.send(agent("d", "w2", "working"));
        expect(w1.value).toBe(first);
        scene.send(agent("e", "w1", "waiting"));
        expect(w1.renders).toBe(1);
        expect(Object.keys(w1.value.states).sort()).toEqual(["a", "e"]);
        scene.send(change(scene.store.get(scene.dataAtom).states.e, { workspaceid: "w3" }));
        expect(Object.keys(w1.value.states)).toEqual(["a"]);
    });

    it("tells a workspace that is not known from a workspace of the empty name", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "", "working"), agent("c", null, "idle")]);
        expect(Object.keys(scene.store.get(agentsOfWorkspaceAtom(scene.dataAtom, "")).states)).toEqual(["b"]);
        expect(Object.keys(scene.store.get(agentsOfWorkspaceAtom(scene.dataAtom, undefined)).states)).toEqual([]);
        expect(Object.keys(scene.store.get(agentsOfWorkspaceAtom(scene.dataAtom, null)).states)).toEqual(["c"]);
    });

    it("gives the most urgent agent of the workspace, kept while that agent is as it was", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w1", "waiting"), agent("c", "w2", "error")]);
        const urgent = scene.mount(urgentOfWorkspaceAtom(scene.dataAtom, "w1"));
        expect(urgent.value.blockid).toBe("b");
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { message: "a is not the urgent one" }));
        scene.send(change(scene.store.get(scene.dataAtom).states.c, { message: "c is in another workspace" }));
        expect(urgent.renders).toBe(0);
        scene.send(change(scene.store.get(scene.dataAtom).states.b, { state: "idle" }));
        expect(urgent.value.blockid).toBe("a");
        expect(
            mostUrgentAgentState(Object.values(scene.store.get(agentsOfWorkspaceAtom(scene.dataAtom, "w1")).states))
        ).toBe(urgent.value);
    });
});

describe("counts", () => {
    it("does not run what depends on a count again for a change that is not its state", () => {
        const scene = makeScene([
            agent("a", "w1", "working"),
            agent("b", "w1", "working"),
            agent("c", "w2", "working"),
        ]);
        const working = stateCountOfWorkspaceAtom(scene.dataAtom, "w1", "working");
        const label = scene.counted(working, (n) => `${n} working`);
        const reader = scene.mount(label.derived);
        expect(reader.value).toBe("2 working");
        const runs = label.runs.n;
        const states = () => scene.store.get(scene.dataAtom).states;
        scene.send(change(states().a, { message: "m1", since: 10, subagents: 2 }));
        scene.send(change(states().c, { state: "idle" }));
        expect(label.runs.n).toBe(runs);
        expect(reader.renders).toBe(0);
        scene.send(change(states().a, { state: "waiting" }));
        expect(reader.value).toBe("1 working");
        expect(label.runs.n).toBe(runs + 1);
        expect(reader.renders).toBe(1);
    });

    it("counts the agents that wait and work of every workspace, none for the ones that do neither", () => {
        const data = applyAgentStates(EmptyAgentStates, [
            agent("a", "w1", "working"),
            agent("b", "w1", "waiting"),
            agent("c", "w1", "waiting"),
            agent("d", "w2", "done"),
            agent("e", "w2", "idle"),
            agent("f", "w3", "error"),
        ]);
        expect(activityOfWorkspaces(data)).toEqual({ w1: { waiting: 2, working: 1 } });
    });

    it("renders the counts of every workspace only when one of them moves", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w2", "waiting")]);
        const counts = scene.mount(activityOfWorkspacesAtom(scene.dataAtom));
        const states = () => scene.store.get(scene.dataAtom).states;
        scene.send(change(states().a, { message: "m1" }));
        scene.send(change(states().b, { since: 99 }));
        expect(counts.renders).toBe(0);
        scene.send(change(states().b, { state: "working" }));
        expect(counts.renders).toBe(1);
        expect(counts.value).toEqual({ w1: { waiting: 0, working: 1 }, w2: { waiting: 0, working: 1 } });
    });
});

describe("summaries", () => {
    it("lists the first names in lower case, once each, sorted, and renders for no other change", () => {
        const scene = makeScene([
            agent("a", "w1", "working", { firstname: "Zoé" }),
            agent("b", "w2", "working", { firstname: "ana" }),
            agent("c", "w2", "idle", { firstname: "Ana" }),
        ]);
        const names = scene.mount(agentFirstNamesAtom(scene.dataAtom));
        expect(names.value).toEqual(["ana", "zoé"]);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { message: "m1", state: "waiting" }));
        expect(names.renders).toBe(0);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { firstname: "Bea" }));
        expect(names.value).toEqual(["ana", "bea"]);
    });

    it("lists the blocks that run an agent, sorted, and renders when one starts or ends", () => {
        const scene = makeScene([agent("b", "w1", "working"), agent("a", "w1", "working")]);
        const ids = scene.mount(agentBlockIdsAtom(scene.dataAtom));
        expect(ids.value).toEqual(["a", "b"]);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { message: "m1" }));
        expect(ids.renders).toBe(0);
        scene.send(agent("c", "w2", "idle"));
        expect(ids.value).toEqual(["a", "b", "c"]);
        scene.send({ blockid: "a", version: ++version, cleared: true });
        expect(ids.value).toEqual(["b", "c"]);
    });

    it("keeps the agents that wait, and those that need the developer, apart from the rest", () => {
        const scene = makeScene([
            agent("a", "w1", "working"),
            agent("b", "w1", "waiting"),
            agent("c", "w1", "done"),
            agent("d", "w1", "error"),
            agent("e", "w1", "idle"),
        ]);
        const waiting = scene.mount(waitingAgentsAtom(scene.dataAtom));
        const handling = scene.mount(handlingAgentsAtom(scene.dataAtom));
        expect(Object.keys(waiting.value.states)).toEqual(["b"]);
        expect(Object.keys(handling.value.states).sort()).toEqual(["b", "c", "d"]);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { message: "working agents are no news" }));
        scene.send(change(scene.store.get(scene.dataAtom).states.e, { message: "nor idle ones" }));
        expect(waiting.renders).toBe(0);
        expect(handling.renders).toBe(0);
        scene.send(change(scene.store.get(scene.dataAtom).states.c, { message: "a finished one moves" }));
        expect(waiting.renders).toBe(0);
        expect(handling.renders).toBe(1);
    });

    // Brokk's visits, badge and counts read every agent, whichever its workspace or context (FR-BOSS-013, #2927).
    it("keeps every agent of every workspace, and renders for an agent's event, not for the map's alone", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w2", "waiting")]);
        const all = scene.mount(allAgentsAtom(scene.dataAtom));
        expect(Object.keys(all.value.states).sort()).toEqual(["a", "b"]);
        expect(allAgentsAtom(scene.dataAtom)).toBe(allAgentsAtom(scene.dataAtom));
        scene.store.set(scene.dataAtom, { ...scene.store.get(scene.dataAtom), versions: { a: 99 } });
        expect(all.renders).toBe(0);
        scene.send(change(scene.store.get(scene.dataAtom).states.b, { message: "an agent of another workspace" }));
        expect(all.renders).toBe(1);
    });
});

describe("the map as a function reads it", () => {
    it("depends on the agents it looks up, and on no other", () => {
        const scene = makeScene([agent("a", "w1", "working"), agent("b", "w1", "working")]);
        const runs = { n: 0 };
        const read = atom((get) => {
            runs.n++;
            const states = trackedAgentStates(get, scene.dataAtom);
            return states.states["a"]?.message ?? "none";
        });
        const reader = scene.mount(read);
        const first = runs.n;
        scene.send(change(scene.store.get(scene.dataAtom).states.b, { message: "the other agent" }));
        expect(runs.n).toBe(first);
        scene.send(change(scene.store.get(scene.dataAtom).states.a, { message: "mine" }));
        expect(runs.n).toBe(first + 1);
        expect(reader.value).toBe("mine");
        scene.send({ blockid: "a", version: ++version, cleared: true });
        expect(reader.value).toBe("none");
    });

    it("depends on the whole map for what lists the agents, as the whole map did", () => {
        const scene = makeScene([agent("a", "w1", "working")]);
        const keys = scene.mount(atom((get) => Object.keys(trackedAgentStates(get, scene.dataAtom).states).join()));
        const count = scene.mount(
            atom(
                (get) =>
                    Object.values(trackedAgentStates(get, scene.dataAtom).states).filter((s) => s.state === "working")
                        .length
            )
        );
        const has = scene.mount(atom((get) => "b" in trackedAgentStates(get, scene.dataAtom).states));
        scene.send(agent("b", "w2", "working"));
        expect(keys.value).toBe("a,b");
        expect(count.value).toBe(2);
        expect(has.value).toBe(true);
        scene.send(change(scene.store.get(scene.dataAtom).states.b, { state: "idle" }));
        expect(count.value).toBe(1);
        scene.send({ blockid: "b", version: ++version, cleared: true });
        expect(has.value).toBe(false);
        expect(keys.value).toBe("a");
    });

    it("gives the versions of the whole map", () => {
        const scene = makeScene([agent("a", "w1", "working")]);
        const versions = scene.mount(atom((get) => trackedAgentStates(get, scene.dataAtom).versions));
        expect(versions.value).toEqual(scene.store.get(scene.dataAtom).versions);
    });

    it("makes a read that renders for the agents it looked up, as a branch's bar looks up its agent", () => {
        const scene = makeScene([
            agent("a", "w1", "working"),
            agent("b", "w1", "waiting"),
            agent("c", "w2", "working"),
        ]);
        const runs = { n: 0 };
        const bar = scene.mount(
            agentsReadAtom(scene.dataAtom, (states) => {
                runs.n++;
                return { lead: states.states["a"]?.state, parent: states.states["b"]?.firstname };
            })
        );
        const first = runs.n;
        scene.send(change(scene.store.get(scene.dataAtom).states.c, { message: "not looked up", state: "error" }));
        expect(runs.n).toBe(first);
        expect(bar.renders).toBe(0);
        scene.send(change(scene.store.get(scene.dataAtom).states.b, { firstname: "Bea" }));
        expect(bar.renders).toBe(1);
        expect(bar.value).toEqual({ lead: "working", parent: "Bea" });
    });
});
