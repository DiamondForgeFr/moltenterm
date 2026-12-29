// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where a row of Brokk's is, against the window's context (FR-BOSS-013, FR-SHELL-158, #2927). He is omniscient: in every
// window his rows To handle, his Notifications, his visits, his badge and his counts cover every context, workspace and
// project, so no row is left out here (#2476 left the other contexts' out). The window's context only orders them: at the
// same priority the rows of the window's own context come first. A row that names no workspace (a download, an update,
// the plan usage) is the app's, and counts as the window's own. These are the rules, apart from the stores.

import type { ToHandleItem, ToHandleList } from "../boss/boss-to-handle-model";

// What the window knows of where every workspace is.
export type ContextScopeFacts = {
    // workspace id → the id of its context, for every workspace (the one on screen included).
    contextOf: Record<string, string>;
    // A project folder (or its repository) → the context of the workspace whose project it is: a pull request names a
    // folder, not a workspace.
    dirContext: Record<string, string>;
    // False until the first reading: nothing is told apart before the window knows where the workspaces are.
    loaded: boolean;
};

export const EmptyScopeFacts: ContextScopeFacts = { contextOf: {}, dirContext: {}, loaded: false };

export function trimDir(dir: string): string {
    return (dir ?? "").replace(/[/\\]+$/, "");
}

// Whether a row is of the window's context: its workspace, else its folder; a row that tells neither, or that names a
// workspace nobody knows yet, is.
export function rowInContext(
    facts: ContextScopeFacts,
    contextId: string,
    row: { workspaceid?: string; dir?: string }
): boolean {
    if (!facts.loaded || !contextId) {
        return true;
    }
    const where = row.workspaceid
        ? facts.contextOf[row.workspaceid]
        : row.dir
          ? facts.dirContext[trimDir(row.dir)]
          : undefined;
    return where == null || where === contextId;
}

// Whether a row is of another context than the window's.
export type OtherContext = (row: { workspaceid?: string; dir?: string }) => boolean;

export function otherContextOf(facts: ContextScopeFacts, contextId: string): OtherContext {
    return (row) => !rowInContext(facts, contextId, row);
}

// The rows with the window's own context first within each band (the rows of a band are as urgent as one another), in the
// order they had otherwise. The same array when no row moves, so what reads it does not run again.
export function ownContextFirst<T extends { workspaceid?: string; dir?: string }>(
    rows: T[],
    other: OtherContext,
    band: (row: T) => number
): T[] {
    if (!rows.some((row) => other(row))) {
        return rows;
    }
    const ordered = [...rows].sort((a, b) => band(a) - band(b) || Number(other(a)) - Number(other(b)));
    return ordered.every((row, i) => row === rows[i]) ? rows : ordered;
}

// The rows To handle are urgent by what the developer has not looked at yet, then by rank (boss-to-handle-model.ts).
function toHandleBand(item: ToHandleItem): number {
    return Number(item.seen) * 1000 + item.rank;
}

export function orderToHandle(list: ToHandleList, other: OtherContext): ToHandleList {
    const items = ownContextFirst(list.items, other, toHandleBand);
    return items === list.items ? list : { ...list, items };
}
