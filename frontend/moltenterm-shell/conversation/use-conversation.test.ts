// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window tells a conversation view about whether it shows (FR-CONV-002, #3069): a view that is hidden asks for
// nothing, and hears when it shows again.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { describe, expect, it, vi } from "vitest";
import { ActivityState } from "../tab-activity-model";
import { windowConversationDeps } from "./use-conversation";

function makeActivity(initial: ActivityState) {
    const stateAtom = atom(initial) as PrimitiveAtom<ActivityState>;
    const activity = {
        stateAtom,
        state: () => globalStore.get(stateAtom),
        start: vi.fn(),
        every: vi.fn(() => () => {}),
    };
    return { activity, set: (state: ActivityState) => globalStore.set(stateAtom, state) };
}

describe("the window's word on whether a conversation view shows", () => {
    it("shows while its tab is on screen, in the focused window or not, and not otherwise", () => {
        const { activity, set } = makeActivity("active");
        const deps = windowConversationDeps(activity as any);
        expect(deps.shown()).toBe(true);
        set("visible");
        expect(deps.shown()).toBe(true);
        set("hidden");
        expect(deps.shown()).toBe(false);
        set("minimized");
        expect(deps.shown()).toBe(false);
    });

    it("tells the view each time it shows again, never while it stays shown or goes away", () => {
        const { activity, set } = makeActivity("hidden");
        const deps = windowConversationDeps(activity as any);
        const back = vi.fn();
        const stop = deps.onShown(back);
        expect(activity.start).toHaveBeenCalled();
        set("minimized");
        expect(back).not.toHaveBeenCalled();
        set("active");
        expect(back).toHaveBeenCalledTimes(1);
        set("visible");
        set("active");
        expect(back).toHaveBeenCalledTimes(1);
        set("hidden");
        set("active");
        expect(back).toHaveBeenCalledTimes(2);
        stop();
        set("hidden");
        set("active");
        expect(back).toHaveBeenCalledTimes(2);
    });
});
