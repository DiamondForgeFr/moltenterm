// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer has read of the merge reports (#3122), by what was read: a merged pull request, a merge queue run,
// or a rebase need (a PR and the merge that put it in conflict). The message that tells a merge leaves by itself, the
// message that asks for a rebase does not, and the two come from sources that speak in their own time (GitHub's list,
// the queue's run): each fact is read once, on its own, so a rebase need found after the merge was read is a message of
// its own (about that need alone), and one the developer put off ("Later") or handed over never comes back. An answer
// given for a PR covers the merges made up to it: a merge that GitHub reports late, because of another merge that had
// already happened when the developer answered, does not ask again; a merge made after it may.
//
// Only the READ is kept here, never "reported": a message that one view showed and nobody read must still show where
// the developer looks. It is kept in the page's storage so every view of the app sees what another one read (the
// `storage` event tells it at once), and it survives a restart of the app (the storage does); what is older than the
// merged list's window is forgotten. A queue run the developer read is also dismissed at wavesrv, which keeps it across
// a restart. Storage that is missing, refuses or holds something else is no failure: what was read stays in memory for
// this view.

export const ReportLedgerKey = "moltenterm:review-report-read";

// A merge older than the merged list's window (MergedDays, 7 days) is never reported again. The number is not imported:
// this leaf stays free of the stores, and a test holds the two together.
export const LedgerMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
// What one project keeps of each kind, the newest first: a bound for a project that merges a lot.
export const LedgerMaxPerDir = 200;

const Kinds = ["merged", "runs", "needs"] as const;
type Kind = (typeof Kinds)[number];

type DirRead = Record<Kind, Record<string, number>>;
type Read = Record<string, DirRead>;

export type LedgerEnv = {
    storage?: () => Storage;
    now?: () => number;
};

export type LedgerView = {
    mergedRead(dir: string, number: number): boolean;
    runRead(dir: string, id: string): boolean;
    // mergedAt: when the merge `after` happened: an answer given for this PR at that time or later covers it, whichever
    // merge it was given for.
    needRead(dir: string, number: number, after: number, mergedAt?: number): boolean;
};

// What the developer read at once: merges, a run, rebase needs.
export type ReadParts = {
    merged?: readonly number[];
    run?: string;
    needs?: readonly { number: number; after: number }[];
};

export function needKey(number: number, after: number): string {
    return `${number}<${after}`;
}

function emptyDir(): DirRead {
    return { merged: {}, runs: {}, needs: {} };
}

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
        const into = emptyDir();
        for (const kind of Kinds) {
            into[kind] = numbersOf((value as Record<string, unknown>)?.[kind]);
        }
        rtn[dir] = into;
    }
    return rtn;
}

function newest(entries: Record<string, number>, limit: number): Record<string, number> {
    const kept = Object.entries(entries)
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit);
    return Object.fromEntries(kept);
}

// pruneRead: what is older than the merged list's window is gone, and a project keeps its newest LedgerMaxPerDir of each
// kind.
export function pruneRead(read: Read, now: number): Read {
    const rtn: Read = {};
    for (const [dir, value] of Object.entries(read)) {
        const into = emptyDir();
        let any = false;
        for (const kind of Kinds) {
            const fresh = Object.fromEntries(
                Object.entries(value[kind] ?? {}).filter(([, at]) => now - at <= LedgerMaxAgeMs)
            );
            into[kind] = newest(fresh, LedgerMaxPerDir);
            any ||= Object.keys(into[kind]).length > 0;
        }
        if (any) {
            rtn[dir] = into;
        }
    }
    return rtn;
}

function unionRead(a: Read, b: Read): Read {
    const rtn: Read = {};
    for (const read of [a, b]) {
        for (const [dir, value] of Object.entries(read)) {
            const into = (rtn[dir] ??= emptyDir());
            for (const kind of Kinds) {
                for (const [key, at] of Object.entries(value[kind] ?? {})) {
                    into[kind][key] = Math.max(into[kind][key] ?? 0, at);
                }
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
            needRead: (dir, number, after, mergedAt) => {
                const needs = read[dir]?.needs ?? {};
                if (needs[needKey(number, after)] != null) {
                    return true;
                }
                return (
                    mergedAt != null &&
                    Object.entries(needs).some(([key, at]) => key.startsWith(`${number}<`) && at >= mergedAt)
                );
            },
        };
    }

    // markRead: the developer read these merges, this run and these needs.
    markRead(dir: string, parts: ReadParts) {
        const merged = parts.merged ?? [];
        const needs = parts.needs ?? [];
        if (!dir || (merged.length === 0 && needs.length === 0 && !parts.run)) {
            return;
        }
        const at = this.nowOf();
        const add: Read = { [dir]: emptyDir() };
        for (const number of merged) {
            add[dir].merged[String(number)] = at;
        }
        for (const need of needs) {
            add[dir].needs[needKey(need.number, need.after)] = at;
        }
        if (parts.run) {
            add[dir].runs[parts.run] = at;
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
