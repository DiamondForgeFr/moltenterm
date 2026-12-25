// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modalHoldsFocus } from "./modal-open";

// No key goes to a block while a modal of ours holds the keyboard focus (#2899): a dialog's own button is no input, so
// the key model took its Enter for the focused panel's and a file opened behind the dialog.

const KeyModel = readFileSync(new URL("../app/store/keymodel.ts", import.meta.url), "utf8");

function focusOn(inside: string[]) {
    vi.stubGlobal("document", {
        activeElement: {
            closest: (selector: string) =>
                selector
                    .split(",")
                    .map((s) => s.trim().replace(/^\./, ""))
                    .some((c) => inside.includes(c))
                    ? {}
                    : null,
        },
    });
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("the focus held by a modal", () => {
    it("is held when the focused element is inside our scrim or Wave's backdrop", () => {
        focusOn(["molten-scrim"]);
        expect(modalHoldsFocus()).toBe(true);
        focusOn(["modal-backdrop"]);
        expect(modalHoldsFocus()).toBe(true);
    });

    it("is not held by a focus in the page, or by no focus at all", () => {
        focusOn([]);
        expect(modalHoldsFocus()).toBe(false);
        vi.stubGlobal("document", { activeElement: null });
        expect(modalHoldsFocus()).toBe(false);
    });

    it("is not held where there is no document", () => {
        vi.stubGlobal("document", undefined);
        expect(modalHoldsFocus()).toBe(false);
    });
});

describe("the key model", () => {
    // The function is not exported and keymodel loads the whole app, so the guard reads its source: the check must stand
    // in shouldDispatchToBlock, before the input test that let a button's key through.
    it("sends no key to a block while a modal holds the focus", () => {
        const start = KeyModel.indexOf("function shouldDispatchToBlock(");
        expect(start).toBeGreaterThan(0);
        const body = KeyModel.slice(start, KeyModel.indexOf("\n}\n", start));
        const held = body.indexOf("modalHoldsFocus()");
        expect(held, "shouldDispatchToBlock asks modalHoldsFocus").toBeGreaterThan(0);
        expect(body.slice(held - 40, held)).toContain("if (");
        expect(body.slice(held, body.indexOf("return false", held) + 12)).toContain("return false");
        expect(held, "before the input test").toBeLessThan(body.indexOf('tagName == "INPUT"'));
    });
});
