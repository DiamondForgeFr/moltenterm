// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Who gets a wheel event in 360 view (FR-SHELL-065, FR-SHELL-125 AC9, #2680): the carpet only takes what reaches the tab
// strip. Over a panel every scroll belongs to the panel, sideways included: a slightly diagonal scroll in a page, a
// terminal or a file used to slide the carpet. A browser panel's page keeps its whole wheel, as it runs in its own
// process (#676 forwarded its sideways scroll to the carpet until #2680).

import { StrokeGapMs } from "../wheel-gesture";

const LinePx = 16;

// The tab strip under the carpet (view360-radar.tsx): its tabs, the visible area and the "+".
export const CarpetStripSelector = ".mt-radar";

type WheelLike = { deltaX: number; deltaY: number; shiftKey: boolean };

// The horizontal delta of a wheel event, or null when the gesture is vertical (it always stays with the panel).
// Shift + a vertical wheel scrolls sideways.
export function horizontalWheelDelta(e: WheelLike): number {
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (!horizontal && !e.shiftKey) {
        return null;
    }
    const delta = horizontal ? e.deltaX : e.deltaY || e.deltaX;
    return delta === 0 ? null : delta;
}

// The carpet's share of a wheel event over the strip: a sideways swipe, Shift + wheel, or a plain vertical wheel turned
// sideways (the strip has nothing else to scroll).
export function stripWheelDelta(e: WheelLike): number {
    const sideways = horizontalWheelDelta(e);
    if (sideways != null) {
        return sideways;
    }
    return e.deltaY === 0 ? null : e.deltaY;
}

export function wheelDeltaPx(delta: number, deltaMode: number, pagePx: number): number {
    const unit = deltaMode === 1 ? LinePx : deltaMode === 2 ? pagePx : 1;
    return delta * unit;
}

export type WheelOwner = "carpet" | "panel";

export type WheelLatch = { owner: WheelOwner; lastAt: number };

// A gesture belongs to the place it started on until a StrokeGapMs pause ends it, momentum included: a swipe begun on
// the strip keeps moving the carpet when the pointer drifts onto a panel, and one begun over a panel never reaches the
// carpet by drifting onto the strip. Chromium already latches a trackpad gesture's events to its first target; a wheel
// without phases (a mouse, Shift + wheel) is hit-tested again at every event.
// The carpet carries only a sideways event over to a panel (#2703): a plain mouse wheel turned on the strip, then over a
// terminal or an editor within the pause, is a new vertical gesture of the panel's, which then owns what follows.
export function wheelOwner(latch: WheelLatch, overStrip: boolean, at: number, sideways = true): WheelLatch {
    const carries = latch != null && at - latch.lastAt <= StrokeGapMs;
    if (carries && (latch.owner === "panel" || overStrip || sideways)) {
        return { owner: latch.owner, lastAt: at };
    }
    return { owner: overStrip ? "carpet" : "panel", lastAt: at };
}

export type CarpetWheelEvent = WheelLike & {
    deltaMode: number;
    timeStamp: number;
    target: EventTarget;
    preventDefault(): void;
    stopPropagation(): void;
};

export type CarpetWheelHost = {
    // The carpet has somewhere to go (360 view on, wider than the window).
    scrollable(): boolean;
    pagePx(): number;
    scrollBy(dx: number, at: number): void;
};

function overStrip(target: EventTarget): boolean {
    const closest = (target as Element)?.closest;
    return typeof closest === "function" && (target as Element).closest(CarpetStripSelector) != null;
}

// The layout root's capture listener: the strip's wheel moves the carpet, a panel's goes on to the panel untouched.
export function carpetWheelListener(host: CarpetWheelHost): (e: CarpetWheelEvent) => void {
    let latch: WheelLatch = null;
    return (e) => {
        if (!host.scrollable()) {
            latch = null;
            return;
        }
        latch = wheelOwner(latch, overStrip(e.target), e.timeStamp, horizontalWheelDelta(e) != null);
        if (latch.owner !== "carpet") {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        const delta = stripWheelDelta(e);
        if (delta == null) {
            return;
        }
        host.scrollBy(wheelDeltaPx(delta, e.deltaMode, host.pagePx()), e.timeStamp);
    };
}

// Room left in a scroller in the delta's direction. scrollLeft runs from -max to 0 in a right-to-left box.
export function hasRoomX(
    scrollLeft: number,
    scrollWidth: number,
    clientWidth: number,
    rtl: boolean,
    delta: number
): boolean {
    const max = scrollWidth - clientWidth;
    if (max <= 1) {
        return false;
    }
    const offset = rtl ? scrollLeft + max : scrollLeft;
    return delta > 0 ? offset < max - 1 : offset > 1;
}

// Monaco draws its own scrollbars over an overflow: hidden box: its horizontal slider tells the position.
function monacoRoomX(el: Element, delta: number): boolean {
    const track = el.querySelector(":scope > .scrollbar.horizontal") as HTMLElement;
    const slider = track?.querySelector(":scope > .slider") as HTMLElement;
    if (track == null || slider == null) {
        return false;
    }
    const trackWidth = track.clientWidth;
    const left = slider.offsetLeft;
    const width = slider.offsetWidth;
    if (width <= 0 || width >= trackWidth - 1) {
        return false;
    }
    return delta > 0 ? left + width < trackWidth - 1 : left > 1;
}

// Whether something between the event's target and stopAt (included) can still scroll sideways in the delta's
// direction. The document's own scroller counts unless the page hides its horizontal overflow.
export function canScrollX(target: EventTarget, delta: number, stopAt: Element = null): boolean {
    // Not instanceof Element: the unit tests run without a DOM and walk fake elements.
    let el = (target as Node)?.nodeType === 1 ? (target as Element) : null;
    const doc = el?.ownerDocument;
    const scrolling = doc?.scrollingElement;
    while (el != null) {
        if (el.classList.contains("monaco-scrollable-element") && monacoRoomX(el, delta)) {
            return true;
        }
        const style = doc.defaultView.getComputedStyle(el);
        const overflow = style.overflowX;
        const scrollable =
            el === scrolling
                ? overflow !== "hidden" && overflow !== "clip"
                : overflow === "auto" || overflow === "scroll" || overflow === "overlay";
        if (scrollable && hasRoomX(el.scrollLeft, el.scrollWidth, el.clientWidth, style.direction === "rtl", delta)) {
            return true;
        }
        if (el === stopAt) {
            return false;
        }
        el = el.parentElement;
    }
    return false;
}
