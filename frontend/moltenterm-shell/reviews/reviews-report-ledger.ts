// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer has read of the merge reports (#3122): the merged pull requests and the merge queue runs whose
// message left, by the developer closing it or by the time it was in front of them. A message is a fact the
// developer reads once, however many tab views of the project are open and in whichever order the two sources of
// the fact (GitHub's list and the queue's run) arrive: a fact read is spent, and a source that arrives late brings
// nothing back.
//
// Only the READ is kept here, never "reported": a message that one view showed and nobody read must still show where
// the developer looks. It is kept in the page's storage so every view of the app sees what another one read (the
// `storage` event tells it at once); it is state meant to last a moment, and a restart starts it over, as the queue's
// own `dismissed` mark (wavesrv) keeps what the developer read across a restart. Storage that is missing, refuses or
// holds something else is no failure: what was read stays in memory for this view.

export const ReportLedgerKey = "moltenterm:review-report-read";

// A merge older than the merged list's window (MergedDays, 7 days) is never reported again. The number is not imported:
// this leaf stays free of the stores, and a test holds the two together.
export const LedgerMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
// What one project keeps, the newest first: a bound for a project that merges a lot.
export const LedgerMaxPerDir = 200;

type DirRead = { merged: Record<string, number>; runs: Record<string, number> };
type Read = Record<string, DirRead>;

export type LedgerEnv = {
    storage?: () => Storage;
    now?: () => number;
};

export type LedgerView = {
    mergedRead(dir: string, number: number): boolean;
    runRead(dir: string, id: string): boolean;
};

function defaultStorage(): Storage {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

function numbersOf(value: unknown): Record<string, number> {
    const rtn: Record<string, number> = {};
    if (value == null || typeof value !== "object") {
        return rtn;
    }
    for (const [key, at] of Object.entries(value as Record<string, unknown>)) {
        if (typeof at === "number" && Number.isFinite(at)) {
            rtn[key] = at;
        }
    }
    return rtn;
}

// parseRead: what a stored text holds, tolerant of anything else (corrupt, another shape, another version).
export function parseRead(text: string): Read {
    const rtn: Read = {};
    if (!text) {
        return rtn;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return rtn;
    }
    const dirs = (parsed as { dirs?: unknown })?.dirs;
    if (dirs == null || typeof dirs !== "object") {
        return rtn;
    }
    for (const [dir, value] of Object.entries(dirs as Record<string, unknown>)) {
        const read = value as { merged?: unknown; runs?: unknown };
        rtn[dir] = { merged: numbersOf(read?.merged), runs: numbersOf(read?.runs) };
    }
    return rtn;
}

function newest(entries: Record<string, number>, limit: number): Record<string, number> {
    const kept = Object.entries(entries)
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit);
    return Object.fromEntries(kept);
}

// pruneRead: what is older than the merged list's window is gone, and a project keeps its newest LedgerMaxPerDir.
export function pruneRead(read: Read, now: number): Read {
    const rtn: Read = {};
    for (const [dir, value] of Object.entries(read)) {
        const fresh = (entries: Record<string, number>) =>
            Object.fromEntries(Object.entries(entries).filter(([, at]) => now - at <= LedgerMaxAgeMs));
        const merged = newest(fresh(value.merged), LedgerMaxPerDir);
        const runs = newest(fresh(value.runs), LedgerMaxPerDir);
        if (Object.keys(merged).length > 0 || Object.keys(runs).length > 0) {
            rtn[dir] = { merged, runs };
        }
    }
    return rtn;
}

function unionRead(a: Read, b: Read): Read {
    const rtn: Read = {};
    for (const read of [a, b]) {
        for (const [dir, value] of Object.entries(read)) {
            const into = (rtn[dir] ??= { merged: {}, runs: {} });
            for (const [key, at] of Object.entries(value.merged)) {
                into.merged[key] = Math.max(into.merged[key] ?? 0, at);
            }
            for (const [key, at] of Object.entries(value.runs)) {
                into.runs[key] = Math.max(into.runs[key] ?? 0, at);
            }
        }
    }
    return rtn;
}

export class ReportLedger {
    // What this view read, kept even when the storage refuses it.
    private memory: Read = {};
    private storageOf: () => Storage;
    private nowOf: () => number;

    constructor(env: LedgerEnv = {}) {
        this.storageOf = env.storage ?? defaultStorage;
        this.nowOf = env.now ?? Date.now;
    }

    private stored(): Read {
        try {
            return parseRead(this.storageOf()?.getItem(ReportLedgerKey) ?? "");
        } catch {
            return {};
        }
    }

    private all(): Read {
        return pruneRead(unionRead(this.memory, this.stored()), this.nowOf());
    }

    // view: what was read at this moment, to ask about many facts at once.
    view(): LedgerView {
        const read = this.all();
        return {
            mergedRead: (dir, number) => read[dir]?.merged[String(number)] != null,
            runRead: (dir, id) => read[dir]?.runs[id] != null,
        };
    }

    // markRead: the developer read these merges, and this run.
    markRead(dir: string, merged: readonly number[], run?: string) {
        if (!dir || (merged.length === 0 && !run)) {
            return;
        }
        const at = this.nowOf();
        const add: Read = { [dir]: { merged: {}, runs: {} } };
        for (const number of merged) {
            add[dir].merged[String(number)] = at;
        }
        if (run) {
            add[dir].runs[run] = at;
        }
        this.memory = pruneRead(unionRead(this.memory, add), at);
        try {
            this.storageOf()?.setItem(ReportLedgerKey, JSON.stringify({ v: 1, dirs: this.all() }));
        } catch {
            // The storage refuses (full, or off): this view keeps what it read in memory.
        }
    }
}

// watchLedger: calls onChange when another view of the app changed what was read (or the storage was cleared), and
// returns what stops it.
export function watchLedger(
    onChange: () => void,
    target: Pick<Window, "addEventListener" | "removeEventListener"> = globalThis.window
): () => void {
    if (target == null) {
        return () => {};
    }
    const onStorage = (e: StorageEvent) => {
        if (e.key == null || e.key === ReportLedgerKey) {
            onChange();
        }
    };
    target.addEventListener("storage", onStorage);
    return () => target.removeEventListener("storage", onStorage);
}
