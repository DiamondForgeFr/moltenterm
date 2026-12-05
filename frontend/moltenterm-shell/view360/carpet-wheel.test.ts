// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { StrokeGapMs } from "../wheel-gesture";
import {
    canScrollX,
    CarpetStripSelector,
    CarpetWheelHost,
    carpetWheelListener,
    hasRoomX,
    horizontalWheelDelta,
    stripWheelDelta,
    wheelDeltaPx,
    wheelOwner,
} from "./carpet-wheel";

type FakeOpts = {
    overflowX?: string;
    direction?: string;
    scrollLeft?: number;
    scrollWidth?: number;
    clientWidth?: number;
    classes?: string[];
    slider?: { trackWidth: number; left: number; width: number };
};

// A minimal stand-in for the DOM the routing walks: elements, their computed overflow and scroll metrics.
function fakeDoc() {
    const styles = new Map<any, { overflowX: string; direction: string }>();
    const doc: any = {
        scrollingElement: null,
        defaultView: { getComputedStyle: (el: any) => styles.get(el) },
    };
    const make = (parent: any, opts: FakeOpts = {}): any => {
        const classes = new Set(opts.classes ?? []);
        const el: any = {
            nodeType: 1,
            ownerDocument: doc,
            parentElement: parent,
            scrollLeft: opts.scrollLeft ?? 0,
            scrollWidth: opts.scrollWidth ?? 100,
            clientWidth: opts.clientWidth ?? 100,
            classList: { contains: (c: string) => classes.has(c) },
            querySelector: () => null,
        };
        if (opts.slider != null) {
            const slider = { offsetLeft: opts.slider.left, offsetWidth: opts.slider.width };
            const track = { clientWidth: opts.slider.trackWidth, querySelector: () => slider };
            el.querySelector = (sel: string) => (sel.includes("scrollbar.horizontal") ? track : null);
        }
        styles.set(el, { overflowX: opts.overflowX ?? "visible", direction: opts.direction ?? "ltr" });
        return el;
    };
    return { doc, make };
}

describe("horizontalWheelDelta", () => {
    it("takes a horizontal gesture's deltaX", () => {
        expect(horizontalWheelDelta({ deltaX: 30, deltaY: 4, shiftKey: false })).toBe(30);
        expect(horizontalWheelDelta({ deltaX: -30, deltaY: 4, shiftKey: false })).toBe(-30);
    });

    it("leaves a vertical gesture to the panel", () => {
        expect(horizontalWheelDelta({ deltaX: 4, deltaY: 30, shiftKey: false })).toBeNull();
        expect(horizontalWheelDelta({ deltaX: 0, deltaY: 0, shiftKey: false })).toBeNull();
    });

    it("turns Shift + a vertical wheel sideways", () => {
        expect(horizontalWheelDelta({ deltaX: 0, deltaY: 40, shiftKey: true })).toBe(40);
        expect(horizontalWheelDelta({ deltaX: 0, deltaY: 0, shiftKey: true })).toBeNull();
    });

    it("converts lines and pages to pixels", () => {
        expect(wheelDeltaPx(3, 0, 800)).toBe(3);
        expect(wheelDeltaPx(3, 1, 800)).toBe(48);
        expect(wheelDeltaPx(1, 2, 800)).toBe(800);
    });
});

describe("stripWheelDelta", () => {
    it("takes a sideways swipe and Shift + wheel as they come", () => {
        expect(stripWheelDelta({ deltaX: 30, deltaY: 4, shiftKey: false })).toBe(30);
        expect(stripWheelDelta({ deltaX: 0, deltaY: -40, shiftKey: true })).toBe(-40);
    });

    it("turns a plain vertical wheel sideways", () => {
        expect(stripWheelDelta({ deltaX: 0, deltaY: 100, shiftKey: false })).toBe(100);
        expect(stripWheelDelta({ deltaX: 2, deltaY: -100, shiftKey: false })).toBe(-100);
    });

    it("finds nothing in an empty event", () => {
        expect(stripWheelDelta({ deltaX: 0, deltaY: 0, shiftKey: false })).toBeNull();
    });
});

