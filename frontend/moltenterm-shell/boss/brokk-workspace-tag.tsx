// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The workspace of a row in Brokk's panels (FR-BOSS-009, AC19, #2032): Brokk is not scoped to a workspace, so every row
// names its own and leads to it. The label is the notification centre's (notification-workspace.ts), and the chip that
// draws it is the notification centre's too (WorkspaceChip, dot).

import { getApi } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { WorkspaceLabel, workspaceLabel } from "../notification-workspace";
import { showProjectTab } from "../project/project-tab";
import { projectLabel, projectRepoDir, readProjects, type WorkspaceProjectEntry } from "../sidebar/workspace-projects";
import { readWorkspaceProject } from "../workspace-project";

function trimmed(dir: string): string {
    return (dir ?? "").replace(/[/\\]+$/, "");
}

// The project of a workspace that works in this folder: its own, or its repository inside it.
function projectOfDir(workspace: Workspace, wanted: string): WorkspaceProjectEntry {
    return readProjects(workspace).find((p) => trimmed(p.dir) === wanted || trimmed(projectRepoDir(p)) === wanted);
}

// The workspace a project folder belongs to: the one whose project it is. A pull request names a folder, not a workspace,
// and Brokk's cards cover every project of every workspace (FR-BOSS-013): a workspace's first project, then any other of
// its projects, then the repository a project works on.
export function workspaceIdForDir(workspaces: Map<string, Workspace>, dir: string): string {
    if (!dir) {
        return "";
    }
    const wanted = trimmed(dir);
    for (const [id, workspace] of workspaces ?? []) {
        if (readWorkspaceProject(workspace).dir.replace(/[/\\]+$/, "") === wanted) {
            return id;
        }
    }
    for (const [id, workspace] of workspaces ?? []) {
        if (projectOfDir(workspace, wanted) != null) {
            return id;
        }
    }
    return "";
}

export function labelOfRow(
    workspaces: Map<string, Workspace>,
    currentId: string,
    row: { workspaceid?: string; dir?: string },
    tabId?: string
): WorkspaceLabel {
    const id = row.workspaceid || workspaceIdForDir(workspaces, row.dir ?? "");
    const label = workspaceLabel(id, workspaces, currentId, tabId);
    if (label == null || label.missing || row.workspaceid || !row.dir) {
        return label;
    }
    // A pull request of a workspace's other project names that project, not the workspace's first.
    const workspace = workspaces.get(id);
    const owner = readProjects(workspace).length > 1 ? projectOfDir(workspace, trimmed(row.dir)) : null;
    return owner == null ? label : { ...label, project: projectLabel(owner) };
}

// Leads to the workspace: another one is switched to, the current one shows its project tab.
export function goToWorkspace(label: WorkspaceLabel): void {
    if (label == null || label.missing) {
        return;
    }
    if (!label.current) {
        getApi().switchWorkspace(label.id);
        return;
    }
    fireAndForget(() => showProjectTab(label.id));
}
