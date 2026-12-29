// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { Demo, file, folder } from "../file-select/transfer-test-kit";
import {
    catcherShown,
    centerOffered,
    DragItem,
    dropAction,
    DropTarget,
    dropZoneAt,
    edgePxFor,
    fileItemFromDragged,
    FolderEdgePx,
    folderRowOf,
    ghostBounds,
    halfSizes,
    listRowOf,
    ringShown,
    rowTakesDrop,
    tabDraggedOut,
    targetAllowed,
    zoneFor,
    zoneGhostRect,
} from "./drop-model";
import { DropSession } from "./drop-session";
import { splitZoneOver } from "./drop-state";

const Panel = { left: 100, top: 50, width: 400, height: 200 };
const Term: DropTarget = { blockId: "term", rect: Panel, view: "term" };
const FilePreview: DropTarget = { blockId: "prev", rect: Panel, view: "preview", connection: "" };
const FolderPreview: DropTarget = { ...FilePreview, folder: true };

const TabItem: DragItem = { kind: "tab", tabId: "tabB", name: "api" };
const FileItem: DragItem = {
    kind: "file",
    path: "/work/app/main.go",
    connection: "local",
    name: "main.go",
    isDir: false,
};
const SessionItem: DragItem = { kind: "session", id: "job1", name: "claude" };

describe("drop zones (DS-SHELL-102)", () => {
    it("gives each outer 25 % strip to its side", () => {
        expect(dropZoneAt(490, 150, Panel, false)).toBe("right");
        expect(dropZoneAt(110, 150, Panel, false)).toBe("left");
        expect(dropZoneAt(300, 55, Panel, false)).toBe("up");
        expect(dropZoneAt(300, 245, Panel, false)).toBe("down");
    });

    it("gives the centre only when it is offered", () => {
        expect(dropZoneAt(300, 150, Panel, true)).toBe("center");
        expect(dropZoneAt(300, 150, Panel, false)).toBeNull();
    });

    it("gives a corner to the nearer side, in the panel's proportions", () => {
        // 5 % from the right, 10 % from the bottom.
        expect(dropZoneAt(480, 230, Panel, false)).toBe("right");
        // 10 % from the left, 5 % from the top.
        expect(dropZoneAt(140, 60, Panel, false)).toBe("up");
    });

    it("finds nothing outside the panel", () => {
        expect(dropZoneAt(99, 150, Panel, true)).toBeNull();
        expect(dropZoneAt(300, 251, Panel, true)).toBeNull();
        expect(dropZoneAt(300, 150, null, true)).toBeNull();
    });

    it("does not offer a side the panel is too small to split along", () => {
        const narrow = { left: 0, top: 0, width: 60, height: 400 };
        expect(dropZoneAt(58, 200, narrow, false)).toBeNull();
        expect(dropZoneAt(30, 395, narrow, false)).toBe("down");
    });

    it("draws the ghost on the zone's half, the whole panel for the centre", () => {
        expect(zoneGhostRect("right", 400, 200)).toEqual({ left: 200, top: 0, width: 200, height: 200 });
        expect(zoneGhostRect("left", 400, 200)).toEqual({ left: 0, top: 0, width: 200, height: 200 });
        expect(zoneGhostRect("up", 400, 200)).toEqual({ left: 0, top: 0, width: 400, height: 100 });
        expect(zoneGhostRect("down", 400, 200)).toEqual({ left: 0, top: 100, width: 400, height: 100 });
        expect(zoneGhostRect("center", 400, 200)).toEqual({ left: 0, top: 0, width: 400, height: 200 });
        expect(zoneGhostRect(null, 400, 200)).toBeNull();
    });
});

// A file panel's own drag: the row grabbed, and what the drop moves or copies.
function carried(entries = [file("a.md"), file("b.md")], conn = ""): DragItem {
    return { ...FileItem, path: entries[0].path, name: entries[0].name, carried: { entries, conn } } as DragItem;
}

