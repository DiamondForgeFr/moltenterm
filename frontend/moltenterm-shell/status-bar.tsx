// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The status bar: the focused pane's project, branch, local CI verdict and pull request on the left (FR-SHELL-010);
// the build of Moltenterm that runs as one badge on the right, next to the gold update button (FR-SHELL-008), and the
// sleep item: the sleep policy, the coffees and the blocks terminals asked for (FR-SHELL-023, #276). The badge opens the
// version history (FR-REL-004).

import { atoms, getApi } from "@/app/store/global";
import { makeORef, useWaveObjectValue } from "@/app/store/wos";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { cn, fireAndForget } from "@/util/util";
import { atom, Atom, useAtomValue } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { readBuildInfo, readRuntimeChannel } from "./build/current-build";
import { useLocale, useT } from "./i18n/i18n";
import { KeepAwakeStatusItem } from "./keepawake-cup";
import { MoltentermCicdView } from "./mission/cicd-view";
import { openMoltentermView } from "./open-view";
import { openWebLink } from "./open-web-link";
import { usePaneStatus, useWarmLinkedProject } from "./pane-status";
import { openProjectOverview } from "./project/project-tab";
import { ReleaseNotesHost } from "./releases/release-notes-host";
import { ReleaseNotesModel } from "./releases/release-notes-store";
import {
    makePaneView,
    makeStatusBarView,
    MoltentermDevChannelText,
    PaneBlockMeta,
    PaneView,
    StatusBarChannel,
    statusBarFolder,
    StatusBarView,
} from "./status-bar-model";
import { DominoLoader } from "./suite/suite";
import { ReleaseUpdateHost } from "./update/release-update-host";
import { GoldUpdateButton } from "./update/update-dialog";
import { folderIconSource, WorkspaceIcon } from "./workspace-icon";
import { WorkspaceIconSource, workspaceIconSource } from "./workspace-icon-model";
import { readWorkspaceProject } from "./workspace-project";
import { readWorktreeLink, statusBarMarker, TreeMarker, treeMarker } from "./worktree-model";
import { WorktreeChip } from "./worktree-ui";

const NoFocusedNode = atom(null) as Atom<{ data?: { blockId?: string } }>;

// Badges keep a fixed colour per channel, apart from the workspace accent: a gold or dev build must be recognisable
// in any workspace. A dev build is the everyday case of whoever works on MoltenTerm: a neutral pill (FR-SHELL-055).
export const ChannelClasses: Record<StatusBarChannel, string> = {
    dev: cn("border-line-strong bg-surface-3", MoltentermDevChannelText),
    local: "border-amber-500/60 text-amber-400",
    gold: "border-yellow-400/70 text-yellow-300",
    rc: "border-accent/60 text-accent",
    public: "border-border text-secondary",
};

export const ItemButton =
    "flex min-w-0 cursor-pointer items-center gap-1 rounded-6 px-1 hover:bg-hover hover:text-primary";

function FocusedBlockMeta({ blockId, onMeta }: { blockId: string; onMeta: (meta: PaneBlockMeta) => void }) {
    const [block] = useWaveObjectValue<Block>(makeORef("block", blockId));
    const view = block?.meta?.view;
    const connection = block?.meta?.connection;
    const cwd = block?.meta?.["cmd:cwd"];
    const worktree = readWorktreeLink(block?.meta);
    useEffect(() => {
        onMeta(block == null ? null : { view, connection, "cmd:cwd": cwd, "molten:worktree": worktree });
    }, [block == null, view, connection, cwd, worktree, onMeta]);
    return null;
}

// The workspace's own badge; the logo found in the folder only stands in when the workspace has none chosen.
function linkedIconSource(ws: Workspace, folderLogo: string): WorkspaceIconSource {
    const source = workspaceIconSource(ws);
    return source.logo ? source : { ...source, logo: folderLogo ?? "" };
}

