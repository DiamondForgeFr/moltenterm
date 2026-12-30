// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One pour from its first frame to its last (FR-CONV-008, #3171, AC-2, AC-4, AC-7), on frames the test gives: whatever ends it
// leaves no cut, no drawing and no running frame. The canvas is a stand-in that counts what is asked of it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PourMs, SteamMs } from "./pour-geometry";
import { playPour } from "./pour-play";

function makeContext() {
    const calls = { stroke: 0, image: 0, clear: 0 };
    let broken = false;
    const g = {
        setTransform: () => {},
        rotate: () => {},
        scale: () => {},
        fillRect: () => {},
        createRadialGradient: () => ({ addColorStop: () => {} }),
        clearRect: () => void calls.clear++,
        stroke: () => {
            if (broken) {
                throw new Error("lost");
            }
            calls.stroke++;
        },
        drawImage: () => void calls.image++,
    };
    return { g, calls, breakIt: () => (broken = true) };
}

function makeLeaving(offsetLeft = 0, offsetTop = 0) {
    const style: Record<string, unknown> = {
        clipPath: "",
        removeProperty: (name: string) => {
            expect(name).toBe("clip-path");
            style.clipPath = "";
        },
    };
    return { offsetLeft, offsetTop, style };
}

function setUp({ context = makeContext(), light = false, darkComing = false } = {}) {
    const leaving = [makeLeaving(), makeLeaving(4, 5)];
    const listeners = new Map<string, () => void>();
    const sizes: string[] = [];
    const canvas = {
        clientWidth: 800,
        clientHeight: 500,
        set width(v: number) {
            sizes.push(`w${v}`);
        },
        set height(v: number) {
            sizes.push(`h${v}`);
        },
        getContext: () => context?.g ?? null,
        addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
        removeEventListener: (name: string) => listeners.delete(name),
        parentElement: {
            querySelectorAll: () => leaving,
            querySelector: () => (darkComing ? {} : null),
        },
        ownerDocument: {
            documentElement: { classList: { contains: (name: string) => light && name === "mt-light" } },
            createElement: () => ({ getContext: () => makeContext().g }),
        },
    };
    let queued: { id: number; fn: (now: number) => void } = null;
    let lastId = 0;
    const observers: { resize: () => void; live: boolean }[] = [];
    const win = {
        devicePixelRatio: 2,
        requestAnimationFrame: (fn: (now: number) => void) => {
            expect(queued).toBeNull();
            queued = { id: ++lastId, fn };
            return lastId;
        },
        cancelAnimationFrame: (id: number) => {
            if (queued?.id === id) {
                queued = null;
            }
        },
        ResizeObserver: class {
            entry: { resize: () => void; live: boolean };
            constructor(resize: () => void) {
                this.entry = { resize, live: true };
                observers.push(this.entry);
            }
            observe() {
                this.entry.resize();
            }
            disconnect() {
                this.entry.live = false;
            }
        },
    };
    const onPoured = vi.fn();
    const onEnd = vi.fn();
    const playing = playPour({
        canvas: canvas as unknown as HTMLCanvasElement,
        onPoured,
        onEnd,
        win: win as unknown as Window & { ResizeObserver: typeof ResizeObserver },
    });
    const frame = (now: number) => {
        const { fn } = queued;
        queued = null;
        fn(now);
    };
    const clips = () => leaving.map((el) => el.style.clipPath as string);
    const nothingLeft = () => {
        expect(clips()).toEqual(["", ""]);
        expect(queued).toBeNull();
        expect(listeners.size).toBe(0);
        expect(observers.every((o) => !o.live)).toBe(true);
    };
    return { playing, frame, clips, onPoured, onEnd, sizes, listeners, observers, context, nothingLeft, canvas };
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal(
        "Path2D",
        class {
            moveTo() {}
            lineTo() {}
        }
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a pour that nothing interrupts", () => {
    it("starts at its first frame, however late it comes, with all of the view that leaves", () => {
        const s = setUp();
        s.frame(90_000);
        const ys = [...s.clips()[0].matchAll(/ (-?[\d.]+)px/g)].map((m) => Number(m[1]));
        expect(Math.max(...ys.slice(2))).toBeLessThan(0);
        expect(s.onPoured).not.toHaveBeenCalled();
    });

    it("cuts everything that leaves, draws the lava, then only the steam, then ends", () => {
        const s = setUp();
        s.frame(1000);
        s.frame(1000 + PourMs / 2);
        s.clips().forEach((clip) => expect(clip).toMatch(/^polygon\(/));
        expect(s.context.calls.stroke).toBeGreaterThan(0);
        expect(s.context.calls.image).toBeGreaterThan(0);

        const strokes = s.context.calls.stroke;
        s.frame(1000 + PourMs);
        expect(s.onPoured).toHaveBeenCalledTimes(1);
        expect(s.clips()).toEqual(["inset(100%)", "inset(100%)"]);
        s.playing.uncover();
        expect(s.clips()).toEqual(["", ""]);
        s.frame(1000 + PourMs + SteamMs / 2);
        expect(s.context.calls.stroke).toBe(strokes);
        expect(s.clips()).toEqual(["", ""]);
        expect(s.onEnd).not.toHaveBeenCalled();

        s.frame(1000 + PourMs + SteamMs);
        expect(s.onPoured).toHaveBeenCalledTimes(1);
        expect(s.onEnd).toHaveBeenCalledTimes(1);
        s.nothingLeft();
    });

    it("ends when the page gave no frame for the whole of it", () => {
        const s = setUp();
        s.frame(0);
        s.frame(60_000);
        expect(s.onEnd).toHaveBeenCalledTimes(1);
        s.nothingLeft();
    });

    it("sizes the canvas once, and again only when the panel is resized", () => {
        const s = setUp();
        [0, 100, 200, 300].forEach(s.frame);
        expect(s.sizes).toEqual(["w1600", "h1000"]);
        s.canvas.clientWidth = 600;
        const drawn = s.context.calls.stroke;
        s.observers[0].resize();
        expect(s.sizes).toEqual(["w1600", "h1000", "w1200", "h1000"]);
        expect(s.context.calls.stroke).toBeGreaterThan(drawn);
    });
});

describe("a pour cut short", () => {
    it.each([
        ["before its first frame", 0],
        ["while the lava pours", PourMs / 2],
        ["while the steam goes", PourMs + 100],
    ])("leaves nothing %s, and does not speak again", (_when, at) => {
        const s = setUp();
        if (at > 0) {
            s.frame(0);
            s.frame(at);
        }
        s.playing.stop();
        s.playing.stop();
        s.nothingLeft();
        expect(s.onEnd).not.toHaveBeenCalled();
    });

    it("ends at once when the canvas loses its context", () => {
        const s = setUp();
        s.frame(0);
        s.frame(400);
        s.listeners.get("contextlost")();
        expect(s.onEnd).toHaveBeenCalledTimes(1);
        s.nothingLeft();
    });

    it("ends at once when it cannot draw", () => {
        const s = setUp();
        s.frame(0);
        s.context.breakIt();
        s.frame(400);
        expect(s.onEnd).toHaveBeenCalledTimes(1);
        s.nothingLeft();
    });

    it("ends before it starts when there is no canvas to draw on", () => {
        const s = setUp({ context: null });
        expect(s.onEnd).toHaveBeenCalledTimes(1);
        s.nothingLeft();
    });
});
