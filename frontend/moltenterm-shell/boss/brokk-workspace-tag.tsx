// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The workspace of a row in Brokk's panels (FR-BOSS-009, AC19, #2032): Brokk is not scoped to a workspace, so every row
// names its own and leads to it. The label is the notification centre's (notification-workspace.ts), and the chip that
// draws it is the notification centre's too (WorkspaceChip, dot).

import { getApi } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { WorkspaceLabel, workspaceLabel } from "../notification-workspace";
import { showProjectTab } from "../project/project-tab";
import { readWorkspaceProject } from "../workspace-project";

// The workspace a project folder belongs to: the one whose project it is. A pull request names a folder, not a workspace.
export function workspaceIdForDir(workspaces: Map<string, Workspace>, dir: string): string {
    if (!dir) {
        return "";
    }
    const wanted = dir.replace(/[/\\]+$/, "");
    for (const [id, workspace] of workspaces ?? []) {
        if (readWorkspaceProject(workspace).dir.replace(/[/\\]+$/, "") === wanted) {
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
    return workspaceLabel(id, workspaces, currentId, tabId);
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
