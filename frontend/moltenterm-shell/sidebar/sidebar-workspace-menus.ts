// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The menus of the sidebar's workspaces and projects: what a workspace's dot, its header and the plus button
// open.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { atoms, getSettingsKeyAtom, globalStore } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useT } from "../i18n/i18n";
import { AutomaticSetting, coffeeSupported } from "../keepawake-model";
import { usePlatform } from "../keepawake-ui";
import { openProjectTab } from "../project/project-tab";
import { openSettingsKey } from "../settings/settings-open";
import { workspaceShownName } from "../workspace-default-name";
import { openProjectSheet, openWorkspaceEditor } from "../workspace-edit";
import { readWorkspaceProject } from "../workspace-project";
import { WorkspaceRailEntry } from "../workspace-rail-model";
import { askDeleteWorkspace, askResetWorkspace } from "../workspace-reset";
import { canCloseWorkspace, lastWorkspaceReason } from "../workspace-reset-model";
import { activityText, ProjectActivity } from "./project-activity";
import { SidebarModel } from "./sidebar-store";
import type { SidebarWorkspaces } from "./sidebar-workspaces";
import { opensWorkspaceMenu, workspaceMenuItems } from "./workspace-menu-model";
import { currentProjectId, projectChipLabel, projectLabel, readProjects } from "./workspace-projects";
import { switchWorkspaceProject } from "./workspace-projects-store";

// A native menu placed under its button, as a click from the keyboard would have none.
export function showMenuUnder(anchor: HTMLElement, items: ContextMenuItem[], onClose?: () => void) {
    const rect = anchor.getBoundingClientRect();
    const event = {
        clientX: rect.left,
        clientY: rect.bottom + 4,
        target: anchor,
        stopPropagation: () => {},
        preventDefault: () => {},
    } as unknown as React.MouseEvent;
    ContextMenuModel.getInstance().showContextMenu(items, event, { onClose });
}

function runProjectCall(call: () => Promise<void>) {
    fireAndForget(async () => {
        try {
            await call();
        } catch (err) {
            console.log("sidebar workspace projects:", err);
        }
    });
}

// The project menu of the header (FR-SHELL-087): switch the current project, add one, and what the current one means.
// It replaces the rail's visual-only "Group with…" (FR-MC-032).
export function projectMenuItems(
    ws: Workspace,
    t: (key: string, vars?: Record<string, any>) => string,
    activity: ProjectActivity[]
): ContextMenuItem[] {
    const name = workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace");
    const projects = readProjects(ws);
    const current = currentProjectId(ws);
    const items: ContextMenuItem[] = [{ label: t("sidebar.project.menuTitle", { name }), type: "header" }];
    for (const project of projects) {
        const own = activity.find((a) => a.project.id === project.id);
        items.push({
            label: projectChipLabel(project),
            type: "checkbox",
            checked: project.id === current,
            // The menu's note, where it applies: the current project is where new agents start; another project's
            // agents are said here, as its views are out of sight (#1760).
            sublabel:
                project.id === current ? t("sidebar.project.currentNote") : own ? activityText(own.counts) : undefined,
            click: () => runProjectCall(() => switchWorkspaceProject(project.id)),
        });
    }
    items.push({ type: "separator" });
    items.push({
        label: t("sidebar.project.addMenu"),
        sublabel: t("sidebar.project.addNote"),
        click: () => SidebarModel.getInstance().openProjectPage(),
    });
    const own = projects.find((p) => p.id === current);
    if (own != null) {
        items.push({
            label: t("sidebar.project.editMenu", { project: projectLabel(own) }),
            click: () => openProjectSheet(own.id),
        });
    }
    return items;
}

// The link to Preferences › Energy (#1332), whether Automatic is on as its sub-label, where the computer supports it.
function keepAwakeItem(platform: string, t: (key: string, vars?: Record<string, any>) => string): ContextMenuItem {
    if (!coffeeSupported(platform)) {
        return undefined;
    }
    const automatic = globalStore.get(getSettingsKeyAtom(AutomaticSetting)) === true;
    return {
        label: t("sidebar.workspaceMenu.keepAwake"),
        sublabel: t("keepawake.cupAutomatic", { state: t(automatic ? "keepawake.on" : "keepawake.off") }),
        icon: "mug-hot",
        click: () => fireAndForget(() => openSettingsKey("general", AutomaticSetting)),
    };
}

// The workspace menu of the header's ⋯, a dot and the sidebar's background (FR-SHELL-107): the same entries
// everywhere, its projects listed when the workspace is the one on screen.
export function workspaceMenuFor(
    entry: { id: string; name: string; active: boolean },
    entries: WorkspaceRailEntry[],
    anchor: HTMLElement,
    platform: string,
    t: (key: string, vars?: Record<string, any>) => string
): ContextMenuItem[] {
    const ws = entry.active ? globalStore.get(atoms.workspace) : null;
    const current = ws != null ? currentProjectId(ws) : null;
    return workspaceMenuItems(
        {
            name: entry.name,
            onEdit: () => openWorkspaceEditor(entry.id, anchor),
            keepAwake: keepAwakeItem(platform, t),
            onManage: () => SidebarModel.getInstance().openLibrary(),
            projects:
                ws != null
                    ? {
                          list: readProjects(ws).map((project) => ({
                              id: project.id,
                              label: projectChipLabel(project),
                              current: project.id === current,
                              onSwitch: () => runProjectCall(() => switchWorkspaceProject(project.id)),
                          })),
                          onAdd: () => SidebarModel.getInstance().openProjectPage(),
                          onProjectTab: readWorkspaceProject(ws).dir ? () => fireAndForget(openProjectTab) : undefined,
                      }
                    : undefined,
            onReset: () => askResetWorkspace(entry.id),
            remove: {
                enabled: canCloseWorkspace(entries, entry.id),
                reason: lastWorkspaceReason(),
                onDelete: () => askDeleteWorkspace(entry.id),
            },
        },
        t
    );
}

// The workspace menu of the background and of the name (FR-SHELL-079, #1252): the header's ⋯ menu (FR-SHELL-107).
export function useWorkspaceMenu(workspaces: SidebarWorkspaces) {
    const t = useT();
    const platform = usePlatform();
    const ws = useAtomValue(atoms.workspace);
    return (e: React.MouseEvent<HTMLElement>) => {
        if (!opensWorkspaceMenu(e.target as Element, e.defaultPrevented)) {
            return;
        }
        const entry = {
            id: ws?.oid,
            name: workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace"),
            active: true,
        };
        const items = workspaceMenuFor(entry, workspaces.entries, e.currentTarget, platform, t);
        ContextMenuModel.getInstance().showContextMenu(items, e);
    };
}
