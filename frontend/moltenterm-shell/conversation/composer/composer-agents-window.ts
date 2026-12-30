// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents an "@" of a message field names, as this window knows them (FR-CONT-020, #842): wavesrv's agents in the rail's
// workspaces, the window's own first. The list offers those of the window's context, as everything the window lists of the
// other workspaces does (FR-SHELL-158); the others are known, since a name is only plain while nobody else has it. Read only
// while a field shows the list or names an agent.

import { ClientModel } from "@/app/store/client-model";
import { atoms } from "@/app/store/global";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { selectAtom } from "jotai/utils";
import { allAgentsAtom } from "../../agent-state-slices";
import { AgentStates } from "../../agent-state-store";
import { contextIdOf, readContexts } from "../../contexts/context-model";
import { I18nModel } from "../../i18n/i18n";
import { makeWorkspaceRailEntries, WorkspaceRailSource } from "../../workspace-rail-model";
import { readWorkspaceSources, subscribeWorkspaceSources } from "../../workspace-sources";
import { MentionAgents, mentionAgentsOf, sameMentionAgents } from "./composer-agents";

// Null until they are read once; kept while nobody follows them, and read again by the next reader. Exported for the tests.
export const mentionSourcesAtom = atom(null as WorkspaceRailSource[]) as PrimitiveAtom<WorkspaceRailSource[]>;
mentionSourcesAtom.onMount = (set) => {
    const stop = subscribeWorkspaceSources((sources) => set(sources));
    // Workspaces that cannot be read hide no agent: those of the other workspaces are then listed without their names.
    readWorkspaceSources().catch(() => set((sources) => sources ?? []));
    return stop;
};

// The name of the workspace on screen changes without an event: it is read from the window.
function withActive(sources: WorkspaceRailSource[], active: Workspace): WorkspaceRailSource[] {
    return sources.map((source) =>
        active != null && source.workspace?.oid === active.oid ? { ...source, workspace: active } : source
    );
}

export function windowMentionAgents(blockId: string): Atom<MentionAgents> {
    const now = atom((get): MentionAgents => {
        const states = AgentStates.getInstance();
        const sources = get(mentionSourcesAtom);
        // The tools' and the states' words are in the interface's language.
        get(I18nModel.getInstance().localeAtom);
        if (!get(states.loadedAtom) || sources == null) {
            return { known: false, agents: [] };
        }
        const active = get(atoms.workspace);
        const contexts = readContexts(get(ClientModel.getInstance().clientAtom)?.meta);
        const context = contextIdOf(contexts, active?.meta);
        const places = makeWorkspaceRailEntries(withActive(sources, active), active, contexts).map((entry) => ({
            id: entry.id,
            name: entry.name,
            colour: entry.color ?? "",
            own: entry.active,
            listed: entry.contextId === context,
        }));
        return { known: true, agents: mentionAgentsOf(get(allAgentsAtom(states.dataAtom)), places, blockId) };
    });
    return selectAtom(now, (agents) => agents, sameMentionAgents);
}
