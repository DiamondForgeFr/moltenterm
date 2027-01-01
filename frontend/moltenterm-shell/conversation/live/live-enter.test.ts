// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What was typed for the message field never validates the agent's menu (FR-CONV-011, #3221).

import { describe, expect, it } from "vitest";
import { SettleMs } from "../composer/composer-fresh";
import { EnterAfterMs, EnterGuard } from "./live-enter";

const Opened = 10_000;
const Later = Opened + EnterAfterMs;
const key = (key: string, timeStamp: number, more = {}) => ({ key, timeStamp, ...more });

function type(guard: EnterGuard, text: string, at: number, reached = true, menu = true) {
    Array.from(text).forEach((letter, i) => guard.passes(key(letter, at + i), reached, menu));
}

describe("an Enter on the agent's screen", () => {
    it("does nothing while the screen has just come, held down or pressed again at once", () => {
        const guard = new EnterGuard(Opened);
        expect(guard.passes(key("Enter", Opened + 700), true, true)).toBe(false);
        expect(guard.passes(key("Enter", Later - 1), true, true)).toBe(false);
        expect(guard.passes(key("Enter", Later + 50), true, true)).toBe(false);
        expect(guard.passes(key("Enter", Later + 5000, { repeat: true }), true, true)).toBe(false);
        expect(guard.passes(key("Enter", Later + 5000), true, true)).toBe(true);
    });

    it("does nothing after a command typed over the menu, however late, and the next one passes", () => {
        for (const reached of [true, false]) {
            const guard = new EnterGuard(Opened);
            type(guard, "/model", Later + 20_000, reached);
            expect(guard.passes(key("Enter", Later + 21_000), true, true)).toBe(false);
            expect(guard.passes(key("Enter", Later + 21_000 + SettleMs), true, true)).toBe(true);
        }
    });

    it("passes at once when the developer has the screen in hand", () => {
        const moved = new EnterGuard(Opened);
        moved.passes(key("ArrowDown", Opened + 500), true, true);
        expect(moved.passes(key("Enter", Opened + 600), true, true)).toBe(true);
        const clicked = new EnterGuard(Opened);
        clicked.take();
        expect(clicked.passes(key("Enter", Opened + 10), true, true)).toBe(true);
    });

    it("is not freed by an arrow the screen never had", () => {
        const guard = new EnterGuard(Opened);
        guard.passes(key("ArrowDown", Opened + 100), false, true);
        expect(guard.passes(key("Enter", Opened + 600), true, true)).toBe(false);
    });

    it("passes after a text typed where there is no choice: a code to sign in with", () => {
        const guard = new EnterGuard(Opened);
        type(guard, "abc-123", Later, true, false);
        expect(guard.passes(key("Enter", Later + 1000), true, false)).toBe(true);
    });
});

it("keeps no other key from the screen", () => {
    const guard = new EnterGuard(Opened);
    for (const name of ["a", "2", "ArrowUp", "Escape", "Backspace", "Tab"]) {
        expect(guard.passes(key(name, Opened + 1), true, true)).toBe(true);
    }
});
