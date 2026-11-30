// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The workspace header of the sidebar: the workspace's name and project menu, with a dot for each other project
// whose agents are at work.

import { atoms } from "@/app/store/global";
import { getObjectValue, makeORef } from "@/app/store/wos";
import { useAtomValue } from "jotai";
import { useMemo, useRef, useState } from "react";
import { agentStateMark } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { useT } from "../i18n/i18n";
import { usePlatform } from "../keepawake-ui";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { workspaceShownName } from "../workspace-default-name";
import { openWorkspaceEditor } from "../workspace-edit";
import { WorkspaceIcon } from "../workspace-icon";
import { workspaceIconSource } from "../workspace-icon-model";
import { useFoundLogos } from "./header-logo";
import { activityText, otherProjectsActivity, ProjectActivity, topActivityState } from "./project-activity";
import { useProjectFollowToast } from "./project-follow";
import { headerIcon } from "./sidebar-header-model";
import { SidebarGlyph } from "./sidebar-icons";
import { projectMenuItems, showMenuUnder, workspaceMenuFor } from "./sidebar-workspace-menus";
import type { SidebarWorkspaces } from "./sidebar-workspaces";
import { currentProject, projectLabel, readProjects } from "./workspace-projects";

// One dot per other project whose agents are at work, waiting or failed, in the colour of the most urgent state: the
// views of a project out of sight are not on screen, its agents still count (#1760).
function ProjectActivityDots({ activity, title }: { activity: ProjectActivity[]; title: string }) {
    return (
        <span
            className="inline-flex shrink-0 items-center gap-[3px]"
            role="img"
            aria-label={title}
            data-testid="sidebar-project-activity"
        >
            {activity.map((a) => {
                const state = topActivityState(a.counts);
                return (
                    <span key={a.project.id} className="inline-flex" data-state={state} data-project={a.project.id}>
                        <StateMark kind={agentStateMark(state)} />
                    </span>
                );
            })}
        </span>
    );
}

export function WorkspaceHeader({ workspaces }: { workspaces: SidebarWorkspaces }) {
    const t = useT();
    const platform = usePlatform();
    const ws = useAtomValue(atoms.workspace);
    const [menuOpen, setMenuOpen] = useState(false);
    const moreRef = useRef<HTMLButtonElement>(null);
    const entry = workspaces.entries.find((e) => e.id === ws?.oid);
    const name = workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace");
    const [projectMenuOpen, setProjectMenuOpen] = useState(false);
    // A lone project without a type shows nothing: its folder's name would mostly repeat the product's.
    const projects = readProjects(ws);
    const current = currentProject(ws);
    const type = projects.length > 1 ? projectLabel(current) : (current?.type ?? "");
    useProjectFollowToast(ws, projects.length > 1 ? (current?.id ?? "") : "");
    const foundLogos = useFoundLogos(projects.length > 1 ? (current?.dir ?? "") : "");
    const icon = headerIcon(ws, foundLogos);
    const agentStates = useAtomValue(AgentStates.getInstance().dataAtom);
    const activity = useMemo(
        () =>
            otherProjectsActivity(
                ws,
                projects,
                Object.values(agentStates?.states ?? {}),
                (blockId) => getObjectValue<Block>(makeORef("block", blockId))?.meta?.["cmd:cwd"] ?? ""
            ),
        [ws, agentStates]
    );
    const activityTitle = activity
        .map((a) =>
            t("sidebar.project.activityLine", { project: projectLabel(a.project), activity: activityText(a.counts) })
        )
        .join("\n");
    const openProjectMenu = (anchor: HTMLElement) => {
        setProjectMenuOpen(true);
        showMenuUnder(anchor, projectMenuItems(ws, t, activity), () => setProjectMenuOpen(false));
    };
    const openMenu = (anchor: HTMLElement) => {
        if (entry == null || !entry.saved) {
            openWorkspaceEditor(ws?.oid, anchor);
            return;
        }
        setMenuOpen(true);
        showMenuUnder(anchor, workspaceMenuFor(entry, workspaces.entries, anchor, platform, t), () =>
            setMenuOpen(false)
        );
    };
    return (
        <div className="mt-sb-hdr flex shrink-0 items-center gap-1.5 px-0.5 pt-1.5" data-testid="sidebar-header">
            <span className="mt-sb-place-bar" data-testid="sidebar-place-bar" aria-hidden />
            {icon.kind === "logo" ? (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center" data-testid="sidebar-project-logo">
                    <WorkspaceIcon source={{ icon: "", color: "", image: "", logo: icon.logo }} className="h-4 w-4" />
                </span>
            ) : icon.kind === "workspace" ? (
                <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center"
                    data-testid="sidebar-workspace-icon"
                >
                    <WorkspaceIcon source={{ ...workspaceIconSource(ws), logo: "" }} className="h-4 w-4" />
                </span>
            ) : null}
            <span
                className="max-w-[60%] shrink-0 truncate text-12 font-semibold tracking-[0.08em] text-primary uppercase"
                data-tip={name}
                data-testid="sidebar-workspace-name"
            >
                {name}
            </span>
            {type ? (
                <button
                    type="button"
                    className="mt-sb-type inline-flex h-[22px] min-w-0 shrink cursor-pointer items-center gap-[3px] overflow-hidden rounded-6 px-1.5 text-12 whitespace-nowrap text-muted transition-colors duration-120 ease-mt"
                    data-tip={
                        (projects.length > 1
                            ? t("sidebar.project.typeTitleMany", { type, count: projects.length })
                            : t("sidebar.project.typeTitleOne", { type })) + (activityTitle ? `\n${activityTitle}` : "")
                    }
                    aria-haspopup="menu"
                    aria-expanded={projectMenuOpen}
                    data-testid="sidebar-project-type"
                    onClick={(e) => openProjectMenu(e.currentTarget)}
                >
                    <span className="truncate">{type}</span>
                    {activity.length > 0 ? <ProjectActivityDots activity={activity} title={activityTitle} /> : null}
                    <SidebarGlyph name="chev" size={11} />
                </button>
            ) : null}
            <MoltenButton
                ref={moreRef}
                type="button"
                variant="icon"
                className="mt-sb-hover-ctl ml-auto"
                aria-label={t("sidebar.header.menu", { name })}
                data-tip={t("sidebar.header.menu", { name })}
                aria-expanded={menuOpen}
                data-testid="sidebar-workspace-menu"
                onClick={(e) => openMenu(e.currentTarget)}
            >
                <SidebarGlyph name="more" />
            </MoltenButton>
        </div>
    );
}
