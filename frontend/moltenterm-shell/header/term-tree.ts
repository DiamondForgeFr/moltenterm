// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where a terminal works: its folder, project, branch, checks and pull request, from the status bar's probe (DS-SHELL-010),
// one call shared by everything that shows it, the header of a terminal and, since the bar of an agent holds none of it
// (#3159), the agent's companion.

import { atoms } from "@/app/store/global";
import { getWaveObjectAtom, makeORef } from "@/app/store/wos";
import { isLocalConnName, NullAtom } from "@/util/util";
import { type Atom, useAtomValue } from "jotai";
import { usePaneStatus } from "../pane-status";
import { blockFolder, makePaneView, type PaneView } from "../status-bar-model";
import { readWorktreeDismissed, readWorktreeLink, type TreeMarker, treeMarker, worktreeOffer } from "../worktree-model";
import { type HeaderContextPart, termContextParts } from "./header-model";

const NullBlockAtom = NullAtom as Atom<Block>;

export type TermTree = {
    folder: string;
    pane: PaneView;
    marker: TreeMarker;
    // The worktree the terminal entered and may be linked to, "" when there is none to offer.
    offer: string;
};

export function useTermTree(blockId: string): TermTree {
    const block = useAtomValue(blockId ? getWaveObjectAtom<Block>(makeORef("block", blockId)) : NullBlockAtom);
    const ws = useAtomValue(atoms.workspace);
    const meta = blockId ? block?.meta : null;
    const folder = blockFolder({ view: meta?.view, connection: meta?.connection, "cmd:cwd": meta?.["cmd:cwd"] });
    const link = readWorktreeLink(meta);
    const local = meta?.view === "term" && isLocalConnName(meta?.connection);
    const probeDir = folder || (local && link.startsWith("/") ? link : "");
    const state = usePaneStatus(probeDir, folder ? blockId : null, link);
    return {
        folder: probeDir,
        pane: probeDir ? makePaneView(probeDir, state, ws) : null,
        marker: probeDir ? treeMarker(state, link) : null,
        offer: local && probeDir ? worktreeOffer(state, link, readWorktreeDismissed(meta)) : "",
    };
}

export function treeParts(tree: TermTree): HeaderContextPart[] {
    if (tree?.pane == null) {
        return [];
    }
    return termContextParts({
        folder: tree.folder,
        projectName: tree.pane.projectName,
        projectTitle: tree.pane.projectTitle,
        branch: tree.pane.branch,
        branchTitle: tree.pane.branchTitle,
        marker: tree.marker,
        sha: tree.pane.sha,
        ahead: tree.pane.ahead,
        behind: tree.pane.behind,
        upstream: tree.pane.upstream,
        detached: tree.pane.detached,
        detachedBranch: tree.pane.detachedBranch,
        dirty: tree.pane.dirty,
        ci: tree.pane.ci,
        pr: tree.pane.pr,
    });
}
