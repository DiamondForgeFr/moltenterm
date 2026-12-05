// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a component reads of the agents' map (#2842): the slice it shows, never the whole map. A component of one agent
// renders when that agent changes, a component of a workspace when one of its agents does, a count when the number does
// (agent-state-slices.ts). Not one of them renders for an event of an agent it does not show.

import { atom, Atom, useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { DependencyList, useMemo } from "react";
import { AgentStateInfo, AgentStatesData } from "./agent-state-model";
import {
    activityOfWorkspacesAtom,
    agentFirstNamesAtom,
    agentOfBlockAtom,
    agentsOfWorkspaceAtom,
    agentsReadAtom,
    WorkspaceActivity,
} from "./agent-state-slices";
import { AgentStates } from "./agent-state-store";

// The agent of a block in the shared map (not Brokk's own session: the store's blockAtom reads that too).
export function sharedAgentAtom(blockId: string): Atom<AgentStateInfo> {
    return agentOfBlockAtom(AgentStates.getInstance().dataAtom, blockId);
}

export function useSharedAgent(blockId: string): AgentStateInfo {
    return useAtomValue(sharedAgentAtom(blockId));
}

// The agents of a few blocks by block: it changes when one of those agents does, and for no other.
export function useSharedAgents(blockIds: string[]): Record<string, AgentStateInfo> {
    const key = (blockIds ?? []).join("\u0001");
    const agentsAtom = useMemo(
        () =>
            atom((get) => {
                const rtn: Record<string, AgentStateInfo> = {};
                for (const blockId of key === "" ? [] : key.split("\u0001")) {
                    const info = get(sharedAgentAtom(blockId));
                    if (info != null) {
                        rtn[blockId] = info;
                    }
                }
                return rtn;
            }),
        [key]
    );
    return useAtomValue(agentsAtom);
}

// The agents of a workspace, in the shape of the map: the pure functions that took the map take it.
export function workspaceAgentsDataAtom(workspaceId: string): Atom<AgentStatesData> {
    return agentsOfWorkspaceAtom(AgentStates.getInstance().dataAtom, workspaceId);
}

export function useWorkspaceAgentsData(workspaceId: string): AgentStatesData {
    return useAtomValue(workspaceAgentsDataAtom(workspaceId));
}

export function useAgentFirstNames(): string[] {
    return useAtomValue(agentFirstNamesAtom(AgentStates.getInstance().dataAtom));
}

// What `compute` makes of the agents it looks up, kept while those agents are as they were. The one to take where a
// component handed the whole map to code that reads a few agents by block (a branch's agent, a run's terminal): it
// renders when one of the agents it read changes, and for no other. `deps` are what `compute` closes over besides the
// agents, as in useMemo.
export function useAgentsRead<T>(compute: (states: AgentStatesData) => T, deps: DependencyList): T {
    const dataAtom = AgentStates.getInstance().dataAtom;
    const readAtom = useMemo(() => agentsReadAtom(dataAtom, compute), [dataAtom, ...deps]);
    return useAtomValue(readAtom);
}

// What `select` makes of the whole map, kept while `equal` says it is the same: for a reader that needs a summary (a list
// of names, a key) and no agent as it is. `deps` are what `select` closes over, as in useMemo.
export function useAgentsSelect<T>(
    select: (data: AgentStatesData) => T,
    equal: (a: T, b: T) => boolean,
    deps: DependencyList
): T {
    const dataAtom = AgentStates.getInstance().dataAtom;
    const selected = useMemo(() => selectAtom(dataAtom, select, equal), [dataAtom, ...deps]);
    return useAtomValue(selected);
}

// How many agents wait and work in each workspace.
export function workspaceActivityAtom(): Atom<Record<string, WorkspaceActivity>> {
    return activityOfWorkspacesAtom(AgentStates.getInstance().dataAtom);
}

export function useWorkspaceActivity(): Record<string, WorkspaceActivity> {
    return useAtomValue(workspaceActivityAtom());
}
