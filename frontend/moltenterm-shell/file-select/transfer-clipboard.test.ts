// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a Copy or a Cut leaves for the paste (FR-FILE-006 AC-8, AC-9, TC-FILE-008): the record is valid while the system
// clipboard is as it was, a cut is spent by its paste, and what a folder no longer holds is no longer waiting. Pure: the
// record is held in an atom of its own and no file, clock or clipboard is touched.

import { describe, expect, it } from "vitest";
import type { SelectionEntry } from "./selection";
import { cutPathsOf, makeRecordId, TransferClipboard, type TransferRecord } from "./transfer-clipboard";
import { Archive, Demo, file, folder } from "./transfer-test-kit";

function record(
    mode: TransferRecord["mode"],
    entries: SelectionEntry[],
    extra: Partial<TransferRecord> = {}
): TransferRecord {
    return {
        id: makeRecordId(),
        mode,
        entries,
        conn: "",
        dir: Demo,
        panel: "panel-1",
        refresh: () => {},
        marker: "m1",
        onSystem: true,
        ...extra,
    };
}

describe("what a paste pastes", () => {
    it("is the record while the system clipboard is as it was when the record was made", () => {
        const clipboard = new TransferClipboard();
        const copy = record("copy", [file("a.md")]);
        clipboard.put(copy);
        expect(clipboard.resolve({ marker: "m1", files: ["/x/other"] })).toEqual({ kind: "record", record: copy });
        expect(clipboard.record).toBe(copy);
    });

    it("is what the clipboard holds now once another application copied, and the record, a cut included, is dropped", () => {
        const clipboard = new TransferClipboard();
        clipboard.put(record("cut", [file("a.md")]));
        expect(clipboard.resolve({ marker: "elsewhere", files: ["/x/other.md"] })).toEqual({
            kind: "files",
            files: ["/x/other.md"],
        });
        expect(clipboard.record).toBeNull();
    });

    it("is nothing when the clipboard holds no file, and the record is dropped all the same", () => {
        const clipboard = new TransferClipboard();
        clipboard.put(record("copy", [file("a.md")]));
        expect(clipboard.resolve({ marker: "text", files: [] })).toEqual({ kind: "none" });
        expect(clipboard.record).toBeNull();
        expect(clipboard.resolve({ marker: "", files: [] })).toEqual({ kind: "none" });
    });

    it("pastes a copy as often as it is asked, and the entries it holds are the ones that were copied", () => {
        const clipboard = new TransferClipboard();
        const entries = [file("a.md"), file("b.md")];
        clipboard.put(record("copy", entries));
        for (let i = 0; i < 3; i++) {
            const pasted = clipboard.resolve({ marker: "m1", files: [] });
            expect(pasted.kind === "record" && pasted.record.entries.map((entry) => entry.name)).toEqual([
                "a.md",
                "b.md",
            ]);
        }
    });
});