describe("the strips over a listing of a folder (FR-FILE-006, #2899)", () => {
    it("are 32 px deep for a file drag, so the rows and the names column keep the rest of the panel", () => {
        expect(FolderEdgePx).toBe(32);
        // Panel: left 100..500, top 50..250. The quarter strip of the right side would start at x = 400.
        expect(dropZoneAt(410, 150, Panel, false, FolderEdgePx)).toBeNull();
        expect(dropZoneAt(468, 150, Panel, false, FolderEdgePx)).toBeNull();
        expect(dropZoneAt(469, 150, Panel, false, FolderEdgePx)).toBe("right");
        expect(dropZoneAt(499, 150, Panel, false, FolderEdgePx)).toBe("right");
        expect(dropZoneAt(120, 150, Panel, false, FolderEdgePx)).toBe("left");
        expect(dropZoneAt(131, 150, Panel, false, FolderEdgePx)).toBe("left");
        expect(dropZoneAt(132, 150, Panel, false, FolderEdgePx)).toBeNull();
        expect(dropZoneAt(300, 60, Panel, false, FolderEdgePx)).toBe("up");
        expect(dropZoneAt(300, 82, Panel, false, FolderEdgePx)).toBeNull();
        expect(dropZoneAt(300, 230, Panel, false, FolderEdgePx)).toBe("down");
        expect(dropZoneAt(300, 217, Panel, false, FolderEdgePx)).toBeNull();
    });

    it("give a corner to the nearer edge, in pixels", () => {
        expect(dropZoneAt(495, 70, Panel, false, FolderEdgePx)).toBe("right");
        expect(dropZoneAt(115, 60, Panel, false, FolderEdgePx)).toBe("up");
        expect(dropZoneAt(105, 80, Panel, false, FolderEdgePx)).toBe("left");
    });

    it("keep the rule that a panel too small to split along offers no side", () => {
        const narrow = { left: 0, top: 0, width: 60, height: 400 };
        expect(dropZoneAt(58, 200, narrow, false, FolderEdgePx)).toBeNull();
        expect(dropZoneAt(30, 395, narrow, false, FolderEdgePx)).toBe("down");
    });

    it("are for a file drag over a folder listing alone: a tab, a session and every other panel keep the quarter", () => {
        expect(edgePxFor(FileItem, FolderPreview)).toBe(FolderEdgePx);
        expect(edgePxFor(FileItem, FilePreview)).toBeUndefined();
        expect(edgePxFor(FileItem, Term)).toBeUndefined();
        expect(edgePxFor(TabItem, FolderPreview)).toBeUndefined();
        expect(edgePxFor(SessionItem, FolderPreview)).toBeUndefined();
        // A tab over a listing: 410 is inside the right quarter strip.
        expect(zoneFor(TabItem, FolderPreview, 410, 150)).toBe("right");
        expect(zoneFor(SessionItem, FolderPreview, 410, 150)).toBe("right");
        expect(zoneFor(FileItem, FilePreview, 410, 150)).toBe("right");
        expect(zoneFor(FileItem, Term, 410, 150)).toBe("right");
        // A file over a listing: thin.
        expect(zoneFor(FileItem, FolderPreview, 410, 150)).toBeNull();
        expect(zoneFor(FileItem, FolderPreview, 490, 150)).toBe("right");
    });
});

