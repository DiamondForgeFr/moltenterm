// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When a message counts as sent (FR-CONV-003, #3070): the session shows it, with the same words, dated after the key. The
// matcher is pure, so these tests hold no clock and no window.

import { describe, expect, it } from "vitest";
import type { ConvItem, ConvTurn } from "../conversation-model";
import { EchoSlackMs, EchoWindowMs, echoText, findEchoes } from "./composer-echo";

let counter = 0;
function item(kind: ConvItem["kind"], text: string, at: number, extra: Partial<ConvItem> = {}): ConvItem {
    counter += 1;
    return { key: `i${counter}`, rev: counter, kind, text, at, ...extra };
}
const turn = (...items: ConvItem[]): ConvTurn => ({ key: items[0].key, rev: 1, items });
const wanted = (id: string, text: string, sentAt: number) => ({ id, norm: echoText(text), sentAt });

describe("echoText", () => {
    it("compares the words, not the spaces or the line breaks", () => {
        expect(echoText("  add a test\n\n  for   the cart ")).toBe("add a test for the cart");
        expect(echoText("a\r\nb")).toBe("a b");
    });

    it("drops what wavesrv drops before it types: control characters other than the line feed", () => {
        expect(echoText("a\u0007b\u001b[31mc")).toBe("ab[31mc");
        expect(echoText("tab\there")).toBe("tab here");
        expect(echoText("one\ntwo")).toBe("one two");
    });
});

describe("findEchoes", () => {
    it("finds the message of the developer with the same words, after the key", () => {
        const echo = item("user", "Add a test for the cart", 5000);
        expect(findEchoes([wanted("m1", "Add a test\nfor the cart", 4900)], [turn(echo)]).get("m1")).toBe(echo.key);
    });

    // Claude Code 2.1.358 records a pasted text on lines of its own, and a tab as four spaces (#3197).
    it("finds a pasted message with a tab, and one written right beside an image", () => {
        const tab = item("user", "a list\n    one\n    two", 5000);
        expect(findEchoes([wanted("m1", "a list\n\tone\n\ttwo", 4900)], [turn(tab)]).get("m1")).toBe(tab.key);
        const beside = item("user", "look[Image #2]\nhere\nand there", 5000);
        expect(findEchoes([wanted("m2", "look[Image #2]here\nand there", 4900)], [turn(beside)]).get("m2")).toBe(
            beside.key
        );
    });

    it("does not take other words for the message", () => {
        const other = item("user", "Add a test for the invoice", 5000);
        expect(findEchoes([wanted("m1", "Add a test for the cart", 4900)], [turn(other)]).size).toBe(0);
    });

    it("finds a message the agent holds for its next turn", () => {
        const queued = item("queued", "also check the invoice", 8000);
        const found = findEchoes([wanted("m1", "also check the invoice", 7900)], [turn(queued)]);
        expect(found.get("m1")).toBe(queued.key);
    });

    it("finds a slash command by the line the session records", () => {
        const command = item("user", "/review 123", 3000);
        expect(findEchoes([wanted("m1", "/review   123", 2900)], [turn(command)]).get("m1")).toBe(command.key);
    });

    it("does not take an earlier message with the same words for this one", () => {
        const earlier = item("user", "ok", 1000);
        const found = findEchoes([wanted("m1", "ok", 60000)], [turn(earlier)]);
        expect(found.size).toBe(0);
    });

    it("allows the little slack between the key and the agent's record, and no more", () => {
        const record = item("user", "go", 10000 - EchoSlackMs);
        expect(findEchoes([wanted("m1", "go", 10000)], [turn(record)]).get("m1")).toBe(record.key);
        const late = item("user", "go", 10000 - EchoSlackMs - 1);
        expect(findEchoes([wanted("m1", "go", 10000)], [turn(late)]).size).toBe(0);
    });

    // The review of #3088: the agent records a message as it takes it. The same short words typed by a person long after must
    // not stand for a message that never landed.
    it("does not take a record of the same words dated long after the key for the message", () => {
        const late = item("user", "yes", 10000 + EchoWindowMs + 1);
        expect(findEchoes([wanted("m1", "yes", 10000)], [turn(late)]).size).toBe(0);
        const inTime = item("user", "yes", 10000 + EchoWindowMs);
        expect(findEchoes([wanted("m1", "yes", 10000)], [turn(inTime)]).get("m1")).toBe(inTime.key);
    });

    it("never takes the agent's own text or a tool call for the message", () => {
        const reply = item("text", "run the tests", 5000);
        const call = item("tool", "run the tests", 5000);
        expect(findEchoes([wanted("m1", "run the tests", 4000)], [turn(reply, call)]).size).toBe(0);
    });

    it("gives two messages with the same words two different items", () => {
        const first = item("user", "ok", 5000);
        const second = item("queued", "ok", 5200);
        const found = findEchoes([wanted("m1", "ok", 4900), wanted("m2", "ok", 5100)], [turn(first, second)]);
        expect(found.get("m1")).toBe(first.key);
        expect(found.get("m2")).toBe(second.key);
    });

    it("gives one item to one message only", () => {
        const only = item("user", "ok", 5000);
        const found = findEchoes([wanted("m1", "ok", 4900), wanted("m2", "ok", 4950)], [turn(only)]);
        expect([...found.keys()]).toEqual(["m1"]);
    });

    it("never gives an item that already showed a message to another", () => {
        const served = item("user", "ok", 5000);
        const found = findEchoes([wanted("m2", "ok", 4990)], [turn(served)], new Set([served.key]));
        expect(found.size).toBe(0);
    });

    it("takes a message the timeline shortened for the start of what was sent", () => {
        const long = "word ".repeat(40).trim();
        const cut = item("user", long.slice(0, 60).trim(), 5000, { cut: true });
        expect(findEchoes([wanted("m1", long, 4900)], [turn(cut)]).get("m1")).toBe(cut.key);
        const notCut = item("user", long.slice(0, 60).trim(), 5000);
        expect(findEchoes([wanted("m1", long, 4900)], [turn(notCut)]).size).toBe(0);
    });

    it("does not guess when the item has no date", () => {
        const undated = item("user", "ok", undefined);
        expect(findEchoes([wanted("m1", "ok", 4900)], [turn(undated)]).size).toBe(0);
    });

    it("reads the last turns first and stops at what is older than the message", () => {
        const old = item("user", "ok", 1000);
        const echo = item("user", "ok", 9000);
        const found = findEchoes([wanted("m1", "ok", 8900)], [turn(old), turn(echo)]);
        expect(found.get("m1")).toBe(echo.key);
    });

    it("answers nothing for no message, no turn or an empty text", () => {
        expect(findEchoes([], [turn(item("user", "ok", 1))]).size).toBe(0);
        expect(findEchoes([wanted("m1", "ok", 1)], []).size).toBe(0);
        expect(findEchoes([wanted("m1", "ok", 1)], null).size).toBe(0);
        const blank = item("user", "   ", 5000);
        expect(findEchoes([wanted("m1", "ok", 1)], [turn(blank)]).size).toBe(0);
    });
});

