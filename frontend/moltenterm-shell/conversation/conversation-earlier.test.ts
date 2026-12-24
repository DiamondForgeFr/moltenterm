// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The turns before the ones wavesrv keeps (FR-CONV-002, #3069, AC-5, R8): read a page at a time, bounded, and joined by the
// turns that leave wavesrv's window as the session goes on.

import { describe, expect, it } from "vitest";
import { EarlierMaxChars, EarlierMaxTurns, leftTheFront, makeEarlierPager } from "./conversation-earlier";
import {
    ConversationEarlierCommand,
    ConversationEarlierPage,
    ConversationState,
    ConvTurn,
    emptyConversation,
    NoEarlier,
} from "./conversation-model";

const turn = (n: number, text = "hello"): ConvTurn => ({
    key: `o${n}`,
    rev: 1,
    ended: true,
    items: [{ key: `o${n}`, rev: 1, kind: "user", text }],
});
const range = (from: number, to: number, text?: string) =>
    Array.from({ length: to - from + 1 }, (_, i) => turn(from + i, text));
const state = (turns: ConvTurn[], earlier = true): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 1,
    turns,
    earlier,
});

type Asked = { before: string; answer: (page: ConversationEarlierPage | Error) => void };

function fixture(options: { oldest?: () => string; initial?: typeof NoEarlier } = {}) {
    const asked: Asked[] = [];
    const calls: unknown[] = [];
    const pager = makeEarlierPager({
        blockId: "b1",
        viewId: "v1",
        deps: {
            call: (command, data) => {
                calls.push({ command, data });
                return new Promise((resolve, reject) => {
                    asked.push({
                        before: (data as { before: string }).before,
                        answer: (page) => (page instanceof Error ? reject(page) : resolve(page)),
                    });
                });
            },
        },
        oldest: options.oldest ?? (() => "o1000"),
        initial: options.initial,
    });
    const seen: number[] = [];
    pager.subscribe((held) => seen.push(held.turns.length));
    return { pager, asked, calls, seen };
}

describe("reading earlier turns", () => {
    it("asks for the page before the oldest turn of the window, then before the oldest it holds", async () => {
        const { pager, asked, calls } = fixture();
        const first = pager.load();
        expect(pager.get().loading).toBe(true);
        expect(calls).toEqual([
            { command: ConversationEarlierCommand, data: { blockid: "b1", viewid: "v1", before: "o1000" } },
        ]);
        asked[0].answer({ blockid: "b1", turns: range(980, 999), earlier: true });
        await first;
        expect(pager.get()).toMatchObject({ loading: false, more: true, terminal: false });
        expect(pager.get().turns.map((t) => t.key)[0]).toBe("o980");
        const second = pager.load();
        expect(asked[1].before).toBe("o980");
        asked[1].answer({ blockid: "b1", turns: range(960, 979), earlier: false });
        await second;
        expect(pager.get().turns).toHaveLength(40);
        expect(pager.get().turns.map((t) => t.key)).toEqual([...range(960, 999)].map((t) => t.key));
        expect(pager.get()).toMatchObject({ more: false, terminal: false });
        // Nothing is left to read: no further question.
        await pager.load();
        expect(asked).toHaveLength(2);
    });

    it("reads one page at a time", async () => {
        const { pager, asked } = fixture();
        const first = pager.load();
        void pager.load();
        void pager.load();
        expect(asked).toHaveLength(1);
        asked[0].answer({ blockid: "b1", turns: range(980, 999), earlier: true });
        await first;
    });

    it("keeps what it holds and can ask again when a read fails", async () => {
        const { pager, asked } = fixture();
        const first = pager.load();
        asked[0].answer(new Error("lease lapsed"));
        await first;
        expect(pager.get()).toMatchObject({ loading: false, turns: [], terminal: false });
        const again = pager.load();
        expect(asked).toHaveLength(2);
        asked[1].answer({ blockid: "b1", turns: range(990, 999), earlier: false });
        await again;
        expect(pager.get().turns).toHaveLength(10);
    });

    it("leaves the rest to the terminal when the session cannot be read further back", async () => {
        const { pager, asked } = fixture();
        const first = pager.load();
        asked[0].answer({ blockid: "b1", turns: [], earlier: true, unreadable: true });
        await first;
        expect(pager.get()).toMatchObject({ terminal: true, more: false, loading: false });
        await pager.load();
        expect(asked).toHaveLength(1);
    });

    it("never holds more than EarlierMaxTurns, and leaves the rest to the terminal", async () => {
        const { pager, asked } = fixture();
        let next = 999;
        for (let i = 0; i < 10 && !pager.get().terminal; i++) {
            const read = pager.load();
            const page = range(next - 19, next);
            next -= 20;
            asked[asked.length - 1].answer({ blockid: "b1", turns: page, earlier: true });
            await read;
            expect(pager.get().turns.length).toBeLessThanOrEqual(EarlierMaxTurns);
        }
        expect(pager.get().turns).toHaveLength(EarlierMaxTurns);
        expect(pager.get()).toMatchObject({ terminal: true, more: false });
        // The turns kept are the newest ones, contiguous with the window.
        expect(pager.get().turns[pager.get().turns.length - 1].key).toBe("o999");
        const before = asked.length;
        await pager.load();
        expect(asked).toHaveLength(before);
    });

    it("never holds more than EarlierMaxChars of text", async () => {
        const { pager, asked } = fixture();
        const big = "x".repeat(Math.floor(EarlierMaxChars / 2.5));
        const read = pager.load();
        asked[0].answer({ blockid: "b1", turns: range(997, 999, big), earlier: true });
        await read;
        expect(pager.get().turns.map((t) => t.key)).toEqual(["o998", "o999"]);
        expect(pager.get()).toMatchObject({ terminal: true, more: false });
    });

    it("skips a turn it holds already, and a page for a window that moved meanwhile", async () => {
        let oldest = "o1000";
        const { pager, asked } = fixture({ oldest: () => oldest });
        const read = pager.load();
        oldest = "o1010";
        asked[0].answer({ blockid: "b1", turns: range(980, 999), earlier: true });
        await read;
        expect(pager.get().turns).toHaveLength(0);
        expect(pager.get().loading).toBe(false);
    });

    it("says nothing once stopped", async () => {
        const { pager, asked, seen } = fixture();
        const read = pager.load();
        const count = seen.length;
        pager.stop();
        asked[0].answer({ blockid: "b1", turns: range(980, 999), earlier: true });
        await read;
        expect(seen).toHaveLength(count);
        expect(pager.get().turns).toHaveLength(0);
    });

    it("refuses an answer for another block", async () => {
        const { pager, asked } = fixture();
        const read = pager.load();
        asked[0].answer({ blockid: "other", turns: range(980, 999), earlier: true });
        await read;
        expect(pager.get()).toMatchObject({ turns: [], terminal: true });
    });
});

