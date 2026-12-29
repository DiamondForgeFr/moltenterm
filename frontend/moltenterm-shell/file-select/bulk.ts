// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The runner of the file panel's bulk actions (FR-FILE-006 AC-11, DS-FILE-013). Move to trash and Delete permanently run
// on it now; paste and drag run on it in the next slices. It knows nothing of files, of React or of the clock: it is
// given the entries, what to do with one of them and what to do once at the end.
//
//   - Entries run one after the other, in the order given. A failure is that entry's, and never stops the others.
//   - Cancel takes effect between two entries: the one in progress finishes, the ones after it are not touched and are
//     reported as left alone.
//   - An entry that never answers does not hold the run for ever: once the caller gives up waiting for it (abandon), the
//     run ends there. That entry is reported as unknown, which is neither done nor failed (it may still go through), the
//     ones after it as left alone, and whatever it answers later changes nothing.
//   - When the run is over, however it ended, the listing is refreshed once, and the report names each entry that failed
//     with its reason.
//
// The list is copied when the run starts: what runs is the list that was given, whatever happens to the caller's array.

// Not a union on `ok`: the project builds without strict null checks, which does not narrow one. `unknown` is an entry
// that gave no answer in time: it may or may not have gone through.
export type BulkOutcome = { ok: boolean; reason?: string; detail?: string; unknown?: boolean };

export type BulkCancel = {
    readonly cancelled: boolean;
    readonly abandoned: boolean;
    // Resolves when the caller gives up waiting for the entry in progress.
    readonly whenAbandoned: Promise<void>;
    cancel: () => void;
    // Stops waiting for the entry in progress (and cancels the ones after it).
    abandon: () => void;
};

export function makeBulkCancel(): BulkCancel {
    let cancelled = false;
    let abandoned = false;
    let release: () => void = () => {};
    const whenAbandoned = new Promise<void>((resolve) => (release = resolve));
    return {
        get cancelled() {
            return cancelled;
        },
        get abandoned() {
            return abandoned;
        },
        whenAbandoned,
        cancel: () => {
            cancelled = true;
        },
        abandon: () => {
            cancelled = true;
            abandoned = true;
            release();
        },
    };
}

// Why an entry did not go through: our own sentence, and the system's or the backend's own words when we have none that
// says it better, which are shown under ours and never alone.
export type BulkWhy = { reason: string; detail?: string };

export type BulkFailure<T> = { item: T; reason: string; detail?: string };

export type BulkReport<T> = {
    total: number;
    done: T[];
    failed: BulkFailure<T>[];
    // The entries that gave no answer in time: they may still go through.
    unknown: BulkFailure<T>[];
    // The entries the run never reached because it was cancelled: nothing was done to them.
    left: T[];
    cancelled: boolean;
};

export type BulkProgress<T> = {
    // The entry about to run, and its place (from 0) among the total.
    index: number;
    total: number;
    item: T;
};

export type BulkRun<T> = {
    items: readonly T[];
    // One entry. A rejection is that entry's failure, worded by `describeError`.
    run: (item: T) => Promise<BulkOutcome>;
    describeError?: (e: unknown) => string | BulkWhy;
    // The reason given to the entry that was abandoned.
    unknownReason?: () => string;
    cancel?: BulkCancel;
    onProgress?: (progress: BulkProgress<T>) => void;
    // The listing's refresh: called once, when the run is over.
    refresh: () => void;
};

function messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e ?? "");
}

function whyOf<T>(opts: BulkRun<T>, e: unknown): BulkWhy {
    try {
        const why = (opts.describeError ?? messageOf)(e);
        return typeof why === "string" ? { reason: why } : why;
    } catch {
        return { reason: messageOf(e) };
    }
}

// Never rejects: a late rejection of an abandoned entry has nowhere to go and nothing to say.
async function answerOf<T>(opts: BulkRun<T>, item: T): Promise<BulkOutcome> {
    try {
        return await opts.run(item);
    } catch (e) {
        return { ok: false, ...whyOf(opts, e) };
    }
}

// The entry's answer, or null when the caller gave up waiting for it first.
function runOne<T>(opts: BulkRun<T>, item: T): Promise<BulkOutcome | null> {
    const answer = answerOf(opts, item);
    if (opts.cancel == null) {
        return answer;
    }
    return Promise.race([answer, opts.cancel.whenAbandoned.then(() => null)]);
}

// What the caller does with a step must not stop the run: the entries after it still wait for their turn.
function announce<T>(opts: BulkRun<T>, progress: BulkProgress<T>) {
    try {
        opts.onProgress?.(progress);
    } catch (e) {
        console.error("A bulk action's progress listener failed:", messageOf(e));
    }
}

export async function runBulk<T>(opts: BulkRun<T>): Promise<BulkReport<T>> {
    const items = [...opts.items];
    const report: BulkReport<T> = { total: items.length, done: [], failed: [], unknown: [], left: [], cancelled: false };
    try {
        for (let index = 0; index < items.length; index++) {
            if (opts.cancel?.cancelled) {
                report.cancelled = true;
                report.left = items.slice(index);
                break;
            }
            const item = items[index];
            announce(opts, { index, total: items.length, item });
            const outcome = await runOne(opts, item);
            if (outcome == null) {
                report.cancelled = true;
                report.unknown.push({ item, reason: opts.unknownReason?.() ?? "" });
                report.left = items.slice(index + 1);
                break;
            }
            if (outcome.unknown) {
                report.unknown.push({ item, reason: outcome.reason ?? "", detail: outcome.detail });
            } else if (outcome.ok) {
                report.done.push(item);
            } else {
                report.failed.push({ item, reason: outcome.reason ?? "", detail: outcome.detail });
            }
        }
    } finally {
        try {
            opts.refresh();
        } catch (e) {
            console.error("The listing did not refresh after a bulk action:", messageOf(e));
        }
    }
    return report;
}
