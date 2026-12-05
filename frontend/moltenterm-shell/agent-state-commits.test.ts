// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How many components render for one agent event (#2842). A component that reads an atom renders when the atom gives
// another value (useAtomValue subscribes to it), so the renders of a component are the times its atom notifies. The scene
// is a window of workspace w1 among five workspaces with N agents, one view each, and the components each surface of the
// window mounts. "Before" is the atom each of them read before the slices (the whole map, or an atom derived from it that
// hands back a new object), "after" the one it reads now. One event is sent for each agent in turn; the renders are
// counted over all of them and given for one event.

import { atom, Atom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentStatesOfBlocks, type AgentStateInfo } from "./agent-state-model";
import {
    activityOfWorkspacesAtom,
    agentOfBlockAtom,
    agentsOfWorkspaceAtom,
    readAgentsOfBlocks,
    trackedAgentStates,
} from "./agent-state-slices";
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

const Workspaces = ["w1", "w2", "w3", "w4", "w5"];
const WindowWorkspace = "w1";

let version = 0;

function agentOf(index: number): AgentStateInfo {
    return {
        blockid: `b${index}`,
        tabid: `t${index}`,
        workspaceid: Workspaces[index % Workspaces.length],
        agent: "claude",
        agentname: "Claude Code",
        firstname: `Agent${index}`,
        state: "working",
        message: "m0",
        version: ++version,
    };
}

type Component = { before: Atom<unknown>; after: Atom<unknown> };
type Surface = { name: string; where: "window" | "panels"; components: (agents: AgentStateInfo[]) => Component[] };

const store = () => AgentStates.getInstance();
const data = () => store().dataAtom;
const inWindow = (agents: AgentStateInfo[]) => agents.filter((a) => a.workspaceid === WindowWorkspace);
const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);

// What each surface mounts, and the atom each of its components reads.
const Surfaces: Surface[] = [
    {
        // WorkspaceHeader (the other projects' activity) and useSidebarSections.
        name: "sidebar header and sections: the workspace's agents",
        where: "window",
        components: () =>
            times(2, () => ({
                before: data(),
                after: agentsOfWorkspaceAtom(data(), WindowWorkspace) as Atom<unknown>,
            })),
    },
    {
        name: "ribbon: the agents that wait or work, by workspace",
        where: "window",
        components: () => [{ before: data(), after: activityOfWorkspacesAtom(data()) as Atom<unknown> }],
    },
    {
        // The focused panel is the first agent of the window.
        name: "top field: the focused agent",
        where: "window",
        components: (agents) => [
            { before: data(), after: agentOfBlockAtom(data(), inWindow(agents)[0].blockid) as Atom<unknown> },
        ],
    },
    {
        // useTabIdentity: one for each view of the sidebar, which hands back a new object whenever it runs again.
        name: "view identity: one for each view of the workspace",
        where: "window",
        components: (agents) =>
            inWindow(agents).map((a) => ({
                before: atom((get) => ({ agents: agentStatesOfBlocks(get(data()), [a.blockid]) })),
                after: atom((get) => ({ agents: readAgentsOfBlocks(get, data(), [a.blockid]) })),
            })),
    },
    {
        name: "rail: one dot for each workspace",
        where: "window",
        components: () =>
            Workspaces.map((id) => ({ before: store().workspaceAtom(id), after: store().workspaceAtom(id) })),
    },
    {
        name: "agent rows and pane headers: one for each agent of the workspace",
        where: "window",
        components: (agents) =>
            inWindow(agents).map((a) => ({
                before: store().blockAtom(a.blockid),
                after: store().blockAtom(a.blockid),
            })),
    },
    {
        name: "Library: a column for each workspace, and the morph card",
        where: "panels",
        components: () => [
            ...Workspaces.map((id) => ({ before: data(), after: agentsOfWorkspaceAtom(data(), id) as Atom<unknown> })),
            { before: data(), after: agentsOfWorkspaceAtom(data(), WindowWorkspace) as Atom<unknown> },
        ],
    },
    {
        name: "Project: the agents card and the CI jobs",
        where: "panels",
        components: () =>
            times(2, () => ({
                before: data(),
                after: agentsOfWorkspaceAtom(data(), WindowWorkspace) as Atom<unknown>,
            })),
    },
    {
        name: "browser panels: a share button for each agent's view",
        where: "panels",
        components: (agents) =>
            inWindow(agents).map(() => ({
                before: data(),
                after: agentsOfWorkspaceAtom(data(), WindowWorkspace) as Atom<unknown>,
            })),
    },
    {
        // The branch bar of the Integration panel reads the agent that works on its branch.
        name: "Integration: a branch bar for each agent",
        where: "panels",
        components: (agents) =>
            agents.map((a) => ({
                before: data(),
                after: atom((get) => trackedAgentStates(get, data()).states[a.blockid]?.state),
            })),
    },
];

