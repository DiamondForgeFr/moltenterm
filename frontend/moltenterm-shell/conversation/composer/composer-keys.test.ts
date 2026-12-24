// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a key does in the message field (FR-CONV-003, #3070).

import { describe, expect, it } from "vitest";
import { keyIntent } from "./composer-keys";

describe("keyIntent", () => {
    it("sends with Enter", () => {
        expect(keyIntent({ key: "Enter" })).toBe("send");
        expect(keyIntent({ key: "Enter", ctrlKey: true })).toBe("send");
        expect(keyIntent({ key: "Enter", metaKey: true })).toBe("send");
    });

    it("starts a line with Shift+Enter, which the field does by itself", () => {
        expect(keyIntent({ key: "Enter", shiftKey: true })).toBe("none");
        expect(keyIntent({ key: "Enter", altKey: true })).toBe("none");
    });

    it("sends nothing for the Enter that belongs to an input method's composition", () => {
        expect(keyIntent({ key: "Enter", isComposing: true })).toBe("none");
        expect(keyIntent({ key: "Enter", keyCode: 229 })).toBe("none");
        expect(keyIntent({ key: "Enter", isComposing: false, keyCode: 13 })).toBe("send");
    });

    it("never stops the agent with Escape, and no other key sends", () => {
        expect(keyIntent({ key: "Escape" })).toBe("none");
        for (const key of ["a", " ", "Tab", "ArrowUp", "Backspace", "Delete", "c", "Control"]) {
            expect(keyIntent({ key })).toBe("none");
        }
    });
});
