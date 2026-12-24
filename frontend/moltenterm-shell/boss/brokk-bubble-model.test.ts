// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's speech bubble (FR-BOSS-015, #2941): where it stands against the avatar, how long a line stays, how long the bubble
// is kept while it leaves, and what the stylesheet may read. The rules run on numbers and a clock moved by hand: nothing
// here waits.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bubbleEventProps } from "./brokk-bubble";
import {
    BubbleGapPx,
    BubbleLeaveMs,
    BubblePhase,
    BubblePresence,
    eyeOnScreen,
    placeBubble,
    SpeechActionMs,
    SpeechBaseMs,
    speechDuration,
    SpeechMaxMs,
    SpeechPerCharMs,
    transitionsRunning,
} from "./brokk-bubble-model";

const Viewport = { width: 1200, height: 800 };
const Box = { width: 300, height: 80 };
const eye = (left: number, top: number) => ({ left, right: left + 32, top, bottom: top + 32 });

describe("where the bubble stands against the avatar", () => {
    it("opens bottom-right from the sidebar's avatar at the window's top left, 1 px right of it and 9 px under it", () => {
        const place = placeBubble("top-right", eye(12, 10), Box, Viewport, BubbleGapPx);
        expect(place).toEqual({ left: 45, top: 51, side: "bottom-right" });
        expect(place.left - eye(12, 10).right).toBe(1);
        expect(place.top - eye(12, 10).bottom).toBe(9);
    });

    it("stands above the avatar, to its right, when there is room", () => {
        expect(placeBubble("top-right", eye(600, 400), Box, Viewport, BubbleGapPx)).toEqual({
            left: 633,
            top: 311,
            side: "top-right",
        });
    });

    it("turns to the left of the avatar when the right side does not fit", () => {
        expect(placeBubble("top-right", eye(1100, 400), Box, Viewport, BubbleGapPx)).toEqual({
            left: 799,
            top: 311,
            side: "top-left",
        });
    });

    it("turns above the avatar when below does not fit", () => {
        expect(placeBubble("bottom-left", eye(600, 700), Box, Viewport, BubbleGapPx)).toEqual({
            left: 299,
            top: 611,
            side: "top-left",
        });
    });

    it("keeps the bubble inside the window, margin included, after the flips", () => {
        const place = placeBubble("top-right", eye(0, 300), Box, { width: 320, height: 600 }, BubbleGapPx);
        expect(place).toEqual({ left: 8, top: 211, side: "top-left" });
        const small = { width: 320, height: 120 };
        const low = placeBubble("bottom-right", eye(100, 60), Box, small, BubbleGapPx);
        expect(low.top).toBeGreaterThanOrEqual(8);
        expect(low.top + Box.height).toBeLessThanOrEqual(small.height - 8);
    });
});

describe("how long a line stays", () => {
    it("is 2.5 s and 55 ms a character, 9 s at most", () => {
        expect(speechDuration("")).toBe(SpeechBaseMs);
        expect(speechDuration(null)).toBe(SpeechBaseMs);
        expect(speechDuration("x".repeat(10))).toBe(SpeechBaseMs + 10 * SpeechPerCharMs);
        expect(speechDuration("x".repeat(200))).toBe(SpeechMaxMs);
        expect([SpeechBaseMs, SpeechPerCharMs, SpeechMaxMs]).toEqual([2500, 55, 9000]);
    });

    it("keeps a line that carries an action for 12 s, which Brokk's tips never ask for", () => {
        expect(speechDuration("x", true)).toBe(SpeechActionMs);
        expect(SpeechActionMs).toBe(12000);
        expect(speechDuration("x", false)).toBeLessThan(SpeechActionMs);
    });
});

function presenceRig(leaveMs: number) {
    const phases: BubblePhase[] = [];
    const timers: { run: () => void; ms: number }[] = [];
    const presence = new BubblePresence({
        leaveMs: () => leaveMs,
        onPhase: (phase) => phases.push(phase),
        setTimer: (run, ms) => {
            const timer = { run, ms };
            timers.push(timer);
            return timer;
        },
        clearTimer: (timer) => {
            const i = timers.indexOf(timer as (typeof timers)[number]);
            if (i >= 0) {
                timers.splice(i, 1);
            }
        },
    });
    return { presence, phases, timers };
}

