// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Drag to split (FR-SHELL-060, DS-SHELL-102): the rules, pure so they are tested without the app. drop-zones.ts
// follows the drag and carries the drop out on the layout.

import { dropBlockedBy } from "../file-select/file-transfer";
import type { SelectionEntry } from "../file-select/selection";
import { MinPanelPx, SplitDirection } from "./split-model";

export type DropKind = "tab" | "file" | "session";
export type DropZone = SplitDirection | "center";

export type Rect = { left: number; top: number; width: number; height: number };

// The outer strips of a panel each belong to their side; the rest is the centre (DS-SHELL-102).
export const EdgeShare = 0.25;

// Over a panel that lists a folder, a file drag has a use for the whole panel (its rows take it: FR-FILE-006 AC-9, #2899), so
// the strips that split are thin there. A quarter of the panel would hold the names column and the top rows. Deviation from
// DS-SHELL-102 for that one case; tabs, sessions and every other panel keep the quarter.
export const FolderEdgePx = 32;

// The HTML5 type a Sessions row carries while it is dragged. Not text/plain: react-dnd would take it for a native
// text drag and Wave's drop targets (the AI panel) would answer it.
export const SessionDragType = "application/x-molten-session";

// What is dragged.
export type TabDragItem = { kind: "tab"; tabId: string; name: string };
export type FileDragItem = {
    kind: "file";
    path: string;
    connection: string;
    name: string;
    isDir: boolean;
    // A drag of the file panel's own rows (FR-FILE-006): everything the drag carries and the connection it is on, which is
    // what a folder row would take. Absent for a file dragged from anywhere else.
    carried?: { entries: readonly SelectionEntry[]; conn: string };
};
export type SessionDragItem = { kind: "session"; id: string; name: string };
export type DragItem = TabDragItem | FileDragItem | SessionDragItem;

// The panel under the pointer, as the drop needs it.
export type DropTarget = {
    blockId: string;
    rect: Rect;
    view: string;
    connection?: string;
    // A preview that lists a folder: its rows and its own drop take a dragged file (move or copy into the folder).
    folder?: boolean;
    // The folder row of that listing under the pointer (its path), found whatever lies over it, the drop layer included.
    folderRow?: string;
};

export type DropAction =
    | { type: "move-tab-panel"; tabId: string; targetBlockId: string; direction: SplitDirection }
    | { type: "open-file"; targetBlockId: string; direction: SplitDirection; blockDef: BlockDef }
    | { type: "open-file-here"; targetBlockId: string; path: string; connection: string }
    | { type: "resume-session"; id: string; targetBlockId: string; direction: SplitDirection };

// The zone under the pointer: the side whose strip it is in (the nearer side in a corner), else the centre when it is
// offered, else none. A side the panel is too small to split along is not offered either.
// With `edgePx` the strips are that many pixels deep along each edge (and a corner goes to the nearer edge in pixels)
// instead of a quarter of the panel.
export function dropZoneAt(x: number, y: number, rect: Rect, centerOffered: boolean, edgePx?: number): DropZone {
    if (rect == null || !(rect.width > 0) || !(rect.height > 0)) {
        return null;
    }
    const fx = (x - rect.left) / rect.width;
    const fy = (y - rect.top) / rect.height;
    if (fx < 0 || fy < 0 || fx > 1 || fy > 1) {
        return null;
    }
    const inPx = edgePx != null;
    const sides: [SplitDirection, number][] = inPx
        ? [
              ["left", x - rect.left],
              ["right", rect.left + rect.width - x],
              ["up", y - rect.top],
              ["down", rect.top + rect.height - y],
          ]
        : [
              ["left", fx],
              ["right", 1 - fx],
              ["up", fy],
              ["down", 1 - fy],
          ];
    let best: [SplitDirection, number] = null;
    for (const side of sides) {
        if (best == null || side[1] < best[1]) {
            best = side;
        }
    }
    if (best[1] < (inPx ? edgePx : EdgeShare)) {
        const length = best[0] === "left" || best[0] === "right" ? rect.width : rect.height;
        return length >= 2 * MinPanelPx ? best[0] : null;
    }
    return centerOffered ? "center" : null;
}

