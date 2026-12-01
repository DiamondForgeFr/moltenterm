// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The options MoltenTerm's own widgets declare in their command panel (FR-SHELL-049, DS-SHELL-090): where each lives
// (block meta for This panel, settings for All <kind>) and the pure rules the views apply. Kept apart from the views
// and the providers, so both read the same keys and the rules are tested without a window.

import { cicdTarget } from "./mission/cicd-tabs";
import type { DurableSession } from "./sessions/sessions-model";
import { checkPathInside } from "./workspace-project";

// Line map: the window (This panel over the project's remembered one) and its animation.
export const LineMapDaysMetaKey = "linemap:days";
export const LineMapAnimationKey = "linemap:animation";

// CI/CD: the runs the panel shows (its tab). A value saved before #2699 (local, remote, cd) lands on the tab that holds what
// that one held, through the panel's tab model (mission/cicd-tabs.ts).
export const CicdRunsKey = "cicd:runs";
export const CicdRunsChoices = [
    { value: "live", label: "Live", icon: "bolt" },
    { value: "history", label: "History", icon: "clock-rotate-left" },
    { value: "builds", label: "Builds and releases", icon: "cubes" },
] as const;
export type CicdRuns = (typeof CicdRunsChoices)[number]["value"];
export const CicdRunsDefault: CicdRuns = "live";

export function cicdRuns(value: unknown): CicdRuns {
    const { tab } = cicdTarget(value);
    return CicdRunsChoices.some((c) => c.value === tab) ? (tab as CicdRuns) : CicdRunsDefault;
}

// Project: the branches its line map draws.
export const ProjectBranchesMetaKey = "project:branches";
export const ProjectBranchesChoices = [
    { value: "all", label: "All" },
    { value: "open", label: "Open" },
    { value: "merged", label: "Merged" },
] as const;
export type ProjectBranches = (typeof ProjectBranchesChoices)[number]["value"];
export const ProjectBranchesDefault: ProjectBranches = "all";

export function projectBranches(value: unknown): ProjectBranches {
    return ProjectBranchesChoices.some((c) => c.value === value) ? (value as ProjectBranches) : ProjectBranchesDefault;
}

export function filterBranches<T extends { state: "merged" | "open" }>(branches: T[], filter: unknown): T[] {
    const f = projectBranches(filter);
    if (f === "all") {
        return branches;
    }
    return (branches ?? []).filter((b) => b.state === f);
}

// Sessions: what the list shows, by agent, folder and state.
export const SessionsAgentMetaKey = "sessions:agent";
export const SessionsFolderMetaKey = "sessions:folder";
export const SessionsStateMetaKey = "sessions:state";

const SessionsAgentBase = ["all", "agents", "shells"];

// The agents come from the adapter registry (#1460), not from a fixed list: an agent added there shows up here.
export function sessionsAgentChoices(agents: { id: string; name: string }[]): { value: string; label: string }[] {
    return [
        { value: "all", label: "Any" },
        { value: "agents", label: "Agents only" },
        ...(agents ?? []).map((a) => ({ value: a.id, label: a.name })),
        { value: "shells", label: "Shells only" },
    ];
}

function pickAgent(value: unknown, knownAgents: readonly string[]): string {
    if (typeof value !== "string") {
        return "all";
    }
    return SessionsAgentBase.includes(value) || (knownAgents ?? []).includes(value) ? value : "all";
}
export const SessionsFolderChoices = [
    { value: "all", label: "Any" },
    { value: "workspace", label: "This workspace's folder" },
] as const;
export const SessionsStateChoices = [
    { value: "all", label: "Any" },
    { value: "waiting", label: "Waiting" },
    { value: "working", label: "Working" },
    { value: "idle", label: "Idle" },
    { value: "hidden", label: "Not in a pane" },
] as const;

export type SessionsFilters = { agent?: unknown; folder?: unknown; state?: unknown };

function pick<T extends readonly { value: string }[]>(choices: T, value: unknown): T[number]["value"] {
    return choices.some((c) => c.value === value) ? (value as T[number]["value"]) : "all";
}

export function sessionsFiltered(filters: SessionsFilters, knownAgents: readonly string[] = []): boolean {
    return (
        pickAgent(filters?.agent, knownAgents) !== "all" ||
        pick(SessionsFolderChoices, filters?.folder) !== "all" ||
        pick(SessionsStateChoices, filters?.state) !== "all"
    );
}

// The workspace's folder decides the folder filter; a remote session's folder is on another machine, so it never
// counts as inside a local folder.
export function filterSessions(
    sessions: DurableSession[],
    filters: SessionsFilters,
    workspaceFolder: string,
    knownAgents: readonly string[] = []
): DurableSession[] {
    const agent = pickAgent(filters?.agent, knownAgents);
    const folder = pick(SessionsFolderChoices, filters?.folder);
    const state = pick(SessionsStateChoices, filters?.state);
    return (sessions ?? []).filter((s) => {
        if (agent === "agents" && !s.agent) {
            return false;
        }
        if (agent === "shells" && s.agent) {
            return false;
        }
        if (!SessionsAgentBase.includes(agent) && s.agent !== agent) {
            return false;
        }
        if (folder === "workspace" && (s.connection || !checkPathInside(s.folder, workspaceFolder))) {
            return false;
        }
        if (state === "hidden") {
            return !s.shown;
        }
        if (state !== "all" && (!s.agent || (s.agentstate || "idle") !== state)) {
            return false;
        }
        return true;
    });
}
