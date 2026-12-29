// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's selection, held by its listing (FR-FILE-006, DS-FILE-012). The pure model is selection.ts; this
// controller keeps the state, answers the listing's clicks and keys, and decides when the selection ends: it is cleared
// when the panel shows another folder and pruned to what the listing shows whenever the listing changes. The cursor stays
// the listing's own focus index, as it always was: the selection is what is added to it.
//
// The controller reads its state and its rows from fields it updates as it goes, so a key held down, or a handler
// registered once, always sees the selection as it is now rather than as it was at the render that made the handler.

import { isMacOS } from "@/util/platformutil";
import { fireAndForget } from "@/util/util";
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n/i18n";
import "./file-select.css";
import {
    actedEntries,
    click,
    collapse,
    isMulti,
    move,
    NoSelection,
    prune,
    rowMark,
    selectAll,
    selectedCount,
    selectedEntries,
    selectedPaths,
    toggleCursor,
    type RowMark,
    type Selection,
    type SelectionEntry,
    type SelectionRow,
} from "./selection";
import {
    actionsFor,
    SelectionActions,
    type ActionDone,
    type SelectionActionContext,
    type SelectionActionDecl,
} from "./selection-actions";
import { isTextField, platformMod, selectionKey, targetIndex } from "./selection-keys";
import type { CopyOutcome } from "./use-file-transfer";

// What the listing asks of the panel's copy, cut and paste (use-file-transfer.ts).
export type SelectionTransfer = {
    // `announce`: the panel says what happened in its header (the keys do, the bar says it itself).
    copy: (entries: readonly SelectionEntry[], announce: boolean) => Promise<CopyOutcome | null>;
    cut: (entries: readonly SelectionEntry[]) => Promise<boolean>;
    paste: () => Promise<void>;
    // Cancels a cut that waits, when this panel holds it or shows what it holds: true when there was one.
    cancelCut: (shownPaths: readonly string[]) => boolean;
};

function copyAnswer(outcome: CopyOutcome | null): boolean | ActionDone {
    if (outcome == null || outcome === "failed") {
        return false;
    }
    return outcome === "copied" ? true : { done: t("fileTransfer.copiedHere") };
}

export type FileSelectionOptions = {
    focusIndex: number;
    setFocusIndex: (index: number) => void;
    // Changes when the panel shows another folder: the selection ends.
    folderKey: string;
    // Changes with the filter, so entries it hides are reported once.
    filterKey: string;
    // The listing is being computed (a recursive filter waiting for wavesrv): it shows nothing yet, which says nothing
    // about the selection.
    loading: boolean;
    // The connection the rows came with, which is not the panel's own while another connection's listing loads.
    conn: string;
    // Asks the panel to trash these entries (or delete them permanently on a connection): the question, the run and the
    // report are the panel's own (use-file-remove.ts).
    remove?: (entries: readonly SelectionEntry[]) => void;
    // What the developer has typed into the listing as a filter, which is typed straight into it and not into a field
    // (a Backspace edits it): the keys that trash must not be taken for the editing of that text.
    filterText?: string;
    clearFilter?: () => void;
    // Opens the dialog that gives the selection to an agent (the panel hosts it): the selection's Give action calls it.
    give?: SelectionActionContext["give"];
    // Copy, cut and paste: the keys and the bar's Copy call it.
    transfer?: SelectionTransfer;
    // The platform, for a test; the app's own by default.
    mac?: boolean;
};