function PaneSection({ pane, ws, tree }: { pane: PaneView; ws: Workspace; tree: TreeMarker }) {
    const t = useT();
    const openView = (view: string) => fireAndForget(() => openMoltentermView(view));
    return (
        <span className="flex min-w-0 items-center gap-2">
            <span className="flex min-w-0 items-center gap-1" data-tip={pane.projectTitle}>
                {pane.linked ? (
                    <WorkspaceIcon source={linkedIconSource(ws, pane.projectLogo)} className="text-11" />
                ) : (
                    <WorkspaceIcon source={folderIconSource(pane.projectLogo)} className="text-11" />
                )}
                <span className="truncate text-primary">{pane.projectName}</span>
            </span>
            <WorktreeChip marker={statusBarMarker(tree)} hideBranch={true} />
            {pane.branch ? (
                <button
                    type="button"
                    className={ItemButton}
                    data-tip={pane.branchTitle}
                    onClick={() => fireAndForget(openProjectOverview)}
                >
                    <i className="fa fa-solid fa-code-branch text-11" />
                    <span className="truncate">{pane.branch}</span>
                    {pane.ahead > 0 ? <span className="text-muted">↑{pane.ahead}</span> : null}
                    {pane.dirty ? <span className="text-warning">●</span> : null}
                </button>
            ) : null}
            {pane.ci ? (
                <button
                    type="button"
                    className={ItemButton}
                    data-tip={t("status.ci.title", { label: pane.ci.label })}
                    onClick={() => openView(MoltentermCicdView)}
                >
                    {pane.ci.status === "running" ? (
                        <DominoLoader className="text-accent" />
                    ) : (
                        <i className={cn("fa fa-solid text-11", pane.ci.iconClass)} />
                    )}
                    {pane.ci.label}
                </button>
            ) : null}
            {pane.pr ? (
                <button
                    type="button"
                    className={ItemButton}
                    data-tip={t(pane.pr.draft ? "status.pr.draft" : "status.pr.open", { title: pane.pr.title })}
                    onClick={() => fireAndForget(() => openWebLink(pane.pr.url))}
                >
                    <i className="fa fa-solid fa-code-pull-request text-11" />#{pane.pr.number}
                </button>
            ) : null}
        </span>
    );
}

// The build that runs, as the status bar and the workspace sidebar (#1183) show it.
export function useStatusBarView(): StatusBarView {
    const locale = useLocale();
    return useMemo(() => {
        const api = getApi();
        return makeStatusBarView(readBuildInfo(), {
            isDev: api.getIsDev(),
            runtimeChannel: readRuntimeChannel(),
            version: api.getAboutModalDetails()?.version ?? "",
        });
    }, [locale]);
}

export type FocusedPane = {
    ws: Workspace;
    pane: PaneView;
    tree: TreeMarker;
    // Rendered by the caller: it reads the focused block's meta.
    probe: React.ReactNode;
};

// The focused pane's project, branch, CI and pull request (FR-SHELL-010), for the status bar and the sidebar's branch
// line (#1183).
export function useFocusedPane(): FocusedPane {
    const ws = useAtomValue(atoms.workspace);
    const focusedAtom = useMemo(() => getLayoutModelForStaticTab()?.focusedNode ?? NoFocusedNode, []);
    const focused = useAtomValue(focusedAtom);
    const blockId = focused?.data?.blockId;
    const [meta, setMeta] = useState<PaneBlockMeta>(null);
    useEffect(() => {
        if (!blockId) {
            setMeta(null);
        }
    }, [blockId]);
    const { folder, fromPane } = statusBarFolder(meta, ws);
    const link = fromPane ? (meta?.["molten:worktree"] ?? "") : "";
    const state = usePaneStatus(folder, fromPane ? blockId : null, link);
    useWarmLinkedProject(readWorkspaceProject(ws).repo);
    return {
        ws,
        pane: folder ? makePaneView(folder, state, ws) : null,
        tree: fromPane ? treeMarker(state, link) : null,
        probe: blockId ? <FocusedBlockMeta key={blockId} blockId={blockId} onMeta={setMeta} /> : null,
    };
}

export function StatusBar() {
    const t = useT();
    const view = useStatusBarView();
    const { ws, pane, tree, probe } = useFocusedPane();
    return (
        <footer className="molten-status-bar flex h-[24px] shrink-0 items-center gap-3 border-t border-border px-3 text-12 text-secondary tabular-nums select-none">
            {probe}
            {pane ? <PaneSection pane={pane} ws={ws} tree={tree} /> : null}
            <span className="ml-auto flex shrink-0 items-center gap-3">
                <KeepAwakeStatusItem />
                <GoldUpdateButton />
                <ReleaseUpdateHost />
                <button
                    type="button"
                    data-tip={`${view.tooltip}\n\n${t("status.build.releaseNotes")}`}
                    aria-label={t("status.build.badgeLabel", { badge: view.badge })}
                    data-testid="build-badge"
                    onClick={() => ReleaseNotesModel.getInstance().open()}
                    className={cn(
                        "inline-flex h-5 cursor-pointer items-center rounded-6 border px-2 text-11 font-medium hover:bg-hover",
                        ChannelClasses[view.channel]
                    )}
                >
                    {view.badge}
                </button>
            </span>
            <ReleaseNotesHost />
        </footer>
    );
}