describe("a folder row under the pointer (FR-FILE-006 AC-9, #2899)", () => {
    const Rows: DropTarget = { ...FolderPreview, folderRow: `${Demo}/archive` };

    it("wins over the split zones everywhere in the panel, the thin strips included", () => {
        const item = carried();
        expect(rowTakesDrop(item, Rows)).toBe(true);
        for (const [x, y] of [
            [300, 150],
            [490, 150],
            [110, 150],
            [300, 55],
            [300, 245],
            [495, 245],
        ]) {
            expect(zoneFor(item, Rows, x, y), `${x},${y}`).toBeNull();
        }
    });

    it("leaves the zones to the strips where no folder row is under the pointer, or the row takes nothing", () => {
        const item = carried();
        expect(zoneFor(item, FolderPreview, 490, 150)).toBe("right");
        expect(zoneFor(item, { ...Rows, folderRow: Demo }, 490, 150)).toBe("right");
        // One of the rows dragged, or the folder they all sit in: the row takes nothing, so the split keeps its strip.
        const own = carried([file("a.md"), folder("drafts")]);
        expect(rowTakesDrop(own, { ...Rows, folderRow: `${Demo}/drafts` })).toBe(false);
        expect(zoneFor(own, { ...Rows, folderRow: `${Demo}/drafts` }, 490, 150)).toBe("right");
        expect(zoneFor(own, { ...Rows, folderRow: `${Demo}/drafts` }, 300, 150)).toBeNull();
        expect(rowTakesDrop(own, { ...Rows, folderRow: Demo })).toBe(false);
    });

    it("is another panel's row too: the drag is on the connection the entries are on", () => {
        expect(rowTakesDrop(carried(), Rows)).toBe(true);
        expect(rowTakesDrop(carried([file("a.md", "~/work/elsewhere")]), { ...Rows, folderRow: Demo })).toBe(true);
        // Entries of another computer land in a folder of this one (the engine answers what it cannot do).
        expect(rowTakesDrop(carried([file("a.md")], "dev-box"), { ...Rows, connection: "" })).toBe(true);
    });

    it("is the listing's only for the panel's own drags: a file dragged from anywhere else keeps the strips", () => {
        expect(rowTakesDrop(FileItem, Rows)).toBe(false);
        expect(rowTakesDrop(TabItem, Rows)).toBe(false);
        expect(rowTakesDrop(carried(), { ...Rows, folder: false })).toBe(false);
        expect(rowTakesDrop({ ...FileItem, carried: { entries: [], conn: "" } } as DragItem, Rows)).toBe(false);
    });

    it("is found in the whole stack under the pointer, whatever lies over it, and only in the panel asked", () => {
        const layer = { getAttribute: () => null };
        const row = { getAttribute: (name: string) => (name === "data-dropfolder" ? `${Demo}/archive` : null) };
        const other = { getAttribute: (name: string) => (name === "data-dropfolder" ? "~/work/other-panel" : null) };
        // The drop layer is topmost; the row is under it.
        expect(folderRowOf([layer, row])).toBe(`${Demo}/archive`);
        expect(folderRowOf([layer, layer])).toBeUndefined();
        expect(folderRowOf([])).toBeUndefined();
        expect(folderRowOf(null)).toBeUndefined();
        expect(folderRowOf([layer, other, row], (found) => found === row)).toBe(`${Demo}/archive`);
        expect(folderRowOf([layer, other], (found) => found === row)).toBeUndefined();
    });

    it("is told from a file row, which the listing marks too, so that a drop on it is not read as the ground's", () => {
        const layer = { getAttribute: () => null };
        const attrs = (path: string, folderRow: boolean) => ({
            getAttribute: (name: string) =>
                name === "data-droprow" ? path : name === "data-dropfolder" && folderRow ? path : null,
        });
        const folderElem = attrs(`${Demo}/archive`, true);
        const fileElem = attrs(`${Demo}/notes.md`, false);
        const otherPanel = attrs("~/work/other-panel/readme.md", false);
        expect(listRowOf([layer, folderElem])).toEqual({ path: `${Demo}/archive`, folder: true });
        expect(listRowOf([layer, fileElem])).toEqual({ path: `${Demo}/notes.md`, folder: false });
        expect(listRowOf([layer, layer])).toBeNull();
        expect(listRowOf(null)).toBeNull();
        expect(listRowOf([layer, otherPanel, fileElem], (found) => found === fileElem)).toEqual({
            path: `${Demo}/notes.md`,
            folder: false,
        });
        expect(listRowOf([layer, otherPanel], (found) => found === fileElem)).toBeNull();
    });
});