export class FileSelection {
    state: Selection = NoSelection;
    // The entries the filter hid from the selection, for the bar's note.
    dropped = 0;
    rows: SelectionRow[] = [];
    opts: FileSelectionOptions;
    // False once the listing that holds this selection is gone: its bar can no longer say what became of an action.
    mounted = true;
    lastFilterKey: string = null;
    // Whether the developer selected, or moved the cursor, since the filter's last edit: then the keys are about the
    // listing's entries again and not about the text.
    taken = false;
    // The filter was cleared by the trash key while the cursor was on this entry (null: on none): the cursor is put back on
    // it by its path when the full listing is shown, since its index in the filtered listing is another entry's there.
    anchor: { path: string } = null;
    // The entry the cursor was on is not in the listing that followed, so the cursor's place there is nobody's choice: the
    // trash key waits for the developer to move the cursor or to select.
    lost = false;
    setState: (state: Selection) => void;
    setDropped: (count: number) => void;

    get count(): number {
        return selectedCount(this.state);
    }

    get mac(): boolean {
        return this.opts.mac ?? isMacOS();
    }

    get focus(): number {
        return this.opts.focusIndex;
    }

    get typing(): boolean {
        return (this.opts.filterText ?? "") !== "";
    }

    // The filter's text changed (a letter, a Backspace, its clearing): the listing is the text's again.
    filterEdited() {
        this.taken = false;
    }

    commit(next: Selection, dropped = 0) {
        this.state = next;
        this.dropped = dropped;
        this.setState(next);
        this.setDropped(dropped);
    }

    // The developer's own gesture: the cursor's place is theirs again.
    take() {
        this.taken = true;
        this.lost = false;
        this.anchor = null;
    }

    moveFocus(index: number) {
        this.take();
        this.opts.focusIndex = index;
        this.opts.setFocusIndex(index);
    }

    // The cursor goes to the entry it was on, in the listing that followed the clearing of the filter. Nobody moved it.
    settleAnchor() {
        if (this.anchor == null) {
            return;
        }
        const path = this.anchor.path;
        this.anchor = null;
        const index = path == null ? -1 : this.rows.findIndex((row) => row.path === path);
        if (index < 0) {
            this.lost = true;
            return;
        }
        this.opts.focusIndex = index;
        this.opts.setFocusIndex(index);
    }

    mark(index: number): RowMark {
        return rowMark(this.state, this.rows, this.focus, index);
    }

