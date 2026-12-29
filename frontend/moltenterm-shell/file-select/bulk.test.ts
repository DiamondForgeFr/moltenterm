// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { makeBulkCancel, runBulk, type BulkOutcome } from "./bulk";

const Ok: BulkOutcome = { ok: true };
// Only bounds a failing run: a polled condition that holds answers at once.
const Deadline = { timeout: 30_000 };

function makeGate() {
    let open: () => void;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { promise, open: () => open() };
}

describe("runBulk", () => {
    it("runs the entries one after the other, in the order given, never two at once", async () => {
        const log: string[] = [];
        let inFlight = 0;
        let maxInFlight = 0;
        const report = await runBulk({
            items: ["a", "b", "c", "d"],
            refresh: () => log.push("refresh"),
            run: async (item) => {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                log.push(`start ${item}`);
                await Promise.resolve();
                log.push(`end ${item}`);
                inFlight--;
                return Ok;
            },
        });
        expect(log).toEqual([
            "start a",
            "end a",
            "start b",
            "end b",
            "start c",
            "end c",
            "start d",
            "end d",
            "refresh",
        ]);
        expect(maxInFlight).toBe(1);
        expect(report).toEqual({
            total: 4,
            done: ["a", "b", "c", "d"],
            failed: [],
            unknown: [],
            left: [],
            cancelled: false,
        });
    });

    it("keeps going after a failure and reports each failed entry with its reason", async () => {
        const seen: string[] = [];
        const report = await runBulk({
            items: ["a", "b", "c", "d"],
            refresh: () => {},
            run: async (item) => {
                seen.push(item);
                return item === "b" || item === "d" ? { ok: false, reason: `no ${item}` } : Ok;
            },
        });
        expect(seen).toEqual(["a", "b", "c", "d"]);
        expect(report.done).toEqual(["a", "c"]);
        expect(report.failed).toEqual([
            { item: "b", reason: "no b" },
            { item: "d", reason: "no d" },
        ]);
        expect(report.left).toEqual([]);
        expect(report.cancelled).toBe(false);
    });

    it("counts a rejection as that entry's failure, worded by describeError or by the error itself", async () => {
        const run = async (item: string): Promise<BulkOutcome> => {
            if (item === "b") {
                throw new Error("disk is sealed");
            }
            if (item === "c") {
                throw "plain text";
            }
            return Ok;
        };
        const plain = await runBulk({ items: ["a", "b", "c", "d"], run, refresh: () => {} });
        expect(plain.done).toEqual(["a", "d"]);
        expect(plain.failed).toEqual([
            { item: "b", reason: "disk is sealed" },
            { item: "c", reason: "plain text" },
        ]);
        const worded = await runBulk({
            items: ["a", "b", "c", "d"],
            run,
            describeError: (e) => `worded: ${String(e instanceof Error ? e.message : e)}`,
            refresh: () => {},
        });
        expect(worded.failed.map((f) => f.reason)).toEqual(["worded: disk is sealed", "worded: plain text"]);
        const broken = await runBulk({
            items: ["b"],
            run,
            describeError: () => {
                throw new Error("describing failed");
            },
            refresh: () => {},
        });
        expect(broken.failed).toEqual([{ item: "b", reason: "disk is sealed" }]);
    });

    it("takes effect between two entries: the one in progress finishes, the next ones are left alone", async () => {
        const cancel = makeBulkCancel();
        const gate = makeGate();
        const started: string[] = [];
        const refresh = vi.fn();
        const running = runBulk({
            items: ["a", "b", "c", "d"],
            cancel,
            refresh,
            run: async (item) => {
                started.push(item);
                if (item === "b") {
                    await gate.promise;
                }
                return Ok;
            },
        });
        await vi.waitFor(() => expect(started).toEqual(["a", "b"]), Deadline);
        cancel.cancel();
        expect(refresh).not.toHaveBeenCalled();
        gate.open();
        const report = await running;
        expect(started).toEqual(["a", "b"]);
        expect(report.done).toEqual(["a", "b"]);
        expect(report.left).toEqual(["c", "d"]);
        expect(report.failed).toEqual([]);
        expect(report.cancelled).toBe(true);
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("runs nothing when it was cancelled before it started, and still refreshes once", async () => {
        const cancel = makeBulkCancel();
        cancel.cancel();
        const run = vi.fn(async () => Ok);
        const refresh = vi.fn();
        const report = await runBulk({ items: ["a", "b"], cancel, run, refresh });
        expect(run).not.toHaveBeenCalled();
        expect(report).toEqual({ total: 2, done: [], failed: [], unknown: [], left: ["a", "b"], cancelled: true });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("does not call a cancel that came after the last entry a stop", async () => {
        const cancel = makeBulkCancel();
        const report = await runBulk({
            items: ["a", "b"],
            cancel,
            refresh: () => {},
            run: async (item) => {
                if (item === "b") {
                    cancel.cancel();
                }
                return Ok;
            },
        });
        expect(report).toEqual({ total: 2, done: ["a", "b"], failed: [], unknown: [], left: [], cancelled: false });
    });

    // #2899 review (item 6): an entry that never answers must not hold the run, or the panel, for ever.
    describe("an entry that never answers", () => {
        it("ends the run once the caller gives up waiting: that entry is unknown, the rest are left alone", async () => {
            const cancel = makeBulkCancel();
            const never = new Promise<BulkOutcome>(() => {});
            const started: string[] = [];
            const refresh = vi.fn();
            const running = runBulk({
                items: ["a", "b", "c", "d"],
                cancel,
                refresh,
                unknownReason: () => "no answer",
                run: (item) => {
                    started.push(item);
                    return item === "b" ? never : Promise.resolve(Ok);
                },
            });
            await vi.waitFor(() => expect(started).toEqual(["a", "b"]), Deadline);
            expect(refresh).not.toHaveBeenCalled();
            cancel.abandon();
            const report = await running;
            expect(started).toEqual(["a", "b"]);
            expect(report.done).toEqual(["a"]);
            expect(report.failed).toEqual([]);
            expect(report.unknown).toEqual([{ item: "b", reason: "no answer" }]);
            expect(report.left).toEqual(["c", "d"]);
            expect(report.cancelled).toBe(true);
            expect(refresh).toHaveBeenCalledTimes(1);
        });

        it("changes nothing when the abandoned entry answers later, and nothing rejects unhandled", async () => {
            const cancel = makeBulkCancel();
            const gate = makeGate();
            const refresh = vi.fn();
            let late: Promise<BulkOutcome>;
            const running = runBulk({
                items: ["a", "b"],
                cancel,
                refresh,
                run: (item) => {
                    if (item !== "a") {
                        return Promise.resolve(Ok);
                    }
                    late = gate.promise.then(() => {
                        throw new Error("answered too late");
                    });
                    return late;
                },
            });
            cancel.abandon();
            const report = await running;
            const before = JSON.stringify(report);
            gate.open();
            await late.catch(() => {});
            await Promise.resolve();
            expect(JSON.stringify(report)).toBe(before);
            expect(report.unknown.map((entry) => entry.item)).toEqual(["a"]);
            expect(report.left).toEqual(["b"]);
            expect(refresh).toHaveBeenCalledTimes(1);
        });

        it("counts an entry that says it got no answer as unknown, neither done nor failed, and goes on", async () => {
            const report = await runBulk({
                items: ["a", "b", "c"],
                refresh: () => {},
                run: async (item) => (item === "b" ? { ok: false, unknown: true, reason: "late" } : Ok),
            });
            expect(report.done).toEqual(["a", "c"]);
            expect(report.failed).toEqual([]);
            expect(report.unknown).toEqual([{ item: "b", reason: "late" }]);
            expect(report.cancelled).toBe(false);
        });

        it("waits as before for an entry that answers while it is only cancelled, not abandoned", async () => {
            const cancel = makeBulkCancel();
            const gate = makeGate();
            const running = runBulk({
                items: ["a", "b"],
                cancel,
                refresh: () => {},
                run: async (item) => {
                    if (item === "a") {
                        await gate.promise;
                    }
                    return Ok;
                },
            });
            cancel.cancel();
            gate.open();
            const report = await running;
            expect(report.done).toEqual(["a"]);
            expect(report.unknown).toEqual([]);
            expect(report.left).toEqual(["b"]);
        });
    });

    it("keeps the system's own words apart from ours: a reason and the detail under it", async () => {
        const report = await runBulk({
            items: ["a", "b"],
            refresh: () => {},
            describeError: (e) => ({ reason: "It could not be removed", detail: String((e as Error).message) }),
            run: async (item) => {
                if (item === "a") {
                    throw new Error("device or resource busy");
                }
                return { ok: false, reason: "ours", detail: "theirs" };
            },
        });
        expect(report.failed).toEqual([
            { item: "a", reason: "It could not be removed", detail: "device or resource busy" },
            { item: "b", reason: "ours", detail: "theirs" },
        ]);
    });

    it("refreshes the listing exactly once, whatever the ending", async () => {
        const endings: Record<string, () => Promise<unknown>> = {
            "all went through": () => runBulk({ items: [1, 2, 3], run: async () => Ok, refresh: refreshes("all") }),
            "all failed": () =>
                runBulk({
                    items: [1, 2, 3],
                    run: async () => ({ ok: false, reason: "no" }),
                    refresh: refreshes("failed"),
                }),
            "all threw": () =>
                runBulk({
                    items: [1, 2, 3],
                    run: async () => {
                        throw new Error("no");
                    },
                    refresh: refreshes("threw"),
                }),
            "nothing to do": () => runBulk({ items: [], run: async () => Ok, refresh: refreshes("empty") }),
        };
        const counts: Record<string, number> = {};
        function refreshes(name: string) {
            return () => {
                counts[name] = (counts[name] ?? 0) + 1;
            };
        }
        for (const [name, ending] of Object.entries(endings)) {
            await ending();
            expect(Object.values(counts).every((n) => n === 1), name).toBe(true);
        }
        expect(Object.keys(counts).sort()).toEqual(["all", "empty", "failed", "threw"]);
    });

    it("refreshes after the last entry and not before it", async () => {
        const log: string[] = [];
        await runBulk({
            items: ["a", "b"],
            run: async (item) => {
                log.push(item);
                return Ok;
            },
            refresh: () => log.push("refresh"),
        });
        expect(log).toEqual(["a", "b", "refresh"]);
    });

    it("survives a refresh that throws, and a progress listener that throws", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const run = vi.fn(async () => Ok);
            const report = await runBulk({
                items: ["a", "b", "c"],
                run,
                onProgress: () => {
                    throw new Error("listener failed");
                },
                refresh: () => {
                    throw new Error("refresh failed");
                },
            });
            expect(run).toHaveBeenCalledTimes(3);
            expect(report.done).toEqual(["a", "b", "c"]);
            expect(errors).toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }
    });

    it("tells its progress before each entry, from zero", async () => {
        const seen: [number, number, string][] = [];
        await runBulk({
            items: ["a", "b", "c"],
            run: async () => Ok,
            onProgress: ({ index, total, item }) => seen.push([index, total, item]),
            refresh: () => {},
        });
        expect(seen).toEqual([
            [0, 3, "a"],
            [1, 3, "b"],
            [2, 3, "c"],
        ]);
    });

    it("runs the list it was given, whatever happens to the caller's array meanwhile", async () => {
        const items = ["a", "b", "c"];
        const gate = makeGate();
        const seen: string[] = [];
        const running = runBulk({
            items,
            refresh: () => {},
            run: async (item) => {
                seen.push(item);
                if (item === "a") {
                    await gate.promise;
                }
                return Ok;
            },
        });
        await vi.waitFor(() => expect(seen).toEqual(["a"]), Deadline);
        items.length = 0;
        items.push("x", "y");
        gate.open();
        const report = await running;
        expect(seen).toEqual(["a", "b", "c"]);
        expect(report.done).toEqual(["a", "b", "c"]);
        expect(report.total).toBe(3);
    });
});