describe("the turns that leave the window", () => {
    it("tells which ones left the front, and nothing when the window is another session", () => {
        const before = state(range(1, 5));
        expect(leftTheFront(before, state(range(3, 6))).map((t) => t.key)).toEqual(["o1", "o2"]);
        expect(leftTheFront(before, state(range(1, 6)))).toEqual([]);
        expect(leftTheFront(before, state(range(50, 51)))).toBeNull();
        expect(leftTheFront(before, state([]))).toBeNull();
        expect(leftTheFront(emptyConversation(), state(range(1, 2)))).toEqual([]);
    });

    it("join the earlier turns, so that what was read stays where it is", () => {
        const { pager } = fixture();
        pager.follow(state(range(1, 5), true), state(range(3, 6), true));
        expect(pager.get().turns.map((t) => t.key)).toEqual(["o1", "o2"]);
        expect(pager.get()).toMatchObject({ more: true, terminal: false });
        pager.follow(state(range(3, 6), true), state(range(5, 8), true));
        expect(pager.get().turns.map((t) => t.key)).toEqual(["o1", "o2", "o3", "o4"]);
    });

    it("say nothing earlier when the session starts at the first of them", () => {
        const { pager } = fixture();
        pager.follow(state(range(1, 5), false), state(range(3, 6), false));
        expect(pager.get()).toMatchObject({ more: false });
        expect(pager.get().turns.map((t) => t.key)).toEqual(["o1", "o2"]);
    });

    it("drop what was read when the window turns out to be another session", async () => {
        const { pager, asked } = fixture();
        const read = pager.load();
        asked[0].answer({ blockid: "b1", turns: range(990, 999), earlier: true });
        await read;
        pager.follow(state(range(1000, 1005)), state(range(5000, 5002)));
        expect(pager.get()).toBe(NoEarlier);
    });

    it("stay within EarlierMaxTurns as the session goes on", () => {
        const { pager } = fixture();
        const all = range(1, EarlierMaxTurns + 60);
        let window = all.slice(0, 40);
        for (let start = 1; start + 40 <= all.length; start++) {
            const next = all.slice(start, start + 40);
            pager.follow(state(window), state(next));
            window = next;
            expect(pager.get().turns.length).toBeLessThanOrEqual(EarlierMaxTurns);
        }
        expect(pager.get().turns).toHaveLength(EarlierMaxTurns);
        // What was dropped is read again on demand, never skipped.
        expect(pager.get()).toMatchObject({ more: true, terminal: false });
        expect(pager.get().turns[pager.get().turns.length - 1].key).toBe(all[all.length - 41].key);
    });

    it("keeps the terminal's line when it only added turns", () => {
        const { pager } = fixture({
            initial: { turns: range(900, 910), more: false, loading: false, terminal: true },
        });
        pager.follow(state(range(1000, 1004)), state(range(1001, 1005)));
        expect(pager.get()).toMatchObject({ terminal: true });
        expect(pager.get().turns).toHaveLength(12);
    });
});
