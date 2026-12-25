// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the selection bar can do with a selection (FR-FILE-006). One declaration per action: adding an action is writing
// its declaration and putting it in SelectionActions, with its words in en.json and fr.json. The bar shows them in
// ActionOrder, the mockup's. It draws the button, its tip and its accessible name, and runs `run` with the selection.

import { ClipboardList, type LucideIcon } from "lucide-react";
import { pathsText } from "./copy-paths";

export type SelectionActionContext = {
    // The selected entries' paths, in the order of the listing, never "..".
    paths: string[];
    // The panel's connection, empty or "local" for this computer.
    conn: string;
};

export type SelectionActionDecl = {
    id: string;
    labelKey: string;
    tipKey?: string;
    icon: LucideIcon;
    // The word that takes the label's place for a moment once `run` answered true ("Copied").
    doneKey?: string;
    // The line of the context menu of a selected row that does this to the whole selection, with {count}; none for an
    // action the menu does not carry.
    menuKey?: string;
    run: (ctx: SelectionActionContext) => Promise<boolean | void> | boolean | void;
};

export type ClipboardWriter = (text: string) => Promise<void>;

function writeToClipboard(text: string): Promise<void> {
    return navigator.clipboard.writeText(text);
}

export async function copyPaths(
    ctx: SelectionActionContext,
    write: ClipboardWriter = writeToClipboard
): Promise<boolean> {
    if (ctx.paths.length === 0) {
        return false;
    }
    await write(pathsText(ctx.paths, ctx.conn));
    return true;
}

// The order the bar shows its actions in, as the validated mockup draws them: Move to trash, Copy, Copy paths, Give to an
// agent. A later slice writes its declaration and adds it to the list below, anywhere: orderedActions puts it in its place.
export const ActionOrder = ["trash", "copy", "copy-paths", "give"];

// Sorted by ActionOrder, an id it does not know after the others, in the order given.
export function orderedActions(decls: SelectionActionDecl[]): SelectionActionDecl[] {
    const rank = (decl: SelectionActionDecl) => {
        const at = ActionOrder.indexOf(decl.id);
        return at < 0 ? ActionOrder.length : at;
    };
    return decls
        .map((decl, index) => ({ decl, index }))
        .sort((a, b) => rank(a.decl) - rank(b.decl) || a.index - b.index)
        .map(({ decl }) => decl);
}

export const CopyPathsAction: SelectionActionDecl = {
    id: "copy-paths",
    labelKey: "fileSelect.copyPaths",
    tipKey: "fileSelect.copyPathsTip",
    icon: ClipboardList,
    doneKey: "fileSelect.copied",
    menuKey: "fileSelect.menu.copyPaths",
    run: (ctx) => copyPaths(ctx),
};

export const SelectionActions: SelectionActionDecl[] = orderedActions([CopyPathsAction]);
