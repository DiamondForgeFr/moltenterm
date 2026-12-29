// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Slices of the agents' map (#2842). Every agent event makes a new map, so a reader of the whole map renders for every
// event of every agent. A reader asks for the slice it shows instead (one agent, the agents of one workspace, a count):
// the slice is the same object while none of its agents changed, so only the readers of the agent that changed render.
// A slice holds the very `AgentStateInfo` objects of the map, so a reader keeps every field of every agent it can look
// at, and the pure functions that took the map take the slice as they are. Built on the data atom they are given, never on
// the store, so a test that stands in for `AgentStates` with a data atom gets them too.

import { atom, Atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { AgentStateInfo, AgentStatesData, mostUrgentAgentState } from "./agent-state-model";

// What a slice says of the versions: nothing. They order the events inside the store; no reader looks at them.
const NoVersions: Record<string, number> = Object.freeze({}) as Record<string, number>;

const NoAgentAtom: Atom<AgentStateInfo> = atom(null as AgentStateInfo);

export function sameAgentList(a: AgentStateInfo[], b: AgentStateInfo[]): boolean {
    if (a === b) {
        return true;
    }
    if (a == null || b == null || a.length !== b.length) {
        return false;
    }
    return a.every((info, i) => info === b[i]);
}

// The same agents, each one unchanged: the objects of the map are only replaced when their agent changes.
export function sameAgentSlice(a: AgentStatesData, b: AgentStatesData): boolean {
    if (a === b) {
        return true;
    }
    const ka = Object.keys(a?.states ?? {});
    const kb = Object.keys(b?.states ?? {});
    return ka.length === kb.length && ka.every((key) => a.states[key] === b.states[key]);
}

// The agents of the map that `keep` says yes to, in the shape of the map.
export function sliceOfAgents(data: AgentStatesData, keep: (info: AgentStateInfo) => boolean): AgentStatesData {
    const states: Record<string, AgentStateInfo> = {};
    for (const [blockId, info] of Object.entries(data?.states ?? {})) {
        if (info != null && keep(info)) {
            states[blockId] = info;
        }
    }
    return { states, versions: NoVersions };
}

const Caches = new WeakMap<Atom<AgentStatesData>, Map<string, Atom<unknown>>>();

// One atom per kind and key and data atom: a component calls this on every render and gets the same atom back.
function cached<T>(dataAtom: Atom<AgentStatesData>, kind: string, key: string, make: () => Atom<T>): Atom<T> {
    let atoms = Caches.get(dataAtom);
    if (atoms == null) {
        atoms = new Map();
        Caches.set(dataAtom, atoms);
    }
    const id = `${kind}\u0001${key}`;
    let rtn = atoms.get(id) as Atom<T>;
    if (rtn == null) {
        rtn = make();
        atoms.set(id, rtn);
    }
    return rtn;
}

// What `select` makes of the map, kept while `equal` says it is the same, one atom for each kind and key: for the summary
// a derived atom needs (a list of names, a count) without being read again for the changes that leave it as it is.
export function selectedAgentsAtom<T>(
    dataAtom: Atom<AgentStatesData>,
    kind: string,
    key: string,
    select: (data: AgentStatesData) => T,
    equal: (a: T, b: T) => boolean
): Atom<T> {
    return cached(dataAtom, kind, keyOf(key), () => selectAtom(dataAtom, select, equal));
}

// What an id is, told apart by its type: `workspaceid === undefined` is a different question from `=== ""`.
function keyOf(id: string): string {
    return id == null ? `${typeof id}` : `s:${id}`;
}

// The agent of a block in the shared map (Brokk's own session is in none), null when the block runs none.
export function agentOfBlockAtom(dataAtom: Atom<AgentStatesData>, blockId: string): Atom<AgentStateInfo> {
    if (blockId == null) {
        return NoAgentAtom;
    }
    return cached(dataAtom, "block", blockId, () => selectAtom(dataAtom, (data) => data.states[blockId] ?? null));
}

// The agents of a list of blocks, in its order, those that run one.
export function readAgentsOfBlocks(
    get: <T>(a: Atom<T>) => T,
    dataAtom: Atom<AgentStatesData>,
    blockIds: string[]
): AgentStateInfo[] {
    const rtn: AgentStateInfo[] = [];
    for (const blockId of blockIds ?? []) {
        const info = get(agentOfBlockAtom(dataAtom, blockId));
        if (info != null) {
            rtn.push(info);
        }
    }
    return rtn;
}

// The agents of a workspace: its slice of the map. An event of another workspace's agent leaves it the same object.
export function agentsOfWorkspaceAtom(dataAtom: Atom<AgentStatesData>, workspaceId: string): Atom<AgentStatesData> {
    return cached(dataAtom, "workspace", keyOf(workspaceId), () =>
        selectAtom(dataAtom, (data) => sliceOfAgents(data, (info) => info.workspaceid === workspaceId), sameAgentSlice)
    );
}

// Every agent, whichever its workspace or context: the same object while none of them changed (Brokk's visits, badge and
// counts read them all, FR-BOSS-013).
export function allAgentsAtom(dataAtom: Atom<AgentStatesData>): Atom<AgentStatesData> {
    return cached(dataAtom, "all", "", () => selectAtom(dataAtom, (data) => data, sameAgentSlice));
}

// The agents that wait for the developer, wherever they are.
export function waitingAgentsAtom(dataAtom: Atom<AgentStatesData>): Atom<AgentStatesData> {
    return cached(dataAtom, "waiting", "", () =>
        selectAtom(dataAtom, (data) => sliceOfAgents(data, (info) => info.state === "waiting"), sameAgentSlice)
    );
}

// The agents that wait, failed or finished: the ones that give the developer something to handle (the To handle list).
export function handlingAgentsAtom(dataAtom: Atom<AgentStatesData>): Atom<AgentStatesData> {
    return cached(dataAtom, "handling", "", () =>
        selectAtom(
            dataAtom,
            (data) =>
                sliceOfAgents(
                    data,
                    (info) => info.state === "waiting" || info.state === "error" || info.state === "done"
                ),
            sameAgentSlice
        )
    );
}

// How many agents of a workspace are in `state`: a number, so an event that changes nothing else of an agent (its
// message, its sub-agents, its time) does not reach the readers of the count at all.
export function stateCountOfWorkspaceAtom(
    dataAtom: Atom<AgentStatesData>,
    workspaceId: string,
    state: string
): Atom<number> {
    return cached(dataAtom, `count:${state}`, keyOf(workspaceId), () =>
        selectAtom(
            dataAtom,
            (data) =>
                Object.values(data.states).filter((s) => s.workspaceid === workspaceId && s.state === state).length
        )
    );
}

// The most urgent state of a workspace's agents (the dot of its icon), the object of its agent.
export function urgentOfWorkspaceAtom(dataAtom: Atom<AgentStatesData>, workspaceId: string): Atom<AgentStateInfo> {
    const slice = agentsOfWorkspaceAtom(dataAtom, workspaceId);
    return cached(dataAtom, "urgent", keyOf(workspaceId), () =>
        atom((get) =>
            mostUrgentAgentState(Object.values(get(slice).states).filter((s) => s.workspaceid === workspaceId))
        )
    );
}

// The map as a function reads it, for the code that looks agents up by block (`states.states[blockId]`) among many that
// the caller cannot list beforehand: a read of one agent depends on that agent alone, and a read of all of them (Object.keys,
// Object.values, a spread) on the whole map, as it always did. Use it inside the read function of an atom, with its `get`.
export function trackedAgentStates(get: <T>(a: Atom<T>) => T, dataAtom: Atom<AgentStatesData>): AgentStatesData {
    const states = new Proxy({} as Record<string, AgentStateInfo>, {
        get: (_target, key) =>
            typeof key === "string" ? (get(agentOfBlockAtom(dataAtom, key)) ?? undefined) : undefined,
        has: (_target, key) => typeof key === "string" && get(agentOfBlockAtom(dataAtom, key)) != null,
        ownKeys: () => Reflect.ownKeys(get(dataAtom).states),
        getOwnPropertyDescriptor: (_target, key) => {
            const value = typeof key === "string" ? get(dataAtom).states[key] : undefined;
            return value === undefined ? undefined : { value, enumerable: true, configurable: true, writable: false };
        },
    });
    return {
        states,
        get versions() {
            return get(dataAtom).versions;
        },
    };
}

// What `compute` makes of the agents it looks up, as an atom that runs again when one of those agents changes and for no
// other event.
export function agentsReadAtom<T>(dataAtom: Atom<AgentStatesData>, compute: (states: AgentStatesData) => T): Atom<T> {
    return atom((get) => compute(trackedAgentStates(get, dataAtom)));
}

export function sameStrings(a: string[], b: string[]): boolean {
    return a === b || (a != null && b != null && a.length === b.length && a.every((s, i) => s === b[i]));
}

// The blocks that run an agent, sorted: the same list while agents start and stop nowhere, whatever they do meanwhile.
export function agentBlockIdsAtom(dataAtom: Atom<AgentStatesData>): Atom<string[]> {
    return cached(dataAtom, "ids", "", () =>
        selectAtom(dataAtom, (data) => Object.keys(data?.states ?? {}).sort(), sameStrings)
    );
}

// The first names the agents carry, lower case and sorted: what a name lock asks to know about the running agents. A
// list of text, so that no change of an agent but its name reaches the reader.
export function agentFirstNamesAtom(dataAtom: Atom<AgentStatesData>): Atom<string[]> {
    return cached(dataAtom, "firstnames", "", () =>
        selectAtom(
            dataAtom,
            (data) =>
                [...new Set(Object.values(data?.states ?? {}).map((a) => (a.firstname ?? "").toLowerCase()))].sort(),
            sameStrings
        )
    );
}

// What a window says of every workspace without reading its agents: how many wait for the developer, how many work.
export type WorkspaceActivity = { waiting: number; working: number };

export function sameWorkspaceActivity(
    a: Record<string, WorkspaceActivity>,
    b: Record<string, WorkspaceActivity>
): boolean {
    if (a === b) {
        return true;
    }
    const ka = Object.keys(a);
    return (
        ka.length === Object.keys(b).length &&
        ka.every((key) => b[key] != null && a[key].waiting === b[key].waiting && a[key].working === b[key].working)
    );
}

export function activityOfWorkspaces(data: AgentStatesData): Record<string, WorkspaceActivity> {
    const rtn: Record<string, WorkspaceActivity> = {};
    for (const info of Object.values(data?.states ?? {})) {
        if (info?.workspaceid == null || (info.state !== "waiting" && info.state !== "working")) {
            continue;
        }
        const own = (rtn[info.workspaceid] ??= { waiting: 0, working: 0 });
        if (info.state === "waiting") {
            own.waiting++;
        } else {
            own.working++;
        }
    }
    return rtn;
}

export function activityOfWorkspacesAtom(dataAtom: Atom<AgentStatesData>): Atom<Record<string, WorkspaceActivity>> {
    return cached(dataAtom, "activity", "", () => selectAtom(dataAtom, activityOfWorkspaces, sameWorkspaceActivity));
}
