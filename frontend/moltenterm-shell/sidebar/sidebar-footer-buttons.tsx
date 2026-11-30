// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The buttons at the foot of the sidebar: the library (FR-SHELL-088) and the create menu (FR-SHELL-107).

import { atoms, globalStore } from "@/app/store/global";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { AppsFloatingWindow } from "@/app/workspace/widgets";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useRef, useState } from "react";
import { useContextOf } from "../contexts/context-store";
import { useT } from "../i18n/i18n";
import { currentNewViewChoices, openNewView } from "../newview/new-view";
import { runPaletteEntry } from "../palette/palette-actions";
import { useReviewsRailWatch } from "../reviews/reviews-client";
import { libraryDot } from "../sessions/sessions-model";
import { DurableSessions } from "../sessions/sessions-store";
import { openAddAccount, openTerminalOnAccount } from "../settings/agent-accounts-actions";
import { newTerminalAccountItems } from "../settings/agent-accounts-menu";
import { multiAccountAgents, spaceAccountIds } from "../settings/agent-accounts-model";
import { AccountSignIn } from "../settings/agent-accounts-signin";
import { useAgentAccounts } from "../settings/agent-accounts-store";
import { acceleratorById } from "../shortcuts/format";
import { MoltenButton } from "../suite/button";
import { CountBadge } from "../suite/labels";
import { colourStops } from "../workspace-colour";
import { workspaceShownName } from "../workspace-default-name";
import { readWorkspaceProject } from "../workspace-project";
import { agentCommandOf, plusMenuItems } from "./plus-menu-model";
import { OtherProjectsWatch, useWorkspacePrStatesWatch } from "./pr-counts";
import { freshColour } from "./sidebar-create-model";
import { SidebarGlyph } from "./sidebar-icons";
import { SidebarModel } from "./sidebar-store";
import { showMenuUnder } from "./sidebar-workspace-menus";
import type { SidebarWorkspaces } from "./sidebar-workspaces";
import { SidebarEnv } from "./view-actions";

// The library (FR-SHELL-088): the button opens it over the window. The button stays mounted with the sidebar, so it
// keeps the Pilotage refresh the PR counts rely on (#1189), and anchors the apps window the library's Panels opens.
export function LibraryButton() {
    const t = useT();
    const env = useWaveEnv<SidebarEnv>();
    const model = SidebarModel.getInstance();
    const fullConfig = useAtomValue(env.atoms.fullConfigAtom);
    const hasConfigErrors = useAtomValue(env.atoms.hasConfigErrors);
    const workspace = useAtomValue(atoms.workspace);
    const sessions = useAtomValue(DurableSessions.getInstance().badgeAtom);
    const open = useAtomValue(model.libraryAtom) != null;
    const appsOpen = useAtomValue(model.appsOpenAtom);
    useReviewsRailWatch(readWorkspaceProject(workspace).repo);
    useWorkspacePrStatesWatch(readWorkspaceProject(workspace).repo);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const showApps = env.isDev() || (fullConfig?.settings?.["feature:waveappbuilder"] ?? false);
    const dot = libraryDot(sessions, hasConfigErrors);
    const label = sessions.count > 0 ? `${t("sidebar.library.label")} · ${sessions.label}` : t("sidebar.library.label");
    return (
        <>
            <MoltenButton
                ref={buttonRef}
                type="button"
                variant="icon"
                className="relative h-7 w-7"
                aria-label={label}
                data-tip={label}
                aria-haspopup="dialog"
                aria-expanded={open}
                data-testid="sidebar-library"
                onClick={() => (open ? model.closeLibrary() : model.openLibrary())}
            >
                <SidebarGlyph name="lib" />
                {dot != null ? (
                    <CountBadge
                        state={dot === "waiting" ? "waiting" : "blocked"}
                        dot
                        className="top-1 right-1"
                        aria-hidden
                    />
                ) : null}
            </MoltenButton>
            {showApps && buttonRef.current != null ? (
                <AppsFloatingWindow
                    isOpen={appsOpen}
                    onClose={() => globalStore.set(model.appsOpenAtom, false)}
                    referenceElement={buttonRef.current}
                    placement="right-end"
                />
            ) : null}
            <OtherProjectsWatch />
        </>
    );
}

// The new-workspace page, in a colour no workspace of the row uses yet.
export function startCreateWorkspace(workspaces: SidebarWorkspaces) {
    const used = workspaces.entries.map((e) => colourStops(e.color)[0] ?? "");
    SidebarModel.getInstance().startCreate(freshColour(used, workspaces.entries.length));
}

// The create menu (FR-SHELL-107): a panel in this view, a view or a project in the workspace (the tab bar's +), and a
// new workspace (the rail's +, now the sidebar's new-workspace page, FR-SHELL-082).
export function PlusButton({ workspaces }: { workspaces: SidebarWorkspaces }) {
    const t = useT();
    const ws = useAtomValue(atoms.workspace);
    const accounts = useAgentAccounts();
    const context = useContextOf(ws);
    const [open, setOpen] = useState(false);
    const label = t("sidebar.plus.label");
    const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        const choices = currentNewViewChoices();
        const items = plusMenuItems(
            {
                workspace: workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace"),
                choices,
                // New terminals on a chosen account (#2688): only once an agent has two accounts.
                terminalAccounts: newTerminalAccountItems({
                    list: accounts,
                    agents: multiAccountAgents(accounts),
                    spaceAccounts: spaceAccountIds(accounts, ws?.meta, context?.accounts),
                    open: (agent, account) => openTerminalOnAccount(agent, account, agentCommandOf(choices, agent.id)),
                    actions: {
                        signIn: (account) => fireAndForget(() => AccountSignIn.getInstance().start(account)),
                        add: (agentId) => openAddAccount(agentId),
                    },
                    t,
                }),
                onOpenHere: (entry) =>
                    fireAndForget(() => runPaletteEntry(entry.run, { placement: "new", blockId: null })),
                onNewView: () => openNewView(),
                newViewKeys: acceleratorById("new-tab"),
                onAddProject: () => SidebarModel.getInstance().openProjectPage(),
                onNewWorkspace: () => startCreateWorkspace(workspaces),
            },
            t
        );
        setOpen(true);
        showMenuUnder(e.currentTarget, items, () => setOpen(false));
    };
    return (
        <MoltenButton
            type="button"
            variant="icon"
            className="relative h-7 w-7 mt-sb-plus"
            aria-label={label}
            data-tip={label}
            aria-expanded={open}
            data-testid="sidebar-plus"
            onClick={onClick}
        >
            <SidebarGlyph name="plus" />
        </MoltenButton>
    );
}
