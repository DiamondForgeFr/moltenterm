// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a Copy or a Cut of the file panel left, as the window remembers it (FR-FILE-006 AC-8, AC-9). The system clipboard
// carries a copy for other applications; this record is what MoltenTerm itself pastes, so that a paste is what was copied and
// never today's selection, and so that a Cut, which writes nothing to the system, still has something to paste.
//
//   copy   the entries were put on the system clipboard (or, where the platform or the connection cannot carry them, kept
//          here only). A paste copies them into the folder the panel shows, as often as the developer pastes.
//   cut    nothing is written outside the window. The entries are dimmed until they are pasted (they move), or the cut is
//          cancelled: Escape, another copy or cut, files copied by another application, or the entries gone.
//
// The record is valid while the system clipboard is as it was when the record was made: the marker is the digest of the
// clipboard at that moment (emain/moltenterm-file-clipboard.ts), and a paste compares it with the clipboard's marker now.
// When they differ, something else was copied meanwhile: the record is dropped (a cut is cancelled) and what the clipboard
// holds now is what is pasted. Files that another application put there are copied, never moved, whatever that application
// says: a "cut" of another application is not read.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, useAtomValue, type PrimitiveAtom } from "jotai";
import { parentOf, sameFolder } from "./file-transfer";
import type { SelectionEntry } from "./selection";

export type TransferRecordMode = "copy" | "cut";

export type TransferRecord = {
    id: string;
    mode: TransferRecordMode;
    // The entries as they were when copied or cut. A later change of the selection changes nothing here.
    entries: readonly SelectionEntry[];
    // The connection they are on, empty or "local" for this computer.
    conn: string;
    // The folder the panel showed, and the panel that holds the dimmed rows and the header's pill.
    dir: string;
    panel: string;
    refresh: () => void;
    // The system clipboard's marker when the record was made; "" where it cannot be read.
    marker: string;
    // The entries are on the system clipboard (a copy of this computer's files where the platform carries them).
    onSystem: boolean;
};

export type ClipboardFiles = { marker: string; files: string[] };

// What a paste pastes now.
export type Pasted = { kind: "record"; record: TransferRecord } | { kind: "files"; files: string[] } | { kind: "none" };

export type ListingSeen = {
    conn: string;
    dir: string;
    // The paths of the whole folder, unfiltered, as it is now.
    paths: string[];
};

let recordCounter = 0;

export function makeRecordId(): string {
    recordCounter++;
    return `record-${recordCounter}`;
}

export class TransferClipboard {
    private static instance: TransferClipboard | null = null;

    recordAtom = atom<TransferRecord>(null) as PrimitiveAtom<TransferRecord>;

    static getInstance(): TransferClipboard {
        if (!TransferClipboard.instance) {
            TransferClipboard.instance = new TransferClipboard();
        }
        return TransferClipboard.instance;
    }

    static resetInstance(): void {
        TransferClipboard.instance = null;
    }

    get record(): TransferRecord {
        return globalStore.get(this.recordAtom);
    }

    put(record: TransferRecord) {
        globalStore.set(this.recordAtom, record);
    }

    clear() {
        globalStore.set(this.recordAtom, null);
    }

    // True when a cut was waiting, which is now cancelled.
    cancelCut(): boolean {
        if (this.record?.mode !== "cut") {
            return false;
        }
        this.clear();
        return true;
    }

    // What a paste pastes, given what the system clipboard holds now. A record whose marker is not the clipboard's was
    // overtaken by another copy: it is dropped, a cut with it.
    resolve(clip: ClipboardFiles): Pasted {
        const record = this.record;
        if (record != null && record.marker === clip.marker) {
            return { kind: "record", record };
        }
        if (record != null) {
            this.clear();
        }
        return clip.files.length > 0 ? { kind: "files", files: clip.files } : { kind: "none" };
    }

    // A cut that is being pasted is spent when its run starts: a second paste has nothing to move, whatever the first one
    // does.
    spend(record: TransferRecord) {
        if (record.mode === "cut" && this.record?.id === record.id) {
            this.clear();
        }
    }

    // What a cut still holds after its run: the entries that were not written. Nothing is put back when a newer copy or cut
    // took the clipboard's place meanwhile.
    keepRest(record: TransferRecord, rest: readonly SelectionEntry[]) {
        if (record.mode !== "cut" || rest.length === 0 || this.record != null) {
            return;
        }
        this.put({ ...record, entries: rest });
    }

    // The entries of a record that the folder shown no longer holds are gone: a cut does not wait for them. Only the entries
    // whose own folder is the one shown are judged, and only by the whole folder, never by what a filter shows of it.
    prune(seen: ListingSeen) {
        const record = this.record;
        if (record == null || record.mode !== "cut" || !sameConn(record.conn, seen.conn)) {
            return;
        }
        const present = new Set(seen.paths);
        const rest = record.entries.filter(
            (entry) => !sameFolder(parentOf(entry.path), seen.dir) || present.has(entry.path)
        );
        if (rest.length === record.entries.length) {
            return;
        }
        if (rest.length === 0) {
            this.clear();
            return;
        }
        this.put({ ...record, entries: rest });
    }
}

function sameConn(a: string, b: string): boolean {
    const norm = (conn: string) => (conn == null || conn === "" ? "local" : conn);
    return norm(a) === norm(b);
}

// The paths of a cut, which a panel dims where it shows them. Empty for a copy.
export function cutPathsOf(record: TransferRecord, conn: string): ReadonlySet<string> {
    if (record?.mode !== "cut" || !sameConn(record.conn, conn)) {
        return NoPaths;
    }
    return new Set(record.entries.map((entry) => entry.path));
}

const NoPaths: ReadonlySet<string> = new Set<string>();

export function useTransferRecord(clipboard: TransferClipboard = TransferClipboard.getInstance()): TransferRecord {
    return useAtomValue(clipboard.recordAtom);
}