describe("what is drawn over a listing while a file is dragged", () => {
    it("is the ring and the ghost of a split zone only when a zone is shown, never the ring alone", () => {
        expect(ringShown(FileItem, FolderPreview, null)).toBe(false);
        expect(ringShown(FileItem, FolderPreview, "right")).toBe(true);
        // Every other drag over a panel says "this panel takes the drag", with the ring, zone or none.
        expect(ringShown(FileItem, Term, null)).toBe(true);
        expect(ringShown(FileItem, FilePreview, null)).toBe(true);
        expect(ringShown(TabItem, FolderPreview, null)).toBe(true);
        expect(ringShown(FileItem, null, null)).toBe(false);
    });

    it("has the catcher over the zone's half, only while a zone is shown for a file", () => {
        expect(catcherShown(FileItem, "right")).toBe(true);
        expect(catcherShown(FileItem, "center")).toBe(true);
        expect(catcherShown(FileItem, null)).toBe(false);
        expect(catcherShown(TabItem, "right")).toBe(false);
        expect(catcherShown(SessionItem, "right")).toBe(false);
    });

    it("says the split's drop is the panel's while a zone is shown over it, and not over another panel", () => {
        const shown = { item: FileItem, x: 0, y: 0, target: FolderPreview, zone: "right" as const };
        expect(splitZoneOver(shown, "prev")).toBe(true);
        expect(splitZoneOver(shown, "other")).toBe(false);
        expect(splitZoneOver({ ...shown, zone: null }, "prev")).toBe(false);
        expect(splitZoneOver({ ...shown, target: null }, "prev")).toBe(false);
        expect(splitZoneOver(null, "prev")).toBe(false);
    });

    it("lays the catcher over the half of the panel the ghost shows, inset", () => {
        expect(ghostBounds(Panel, "right")).toEqual({ left: 304, top: 54, width: 192, height: 192 });
        expect(ghostBounds(Panel, "left")).toEqual({ left: 104, top: 54, width: 192, height: 192 });
        expect(ghostBounds(Panel, "up")).toEqual({ left: 104, top: 54, width: 392, height: 92 });
        expect(ghostBounds(Panel, "down")).toEqual({ left: 104, top: 154, width: 392, height: 92 });
        expect(ghostBounds(Panel, "center")).toEqual({ left: 104, top: 54, width: 392, height: 192 });
        expect(ghostBounds(Panel, null)).toBeNull();
        expect(ghostBounds(null, "right")).toBeNull();
    });
});

describe("the centre (open in this panel)", () => {
    it("is offered for a file over a preview showing a file on its connection", () => {
        expect(centerOffered(FileItem, FilePreview)).toBe(true);
        expect(centerOffered(FileItem, { ...FilePreview, connection: "me@box" })).toBe(false);
    });

    it("leaves a folder listing to Wave's own drop (copy into the folder)", () => {
        expect(centerOffered(FileItem, FolderPreview)).toBe(false);
    });

    it("is not offered for a folder, a tab or a session, nor over a terminal", () => {
        expect(centerOffered({ ...FileItem, isDir: true } as DragItem, FilePreview)).toBe(false);
        expect(centerOffered(TabItem, FilePreview)).toBe(false);
        expect(centerOffered(SessionItem, FilePreview)).toBe(false);
        expect(centerOffered(FileItem, Term)).toBe(false);
    });
});

describe("drop to layout action (FR-SHELL-060)", () => {
    it("moves a tab's main panel into the split", () => {
        expect(dropAction(TabItem, "right", Term)).toEqual({
            type: "move-tab-panel",
            tabId: "tabB",
            targetBlockId: "term",
            direction: "right",
        });
    });

    it("opens a file in a preview split, local files without a connection", () => {
        expect(dropAction(FileItem, "down", Term)).toEqual({
            type: "open-file",
            targetBlockId: "term",
            direction: "down",
            blockDef: { meta: { view: "preview", file: "/work/app/main.go" } },
        });
        const remote = { ...FileItem, connection: "me@box" } as DragItem;
        expect(dropAction(remote, "left", Term)).toMatchObject({
            blockDef: { meta: { view: "preview", file: "/work/app/main.go", connection: "me@box" } },
        });
    });

    it("opens a file in the preview under the pointer at the centre", () => {
        expect(dropAction(FileItem, "center", FilePreview)).toEqual({
            type: "open-file-here",
            targetBlockId: "prev",
            path: "/work/app/main.go",
            connection: "local",
        });
    });

    it("resumes a session in a terminal split", () => {
        expect(dropAction(SessionItem, "up", Term)).toEqual({
            type: "resume-session",
            id: "job1",
            targetBlockId: "term",
            direction: "up",
        });
    });

    it("does nothing without a zone, or at a centre the kind does not allow", () => {
        expect(dropAction(TabItem, null, Term)).toBeNull();
        expect(dropAction(TabItem, "center", Term)).toBeNull();
        expect(dropAction(SessionItem, "center", FilePreview)).toBeNull();
        expect(dropAction(FileItem, "center", FolderPreview)).toBeNull();
    });

    it("never drops a tab onto its own panels", () => {
        expect(targetAllowed(TabItem, "tabB")).toBe(false);
        expect(targetAllowed(TabItem, "tabA")).toBe(true);
        expect(targetAllowed(FileItem, "tabA")).toBe(true);
    });
});

