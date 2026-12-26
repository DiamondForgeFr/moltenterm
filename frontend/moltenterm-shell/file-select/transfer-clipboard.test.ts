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

    it("is spent by its own paste: the same record is not moved a second time", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md")]);
        clipboard.put(cut);
        clipboard.spend(cut);
        expect(clipboard.record).toBeNull();
        expect(clipboard.resolve({ marker: "m1", files: [] })).toEqual({ kind: "none" });
    });

    it("is not spent for another record, and a copy is never spent", () => {
        const clipboard = new TransferClipboard();
        const old = record("cut", [file("a.md")]);
        const newer = record("cut", [file("b.md")]);
        clipboard.put(newer);
        clipboard.spend(old);
        expect(clipboard.record).toBe(newer);
        const copy = record("copy", [file("c.md")]);
        clipboard.put(copy);
        clipboard.spend(copy);
        expect(clipboard.record).toBe(copy);
    });

    it("keeps what a run did not write, unless a newer copy or cut took the clipboard's place meanwhile", () => {
        const clipboard = new TransferClipboard();
        const cut = record("cut", [file("a.md"), file("b.md")]);
        clipboard.put(cut);
        clipboard.spend(cut);
        clipboard.keepRest(cut, [file("b.md")]);
        expect(clipboard.record?.mode).toBe("cut");
        expect(clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md"]);

        const next = new TransferClipboard();
        next.put(cut);
        next.spend(cut);
        const newer = record("copy", [file("z.md")]);
        next.put(newer);
        next.keepRest(cut, [file("b.md")]);
        expect(next.record).toBe(newer);

        const none = new TransferClipboard();
        none.keepRest(cut, []);
        none.keepRest(record("copy", [file("a.md")]), [file("a.md")]);
        expect(none.record).toBeNull();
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
