// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the selection bar can do with a selection (FR-FILE-006). One declaration per action: adding an action is writing
// its declaration and putting it in SelectionActions, with its words in en.json and fr.json. The bar shows them in
// ActionOrder, the mockup's. It draws the button, its tip and its accessible name, and runs `run` with the selection.

import { isMacOS } from "@/util/platformutil";
import { isLocalConnName } from "@/util/util";
import { Bot, ClipboardList, Copy, Trash2, type LucideIcon } from "lucide-react";
import { pathsText } from "./copy-paths";
import type { SelectionEntry } from "./selection";

// What an action that ends later than its click says once it did: the label that takes its button's place for a moment.
export type ActionDone = { done: string };

export type SelectionActionContext = {
    // The selected entries' paths, in the order of the listing, never "..".
    paths: string[];
    // The same entries with the name the listing shows and whether each is a folder, in the same order.
    entries: SelectionEntry[];
    // The panel's connection, empty or "local" for this computer.
    conn: string;
    // Asks the panel to trash these entries, or to delete them permanently on a connection: its question, its run and its
    // report (use-file-remove.ts).
    remove: (entries: readonly SelectionEntry[]) => void;
    // Opens the dialog that gives the selection to an agent, which the panel hosts; it answers once the dialog is closed.
    // `attended` tells whether the bar that asked is still there to say what happened, which the dialog says itself when
    // it is not.
    give?: (paths: string[], conn: string, attended?: () => boolean) => Promise<ActionDone | void>;
    attended?: () => boolean;
    // Puts these entries on the system clipboard as files and keeps them for a paste inside the app (file-transfer.ts): true
    // when they are on the clipboard, a label when they are kept for the app only, false when it did not work.
    copy?: (entries: readonly SelectionEntry[]) => Promise<boolean | ActionDone>;
};

export type SelectionActionDecl = {
    id: string;
    labelKey: string;
    tipKey?: string;
    // The values of the tip's text, read when the bar draws it ({k} for a key).
    tipVars?: () => Record<string, string>;
    icon: LucideIcon;
    // What replaces the words, the tip and the menu line on a connection, where the action is not the same thing (Delete
    // permanently where there is no trash). A key set to undefined takes that text away.
    onConnection?: Partial<Pick<SelectionActionDecl, "labelKey" | "tipKey" | "menuKey" | "icon">>;
    // The word that takes the label's place for a moment once `run` answered true ("Copied").
    doneKey?: string;
    // The line of the context menu of a selected row that does this to the whole selection, with {count}; none for an
    // action the menu does not carry.
    menuKey?: string;
    // False says it failed; a `done` label replaces doneKey's word when the action only knows it once it ended.
    run: (ctx: SelectionActionContext) => Promise<boolean | void | ActionDone> | boolean | void | ActionDone;
};

export type ClipboardWriter = (text: string) => Promise<void>;

function writeToClipboard(text: string): Promise<void> {
    return navigator.clipboard.writeText(text);
}

export async function copyPaths(
    ctx: Pick<SelectionActionContext, "paths" | "conn">,
    write: ClipboardWriter = writeToClipboard,
    home?: string
): Promise<boolean> {
    if (ctx.paths.length === 0) {
        return false;
    }
    await write(pathsText(ctx.paths, ctx.conn, home));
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

// The key that trashes the selection, as the tip names it: Command with Backspace on macOS, Delete elsewhere
// (selection-keys.ts takes the same two).
export function trashKeyLabel(mac: boolean = isMacOS()): string {
    return mac ? "⌘⌫" : "Delete";
}

// Move to trash on this computer, Delete permanently on a connection, which has no trash. Both ask the panel, which asks
// the developer first when the rule says so (file-remove.ts): this declaration touches nothing.
export const TrashAction: SelectionActionDecl = {
    id: "trash",
    labelKey: "fileRemove.trash",
    tipKey: "fileRemove.trashTip",
    tipVars: () => ({ k: trashKeyLabel() }),
    icon: Trash2,
    menuKey: "fileRemove.menu.trash",
    onConnection: { labelKey: "fileRemove.deletePermanently", tipKey: undefined, menuKey: "fileRemove.menu.delete" },
    run: (ctx) => ctx.remove(ctx.entries),
};

// The declarations as the bar and the menu show them for a panel's connection.
export function actionsFor(decls: SelectionActionDecl[], conn: string): SelectionActionDecl[] {
    if (isLocalConnName(conn)) {
        return decls;
    }
    return decls.map((decl) => (decl.onConnection == null ? decl : { ...decl, ...decl.onConnection }));
}

// The panel's own listing opens the dialog: with no host the action does nothing and says it failed.
export const GiveAction: SelectionActionDecl = {
    id: "give",
    labelKey: "fileSelect.giveLabel",
    tipKey: "fileSelect.giveTip",
    icon: Bot,
    menuKey: "fileSelect.menu.give",
    run: (ctx) => (ctx.give != null && ctx.paths.length > 0 ? ctx.give(ctx.paths, ctx.conn, ctx.attended) : false),
};

// The key that copies, as the tip names it: Command with C on macOS, Ctrl with C elsewhere.
export function copyKeyLabel(mac: boolean = isMacOS()): string {
    return mac ? "⌘C" : "Ctrl+C";
}

// Copy as files: the entries themselves go on the clipboard, to be pasted in another application or in a folder of a file
// panel. The panel's listing does the copy: with no host the action does nothing and says it failed.
export const CopyAction: SelectionActionDecl = {
    id: "copy",
    labelKey: "fileTransfer.copy",
    tipKey: "fileTransfer.copyTip",
    tipVars: () => ({ k: copyKeyLabel() }),
    icon: Copy,
    doneKey: "fileSelect.copied",
    menuKey: "fileTransfer.menu.copy",
    run: (ctx) => (ctx.copy != null && ctx.entries.length > 0 ? ctx.copy(ctx.entries) : false),
};

export const SelectionActions: SelectionActionDecl[] = orderedActions([
    TrashAction,
    CopyAction,
    CopyPathsAction,
    GiveAction,
]);