describe("the bubble is kept while it leaves", () => {
    it("shows at once, then leaves for BubbleLeaveMs, then is gone", () => {
        const r = presenceRig(BubbleLeaveMs);
        r.presence.setOpen(true);
        r.presence.setOpen(false);
        expect(r.phases).toEqual(["shown", "leaving"]);
        expect(r.timers.map((t) => t.ms)).toEqual([200]);
        r.timers[0].run();
        expect(r.phases).toEqual(["shown", "leaving", "hidden"]);
    });

    it("is gone at once when motion is reduced", () => {
        const r = presenceRig(0);
        r.presence.setOpen(true);
        r.presence.setOpen(false);
        expect(r.phases).toEqual(["shown", "hidden"]);
        expect(r.timers).toHaveLength(0);
    });

    it("comes back, without a flash, when it opens again during its leave", () => {
        const r = presenceRig(BubbleLeaveMs);
        r.presence.setOpen(true);
        r.presence.setOpen(false);
        r.presence.setOpen(true);
        expect(r.phases).toEqual(["shown", "leaving", "shown"]);
        expect(r.timers).toHaveLength(0);
    });

    it("says nothing when it closes while it was never shown, or opens twice", () => {
        const r = presenceRig(BubbleLeaveMs);
        r.presence.setOpen(false);
        r.presence.setOpen(true);
        r.presence.setOpen(true);
        expect(r.phases).toEqual(["shown"]);
    });

    it("drops its timer when the face goes", () => {
        const r = presenceRig(BubbleLeaveMs);
        r.presence.setOpen(true);
        r.presence.setOpen(false);
        r.presence.dispose();
        expect(r.timers).toHaveLength(0);
        expect(r.phases).toEqual(["shown", "leaving"]);
    });
});

describe("waiting for the avatar to stand still", () => {
    it("waits while a transition moves the avatar or one of its ancestors, and not for an animation or a finished one", () => {
        const still = {};
        const moving = { getAnimations: () => [{ transitionProperty: "transform", playState: "running" }] };
        const pending = { getAnimations: () => [{ transitionProperty: "left", playState: "pending" }] };
        const done = { getAnimations: () => [{ transitionProperty: "transform", playState: "finished" }] };
        const keyframes = { getAnimations: () => [{ playState: "running" }] };
        expect(transitionsRunning([still, done, keyframes])).toBe(false);
        expect(transitionsRunning([still, moving])).toBe(true);
        expect(transitionsRunning([pending])).toBe(true);
        expect(transitionsRunning([])).toBe(false);
    });

    it("tells an avatar in the window from the collapsed sidebar's strip standing out of it", () => {
        expect(eyeOnScreen({ left: 12, right: 44, top: 0, bottom: 32 }, 1200)).toBe(true);
        expect(eyeOnScreen({ left: -300, right: -268, top: 0, bottom: 32 }, 1200)).toBe(false);
        expect(eyeOnScreen({ left: 1200, right: 1232, top: 0, bottom: 32 }, 1200)).toBe(false);
    });
});

describe("a click on the bubble stays on the bubble", () => {
    it("dismisses it and goes no further, and its other pointer events go no further either", () => {
        const calls: string[] = [];
        const props = bubbleEventProps(() => calls.push("dismiss"));
        const event = () => ({ stopPropagation: () => calls.push("stop") });
        props.onClick(event());
        expect(calls).toEqual(["stop", "dismiss"]);
        for (const name of [
            "onPointerDown",
            "onPointerMove",
            "onMouseDown",
            "onContextMenu",
            "onDoubleClick",
        ] as const) {
            props[name](event());
        }
        expect(calls.filter((call) => call === "stop")).toHaveLength(6);
        expect(calls.filter((call) => call === "dismiss")).toHaveLength(1);
    });
});

// Scanned while the file is collected: a whole-tree scan has no timeout there (AGENTS.md, "Whole-tree scans in vitest").
const ShellRoot = join(__dirname, "..");
const Readers = readdirSync(ShellRoot, { recursive: true, encoding: "utf8" })
    .map((file) => file.split("\\").join("/"))
    .filter((file) => /\.(css|ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter((file) => readFileSync(join(ShellRoot, file), "utf8").includes("--mt-radius-bubble"));

describe("the bubble's radius is the one exception to the two radii", () => {
    // composer.css: the message on its way is a speech bubble like the conversation's own, and the message field's box has the
    // 14 px of the validated mockup of #3067 (#3070).
    it("is defined in tokens.css and read by the speech bubbles' stylesheets alone", () => {
        expect([...Readers].sort()).toEqual([
            "boss/brokk-bubble.css",
            "conversation/composer/composer.css",
            "conversation/conversation.css",
            "tokens.css",
        ]);
        const tokens = readFileSync(join(ShellRoot, "tokens.css"), "utf8");
        expect(tokens).toMatch(/--mt-radius-bubble:\s*14px;/);
    });

    it("gives the corner that faces the avatar the panel radius, and no side the control radius", () => {
        const css = readFileSync(join(__dirname, "brokk-bubble.css"), "utf8");
        expect(css).toMatch(/border-radius:\s*var\(--mt-radius-bubble\)/);
        for (const [side, corner] of [
            ["bottom-right", "top-left"],
            ["top-right", "bottom-left"],
            ["top-left", "bottom-right"],
            ["bottom-left", "top-right"],
        ]) {
            const rule = new RegExp(
                `\\[data-side="${side}"\\]\\s*\\{[^}]*border-${corner}-radius:\\s*var\\(--mt-radius-panel\\)`
            );
            expect(css).toMatch(rule);
        }
    });
});