// The ghost of the new panel for a zone, in the panel's own coordinates: the half on that side, as the split placement
// mode shows it (#677); the whole panel for the centre.
export function zoneGhostRect(zone: DropZone, width: number, height: number): Rect {
    const halfW = width / 2;
    const halfH = height / 2;
    switch (zone) {
        case "left":
            return { left: 0, top: 0, width: halfW, height };
        case "right":
            return { left: halfW, top: 0, width: width - halfW, height };
        case "up":
            return { left: 0, top: 0, width, height: halfH };
        case "down":
            return { left: 0, top: halfH, width, height: height - halfH };
        case "center":
            return { left: 0, top: 0, width, height };
    }
    return null;
}

// How far the ghost, and the layer that takes a split drop over it, sit inside the half of the panel they stand for.
export const GhostInsetPx = 4;

// Where the ghost of a zone is on the page, and so the layer laid over it that takes a file's native drop (the catcher).
export function ghostBounds(rect: Rect, zone: DropZone): Rect {
    const ghost = rect != null && zone != null ? zoneGhostRect(zone, rect.width, rect.height) : null;
    if (ghost == null) {
        return null;
    }
    return {
        left: rect.left + ghost.left + GhostInsetPx,
        top: rect.top + ghost.top + GhostInsetPx,
        width: Math.max(0, ghost.width - 2 * GhostInsetPx),
        height: Math.max(0, ghost.height - 2 * GhostInsetPx),
    };
}

// The centre means "open in this panel" and is offered only where that replaces nothing: a file over a preview showing
// a file on the same connection (the preview's history keeps the previous one). A preview listing a folder keeps
// Wave's own drop there (it copies the file into the folder); a tab or a session has no "open here".
export function centerOffered(item: DragItem, target: DropTarget): boolean {
    if (item?.kind !== "file" || target == null || item.isDir) {
        return false;
    }
    return target.view === "preview" && !target.folder && sameConnection(item.connection, target.connection);
}

export type HitElement = { getAttribute: (name: string) => string | null };

// The folder row of a listing in the stack of elements under a point (document.elementsFromPoint: topmost first, whatever is
// laid over the row included, which is what makes it a lookup that does not depend on the drop layer's own elements).
// `inside` keeps the rows of one panel.
export function folderRowOf<T extends HitElement>(
    stack: readonly T[],
    inside?: (elem: T) => boolean
): string | undefined {
    for (const elem of stack ?? []) {
        const path = elem?.getAttribute?.("data-dropfolder");
        if (path != null && (inside == null || inside(elem))) {
            return path;
        }
    }
    return undefined;
}

// The row of a listing in the same stack, a folder row or a file row (every row carries `data-droprow`, the folder rows
// `data-dropfolder` too): a drop on a row that is not a folder is not a drop on the ground of the listing.
export function listRowOf<T extends HitElement>(
    stack: readonly T[],
    inside?: (elem: T) => boolean
): { path: string; folder: boolean } | null {
    for (const elem of stack ?? []) {
        const path = elem?.getAttribute?.("data-droprow");
        if (path != null && (inside == null || inside(elem))) {
            return { path, folder: elem.getAttribute("data-dropfolder") != null };
        }
    }
    return null;
}

// How deep the strips that split are for this drag over this panel: thin over a listing of a folder for a file drag (its own
// rows and drop take the rest), undefined, the quarter, everywhere else.
export function edgePxFor(item: DragItem, target: DropTarget): number | undefined {
    return item?.kind === "file" && target?.folder === true ? FolderEdgePx : undefined;
}

// A folder row of the listing under the pointer takes this drag: the drag is the file panel's own (it knows what it carries),
// and the row is not one of the entries nor the folder they all sit in. Such a row wins over the split zones everywhere in
// the panel: what is drawn is what the drop does, and a drop there is the listing's.
export function rowTakesDrop(item: DragItem, target: DropTarget): boolean {
    if (item?.kind !== "file" || item.carried == null || target?.folder !== true || target.folderRow == null) {
        return false;
    }
    const { entries, conn } = item.carried;
    return entries.length > 0 && dropBlockedBy(entries, conn, target.connection ?? "", target.folderRow) == null;
}

