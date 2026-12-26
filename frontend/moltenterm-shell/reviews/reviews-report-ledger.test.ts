// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { MergedDays } from "./reviews-merged-model";
import {
    LedgerMaxAgeMs,
    LedgerMaxPerDir,
    parseRead,
    pruneRead,
    ReportLedger,
    ReportLedgerKey,
    watchLedger,
} from "./reviews-report-ledger";

class FakeStorage {
    items = new Map<string, string>();
    getItem(key: string): string {
        return this.items.get(key) ?? null;
    }
    setItem(key: string, value: string) {
        this.items.set(key, value);
    }
}

function ledgerOver(storage: unknown, clock: { now: number }): ReportLedger {
    return new ReportLedger({ storage: () => storage as Storage, now: () => clock.now });
}

describe("the merge reports' read ledger (#3122)", () => {
    it("remembers the merges and the run that were read, per project", () => {
        const clock = { now: 1_000_000 };
        const ledger = ledgerOver(new FakeStorage(), clock);
        ledger.markRead("/atelier", [4412, 4415], "run-1");
        const view = ledger.view();
        expect(view.mergedRead("/atelier", 4412)).toBe(true);
        expect(view.mergedRead("/atelier", 4415)).toBe(true);
        expect(view.mergedRead("/atelier", 4417)).toBe(false);
        expect(view.runRead("/atelier", "run-1")).toBe(true);
        expect(view.runRead("/atelier", "run-2")).toBe(false);
        expect(view.mergedRead("/other", 4412)).toBe(false);
    });

    it("is shared by two views over the same storage, and what one read the other sees", () => {
        const storage = new FakeStorage();
        const clock = { now: 5_000 };
        const here = ledgerOver(storage, clock);
        const there = ledgerOver(storage, clock);
        expect(there.view().mergedRead("/atelier", 4412)).toBe(false);
        here.markRead("/atelier", [4412]);
        expect(there.view().mergedRead("/atelier", 4412)).toBe(true);
        there.markRead("/atelier", [4415]);
        expect(here.view().mergedRead("/atelier", 4412)).toBe(true);
        expect(here.view().mergedRead("/atelier", 4415)).toBe(true);
    });

    it("tells a view that another one read, through the storage event, and stops when asked", () => {
        const listeners = new Set<(e: StorageEvent) => void>();
        const target = {
            addEventListener: (_type: string, listener: (e: StorageEvent) => void) => listeners.add(listener),
            removeEventListener: (_type: string, listener: (e: StorageEvent) => void) => listeners.delete(listener),
        };
        const changed = vi.fn();
        const stop = watchLedger(changed, target as unknown as Window);
        const emit = (key: string) => listeners.forEach((l) => l({ key } as StorageEvent));
        emit("something-else");
        expect(changed).not.toHaveBeenCalled();
        emit(ReportLedgerKey);
        expect(changed).toHaveBeenCalledTimes(1);
        emit(null);
        expect(changed).toHaveBeenCalledTimes(2);
        stop();
        expect(listeners.size).toBe(0);
    });

    it("keeps what it read in memory when the storage is missing, refuses or throws", () => {
        const clock = { now: 9_000 };
        const none = ledgerOver(null, clock);
        none.markRead("/atelier", [1]);
        expect(none.view().mergedRead("/atelier", 1)).toBe(true);

        const refusing = {
            getItem: () => {
                throw new Error("denied");
            },
            setItem: () => {
                throw new Error("quota");
            },
        };
        const refused = ledgerOver(refusing, clock);
        expect(() => refused.markRead("/atelier", [2], "run-9")).not.toThrow();
        expect(refused.view().mergedRead("/atelier", 2)).toBe(true);
        expect(refused.view().runRead("/atelier", "run-9")).toBe(true);

        const failing = new ReportLedger({
            storage: () => {
                throw new Error("no storage here");
            },
            now: () => clock.now,
        });
        failing.markRead("/atelier", [3]);
        expect(failing.view().mergedRead("/atelier", 3)).toBe(true);
    });

    it("is tolerant of a corrupt or foreign value, and writes over it", () => {
        const storage = new FakeStorage();
        const clock = { now: 20_000 };
        for (const text of ["not json", "[]", "null", '{"dirs": 3}', '{"dirs":{"/a":{"merged":{"1":"x"},"runs":7}}}']) {
            storage.setItem(ReportLedgerKey, text);
            const ledger = ledgerOver(storage, clock);
            expect(ledger.view().mergedRead("/a", 1)).toBe(false);
            ledger.markRead("/a", [5]);
            expect(ledger.view().mergedRead("/a", 5)).toBe(true);
            expect(parseRead(storage.getItem(ReportLedgerKey))["/a"].merged["5"]).toBe(20_000);
        }
    });

    it("forgets what is older than the merged list's window, and bounds a project's size", () => {
        const clock = { now: 1_000_000_000 };
        const storage = new FakeStorage();
        const ledger = ledgerOver(storage, clock);
        ledger.markRead("/atelier", [1], "old-run");
        clock.now += LedgerMaxAgeMs - 1;
        expect(ledger.view().mergedRead("/atelier", 1)).toBe(true);
        clock.now += 2;
        expect(ledger.view().mergedRead("/atelier", 1)).toBe(false);
        expect(ledger.view().runRead("/atelier", "old-run")).toBe(false);

        const many: Record<string, number> = {};
        for (let i = 0; i < LedgerMaxPerDir + 50; i++) {
            many[String(i)] = 1000 + i;
        }
        const pruned = pruneRead({ "/a": { merged: many, runs: {} } }, 2000);
        expect(Object.keys(pruned["/a"].merged)).toHaveLength(LedgerMaxPerDir);
        expect(pruned["/a"].merged[String(LedgerMaxPerDir + 49)]).toBeDefined();
        expect(pruned["/a"].merged["0"]).toBeUndefined();
        expect(pruneRead({ "/a": { merged: { "1": 1 }, runs: {} } }, 1 + LedgerMaxAgeMs + 1)).toEqual({});
    });

    it("forgets a merge when the merged list does, after the same 7 days", () => {
        expect(LedgerMaxAgeMs).toBe(MergedDays * 24 * 60 * 60 * 1000);
    });

    it("writes nothing when nothing was read", () => {
        const storage = new FakeStorage();
        const ledger = ledgerOver(storage, { now: 1 });
        ledger.markRead("/atelier", []);
        ledger.markRead("", [1]);
        expect(storage.items.size).toBe(0);
    });
});