describe("wheelOwner", () => {
    it("gives a fresh gesture to the place under the pointer", () => {
        expect(wheelOwner(null, true, 1000).owner).toBe("carpet");
        expect(wheelOwner(null, false, 1000).owner).toBe("panel");
    });

    it("keeps a gesture with the place it started on while its events keep coming", () => {
        let latch = wheelOwner(null, true, 1000);
        for (let at = 1016; at < 3000; at += 16) {
            latch = wheelOwner(latch, false, at);
            expect(latch.owner).toBe("carpet");
        }
        latch = wheelOwner(null, false, 1000);
        latch = wheelOwner(latch, true, 1016);
        expect(latch.owner).toBe("panel");
    });

    it("ends the gesture after a pause: the next one starts where the pointer is", () => {
        const latch = wheelOwner(null, true, 1000);
        expect(wheelOwner(latch, false, 1000 + StrokeGapMs + 1).owner).toBe("panel");
        expect(wheelOwner(latch, false, 1000 + StrokeGapMs).owner).toBe("carpet");
    });

    it("carries only a sideways event from the strip to a panel (#2703)", () => {
        const latch = wheelOwner(null, true, 1000, false);
        expect(wheelOwner(latch, false, 1016, false).owner).toBe("panel");
        expect(wheelOwner(latch, false, 1016, true).owner).toBe("carpet");
        expect(wheelOwner(latch, true, 1016, false).owner).toBe("carpet");
        const panel = wheelOwner(null, false, 1000, true);
        expect(wheelOwner(panel, true, 1016, false).owner).toBe("panel");
    });
});

// A wheel event whose target sits over the strip or over a panel, as the layout root's listener receives it.
function wheelEvent(
    over: "strip" | "panel",
    init: { deltaX?: number; deltaY?: number; shiftKey?: boolean; at?: number }
) {
    const target = {
        closest: (sel: string) => (sel === CarpetStripSelector && over === "strip" ? {} : null),
    };
    return {
        deltaX: init.deltaX ?? 0,
        deltaY: init.deltaY ?? 0,
        shiftKey: init.shiftKey ?? false,
        deltaMode: 0,
        timeStamp: init.at ?? 1000,
        target: target as unknown as EventTarget,
        prevented: false,
        stopped: false,
        preventDefault() {
            this.prevented = true;
        },
        stopPropagation() {
            this.stopped = true;
        },
    };
}

function fakeCarpet(scrollable = true) {
    const moves: { dx: number; at: number }[] = [];
    const host: CarpetWheelHost = {
        scrollable: () => scrollable,
        pagePx: () => 800,
        scrollBy: (dx, at) => moves.push({ dx, at }),
    };
    return { moves, onWheel: carpetWheelListener(host) };
}