type Event = (info: AgentStateInfo) => AgentStateInfo;

const Message: Event = (info) => ({ ...info, message: `m${++version}`, version: ++version });
const Flip: Event = (info) => ({
    ...info,
    state: info.state === "working" ? "waiting" : "working",
    version: ++version,
});

// The renders of the mounted components for one event, the events being one for each agent.
function rendersPerEvent(n: number, where: "window" | "both", pick: "before" | "after", event: Event): number {
    (AgentStates as unknown as { instance: AgentStates }).instance = null;
    const agents = Array.from({ length: n }, (_, i) => agentOf(i));
    store().apply(agents);
    let renders = 0;
    for (const surface of Surfaces) {
        if (where === "window" && surface.where !== "window") {
            continue;
        }
        for (const component of surface.components(agents)) {
            const mounted = component[pick];
            globalStore.get(mounted);
            globalStore.sub(mounted, () => {
                renders++;
            });
        }
    }
    for (const info of agents) {
        store().apply([event(globalStore.get(data()).states[info.blockid])]);
    }
    return renders / n;
}

beforeEach(() => {
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "hidden" }));
    version = 0;
});

describe("renders for one agent event (#2842)", () => {
    const table: string[] = [];

    it.each([5, 20, 50])("with %i agents, a message of an agent renders the readers of that agent", (n) => {
        for (const where of ["window", "both"] as const) {
            const before = rendersPerEvent(n, where, "before", Message);
            const after = rendersPerEvent(n, where, "after", Message);
            table.push(
                `${n} agents | message | ${where === "window" ? "window" : "window + panels"} | ${before.toFixed(1)} | ${after.toFixed(1)}`
            );
            expect(after).toBeLessThan(before);
        }
    });

    it.each([5, 20, 50])("with %i agents, a change of state renders the readers of that agent and the counts", (n) => {
        for (const where of ["window", "both"] as const) {
            const before = rendersPerEvent(n, where, "before", Flip);
            const after = rendersPerEvent(n, where, "after", Flip);
            table.push(
                `${n} agents | state | ${where === "window" ? "window" : "window + panels"} | ${before.toFixed(1)} | ${after.toFixed(1)}`
            );
            expect(after).toBeLessThan(before);
        }
    });

    it.each([5, 20, 50])("with %i agents, a message renders the readers of its own agent and nothing else", (n) => {
        // The window's agents are those of w1 (one in five). An event of one of them renders the two readers of its
        // workspace, its view and its row, and the top field when it is the focused one; one of any other agent renders
        // nothing. A dot of the rail shows the most urgent agent of its workspace, the first of those that work, and renders
        // when that agent's own object is replaced: once for each of the five workspaces.
        const inW1 = Array.from({ length: n }, (_, i) => agentOf(i)).filter(
            (a) => a.workspaceid === WindowWorkspace
        ).length;
        const dots = Workspaces.length;
        version = 0;
        expect(rendersPerEvent(n, "window", "after", Message)).toBeCloseTo((inW1 * 4 + 1 + dots) / n, 9);
        // Before, the four readers of the whole map and the view of every agent of the workspace rendered for every event.
        expect(rendersPerEvent(n, "window", "before", Message)).toBeCloseTo(4 + inW1 + (inW1 + dots) / n, 9);
    });

    it("prints the table", () => {
        console.log(`\nagents | event | surfaces | renders per event before | after\n${table.join("\n")}`);
        expect(table.length).toBeGreaterThan(0);
    });
});
