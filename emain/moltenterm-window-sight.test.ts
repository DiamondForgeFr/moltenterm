// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { SightWindow, viewsNeedPlacing, windowIsSeen } from "./moltenterm-window-sight";

function windowOf(state: Partial<{ destroyed: boolean; minimized: boolean; visible: boolean }>): SightWindow {
    const { destroyed = false, minimized = false, visible = true } = state;
    return { isDestroyed: () => destroyed, isMinimized: () => minimized, isVisible: () => visible };
}

describe("who can see a window (#2849)", () => {
    it("sees a window that is shown, with the focus or without", () => {
        expect(windowIsSeen(windowOf({}))).toBe(true);
    });

    it.each([
        ["minimised", { minimized: true }],
        ["hidden", { visible: false }],
        ["destroyed", { destroyed: true }],
    ])("does not see a window that is %s", (_name, state) => {
        expect(windowIsSeen(windowOf(state))).toBe(false);
    });

    it("does not see a window that is gone", () => {
        expect(windowIsSeen(null)).toBe(false);
    });
});

describe("the position poll of a window (#2849)", () => {
    it("places the views of a window that is shown", () => {
        expect(viewsNeedPlacing(windowOf({}), true)).toBe(true);
    });

    it.each([
        ["minimised", { minimized: true }],
        ["hidden", { visible: false }],
    ])("leaves a window that was shown and is now %s alone", (_name, state) => {
        expect(viewsNeedPlacing(windowOf(state), true)).toBe(false);
    });

    it("places the views of a window that was never shown, which loads its first view hidden", () => {
        expect(viewsNeedPlacing(windowOf({ visible: false }), false)).toBe(true);
    });
});