describe("carpetWheelListener (#2680)", () => {
    it("never moves the carpet on a horizontal swipe over a panel, and leaves the event to it", () => {
        const { moves, onWheel } = fakeCarpet();
        const e = wheelEvent("panel", { deltaX: 40, deltaY: 3 });
        onWheel(e);
        expect(moves).toEqual([]);
        expect(e.prevented).toBe(false);
        expect(e.stopped).toBe(false);
    });

    it("moves the carpet on the same swipe over the strip, and keeps it from the page", () => {
        const { moves, onWheel } = fakeCarpet();
        const e = wheelEvent("strip", { deltaX: 40, deltaY: 3 });
        onWheel(e);
        expect(moves).toEqual([{ dx: 40, at: 1000 }]);
        expect(e.prevented).toBe(true);
    });

    it("splits Shift + wheel the same way", () => {
        const { moves, onWheel } = fakeCarpet();
        const overPanel = wheelEvent("panel", { deltaY: 100, shiftKey: true });
        onWheel(overPanel);
        expect(moves).toEqual([]);
        expect(overPanel.prevented).toBe(false);
        onWheel(wheelEvent("strip", { deltaY: 100, shiftKey: true, at: 2000 }));
        expect(moves).toEqual([{ dx: 100, at: 2000 }]);
    });

    it("leaves a vertical wheel over a panel to the panel", () => {
        const { moves, onWheel } = fakeCarpet();
        const e = wheelEvent("panel", { deltaY: 100 });
        onWheel(e);
        expect(moves).toEqual([]);
        expect(e.prevented).toBe(false);
    });

    it("moves the carpet on a vertical wheel over the strip", () => {
        const { moves, onWheel } = fakeCarpet();
        onWheel(wheelEvent("strip", { deltaY: -100 }));
        expect(moves).toEqual([{ dx: -100, at: 1000 }]);
    });

    it("keeps moving the carpet while a swipe begun on the strip drifts over a panel, until it ends", () => {
        const { moves, onWheel } = fakeCarpet();
        onWheel(wheelEvent("strip", { deltaX: 20, at: 1000 }));
        for (let i = 1; i <= 30; i++) {
            const e = wheelEvent("panel", { deltaX: 20, at: 1000 + i * 16 });
            onWheel(e);
            expect(e.prevented).toBe(true);
        }
        expect(moves).toHaveLength(31);
        const after = wheelEvent("panel", { deltaX: 20, at: 1000 + 30 * 16 + StrokeGapMs + 1 });
        onWheel(after);
        expect(after.prevented).toBe(false);
        expect(moves).toHaveLength(31);
    });

    // #2703: the event times are the events' own timestamps, a few ms apart, so the test reads the same however slow
    // the machine is; StrokeGapMs is never waited for.
    it("lets a vertical wheel over a panel just after a strip gesture scroll the panel", () => {
        const { moves, onWheel } = fakeCarpet();
        onWheel(wheelEvent("strip", { deltaY: 100, at: 1000 }));
        expect(moves).toEqual([{ dx: 100, at: 1000 }]);
        const overPanel = wheelEvent("panel", { deltaY: 100, at: 1016 });
        onWheel(overPanel);
        expect(overPanel.prevented).toBe(false);
        expect(overPanel.stopped).toBe(false);
        // The panel now owns the gesture: a slightly diagonal next notch stays with it too.
        const next = wheelEvent("panel", { deltaX: 30, deltaY: 4, at: 1032 });
        onWheel(next);
        expect(next.prevented).toBe(false);
        expect(moves).toEqual([{ dx: 100, at: 1000 }]);
    });

    it("still carries a sideways swipe or Shift + wheel from the strip over a panel", () => {
        const { moves, onWheel } = fakeCarpet();
        onWheel(wheelEvent("strip", { deltaY: 100, shiftKey: true, at: 1000 }));
        const shifted = wheelEvent("panel", { deltaY: 100, shiftKey: true, at: 1016 });
        onWheel(shifted);
        expect(shifted.prevented).toBe(true);
        expect(moves).toEqual([
            { dx: 100, at: 1000 },
            { dx: 100, at: 1016 },
        ]);
    });

    it("never hands the carpet a swipe begun over a panel that drifts onto the strip", () => {
        const { moves, onWheel } = fakeCarpet();
        onWheel(wheelEvent("panel", { deltaX: 20, at: 1000 }));
        const e = wheelEvent("strip", { deltaX: 20, at: 1016 });
        onWheel(e);
        expect(e.prevented).toBe(false);
        expect(moves).toEqual([]);
    });

    it("does nothing while the carpet has nowhere to go", () => {
        const { moves, onWheel } = fakeCarpet(false);
        const e = wheelEvent("strip", { deltaX: 40 });
        onWheel(e);
        expect(moves).toEqual([]);
        expect(e.prevented).toBe(false);
    });
});