describe("drag sources", () => {
    it("reads Wave's file browser rows", () => {
        expect(fileItemFromDragged({ uri: "wsh://local//work/app/main.go", relName: "main.go", isDir: false })).toEqual(
            {
                kind: "file",
                path: "/work/app/main.go",
                connection: "local",
                name: "main.go",
                isDir: false,
            }
        );
        expect(
            fileItemFromDragged({ uri: "wsh://me@box/~/notes.md", relName: "notes.md", isDir: false })
        ).toMatchObject({ path: "~/notes.md", connection: "me@box" });
        expect(fileItemFromDragged({ uri: "file:///x", relName: "x", isDir: false })).toBeNull();
        expect(fileItemFromDragged({ uri: "wsh://local/", relName: "", isDir: true })).toBeNull();
    });

    it("keeps what a drag of the file panel carries, and nothing for any other file", () => {
        const entries = [file("main.go"), folder("drafts")];
        const item = fileItemFromDragged({
            uri: "wsh://local//work/app/main.go",
            relName: "main.go",
            isDir: false,
            transfer: { entries, conn: "" },
        });
        expect(item.carried).toEqual({ entries, conn: "" });
        const bare = fileItemFromDragged({
            uri: "wsh://local//work/app/main.go",
            relName: "main.go",
            isDir: false,
            transfer: { entries: [], conn: "" },
        });
        expect("carried" in bare).toBe(false);
    });

    it("hands a tab over once it is dragged below the strip", () => {
        expect(tabDraggedOut(40, 36)).toBe(false);
        expect(tabDraggedOut(49, 36)).toBe(true);
    });

    it("splits a backend-laid pane in half of the target", () => {
        expect(halfSizes(20)).toEqual({ target: 10, added: 10 });
        expect(halfSizes(undefined)).toEqual({ target: 5, added: 5 });
    });
});

function makeSession(activeTabId = "tabA") {
    const perform = vi.fn(async () => {});
    const session = new DropSession({
        hitTest: (x, y) => (x >= Panel.left && x <= Panel.left + Panel.width && y >= Panel.top ? Term : null),
        activeTabId: () => activeTabId,
        perform,
    });
    return { session, perform };
}

describe("the drag session", () => {
    it("follows the pointer and drops on the zone under it", () => {
        const { session, perform } = makeSession();
        session.begin(TabItem, 300, 150);
        expect(session.state.zone).toBeNull();
        expect(session.move(490, 150)).toBe("right");
        expect(session.state.target.blockId).toBe("term");
        const action = session.drop();
        expect(action).toMatchObject({ type: "move-tab-panel", direction: "right" });
        expect(perform).toHaveBeenCalledWith(action);
        expect(session.active()).toBe(false);
    });

    it("cancels on Escape without any change (FR-SHELL-060-AC3)", () => {
        const { session, perform } = makeSession();
        const seen: unknown[] = [];
        session.subscribe((s) => seen.push(s));
        session.begin(SessionItem, 490, 150);
        expect(session.state.zone).toBe("right");
        expect(session.handleKey("a")).toBe(false);
        expect(session.handleKey("Escape")).toBe(true);
        expect(session.active()).toBe(false);
        expect(seen[seen.length - 1]).toBeNull();
        expect(session.drop(490, 150)).toBeNull();
        expect(perform).not.toHaveBeenCalled();
        expect(session.handleKey("Escape")).toBe(false);
    });

    it("drops nothing in the centre of a terminal or outside the panels", () => {
        const { session, perform } = makeSession();
        session.begin(FileItem, 300, 150);
        expect(session.drop()).toBeNull();
        session.begin(FileItem);
        expect(session.drop(10, 10)).toBeNull();
        expect(perform).not.toHaveBeenCalled();
    });

    it("offers no zone to a tab over its own panels", () => {
        const { session } = makeSession("tabB");
        session.begin(TabItem, 490, 150);
        expect(session.state.target).toBeNull();
        expect(session.state.zone).toBeNull();
    });
});