    // A click on the row at `index`: Cmd/Ctrl adds or removes it, Shift takes the range, both add the range.
    clickRow(e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }, index: number) {
        const mods = { shift: e.shiftKey, mod: platformMod(this.mac, e) };
        this.commit(click(this.state, this.rows, this.focus, index, mods));
        this.moveFocus(index);
    }

    // The key that trashes: Command with Backspace on macOS, Delete elsewhere. The filter is typed into the listing, so the
    // same key is also what a text field takes for an editing. The rule:
    //   - an auto-repeat is never an action: one press, one action;
    //   - on macOS, while the filter holds text, Command+Backspace is what a text field takes it for, "erase to the
    //     start": it clears the filter and trashes nothing;
    //   - elsewhere, while the filter holds text, Delete is the text's (at the end of a text it does nothing) and trashes
    //     nothing, unless the developer has selected or moved the cursor since the filter's last edit;
    //   - the clearing of the filter keeps the cursor on the entry it was on, by its path (settleAnchor): its index in the
    //     filtered listing is another entry's in the full one. When that entry is not in the listing that follows, the key
    //     waits until the developer moves the cursor or selects, and trashes nobody's pick.
    handleTrashKey(e: WaveKeyboardEvent): boolean {
        if (this.opts.remove == null) {
            return false;
        }
        if (e.repeat) {
            return true;
        }
        if (this.typing) {
            if (this.mac) {
                this.anchor = { path: this.rows[this.focus]?.path ?? null };
                this.lost = false;
                this.opts.clearFilter?.();
                return true;
            }
            if (!this.taken) {
                return true;
            }
        }
        if (this.lost) {
            return true;
        }
        if (this.rows.length === 0) {
            return true;
        }
        const entries = actedEntries(this.state, this.rows, this.focus);
        if (entries.length > 0) {
            this.remove(entries);
        }
        return true;
    }

    // Copy, cut and paste. A held key is one press. Paste goes into the folder the panel shows, whatever the filter holds.
    // Copy and cut act on the selection, or on the entry under the cursor when nothing is selected. The filter is typed into
    // the listing, so while it holds text those two are the text's own copy and cut, until the developer selects or moves the
    // cursor; they also wait while the cursor's place is nobody's choice (the entry it was on is not in the listing that
    // followed).
    handleTransferKey(kind: "copy" | "cut" | "paste", e: WaveKeyboardEvent): boolean {
        const transfer = this.opts.transfer;
        if (transfer == null) {
            return false;
        }
        if (kind === "paste") {
            if (!e.repeat) {
                fireAndForget(() => transfer.paste());
            }
            return true;
        }
        if (this.typing && !this.taken) {
            return false;
        }
        if (e.repeat) {
            return true;
        }
        if (this.lost || this.rows.length === 0) {
            return true;
        }
        const entries = actedEntries(this.state, this.rows, this.focus);
        if (entries.length === 0) {
            return true;
        }
        if (kind === "copy") {
            fireAndForget(() => transfer.copy(entries, true));
        } else {
            fireAndForget(() => transfer.cut(entries));
        }
        return true;
    }

    // True when the selection took the key. Keys typed into a real field (the new-entry name) are that field's.
    handleKey(e: WaveKeyboardEvent): boolean {
        if (typeof document !== "undefined" && isTextField(document.activeElement)) {
            return false;
        }
        const key = selectionKey(e, this.mac);
        if (key == null) {
            return false;
        }
        if (key.kind === "trash") {
            return this.handleTrashKey(e);
        }
        if (key.kind === "copy" || key.kind === "cut" || key.kind === "paste") {
            return this.handleTransferKey(key.kind, e);
        }
        // A cut that waits is the first thing Escape lets go of, before the selection and the filter (the mockup's order).
        if (key.kind === "escape" && this.opts.transfer?.cancelCut(this.rows.map((row) => row.path))) {
            return true;
        }
        this.take();
        if (key.kind === "escape") {
            const next = collapse(this.state, this.rows, this.focus);
            if (next == null) {
                return false;
            }
            this.commit(next);
            return true;
        }
        if (this.rows.length === 0) {
            return true;
        }
        if (key.kind === "move") {
            const target = targetIndex(key.to, this.focus, this.rows.length);
            this.commit(move(this.state, this.rows, this.focus, target, key.how));
            this.moveFocus(target);
            return true;
        }
        if (key.kind === "toggle") {
            this.commit(toggleCursor(this.state, this.rows, this.focus));
            return true;
        }
        this.commit(selectAll(this.state, this.rows));
        return true;
    }

    clear() {
        this.commit(collapse(this.state, this.rows, this.focus) ?? this.state);
    }

    reset() {
        this.lastFilterKey = this.opts.filterKey;
        this.anchor = null;
        this.lost = false;
        this.commit(NoSelection);
    }

    // The listing's rows changed: keep what it still shows, and say once how many a filter took out.
    sync() {
        if (this.opts.loading) {
            return;
        }
        this.settleAnchor();
        const { selection, dropped } = prune(this.state, this.rows);
        const filterChanged = this.lastFilterKey !== this.opts.filterKey;
        this.lastFilterKey = this.opts.filterKey;
        // Typing a filter one letter at a time takes entries out one step after the other: the note adds them up until
        // the developer's next gesture, which clears it.
        const total = filterChanged ? this.dropped + dropped : this.dropped;
        const note = selectedCount(selection) >= 2 ? total : 0;
        if (selection === this.state && note === this.dropped) {
            return;
        }
        this.commit(selection, note);
    }

    context(): SelectionActionContext {
        return {
            paths: selectedPaths(this.state, this.rows),
            entries: selectedEntries(this.state, this.rows),
            conn: this.opts.conn,
            remove: (entries) => this.remove(entries),
            give: this.opts.give,
            attended: () => this.mounted,
            copy:
                this.opts.transfer == null
                    ? undefined
                    : async (entries) => copyAnswer(await this.opts.transfer.copy(entries, false)),
        };
    }

    // What a drag that began on the row at `index` carries: the whole selection when that row is one of the selected entries
    // of several, and the row alone otherwise (a row grabbed outside the selection is not part of it). Never the parent
    // entry, which cannot be dragged.
    dragEntries(index: number): SelectionEntry[] {
        const row = this.rows[index];
        if (row == null || row.up) {
            return [];
        }
        if (isMulti(this.state, this.rows, this.focus) && this.state.paths.has(row.path)) {
            return selectedEntries(this.state, this.rows);
        }
        return [
            {
                path: row.path,
                name: row.name ?? row.path.replace(/\/+$/, "").split("/").pop(),
                isDir: row.isDir === true,
            },
        ];
    }

    // Move to trash (Delete permanently on a connection) for these entries: the panel asks first when the rule says so.
    remove(entries: readonly SelectionEntry[]) {
        this.opts.remove?.(entries);
    }

    // The menu of a right click on a row. On a row of a selection of two or more, the actions that have a menu line act on
    // the whole selection, in the bar's order, and the panel's own menu, whose lines act on that one row, goes under a
    // line that says so: nothing in it reads as if it acted on every selected entry.
    menuFor(
        path: string,
        name: string,
        items: ContextMenuItem[],
        actions: SelectionActionDecl[] = actionsFor(SelectionActions, this.opts.conn)
    ): ContextMenuItem[] {
        if (this.count < 2 || !this.state.paths.has(path)) {
            return items;
        }
        const wholeSelection: ContextMenuItem[] = actions
            .filter((action) => action.menuKey != null && (action.id !== "copy" || this.opts.transfer != null))
            .flatMap((action) => {
                const item: ContextMenuItem = {
                    label: t(action.menuKey, { count: this.count }),
                    click: () => fireAndForget(async () => void (await action.run(this.context()))),
                };
                const transfer = this.opts.transfer;
                if (action.id !== "copy" || transfer == null) {
                    return [item];
                }
                // Cut has no button in the bar: it is the keys' and the menu's, and it sits under Copy.
                return [
                    item,
                    {
                        label: t("fileTransfer.menu.cut", { count: this.count }),
                        click: () => fireAndForget(() => transfer.cut(selectedEntries(this.state, this.rows))),
                    },
                ];
            });
        return [
            ...wholeSelection,
            { type: "separator" },
            { label: t("fileSelect.menu.only", { name }), submenu: items },
        ];
    }
}

