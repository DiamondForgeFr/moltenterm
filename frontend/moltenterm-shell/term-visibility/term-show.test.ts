// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TermShowGate, TermShowHost } from "./term-show";
import { ShowRepaintFollowUpMs } from "./term-visibility";
import {
    beginViewTransit,
    onViewOnScreen,
    resetViewTransitForTests,
    viewInTransit,
    viewOnScreen,
    ViewTransitClock,
    ViewTransitMaxMs,
} from "./view-transit";

// One cell is 10 x 20 px: the panel's size gives the size the fit proposes.
const CellW = 10;
const CellH = 20;

// A terminal in a tab view: its panel, xterm's size, the PTY, and the frames and timers it asked for. Nothing runs by
// itself: the test runs the frames and the timers, so no test waits on a clock.
class FakeTerm {
    documentVisible = true;
    offCarpet = false;
    disposed = false;
    panel = { width: 1200, height: 800 };
    cols = 0;
    rows = 0;
    sized = false;
    pty: TermSize[] = [];
    firstSyncs = 0;
    repaints = 0;
    frames: (() => void)[] = [];
    timers: { fn: () => void; ms: number }[] = [];
    gate: TermShowGate;

    constructor() {
        const host: TermShowHost = {
            documentVisible: () => this.documentVisible,
            offCarpet: () => this.offCarpet,
            inTransit: () => viewInTransit(),
            disposed: () => this.disposed,
            measure: () => ({
                elemWidth: this.panel.width,
                elemHeight: this.panel.height,
                proposedCols: Math.floor(this.panel.width / CellW),
                proposedRows: Math.floor(this.panel.height / CellH),
            }),
            size: () => ({ cols: this.cols, rows: this.rows }),
            hasSized: () => this.sized,
            fit: () => {
                this.cols = Math.floor(this.panel.width / CellW);
                this.rows = Math.floor(this.panel.height / CellH);
            },
            sendSize: (termSize) => {
                this.sized = true;
                if (termSize == null) {
                    this.firstSyncs++;
                    return;
                }
                this.pty.push(termSize);
            },
            repaint: () => {
                this.repaints++;
            },
            nextFrame: (fn) => this.frames.push(fn),
            later: (fn, ms) => this.timers.push({ fn, ms }),
        };
        this.gate = new TermShowGate(host);
        // What termwrap.ts wires: a size observed, the document's visibility, the carpet, and main's on-screen word.
        this.gate.resize();
    }

    // The panel takes a size (the ResizeObserver, after its debounce).
    observe(width: number, height: number) {
        this.panel = { width, height };
        this.gate.resize();
    }

    setDocumentVisible(visible: boolean) {
        this.documentVisible = visible;
        if (visible) {
            this.gate.shown();
        }
    }

    setOffCarpet(off: boolean) {
        this.offCarpet = off;
        if (!off) {
            this.gate.shown();
        }
    }

    runFrames() {
        const frames = this.frames;
        this.frames = [];
        frames.forEach((fn) => fn());
    }

    runTimers() {
        const timers = this.timers;
        this.timers = [];
        timers.forEach((t) => t.fn());
    }

    settle() {
        this.runFrames();
        this.runTimers();
    }
}

class ManualClock implements ViewTransitClock {
    pending = new Map<number, { fn: () => void; ms: number }>();
    next = 1;
    setTimeout = (fn: () => void, ms: number) => {
        const id = this.next++;
        this.pending.set(id, { fn, ms });
        return id;
    };
    clearTimeout = (handle: any) => {
        this.pending.delete(handle);
    };
    fire() {
        const all = Array.from(this.pending.values());
        this.pending.clear();
        all.forEach((t) => t.fn());
    }
}

let clock: ManualClock;
let terms: FakeTerm[] = [];

function makeTerm(): FakeTerm {
    const t = new FakeTerm();
    terms.push(t);
    onViewOnScreen(() => t.gate.shown());
    return t;
}

