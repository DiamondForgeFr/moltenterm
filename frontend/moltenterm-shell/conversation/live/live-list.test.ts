// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What wavesrv is told of the list of background agents (#3212), on a screen and a clock of the test.

import { describe, expect, it } from "vitest";
import { ListEveryMs, ListQuickRounds, ListReader, ListSlowMs, type ListWord } from "./live-list";

const Settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function make() {
    const t = {
        word: { row: 1, rows: 3 } as ListWord,
        whole: true,
        fails: false,
        told: [] as [string, ListWord][],
        waits: [] as { ms: number; run: () => void }[],
    };
    const reader = new ListReader({
        tell: async (mark, word) => {
            t.told.push([mark, word]);
            if (t.fails) {
                throw new Error("no answer");
            }
            return { open: true, mark: `m${t.told.length}` };
        },
        reads: () => t.word,
        drawn: (run) => run(t.whole),
        after: (ms, run) => {
            const wait = { ms, run };
            t.waits.push(wait);
            return () => (t.waits = t.waits.filter((one) => one !== wait));
        },
    });
    const next = async () => {
        await Settled();
        t.waits.shift()?.run();
        await Settled();
    };
    return { t, reader, next };
}

describe("the reader of the list", () => {
    it("gives each mark back with what the screen shows after it", async () => {
        const { t, reader, next } = make();
        reader.see(true);
        t.word = { row: 0, rows: 3 };
        await next();
        t.word = { left: true };
        await next();
        expect(t.told).toEqual([
            ["", { row: 1, rows: 3 }],
            ["m1", { row: 0, rows: 3 }],
            ["m2", { left: true }],
        ]);
    });

    it("tells nothing of a screen that is not read whole, or that is neither", async () => {
        const { t, reader, next } = make();
        t.whole = false;
        reader.see(true);
        await next();
        t.whole = true;
        t.word = null;
        await next();
        expect(t.told).toEqual([]);
        t.word = { left: true };
        await next();
        expect(t.told).toHaveLength(1);
    });

    it("stops when there is nothing to tell, an answer on its way included", async () => {
        const { t, reader, next } = make();
        reader.see(true);
        reader.see(true);
        reader.see(false);
        await next();
        expect(t.told).toHaveLength(1);
        expect(t.waits).toEqual([]);
    });

    it("ignores the answer, and the failure, of a round that ended", async () => {
        for (const fails of [false, true]) {
            const answers: { gives: (mark: string) => void; fails: () => void }[] = [];
            const marks: string[] = [];
            const waits: (() => void)[] = [];
            const reader = new ListReader({
                tell: (mark) => {
                    marks.push(mark);
                    return new Promise((resolve, reject) =>
                        answers.push({
                            gives: (next) => resolve({ open: true, mark: next }),
                            fails: () => reject(new Error("no answer")),
                        })
                    );
                },
                reads: () => ({ row: 0, rows: 2 }),
                drawn: (run) => run(true),
                after: (_, run) => {
                    waits.push(run);
                    return () => waits.splice(waits.indexOf(run), 1);
                },
            });
            reader.see(true);
            reader.see(false);
            reader.see(true);
            answers[1].gives("new");
            await Settled();
            if (fails) {
                answers[0].fails();
            } else {
                answers[0].gives("old");
            }
            await Settled();
            expect(waits).toHaveLength(1);
            waits[0]();
            expect(marks).toEqual(["", "", "new"]);
        }
    });

    it("looks less often after a while, and goes on when wavesrv does not answer", async () => {
        const { t, reader, next } = make();
        reader.see(true);
        await Settled();
        expect(t.waits[0].ms).toBe(ListEveryMs);
        for (let i = 0; i < ListQuickRounds; i++) {
            await next();
        }
        expect(t.waits[0].ms).toBe(ListSlowMs);
        t.fails = true;
        await next();
        t.fails = false;
        const before = t.told.length;
        await next();
        expect(t.told.length).toBe(before + 1);
    });
});
