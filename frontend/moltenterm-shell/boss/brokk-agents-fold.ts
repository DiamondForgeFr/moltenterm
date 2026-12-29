// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which workspaces of Brokk's Agents panel are open (FR-BOSS-009, AC122, #2091). A workspace with something to look at
// opens by itself and one at rest folds by itself; the developer's own choice is remembered for that workspace, on the
// workspace's meta, and is the only thing the panel remembers: the sub-agents' fold and the search never are. The panel
// reads the workspaces as Brokk's group took them when it opened, so a choice made since shows from the overlay here.

import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, PrimitiveAtom } from "jotai";

// Frontend only: wavesrv never reads it.
export const AgentsFoldMetaKey = "molten:agentsfold";

export type FoldChoice = "open" | "folded";

export function readFoldChoice(meta: unknown): FoldChoice | "" {
    const value = (meta as Record<string, unknown>)?.[AgentsFoldMetaKey];
    return value === "open" || value === "folded" ? value : "";
}

// The developer's choice stands over the rule; without one, a workspace that is active is open.
export function isOpen(choice: FoldChoice | "", active: boolean): boolean {
    return choice === "" ? active : choice === "open";
}

export class AgentsFoldModel {
    private static instance: AgentsFoldModel = null;

    // The choices made since the window opened, by workspace (or by group for the ones that are no workspace).
    overlayAtom = atom({}) as PrimitiveAtom<Record<string, FoldChoice>>;

    private constructor() {}

    static getInstance(): AgentsFoldModel {
        if (!AgentsFoldModel.instance) {
            AgentsFoldModel.instance = new AgentsFoldModel();
        }
        return AgentsFoldModel.instance;
    }

    static resetInstance(): void {
        AgentsFoldModel.instance = null;
    }

    // A group that is no workspace keeps its choice for the window only: there is no meta to hold it.
    set(groupId: string, open: boolean, workspace: boolean): void {
        const choice: FoldChoice = open ? "open" : "folded";
        globalStore.set(this.overlayAtom, { ...globalStore.get(this.overlayAtom), [groupId]: choice });
        if (!workspace) {
            return;
        }
        const write = async () => {
            await RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("workspace", groupId),
                meta: { [AgentsFoldMetaKey]: choice } as MetaType,
            });
        };
        write().catch((e) => console.log("agents panel: could not remember the fold on the workspace", e));
    }
}

export function choiceOf(
    overlay: Record<string, FoldChoice>,
    groupId: string,
    workspaces: Map<string, Workspace>
): FoldChoice | "" {
    return overlay?.[groupId] ?? readFoldChoice(workspaces?.get(groupId)?.meta);
}