beforeEach(() => {
    clock = new ManualClock();
    resetViewTransitForTests(clock);
    terms = [];
});

afterEach(() => {
    resetViewTransitForTests();
});

describe("a terminal shown again (#2685)", () => {
    it("starts its PTY at the size of its panel, once", () => {
        const t = makeTerm();
        expect(t.pty).toEqual([{ cols: 120, rows: 40 }]);
        t.observe(1200, 800);
        expect(t.pty).toHaveLength(1);
    });

    it("workspace or tab switch back: the reinit's sizes never reach the PTY, and the view is repainted once on screen", () => {
        const t = makeTerm();
        t.pty = [];
        // Switched away: main parks the view and hides it (#454).
        t.setDocumentVisible(false);
        // Switched back: main reveals it, still off screen, then sends wave-init (#454, #2375).
        t.setDocumentVisible(true);
        t.settle();
        const before = t.repaints;
        beginViewTransit();
        // The reinit renders the view again: a panel measured at a passing size, then at its own.
        t.observe(900, 500);
        t.observe(1200, 800);
        t.settle();
        expect(t.pty).toEqual([]);
        expect(t.repaints).toBe(before);
        // Main puts the view on screen (finishArrivingView).
        viewOnScreen();
        expect(t.frames).toHaveLength(1);
        expect(t.timers.map((x) => x.ms)).toEqual([ShowRepaintFollowUpMs]);
        t.settle();
        expect(t.repaints).toBe(before + 2);
        // Same size as before the switch: the program is not asked to redraw.
        expect(t.pty).toEqual([]);
    });

    it("a size really gained during the switch reaches the PTY once, when the view is on screen", () => {
        const t = makeTerm();
        t.pty = [];
        t.setDocumentVisible(false);
        // The window grew while the view was hidden.
        t.observe(1400, 900);
        expect(t.pty).toEqual([]);
        beginViewTransit();
        t.setDocumentVisible(true);
        t.observe(1000, 600);
        t.observe(1400, 900);
        expect(t.pty).toEqual([]);
        viewOnScreen();
        t.settle();
        expect(t.pty).toEqual([{ cols: 140, rows: 45 }]);
    });

    it("spare or new view: repainted when main puts it on screen for the first time", () => {
        const t = makeTerm();
        expect(t.repaints).toBe(0);
        viewOnScreen();
        t.settle();
        expect(t.repaints).toBe(2);
    });

    it("sidebar switch into the remembered layout: every terminal of the view arriving is repainted on screen", () => {
        const a = makeTerm();
        const b = makeTerm();
        beginViewTransit();
        a.observe(600, 800);
        b.observe(600, 800);
        a.observe(1200, 800);
        b.observe(1200, 800);
        viewOnScreen();
        a.settle();
        b.settle();
        expect(a.repaints).toBe(2);
        expect(b.repaints).toBe(2);
        expect(a.pty).toEqual([{ cols: 120, rows: 40 }]);
        expect(b.pty).toEqual([{ cols: 120, rows: 40 }]);
    });

    it("a view main never reports on screen ends its transit by itself and applies the size it kept", () => {
        const t = makeTerm();
        t.pty = [];
        beginViewTransit();
        expect(Array.from(clock.pending.values()).map((x) => x.ms)).toEqual([ViewTransitMaxMs]);
        t.observe(1000, 800);
        expect(t.pty).toEqual([]);
        clock.fire();
        expect(viewInTransit()).toBe(false);
        expect(t.pty).toEqual([{ cols: 100, rows: 40 }]);
    });

    it("a new transit replaces the previous one's deadline", () => {
        makeTerm();
        beginViewTransit();
        beginViewTransit();
        expect(clock.pending.size).toBe(1);
        viewOnScreen();
        expect(clock.pending.size).toBe(0);
    });

    it("document shown again (minimize, #223 cycle): the #290 path still repaints and applies the size", () => {
        const t = makeTerm();
        t.pty = [];
        t.setDocumentVisible(false);
        t.observe(800, 800);
        expect(t.pty).toEqual([]);
        t.setDocumentVisible(true);
        t.settle();
        expect(t.pty).toEqual([{ cols: 80, rows: 40 }]);
        expect(t.repaints).toBe(2);
    });

    it("360 view: off the carpet keeps the PTY size, back on it repaints", () => {
        const t = makeTerm();
        t.pty = [];
        t.setOffCarpet(true);
        t.observe(500, 400);
        expect(t.pty).toEqual([]);
        t.observe(1200, 800);
        t.setOffCarpet(false);
        t.settle();
        expect(t.pty).toEqual([]);
        expect(t.repaints).toBe(2);
    });

    it("nothing is repainted or sized while the view is still hidden by another path", () => {
        const t = makeTerm();
        t.pty = [];
        t.setDocumentVisible(false);
        viewOnScreen();
        t.setOffCarpet(true);
        t.setOffCarpet(false);
        t.settle();
        expect(t.repaints).toBe(0);
        expect(t.pty).toEqual([]);
    });

    it("a repaint asked before the view left again is dropped", () => {
        const t = makeTerm();
        viewOnScreen();
        t.setDocumentVisible(false);
        t.settle();
        expect(t.repaints).toBe(0);
    });

    it("never sends a size of nothing", () => {
        const t = makeTerm();
        t.pty = [];
        t.observe(0, 0);
        t.observe(4, 800);
        expect(t.pty).toEqual([]);
    });

    it("a disposed terminal does nothing when shown", () => {
        const t = makeTerm();
        t.disposed = true;
        expect(t.gate.shown()).toBe(false);
        viewOnScreen();
        t.settle();
        expect(t.repaints).toBe(0);
    });
});

