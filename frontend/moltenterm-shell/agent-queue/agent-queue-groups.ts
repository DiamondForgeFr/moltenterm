// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where Brokk's Agents panel puts the launches in line (FR-MC-056, AC2): under the real agents of the workspace that
// carries their project, and, for a project no workspace carries, in a group of their own that says how to link one.
// Pure, so the rules are tested without a window.

import { t } from "../i18n/i18n";
import { readWorkspaceProject } from "../workspace-project";
import { QueueLaunch, sameProject } from "./agent-queue-model";

export const NoWorkspaceGroupId = "queue-no-workspace";

// The workspace whose project is the launch's, "" when none is: the first in the workspaces' order, as the agents'
// own lookup (attention.ProjectWorkspace) takes it.
export function workspaceOfProject(workspaces: Map<string, Workspace>, dir: string): string {
    for (const [id, workspace] of workspaces ?? []) {
        if (sameProject(readWorkspaceProject(workspace).dir, dir)) {
            return id;
        }
    }
    return "";
}

// The launches by the group that holds them, in the order they were given (their start order).
export function launchesByGroup(
    launches: readonly QueueLaunch[],
    workspaces: Map<string, Workspace>
): Map<string, QueueLaunch[]> {
    const rtn = new Map<string, QueueLaunch[]>();
    for (const launch of launches ?? []) {
        const id = workspaceOfProject(workspaces, launch.dir) || NoWorkspaceGroupId;
        rtn.set(id, [...(rtn.get(id) ?? []), launch]);
    }
    return rtn;
}

// The panel's groups (a group is a workspace's agents) with their launches; a workspace that has launches and no agent
// gets a group, and the launches of a project with no workspace go last in the "Not in a workspace" group.
export type LaunchGroup<G> = G & { waiting: QueueLaunch[] };

export function withLaunches<
    G extends { id: string; title: string; color: string; current: boolean; unplaced: boolean; rows: unknown[] },
>(
    groups: readonly G[],
    byGroup: Map<string, QueueLaunch[]>,
    workspaces: Map<string, Workspace>,
    currentId: string
): LaunchGroup<G>[] {
    const known = new Set(groups.map((g) => g.id));
    const made = groups.map((g) => ({ ...g, waiting: byGroup.get(g.id) ?? [] }));
    const extra: LaunchGroup<G>[] = [];
    for (const [id, waiting] of byGroup) {
        if (known.has(id) || waiting.length === 0) {
            continue;
        }
        const none = id === NoWorkspaceGroupId;
        extra.push({
            id,
            title: none ? t("agentQueue.noWorkspaceGroup") : (workspaces?.get(id)?.name ?? ""),
            color: "",
            current: !none && id === currentId,
            unplaced: none,
            rows: [],
            waiting,
        } as LaunchGroup<G>);
    }
    const all = [...made, ...extra];
    const unplaced = all.filter((g) => g.id === NoWorkspaceGroupId);
    const current = all.filter((g) => g.current && g.id !== NoWorkspaceGroupId);
    const rest = all.filter((g) => !g.current && g.id !== NoWorkspaceGroupId);
    return [...current, ...rest, ...unplaced];
}

// Agents and launches of a group: the number its head says, "3 · 3 waiting".
export function groupWaiting(group: { waiting?: readonly QueueLaunch[] }): number {
    return group.waiting?.length ?? 0;
}

export function totalWaiting(groups: readonly { waiting?: readonly QueueLaunch[] }[]): number {
    return groups.reduce((total, group) => total + groupWaiting(group), 0);
}
