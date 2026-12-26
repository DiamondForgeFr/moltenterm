// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of copy, cut, paste and drag stand on (FR-FILE-006 AC-8, AC-9, AC-11, AC-12): a fake engine that answers the
// check and the calls the way wavesrv does for the cases a test sets up, and a fake system clipboard that another application
// can change. Nothing here touches a file, a clock or the network, so a test reads what was asked of the engine and what was
// written (every call of `transfer` is a write) without waiting for anything.

import { vi } from "vitest";
import { lastSegment } from "./file-transfer";
import type { SelectionEntry } from "./selection";
import type { ClipboardIo } from "./use-file-transfer";

export const Demo = "~/work/demo";
export const Archive = "~/work/archive";

export const file = (name: string, dir = Demo): SelectionEntry => ({ path: `${dir}/${name}`, name, isDir: false });
export const folder = (name: string, dir = Demo): SelectionEntry => ({ path: `${dir}/${name}`, name, isDir: true });

export type Answer = FileTransferRtnData | Error | (() => Promise<FileTransferRtnData>);

export type EngineScript = {
    // The names that exist at the destination already.
    taken?: string[];
    // The names of the sources that are folders (the others are files).
    folders?: string[];
    outside?: boolean;
    boundpath?: string;
    // What the check says of one source, by name, over what the engine would say by itself.
    checks?: Record<string, Partial<FileTransferCheckEntry>>;
    // What the engine answers for one source, by name. Done when nothing is said.
    answers?: Record<string, Answer>;
    destcode?: string;
    // The check itself fails, or waits for its answer.
    checkWith?: () => Promise<FileTransferCheckRtnData>;
};

function hostOf(uri: string): string {
    const host = uri.replace(/^wsh:\/\//, "").split("/")[0];
    return host === "" ? "local" : host;
}

function pathOf(uri: string): string {
    const rest = uri.replace(/^wsh:\/\//, "");
    return rest.slice(rest.indexOf("/") + 1);
}

// A name made up of what the engine would add to keep both: "a.md" becomes "a (2).md".
export function keepNameOf(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)} (2)${name.slice(dot)}` : `${name} (2)`;
}

export function makeEngine(script: EngineScript = {}) {
    const writes: CommandFileTransferData[] = [];
    const checks: CommandFileTransferCheckData[] = [];
    const cancels: string[] = [];
    const taken = new Set(script.taken ?? []);
    const sourceFolders = new Set(script.folders ?? []);

    const check = vi.fn(async (data: CommandFileTransferCheckData): Promise<FileTransferCheckRtnData> => {
        checks.push(data);
        if (script.checkWith != null) {
            return script.checkWith();
        }
        const destHost = hostOf(data.desturi);
        const seen = new Set<string>();
        const entries = data.srcuris.map((srcuri): FileTransferCheckEntry => {
            const name = lastSegment(pathOf(srcuri));
            const base: FileTransferCheckEntry = {
                srcuri,
                name,
                kind: sourceFolders.has(name) ? "folder" : "file",
            };
            if (hostOf(srcuri) !== destHost) {
                return { ...base, code: "crosshost", ...script.checks?.[name] };
            }
            const sameName = seen.has(name);
            seen.add(name);
            const clash = taken.has(name);
            return {
                ...base,
                clash: clash || undefined,
                clashkind: clash ? base.kind : undefined,
                samename: sameName || undefined,
                keepname: clash || sameName ? keepNameOf(name) : undefined,
                ...script.checks?.[name],
            };
        });
        return {
            destpath: pathOf(data.desturi),
            destcode: script.destcode,
            outside: script.outside === true ? true : undefined,
            boundpath: script.outside === true ? (script.boundpath ?? "~/work/demo") : undefined,
            entries,
            clashes: entries.filter((entry) => entry.clash === true).length,
        };
    });

    const transfer = vi.fn(
        async (data: CommandFileTransferData, _opts: { timeout: number }): Promise<FileTransferRtnData> => {
            writes.push(data);
            const answer = script.answers?.[lastSegment(pathOf(data.srcuri))];
            if (answer == null) {
                return { status: "done" };
            }
            if (answer instanceof Error) {
                throw answer;
            }
            return typeof answer === "function" ? answer() : answer;
        }
    );

    const cancel = vi.fn(async (token: string) => {
        cancels.push(token);
    });

    return { check, transfer, cancel, writes, checks, cancels, taken };
}

// The system clipboard as the window sees it, which another application can change: each change is a new marker.
export function makeClipboard() {
    let counter = 0;
    const state = { marker: "", files: [] as string[] };
    const io: ClipboardIo = {
        copyFiles: vi.fn(async (paths: string[]) => {
            counter++;
            state.marker = `window-${counter}`;
            state.files = [...paths];
            return { result: "copied" as const, marker: state.marker };
        }),
        readFiles: vi.fn(async () => ({ marker: state.marker, files: [...state.files] })),
    };
    return {
        io,
        state,
        // Another application copied these files: its own marker, its own list.
        copyElsewhere(files: string[]) {
            counter++;
            state.marker = `elsewhere-${counter}`;
            state.files = [...files];
        },
        // Another application copied text, which holds no file.
        copyTextElsewhere() {
            counter++;
            state.marker = `text-${counter}`;
            state.files = [];
        },
    };
}

// A promise a test opens when it wants the call that holds it to answer.
export function makeGate<T>() {
    let open: (value: T) => void;
    let fail: (error: Error) => void;
    const promise = new Promise<T>((resolve, reject) => {
        open = resolve;
        fail = reject;
    });
    return { promise, open: (value: T) => open(value), fail: (error: Error) => fail(error) };
}
