// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where copy, cut, paste and drag stand in the panel (FR-FILE-006 AC-8, AC-9, AC-11, AC-12, TC-FILE-008): on the panel's
// model, drawn by the listing's view, with one drop that goes through the engine's check and no longer through the copy of
// `wsh file cp`. The files are read when the file is collected: a test's own 5 s must not pay for reading them.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { copyKeyHeld } from "./drag-copy-key";

const Directory = readFileSync(new URL("../../app/view/preview/preview-directory.tsx", import.meta.url), "utf8");
const DirectoryCode = Directory.replace(/\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const Model = readFileSync(new URL("../../app/view/preview/preview-model.tsx", import.meta.url), "utf8");
const Env = readFileSync(new URL("../../app/view/preview/previewenv.ts", import.meta.url), "utf8");
const Transfer = readFileSync(new URL("../../app/view/preview/preview-file-transfer.ts", import.meta.url), "utf8");
const Preload = readFileSync(new URL("../../../emain/preload.ts", import.meta.url), "utf8");
const Selection = readFileSync(new URL("./use-file-selection.ts", import.meta.url), "utf8");

describe("the listing's drop", () => {
    it("goes through the engine's check and run, never through the copy that `wsh file cp` uses", () => {
        expect(DirectoryCode).not.toContain("FileCopyCommand");
        expect(DirectoryCode).not.toContain("handleDropCopy");
        expect(Directory).toContain("transfer.drop(item.transfer, spot.folder, copyAtDrop.current())");
        expect(Directory).toContain("transfer.canDropAt(");
    });

    it("is one drop target for the whole listing, not one per row", () => {
        expect(Directory.match(/useDrop\(/g)).toHaveLength(1);
    });

    it("reads the copy key at the drop, from the platform's own drag events", () => {
        expect(Directory).toContain("copyAtDrop.current = copyKey.atDrop");
        expect(Directory).toContain("useDragCopyKey(hintActive, mac)");
    });

    it("finds the row under the pointer by the rows' own mark, and never makes the parent entry draggable", () => {
        expect(Directory).toContain("listRowOf(document.elementsFromPoint(");
        expect(Directory).toContain("data-droprow={rowPath}");
        expect(Directory).toContain("canDrag: !isParent");
    });

    it("asks the controller where a drop lands, and drops only where it takes it: a dragged row takes nothing", () => {
        expect(Directory).toContain("transfer.dropSpot(");
        expect(Directory).toContain("transfer.canDropAt(");
        expect(Directory).toContain("const flatList = recursiveKey != null;");
    });

    it("looks for the row in the whole stack under the pointer, never in the topmost element: the layer of the drag to split lies over it", () => {
        expect(DirectoryCode).not.toContain("elementFromPoint(");
        expect(DirectoryCode).not.toContain('closest<HTMLElement>("[data-dropfolder]")');
        expect(Directory).toContain("document.elementsFromPoint(");
    });

    it("draws no hint and no row of its own while a split zone is shown over the panel", () => {
        expect(Directory).toContain("useAtomValue(splitZoneOverAtom(model.blockId))");
        expect(Directory).toContain("dragOver && dragItem?.transfer != null && !splitting");
        expect(Directory).toContain("!splitting && dropTarget?.takes");
    });

    it("never reads the whole state of the drag to split, which is written at each move of the pointer", () => {
        expect(DirectoryCode).not.toContain("panelDropStateAtom");
    });

    it("concludes nothing from a read that failed or stopped half way: a cut that waits keeps its entries", () => {
        expect(DirectoryCode).toContain("let complete = false;");
        expect(DirectoryCode).toContain("complete = true;");
        expect(DirectoryCode).toContain("setListing({ conn, dirPath, version: refreshVersion, entries, complete });");
        expect(DirectoryCode).toMatch(/!listing\.complete \|\|/);
        expect(DirectoryCode).toContain("transfer.seen(");
    });

    it("carries the selection's entries with the row that is dragged, taken when the drag begins", () => {
        expect(Directory).toContain("selection.dragEntries(idx)");
        expect(Selection).toContain("dragEntries(index: number)");
    });
});

describe("the panel's model", () => {
    it("holds the transfer next to the removal, and takes the controller down with the panel", () => {
        expect(Model).toContain("fileTransfer = makePreviewFileTransfer(this)");
        expect(Model).toContain("this.fileTransfer.held = () => this.fileRemove.busy || this.give.draft != null;");
        expect(Transfer).toContain("attachFileTransfer(");
    });

    it("shows what waits to be moved in the panel's header", () => {
        expect(Model).toContain("viewTextChildren.push(...this.fileTransfer.pills(get))");
    });

    it("is given the engine's three calls, and nothing else of the transfer", () => {
        for (const call of ["FileTransferCheckCommand", "FileTransferCommand", "FileTransferCancelCommand"]) {
            expect(Env, call).toContain(call);
            expect(Transfer, call).toContain(call);
        }
    });

    it("reaches the system clipboard only through the preload's two guarded channels", () => {
        expect(Transfer).toContain("copyFilesToClipboard");
        expect(Transfer).toContain("readClipboardFiles");
        expect(Preload).toContain("moltenterm-copy-files");
        expect(Preload).toContain("moltenterm-read-clipboard-files");
    });

    it("is marked as a patch of a Wave file, in each file of Wave's that it touches", () => {
        for (const source of [Directory, Model, Env]) {
            expect(source).toContain("MOLTENTERM-PATCH (#2899)");
        }
    });
});

describe("the key that makes a drop a copy", () => {
    it("is Option on macOS and Ctrl elsewhere, and never the other platform's modifier", () => {
        expect(copyKeyHeld({ altKey: true }, true)).toBe(true);
        expect(copyKeyHeld({ ctrlKey: true }, true)).toBe(false);
        expect(copyKeyHeld({ metaKey: true }, true)).toBe(false);
        expect(copyKeyHeld({ ctrlKey: true }, false)).toBe(true);
        expect(copyKeyHeld({ altKey: true }, false)).toBe(false);
        expect(copyKeyHeld({ metaKey: true }, false)).toBe(false);
        expect(copyKeyHeld({}, true)).toBe(false);
        expect(copyKeyHeld({}, false)).toBe(false);
    });
});