export function useFileSelection(opts: FileSelectionOptions): FileSelection {
    const [state, setState] = useState<Selection>(NoSelection);
    const [dropped, setDropped] = useState(0);
    const ref = useRef<FileSelection>(null);
    if (ref.current == null) {
        ref.current = new FileSelection();
        ref.current.lastFilterKey = opts.filterKey;
    }
    const selection = ref.current;
    selection.opts = opts;
    selection.state = state;
    selection.dropped = dropped;
    selection.setState = setState;
    selection.setDropped = setDropped;
    useEffect(() => selection.reset(), [opts.folderKey]);
    useEffect(() => selection.filterEdited(), [opts.filterText]);
    useEffect(() => {
        selection.mounted = true;
        return () => {
            selection.mounted = false;
        };
    }, [selection]);
    return selection;
}

// The listing hands its rows, in the order shown, to the selection it holds.
export function useSelectionRows(selection: FileSelection, rows: SelectionRow[]) {
    selection.rows = rows;
    useEffect(() => selection.sync(), [rows, selection.opts.loading]);
}

// How the selection is told to assistive technology, whether or not the bar is drawn.
export function selectionAnnouncement(count: number, tc: (key: string, count: number) => string): string {
    return count >= 2 ? tc("fileSelect.announce", count) : "";
}