// The zone under the pointer for this drag over this panel.
export function zoneFor(item: DragItem, target: DropTarget, x: number, y: number): DropZone {
    if (target == null || rowTakesDrop(item, target)) {
        return null;
    }
    return dropZoneAt(x, y, target.rect, centerOffered(item, target), edgePxFor(item, target));
}

// The quiet ring round a panel says "this panel takes the drag": a split zone, or a panel with nothing else to say. Over a
// listing of a folder a file drag draws the listing's own mark (its hint and the row), so no ring while no zone is shown.
export function ringShown(item: DragItem, target: DropTarget, zone: DropZone): boolean {
    return target != null && !(item?.kind === "file" && target.folder === true && zone == null);
}

// The catcher takes the native drop of a file drag over a split zone: only while a zone is shown, and so never beside the
// listing's own drop.
export function catcherShown(item: DragItem, zone: DropZone): boolean {
    return item?.kind === "file" && zone != null;
}

export function sameConnection(a: string, b: string): boolean {
    const norm = (c: string) => (c == null || c === "" || c === "local" ? "" : c);
    return norm(a) === norm(b);
}

// The panels a drag offers zones on. A tab dragged over its own panels has nowhere to go (it is the tab shown).
export function targetAllowed(item: DragItem, activeTabId: string): boolean {
    if (item == null) {
        return false;
    }
    if (item.kind === "tab") {
        return item.tabId !== activeTabId;
    }
    return true;
}

// What a drop does (FR-SHELL-060): a tab's main panel moves into the split, a file opens in a preview split (or in
// the preview under the pointer, at the centre), a session resumes in a terminal split.
export function dropAction(item: DragItem, zone: DropZone, target: DropTarget): DropAction {
    if (item == null || zone == null || target == null) {
        return null;
    }
    if (zone === "center") {
        if (item.kind !== "file" || !centerOffered(item, target)) {
            return null;
        }
        return { type: "open-file-here", targetBlockId: target.blockId, path: item.path, connection: item.connection };
    }
    switch (item.kind) {
        case "tab":
            return { type: "move-tab-panel", tabId: item.tabId, targetBlockId: target.blockId, direction: zone };
        case "file":
            return { type: "open-file", targetBlockId: target.blockId, direction: zone, blockDef: fileBlockDef(item) };
        case "session":
            return { type: "resume-session", id: item.id, targetBlockId: target.blockId, direction: zone };
    }
    return null;
}

export function fileBlockDef(item: FileDragItem): BlockDef {
    const meta: MetaType = { view: "preview", file: item.path };
    if (!sameConnection(item.connection, "")) {
        meta.connection = item.connection;
    }
    return { meta };
}

// A file row of Wave's file browser carries a wsh:// URI (formatRemoteUri: "wsh://<connection>/<path>", the path
// absolute or from ~).
// The panel's own drags also carry what the drop moves or copies (`transfer`, use-file-transfer.ts).
export function fileItemFromDragged(file: {
    uri: string;
    relName: string;
    isDir: boolean;
    transfer?: { entries: readonly SelectionEntry[]; conn: string };
}): FileDragItem {
    const uri = file?.uri ?? "";
    const prefix = "wsh://";
    if (!uri.startsWith(prefix)) {
        return null;
    }
    const rest = uri.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash <= 0) {
        return null;
    }
    const connection = rest.slice(0, slash);
    const path = rest.slice(slash + 1);
    if (path === "") {
        return null;
    }
    const item: FileDragItem = { kind: "file", path, connection, name: file.relName ?? path, isDir: !!file.isDir };
    if (file.transfer != null && file.transfer.entries?.length > 0) {
        item.carried = { entries: file.transfer.entries, conn: file.transfer.conn ?? "" };
    }
    return item;
}

// A tab is dragged onto the panels once the pointer is this far below the tab strip; back on the strip, it reorders
// the tabs again.
export const TabDragOutPx = 12;

export function tabDraggedOut(pointerY: number, stripBottom: number): boolean {
    return pointerY > stripBottom + TabDragOutPx;
}

// The new panel's layout size after a split laid out by the backend (a resumed session): both panels take half of
// the target's size, so the other panels of the row keep theirs (as splitPanel does).
export function halfSizes(targetSize: number): { target: number; added: number } {
    const size = Number.isFinite(targetSize) && targetSize > 0 ? targetSize : 10;
    return { target: size / 2, added: size / 2 };
}