describe("a cut", () => {
    it("is cancelled by cancelCut, and a copy is not", () => {
        const clipboard = new TransferClipboard();
        clipboard.put(record("cut", [file("a.md")]));
        expect(clipboard.cancelCut()).toBe(true);
        expect(clipboard.record).toBeNull();
        clipboard.put(record("copy", [file("a.md")]));
        expect(clipboard.cancelCut()).toBe(false);
        expect(clipboard.record?.mode).toBe("copy");
        expect(new TransferClipboard().cancelCut()).toBe(false);
    });

    it("is taken by the paste that resolves it: a second paste, in any panel, finds it taken and moves nothing", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")]);
        clipboard.put(cut);
        const first = clipboard.resolve({ marker: "m1", files: ["/x/a.md"] });
        expect(first).toEqual({ kind: "record", record: cut });
        expect(clipboard.take(cut)).toBe(true);
        // The record stays, dimmed, while it is asked about or moved.
        expect(clipboard.record?.id).toBe(cut.id);
        expect(clipboard.record?.taken).toBe(true);
        expect(clipboard.resolve({ marker: "m1", files: ["/x/a.md"] })).toEqual({ kind: "taken" });
        expect(clipboard.take(cut)).toBe(false);
    });

    it("cannot be cancelled while it is taken: Escape in another panel leaves the question and the run alone", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")]);
        clipboard.put(cut);
        clipboard.take(cut);
        expect(clipboard.cancelCut()).toBe(false);
        expect(clipboard.record?.taken).toBe(true);
        clipboard.release(cut);
        expect(clipboard.cancelCut()).toBe(true);
    });

    it("is given back when its paste ends without writing, and only to the record that was taken", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")]);
        clipboard.put(cut);
        clipboard.take(cut);
        clipboard.release(cut);
        expect(clipboard.record?.taken).toBe(false);
        expect(clipboard.resolve({ marker: "m1", files: [] })).toMatchObject({ kind: "record" });

        // A newer copy replaced it while it was taken: nothing is given back, and nothing of the old one comes back.
        const next = new TransferClipboard();
        next.put(cut);
        next.take(cut);
        const newer = record("copy", [file("z.md")]);
        next.put(newer);
        next.release(cut);
        expect(next.record).toBe(newer);
    });

    it("is not taken twice, nor by another record's paste, and a copy is never taken", () => {
        const clipboard = new TransferClipboard();
        const old = record("cut", [file("a.md")]);
        const newer = record("cut", [file("b.md")]);
        clipboard.put(newer);
        expect(clipboard.take(old)).toBe(false);
        expect(clipboard.record?.taken).toBeUndefined();
        const copy = record("copy", [file("c.md")]);
        clipboard.put(copy);
        expect(clipboard.take(copy)).toBe(true);
        expect(clipboard.record).toBe(copy);
        expect(clipboard.take(copy)).toBe(true);
    });

    it("keeps what a run did not write, unless a newer copy or cut took the clipboard's place meanwhile", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md"), file("b.md")]);
        clipboard.put(cut);
        clipboard.take(cut);
        clipboard.settle(cut, [file("b.md")]);
        expect(clipboard.record?.mode).toBe("cut");
        expect(clipboard.record?.taken).toBe(false);
        expect(clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md"]);

        const next = new TransferClipboard();
        next.put(cut);
        next.take(cut);
        const newer = record("copy", [file("z.md")]);
        next.put(newer);
        next.settle(cut, [file("b.md")]);
        expect(next.record).toBe(newer);

        const none = new TransferClipboard();
        none.settle(cut, []);
        none.settle(record("copy", [file("a.md")]), [file("a.md")]);
        expect(none.record).toBeNull();
    });

    it("is spent when everything moved: the system clipboard still names the files that are gone, and pastes nothing here", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")]);
        clipboard.put(cut);
        clipboard.take(cut);
        clipboard.settle(cut, []);
        expect(clipboard.record).toBeNull();
        expect(clipboard.resolve({ marker: "m1", files: ["/x/a.md"] })).toEqual({ kind: "none" });
        // Another copy changes the clipboard: its files are pasted as ever.
        expect(clipboard.resolve({ marker: "m2", files: ["/x/other.md"] })).toEqual({
            kind: "files",
            files: ["/x/other.md"],
        });
        // An unreadable clipboard (no marker) is never taken for the spent one.
        const blind = new TransferClipboard();
        const unread = record("cut", [file("a.md")], { marker: "" });
        blind.put(unread);
        blind.take(unread);
        blind.settle(unread, []);
        expect(blind.resolve({ marker: "", files: ["/x/a.md"] })).toEqual({ kind: "files", files: ["/x/a.md"] });
    });

    it("leaves no spent clipboard behind when it never went on the system clipboard: what is there is another copy's", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")], { onSystem: false });
        clipboard.put(cut);
        clipboard.take(cut);
        clipboard.settle(cut, []);
        expect(clipboard.resolve({ marker: "m1", files: ["/x/older.md"] })).toEqual({
            kind: "files",
            files: ["/x/older.md"],
        });
    });

    it("is spent too when its entries are all gone from their folder while the clipboard still names them", () => {
        const clipboard = new TransferClipboard();
        clipboard.put(record("cut", [file("a.md")]));
        clipboard.prune({ conn: "", dir: Demo, paths: [] });
        expect(clipboard.record).toBeNull();
        expect(clipboard.resolve({ marker: "m1", files: [`${Demo}/a.md`] })).toEqual({ kind: "none" });
    });

    it("keeps its taken mark when a folder is read again meanwhile, and a cut never goes back to waiting by itself", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md"), file("b.md")]);
        clipboard.put(cut);
        clipboard.take(cut);
        clipboard.prune({ conn: "", dir: Demo, paths: [`${Demo}/a.md`] });
        expect(clipboard.record?.entries.map((entry) => entry.name)).toEqual(["a.md"]);
        expect(clipboard.record?.taken).toBe(true);
    });

    it("lets go of the entries a folder no longer holds, and of itself when none is left", () => {
        const clipboard = new TransferClipboard();
        clipboard.put(record("cut", [file("a.md"), file("b.md")]));
        clipboard.prune({ conn: "", dir: Demo, paths: [`${Demo}/b.md`, `${Demo}/other.md`] });
        expect(clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md"]);
        clipboard.prune({ conn: "", dir: Demo, paths: [] });
        expect(clipboard.record).toBeNull();
    });

    it("is not judged by a folder that is not the one its entries are in, nor by another connection's listing", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")]);
        clipboard.put(cut);
        clipboard.prune({ conn: "", dir: Archive, paths: [] });
        expect(clipboard.record).toBe(cut);
        clipboard.prune({ conn: "dev-box", dir: Demo, paths: [] });
        expect(clipboard.record).toBe(cut);
        clipboard.prune({ conn: "local", dir: `${Demo}/`, paths: [] });
        expect(clipboard.record).toBeNull();
    });

    it("never prunes a copy: a copy is still on the system clipboard whatever happens to its source", () => {
        const clipboard = new TransferClipboard();
        const copy = record("copy", [file("a.md")]);
        clipboard.put(copy);
        clipboard.prune({ conn: "", dir: Demo, paths: [] });
        expect(clipboard.record).toBe(copy);
    });
});

describe("what a panel dims", () => {
    it("is the paths of a cut, where the panel is on the connection the cut is on", () => {
        const cut = record("cut", [file("a.md"), folder("drafts")]);
        expect([...cutPathsOf(cut, "")].sort()).toEqual([`${Demo}/a.md`, `${Demo}/drafts`]);
        expect(cutPathsOf(cut, "local").size).toBe(2);
        expect(cutPathsOf(cut, "dev-box").size).toBe(0);
    });

    it("is nothing for a copy, and nothing without a record", () => {
        expect(cutPathsOf(record("copy", [file("a.md")]), "").size).toBe(0);
        expect(cutPathsOf(null, "").size).toBe(0);
    });
});