// A message with images (AC-7, #3070): the agent writes "[Image #N]" into the record of each one, and the item names them.
describe("findEchoes with images", () => {
    const withImages = (id: string, text: string, sentAt: number, images: number) => ({
        ...wanted(id, text, sentAt),
        images,
    });

    it("takes the placeholders out of the words of a record before it compares them", () => {
        const record = item("user", "[Image #1] [Image #2] describe  these", 5000);
        expect(findEchoes([withImages("m1", "describe these", 4900, 2)], [turn(record)]).get("m1")).toBe(record.key);
    });

    it("takes a record whose placeholder sits in the middle of the words, or that the item names its images in", () => {
        const middle = item("user", "compare [Image #1] with the logo", 5000);
        expect(findEchoes([withImages("m1", "compare with the logo", 4900, 1)], [turn(middle)]).get("m1")).toBe(
            middle.key
        );
        const named = item("user", "compare with the logo", 6000, { images: [{ n: 1 }] });
        expect(findEchoes([withImages("m2", "compare with the logo", 5900, 1)], [turn(named)]).get("m2")).toBe(
            named.key
        );
    });

    it("compares the words with nothing in the image's place, where a sign may follow it at once (#3159)", () => {
        const record = item("user", "is it [Image #4], or [Image #5]?", 5000);
        expect(findEchoes([withImages("m1", "is it , or ?", 4900, 2)], [turn(record)]).get("m1")).toBe(record.key);
        const between = item("user", "a[Image #6]b", 6000);
        expect(findEchoes([withImages("m2", "ab", 5900, 1)], [turn(between)]).get("m2")).toBe(between.key);
    });

    it("finds a message of images alone by the placeholders alone", () => {
        const record = item("user", "[Image #1]", 5000);
        expect(findEchoes([withImages("m1", "", 4900, 1)], [turn(record)]).get("m1")).toBe(record.key);
    });

    it("does not take a record with no image for a message that held images, even with the same words", () => {
        const plain = item("user", "describe these", 5000);
        expect(findEchoes([withImages("m1", "describe these", 4900, 2)], [turn(plain)]).size).toBe(0);
    });

    it("does not take a message of images alone for an empty record, or for a record of words", () => {
        const empty = item("user", "", 5000);
        const words = item("user", "something else", 5100);
        expect(findEchoes([withImages("m1", "", 4900, 1)], [turn(empty, words)]).size).toBe(0);
    });

    it("keeps taking a record with images for a message that had none, by its words", () => {
        const record = item("user", "[Image #1] describe these", 5000);
        expect(findEchoes([wanted("m1", "describe these", 4900)], [turn(record)]).get("m1")).toBe(record.key);
    });

    it("compares a message whose own words read like a placeholder as the record is compared", () => {
        const typed = item("user", "not an [Image #1] really", 5000);
        expect(findEchoes([wanted("m1", "not an [Image #1] really", 4900)], [turn(typed)]).get("m1")).toBe(typed.key);
    });
});