describe("hasRoomX", () => {
    it("knows both edges of a left-to-right scroller", () => {
        expect(hasRoomX(0, 300, 100, false, 10)).toBe(true);
        expect(hasRoomX(0, 300, 100, false, -10)).toBe(false);
        expect(hasRoomX(200, 300, 100, false, 10)).toBe(false);
        expect(hasRoomX(200, 300, 100, false, -10)).toBe(true);
    });

    it("knows both edges of a right-to-left scroller", () => {
        expect(hasRoomX(0, 300, 100, true, 10)).toBe(false);
        expect(hasRoomX(0, 300, 100, true, -10)).toBe(true);
        expect(hasRoomX(-200, 300, 100, true, -10)).toBe(false);
        expect(hasRoomX(-200, 300, 100, true, 10)).toBe(true);
    });

    it("finds no room in a box that does not overflow", () => {
        expect(hasRoomX(0, 100, 100, false, 10)).toBe(false);
        expect(hasRoomX(0, 101, 100, false, 10)).toBe(false);
    });
});

describe("canScrollX", () => {
    it("finds a scrolling ancestor with room in the gesture's direction", () => {
        const { make } = fakeDoc();
        const block = make(null);
        const scroller = make(block, { overflowX: "auto", scrollWidth: 400, clientWidth: 100 });
        const target = make(scroller);
        expect(canScrollX(target, 10, block)).toBe(true);
        expect(canScrollX(target, -10, block)).toBe(false);
        scroller.scrollLeft = 300;
        expect(canScrollX(target, 10, block)).toBe(false);
        expect(canScrollX(target, -10, block)).toBe(true);
    });

    it("ignores overflow a box hides, and stops at the panel", () => {
        const { make } = fakeDoc();
        const outer = make(null, { overflowX: "auto", scrollWidth: 400, clientWidth: 100 });
        const block = make(outer);
        const hidden = make(block, { overflowX: "hidden", scrollWidth: 400, clientWidth: 100 });
        const target = make(hidden);
        expect(canScrollX(target, 10, block)).toBe(false);
        expect(canScrollX(target, 10)).toBe(true);
    });

    it("counts the page's own scroller unless the page hides its horizontal overflow", () => {
        const { doc, make } = fakeDoc();
        const html = make(null, { overflowX: "visible", scrollWidth: 4000, clientWidth: 800 });
        doc.scrollingElement = html;
        const target = make(make(html));
        expect(canScrollX(target, 10)).toBe(true);
        expect(canScrollX(target, -10)).toBe(false);
        const { doc: doc2, make: make2 } = fakeDoc();
        const clipped = make2(null, { overflowX: "hidden", scrollWidth: 4000, clientWidth: 800 });
        doc2.scrollingElement = clipped;
        expect(canScrollX(make2(clipped), 10)).toBe(false);
    });

    it("reads a code editor's own horizontal scrollbar", () => {
        const { make } = fakeDoc();
        const block = make(null);
        const editor = make(block, {
            overflowX: "hidden",
            classes: ["monaco-scrollable-element"],
            slider: { trackWidth: 500, left: 0, width: 100 },
        });
        const target = make(editor);
        expect(canScrollX(target, 10, block)).toBe(true);
        expect(canScrollX(target, -10, block)).toBe(false);
        const atEnd = make(block, {
            classes: ["monaco-scrollable-element"],
            slider: { trackWidth: 500, left: 400, width: 100 },
        });
        expect(canScrollX(make(atEnd), 10, block)).toBe(false);
        expect(canScrollX(make(atEnd), -10, block)).toBe(true);
        const short = make(block, {
            classes: ["monaco-scrollable-element"],
            slider: { trackWidth: 500, left: 0, width: 500 },
        });
        expect(canScrollX(make(short), 10, block)).toBe(false);
    });

    it("finds nothing to scroll without a target element", () => {
        expect(canScrollX(null, 10)).toBe(false);
    });
});
