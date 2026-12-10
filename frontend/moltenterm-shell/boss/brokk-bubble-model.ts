// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's speech bubble (FR-BOSS-015, #2941): the persona bubble that Notulia draws beside its character, on MoltenTerm's
// colours. Its rules are Notulia's, as that project described them: where the bubble stands against the avatar, how long a
// line stays, and how long the bubble is kept while it leaves. Pure, so they are tested without a window.
//
// It is part of the avatar's up-front JavaScript: it imports nothing of the portrait.

export type BubbleCorner = "top-right" | "top-left" | "bottom-right" | "bottom-left";

export type BubbleEye = { left: number; right: number; top: number; bottom: number };
export type BubbleSize = { width: number; height: number };
export type BubblePlace = { left: number; top: number; side: BubbleCorner };

// The tail's height, and how far its tip reaches back over the avatar.
export const BubbleTailPx = 6;
export const BubbleTipPx = 2;
// The bubble never comes closer than this to the window's edge.
export const BubbleMarginPx = 8;
// The gap Brokk asks for: the bubble stands 3 px (a third of it) off the avatar's edge, plus the tail.
export const BubbleGapPx = 10;
// The leave animation: the bubble keeps its last line this long, then it is gone.
export const BubbleLeaveMs = 200;

function clamp(value: number, low: number, high: number): number {
    return Math.max(low, Math.min(value, high));
}

// The bubble's place: `corner` is where the bubble wants to stand against the avatar (above or below it, to its right or
// its left). A side that does not fit in the window, with its margin, is turned over to the other one, then the bubble is
// held inside the window. From the sidebar's avatar at the window's top left, above never fits: the bubble opens
// bottom-right, 1 px right of the avatar and 9 px under it, its tail on its top left corner. `side` is the corner it
// ended on, which the stylesheet draws the tail from.
export function placeBubble(
    corner: BubbleCorner,
    eye: BubbleEye,
    size: BubbleSize,
    viewport: BubbleSize,
    gap: number
): BubblePlace {
    const off = Math.round(gap * 0.3);
    let vertical = corner.startsWith("top") ? "top" : "bottom";
    let horizontal = corner.endsWith("right") ? "right" : "left";
    const topY = eye.top - off - BubbleTailPx - size.height;
    const bottomY = eye.bottom + off + BubbleTailPx;
    const rightX = eye.right + off - BubbleTipPx;
    const leftX = eye.left - off + BubbleTipPx - size.width;
    if (vertical === "top" && topY < BubbleMarginPx) {
        vertical = "bottom";
    } else if (vertical === "bottom" && bottomY + size.height > viewport.height - BubbleMarginPx) {
        vertical = "top";
    }
    if (horizontal === "right" && rightX + size.width > viewport.width - BubbleMarginPx) {
        horizontal = "left";
    } else if (horizontal === "left" && leftX < BubbleMarginPx) {
        horizontal = "right";
    }
    const left = clamp(
        horizontal === "right" ? rightX : leftX,
        BubbleMarginPx,
        viewport.width - BubbleMarginPx - size.width
    );
    const top = clamp(
        vertical === "top" ? topY : bottomY,
        BubbleMarginPx,
        viewport.height - BubbleMarginPx - size.height
    );
    return { left, top, side: `${vertical}-${horizontal}` as BubbleCorner };
}

export const SpeechBaseMs = 2500;
export const SpeechPerCharMs = 55;
export const SpeechMaxMs = 9000;
export const SpeechActionMs = 12000;

// How long a line stays: 2.5 s and 55 ms a character, 9 s at most. Notulia keeps a line that carries an action button for
// 12 s; Brokk's tips do not count their action (decided on #2941), so they ask with `false`.
export function speechDuration(text: string, hasAction = false): number {
    if (hasAction) {
        return SpeechActionMs;
    }
    return Math.min(SpeechMaxMs, SpeechBaseMs + SpeechPerCharMs * (text ?? "").length);
}

export type BubblePhase = "hidden" | "shown" | "leaving";

export type BubblePresenceDeps = {
    // Reduced motion draws no leave animation, so the line goes at once: it returns 0.
    leaveMs: () => number;
    onPhase: (phase: BubblePhase) => void;
    setTimer: (run: () => void, ms: number) => unknown;
    clearTimer: (timer: unknown) => void;
};

// Whether the bubble is drawn: a line that goes is kept for BubbleLeaveMs, so that its leave animation can play.
export class BubblePresence {
    deps: BubblePresenceDeps;
    phase: BubblePhase = "hidden";
    timer: unknown = null;

    constructor(deps: BubblePresenceDeps) {
        this.deps = deps;
    }

    private set(phase: BubblePhase): void {
        if (phase === this.phase) {
            return;
        }
        this.phase = phase;
        this.deps.onPhase(phase);
    }

    private stopTimer(): void {
        if (this.timer == null) {
            return;
        }
        this.deps.clearTimer(this.timer);
        this.timer = null;
    }

    setOpen(open: boolean): void {
        this.stopTimer();
        if (open) {
            this.set("shown");
            return;
        }
        if (this.phase !== "shown") {
            return;
        }
        const ms = this.deps.leaveMs();
        if (ms <= 0) {
            this.set("hidden");
            return;
        }
        this.set("leaving");
        this.timer = this.deps.setTimer(() => {
            this.timer = null;
            this.set("hidden");
        }, ms);
    }

    dispose(): void {
        this.stopTimer();
    }
}

export type AnimationLike = { playState?: string; transitionProperty?: string };
export type AnimatedLike = { getAnimations?: () => AnimationLike[] };

// A CSS transition is still moving the avatar or one of its ancestors (the collapsed sidebar sliding out): the bubble
// waits for its end, since its place is the avatar's final one.
export function transitionsRunning(chain: AnimatedLike[]): boolean {
    return chain.some((element) =>
        (element.getAnimations?.() ?? []).some(
            (animation) =>
                animation.transitionProperty != null &&
                (animation.playState === "running" || animation.playState === "pending")
        )
    );
}

// The avatar is in the window: the collapsed sidebar at rest stands out of it, and a bubble placed from there would
// land in the corner.
export function eyeOnScreen(eye: BubbleEye, viewportWidth: number): boolean {
    return eye.right > 0 && eye.left < viewportWidth;
}
