// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The workspaces the sidebar shows: the entries read from the window and the copy cached for the next start.

import { atoms } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { contextIdOf, entriesOfContext } from "../contexts/context-model";
import { useContexts } from "../contexts/context-store";
import { makeWorkspaceRailEntries, WorkspaceRailEntry, WorkspaceRailSource } from "../workspace-rail-model";
import { readWorkspaceSources, subscribeWorkspaceSources } from "../workspace-sources";

// The last list read, shared by the window's tab views: a tab view that opens on a switch draws the whole row at once
// instead of its own dot alone until wavesrv answers (FR-SHELL-082).
const DotsCacheKey = "moltenterm:sidebar-dots";

function readCachedSources(): WorkspaceRailSource[] {
    try {
        const list = JSON.parse(window.localStorage.getItem(DotsCacheKey) ?? "[]");
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function writeCachedSources(sources: WorkspaceRailSource[]) {
    const slim = sources.map((s) => ({
        windowId: s.windowId,
        workspace: {
            oid: s.workspace?.oid,
            name: s.workspace?.name,
            icon: s.workspace?.icon,
            color: s.workspace?.color,
        },
    }));
    try {
        window.localStorage.setItem(DotsCacheKey, JSON.stringify(slim));
    } catch {
        // Without storage a new tab view fills its row once wavesrv answers.
    }
}

function useWorkspaceEntries(): WorkspaceRailEntry[] {
    const active = useAtomValue(atoms.workspace);
    const contexts = useContexts();
    const [sources, setSources] = useState<WorkspaceRailSource[]>(readCachedSources);
    // The page reads the workspaces once for the sidebar, Brokk's scope and the switch keys (workspace-sources.ts).
    useEffect(
        () =>
            subscribeWorkspaceSources((loaded) => {
                writeCachedSources(loaded);
                setSources(loaded);
            }),
        []
    );
    // The name, icon or colour of the workspace on screen sends no event: read again, but not on mount, where the
    // subscription has just asked.
    const mounted = useRef(false);
    useEffect(() => {
        if (!mounted.current) {
            mounted.current = true;
            return;
        }
        fireAndForget(async () => {
            await readWorkspaceSources({ fresh: true });
        });
    }, [active?.oid, active?.name, active?.icon, active?.color]);
    return makeWorkspaceRailEntries(sources, active, contexts);
}

// The workspaces the dots show: the saved ones of the window's context in rail order (FR-SHELL-158). all is every
// workspace of every context, for what is not about the switcher (the caches kept per workspace, the library).
export type SidebarWorkspaces = {
    entries: WorkspaceRailEntry[];
    savedIds: string[];
    all: WorkspaceRailEntry[];
    // The context of the workspace on screen.
    contextId: string;
};

export function useSidebarWorkspaces(): SidebarWorkspaces {
    const all = useWorkspaceEntries();
    const active = useAtomValue(atoms.workspace);
    const contexts = useContexts();
    const contextId = contextIdOf(contexts, active?.meta);
    const entries = entriesOfContext(all, contextId);
    const savedKey = entries
        .filter((e) => e.saved)
        .map((e) => e.id)
        .join(" ");
    const savedIds = useMemo(() => (savedKey ? savedKey.split(" ") : []), [savedKey]);
    return { entries, savedIds, all, contextId };
}