// The paths that show a view again end in the gate: these lines are what makes the cases above the app's behaviour.
describe("every show path reaches the terminal (#2685)", () => {
    const root = join(__dirname, "..", "..", "..");
    const read = (p: string) => readFileSync(join(root, p), "utf8");
    const termwrap = read("frontend/app/view/term/termwrap.ts");
    const wave = read("frontend/wave.ts");
    const frames = read("frontend/moltenterm-shell/switch-layout/layout-frames.ts");

    it("termwrap sizes and shows through the gate, with the transit as hidden", () => {
        expect(termwrap).toContain("new TermShowGate(");
        expect(termwrap).toContain("inTransit: () => viewInTransit()");
        expect(termwrap).toMatch(/handleResize\(\) \{\s*\n\s*this\.showGate\.resize\(\);/);
    });

    it("termwrap listens to the document, the carpet and main's on-screen word", () => {
        expect(termwrap).toContain('document.addEventListener("visibilitychange", visibilityHandler)');
        expect(termwrap).toContain("globalStore.sub(offCarpet,");
        expect(termwrap).toContain("onViewOnScreen(() => this.handleShownAgain())");
        expect(termwrap).toMatch(/handleShownAgain\(\) \{\s*\n\s*this\.showGate\.shown\(\);/);
    });

    it("the reinit of a view shown again starts its transit, before anything renders", () => {
        const reinit = wave.slice(wave.indexOf("async function reinitWave()"));
        const body = reinit.slice(0, reinit.indexOf("\n}\n"));
        expect(body).toContain("beginViewTransit()");
        expect(body.indexOf("beginViewTransit()")).toBeLessThan(body.indexOf("reloadWaveObject"));
    });

    it("main's on-screen word reaches the terminals, with or without a remembered layout", () => {
        const fn = frames.slice(frames.indexOf("export function arrivedOnScreen()"));
        const body = fn.slice(0, fn.indexOf("\n}\n"));
        expect(body).toContain("viewOnScreen()");
        expect(body.indexOf("viewOnScreen()")).toBeLessThan(body.indexOf("if (a == null"));
        expect(frames).toContain("__mtSwitchLayoutOnScreen = arrivedOnScreen");
    });
});
