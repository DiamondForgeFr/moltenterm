// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HiddenFeedCapBytes, TermFeed, TermFeedFetch, termFetchRange } from "./term-feed";
import { RedrawNudgeMs, TermShowGate } from "./term-show";
import { ShowRepaintFollowUpMs } from "./term-visibility";
import { beginViewTransit, resetViewTransitForTests, viewInTransit, viewOnScreen } from "./view-transit";

const MB = 1024 * 1024;
// xterm's WriteBuffer DISCARD_WATERMARK: past it, write() throws and the output is gone.
const XtermDiscardLimit = 50000000;
// blockcontroller.DefaultTermMaxFileSize: wavesrv keeps the last 2 MB of a terminal's output.
const ServerKeeps = 2 * MB;

const chunks = new Map<number, Uint8Array>();
function bytes(n: number): Uint8Array {
    let c = chunks.get(n);
    if (c == null) {
        c = new Uint8Array(n);
        chunks.set(n, c);
    }
    return c;
}

// xterm's write buffer, parsed only when the test says so: a hidden page's timers barely run.
class FakeXterm {
    queue: { start: number; end: number; done: () => void }[] = [];
    pending = 0;
    parsed: [number, number][] = [];
    refused = 0;

    write(data: Uint8Array, end: number, done: () => void) {
        if (this.pending > XtermDiscardLimit) {
            this.refused += data.length;
            throw new Error("write data discarded, use flow control to avoid losing data");
        }
        this.pending += data.length;
        this.queue.push({ start: end - data.length, end, done });
    }

    parse() {
        const queue = this.queue;
        this.queue = [];
        for (const q of queue) {
            this.pending -= q.end - q.start;
            this.parsed.push([q.start, q.end]);
            q.done();
        }
    }
}

// wavesrv's circular copy of the output, and the program writing into it. A read answers when the test says so.
class FakeServer {
    size = 0;
    reads: { offset: number; answer: () => void }[] = [];

    fetchFrom(offset: number): Promise<TermFeedFetch> {
        return new Promise((resolve) => {
            this.reads.push({
                offset,
                answer: () => {
                    const info = { size: this.size, opts: { circular: true, maxsize: ServerKeeps } } as WaveFile;
                    const start = Math.max(offset, this.size - ServerKeeps);
                    resolve(termFetchRange(offset, new Uint8Array(Math.max(0, this.size - start)), info));
                },
            });
        });
    }

    answer() {
        const reads = this.reads;
        this.reads = [];
        reads.forEach((r) => r.answer());
    }
}

// A terminal of a tab view: its gate (size and show) and its feed (output), wired as termwrap.ts wires them.
class Term {
    documentVisible = true;
    disposed = false;
    panelCols = 120;
    cols = 120;
    rows = 40;
    sized = true;
    pty: TermSize[] = [];
    timers: { fn: () => void; ms: number }[] = [];
    logs: string[] = [];
    xterm = new FakeXterm();
    server = new FakeServer();
    gate: TermShowGate;
    feed: TermFeed;

    constructor() {
        this.gate = new TermShowGate({
            documentVisible: () => this.documentVisible,
            offCarpet: () => false,
            inTransit: () => viewInTransit(),
            disposed: () => this.disposed,
            measure: () => ({ elemWidth: 1200, elemHeight: 800, proposedCols: this.panelCols, proposedRows: 40 }),
            size: () => ({ cols: this.cols, rows: this.rows }),
            hasSized: () => this.sized,
            fit: () => {
                this.cols = this.panelCols;
            },
            sendSize: (termSize) => {
                if (termSize != null) {
                    this.pty.push(termSize);
                }
            },
            repaint: () => {},
            nextFrame: () => {},
            later: (fn, ms) => this.timers.push({ fn, ms }),
        });
        this.feed = new TermFeed({
            hidden: () => this.gate.hidden(),
            disposed: () => this.disposed,
            write: (data, end, done) => this.xterm.write(data, end, done),
            fetchFrom: (offset) => this.server.fetchFrom(offset),
            redraw: () => this.gate.askRedraw(),
            log: (line) => this.logs.push(line),
        });
        this.feed.start(0);
    }

    // The program writes: wavesrv appends it, then its event reaches the view.
    emit(n: number) {
        this.server.size += n;
        this.feed.receive(bytes(n));
    }

    hide() {
        this.documentVisible = false;
    }

    // termwrap.handleShownAgain
    show(): Promise<void> {
        this.documentVisible = true;
        this.gate.shown();
        return this.feed.shown();
    }

    runTimers(ms: number) {
        const due = this.timers.filter((t) => t.ms === ms);
        this.timers = this.timers.filter((t) => t.ms !== ms);
        due.forEach((t) => t.fn());
    }
}

// The ranges xterm parsed, in order: contiguous from `from`, or the holes between them.
function holes(parsed: [number, number][], from = 0): [number, number][] {
    const out: [number, number][] = [];
    let at = from;
    for (const [start, end] of parsed) {
        expect(start).toBeGreaterThanOrEqual(at);
        if (start > at) {
            out.push([at, start]);
        }
        at = end;
    }
    return out;
}

function last(lines: string[]): string {
    return lines[lines.length - 1];
}

function lastEnd(parsed: [number, number][]): number {
    return parsed.length === 0 ? 0 : parsed[parsed.length - 1][1];
}

beforeEach(() => {
    resetViewTransitForTests({ setTimeout: () => 0, clearTimeout: () => {} });
});

afterEach(() => {
    resetViewTransitForTests();
});

describe("a hidden terminal's output (#2750)", () => {
    it("hidden while its program writes 60 MB: xterm never reaches its discard limit, and the hold back is logged once", () => {
        const t = new Term();
        t.hide();
        for (let i = 0; i < 60; i++) {
            t.emit(MB);
        }
        expect(t.xterm.refused).toBe(0);
        expect(t.xterm.pending).toBeLessThanOrEqual(HiddenFeedCapBytes);
        expect(t.logs).toHaveLength(1);
        expect(t.logs[0]).toContain("held back");
        expect(t.pty).toEqual([]);
    });

    it("shown again within what wavesrv keeps: caught up exactly, no redraw asked", async () => {
        const t = new Term();
        t.emit(MB);
        t.xterm.parse();
        t.hide();
        for (let i = 0; i < 6; i++) {
            t.emit(MB);
        }
        expect(t.feed.parked).toBe(true);
        const shown = t.show();
        t.server.answer();
        await shown;
        t.xterm.parse();
        expect(holes(t.xterm.parsed)).toEqual([]);
        expect(lastEnd(t.xterm.parsed)).toBe(t.server.size);
        expect(t.pty).toEqual([]);
        expect(t.timers.map((x) => x.ms)).toEqual([ShowRepaintFollowUpMs]);
        expect(last(t.logs)).toContain(`caught up ${2 * MB} bytes held back`);
        expect(last(t.logs)).toContain(" 0 bytes lost");
    });

    it("shown again beyond what wavesrv keeps: the loss is logged with its size and the program redraws once", async () => {
        const t = new Term();
        t.hide();
        for (let i = 0; i < 60; i++) {
            t.emit(MB);
        }
        const handed = t.feed.handed;
        const shown = t.show();
        t.server.answer();
        await shown;
        t.xterm.parse();
        const lost = t.server.size - ServerKeeps - handed;
        expect(holes(t.xterm.parsed)).toEqual([[handed, t.server.size - ServerKeeps]]);
        expect(lastEnd(t.xterm.parsed)).toBe(t.server.size);
        expect(last(t.logs)).toContain(`${lost} bytes lost, redraw asked`);
        // One nudge: another size, then its own after RedrawNudgeMs.
        expect(t.pty).toEqual([{ cols: 120, rows: 39 }]);
        t.runTimers(RedrawNudgeMs);
        expect(t.pty).toEqual([
            { cols: 120, rows: 39 },
            { cols: 120, rows: 40 },
        ]);
        t.runTimers(ShowRepaintFollowUpMs);
        await t.show();
        expect(t.pty).toHaveLength(2);
    });

    it("output during the catch-up is neither lost nor doubled, late events for bytes already read included", async () => {
        const t = new Term();
        t.hide();
        for (let i = 0; i < 5; i++) {
            t.emit(MB);
        }
        const shown = t.show();
        // Written and delivered before the read: in the read and in an event.
        t.emit(1000);
        // Written before the read, its event delivered after the catch-up.
        t.server.size += 700;
        t.server.answer();
        await shown;
        t.feed.receive(bytes(700));
        t.emit(300);
        t.xterm.parse();
        expect(holes(t.xterm.parsed)).toEqual([]);
        expect(lastEnd(t.xterm.parsed)).toBe(t.server.size);
        expect(t.pty).toEqual([]);
    });

    it("a plain switch away and back never asks for a redraw nor logs", async () => {
        const t = new Term();
        t.hide();
        t.emit(200 * 1024);
        await t.show();
        t.xterm.parse();
        expect(holes(t.xterm.parsed)).toEqual([]);
        expect(t.pty).toEqual([]);
        expect(t.logs).toEqual([]);
    });

    it("a redraw owed while hidden waits for the view on screen, and only one nudge goes however often it is asked", () => {
        const t = new Term();
        beginViewTransit();
        t.gate.askRedraw();
        t.gate.askRedraw();
        expect(t.pty).toEqual([]);
        viewOnScreen();
        t.gate.shown();
        t.runTimers(RedrawNudgeMs);
        expect(t.pty).toEqual([
            { cols: 120, rows: 39 },
            { cols: 120, rows: 40 },
        ]);
    });

    it("no nudge when showing the terminal already sent a new size: the program redraws for that one", () => {
        const t = new Term();
        t.hide();
        t.gate.askRedraw();
        t.panelCols = 140;
        t.documentVisible = true;
        t.gate.shown();
        t.runTimers(RedrawNudgeMs);
        expect(t.pty).toEqual([{ cols: 140, rows: 40 }]);
    });

    it("xterm refusing output while shown is logged and asks for a redraw", () => {
        const t = new Term();
        t.xterm.pending = XtermDiscardLimit + 1;
        t.emit(1000);
        expect(t.logs[0]).toContain("xterm refused 1000 bytes");
        expect(t.pty).toEqual([{ cols: 120, rows: 39 }]);
    });

    it("a read of wavesrv that fails loses the held-back bytes, logged, and asks for a redraw", async () => {
        const t = new Term();
        t.hide();
        for (let i = 0; i < 5; i++) {
            t.emit(MB);
        }
        t.server.fetchFrom = () => Promise.reject(new Error("offline"));
        await t.show();
        t.emit(100);
        t.xterm.parse();
        expect(holes(t.xterm.parsed)).toEqual([[HiddenFeedCapBytes, 5 * MB]]);
        expect(last(t.logs)).toContain("could not be read");
        expect(t.pty).toEqual([{ cols: 120, rows: 39 }]);
    });

    it("output truncated during a catch-up: the old read is ignored and the terminal starts again at 0", async () => {
        const t = new Term();
        t.hide();
        for (let i = 0; i < 5; i++) {
            t.emit(MB);
        }
        const shown = t.show();
        t.feed.start(0);
        t.server.size = 0;
        t.server.answer();
        await shown;
        t.xterm.parse();
        t.xterm.parsed = [];
        t.emit(500);
        t.xterm.parse();
        expect(t.xterm.parsed).toEqual([[0, 500]]);
        expect(t.pty).toEqual([]);
    });
});

describe("a view rebuilt from a saved screen (#2750)", () => {
    it("a save older than what wavesrv keeps: the loss is logged and the program redraws once the view is on screen", async () => {
        const t = new Term();
        const savedAt = 10 * MB;
        t.server.size = 40 * MB;
        beginViewTransit();
        const read = t.server.fetchFrom(savedAt);
        t.server.answer();
        const restored = t.feed.restore(savedAt, await read);
        t.xterm.parse();
        await restored;
        expect(holes(t.xterm.parsed, savedAt)).toEqual([[savedAt, 40 * MB - ServerKeeps]]);
        expect(t.logs[0]).toContain(`${40 * MB - ServerKeeps - savedAt} bytes lost, redraw asked`);
        expect(t.pty).toEqual([]);
        viewOnScreen();
        t.gate.shown();
        t.runTimers(RedrawNudgeMs);
        expect(t.pty).toEqual([
            { cols: 120, rows: 39 },
            { cols: 120, rows: 40 },
        ]);
        // Live output goes on from the end of the read.
        t.emit(100);
        t.xterm.parse();
        expect(lastEnd(t.xterm.parsed)).toBe(t.server.size);
    });

    it("a save within what wavesrv keeps: restored exactly, no redraw, no log", async () => {
        const t = new Term();
        const savedAt = 39 * MB;
        t.server.size = 40 * MB;
        const read = t.server.fetchFrom(savedAt);
        t.server.answer();
        const restored = t.feed.restore(savedAt, await read);
        t.xterm.parse();
        await restored;
        expect(holes(t.xterm.parsed, savedAt)).toEqual([]);
        expect(lastEnd(t.xterm.parsed)).toBe(40 * MB);
        expect(t.pty).toEqual([]);
        expect(t.logs).toEqual([]);
    });

    it("reads the range wavesrv really sent", () => {
        const plain = { size: 100, opts: {} } as WaveFile;
        expect(termFetchRange(40, new Uint8Array(60), plain)).toMatchObject({ dataStart: 40, end: 100 });
        const circular = { size: 5 * MB, opts: { circular: true, maxsize: ServerKeeps } } as WaveFile;
        expect(termFetchRange(4 * MB, new Uint8Array(MB), circular)).toMatchObject({ dataStart: 4 * MB, end: 5 * MB });
        expect(termFetchRange(MB, new Uint8Array(ServerKeeps), circular)).toMatchObject({
            dataStart: 3 * MB,
            end: 5 * MB,
        });
        expect(termFetchRange(0, null, null)).toMatchObject({ dataStart: 0, end: 0 });
    });
});

// termwrap.ts is the host: these lines make the cases above the app's behaviour.
describe("termwrap hands its output through the feed (#2750)", () => {
    const root = join(__dirname, "..", "..", "..");
    const termwrap = readFileSync(join(root, "frontend/app/view/term/termwrap.ts"), "utf8");

    it("live output goes through the feed, which sees the gate's hidden and asks the gate for a redraw", () => {
        expect(termwrap).toContain("new TermFeed(");
        expect(termwrap).toContain("hidden: () => this.showGate.hidden()");
        expect(termwrap).toContain("redraw: () => this.showGate.askRedraw()");
        expect(termwrap).toContain("this.feed.receive(decodedData)");
        expect(termwrap).toMatch(
            /handleShownAgain\(\) \{\s*\n\s*this\.showGate\.shown\(\);\s*\n\s*fireAndForget\(\(\) => this\.feed\.shown\(\)\);/
        );
    });

    it("the loss reaches the app log", () => {
        expect(termwrap).toMatch(/log: \(line\) => getApi\(\)\.sendLog\(/);
    });

    it("a rebuilt view writes its saved screen before resizing back, then restores through the feed", () => {
        expect(termwrap).toMatch(/await this\.doTerminalWrite\(cacheData, ptyOffset\);\s*\n\s*if \(didResize\)/);
        expect(termwrap).toContain("this.feed.restore(ptyOffset, termFetchRange(ptyOffset, mainData, mainFile))");
    });

    it("a truncated output starts the feed again at 0", () => {
        expect(termwrap).toMatch(/this\.heldData = \[\];\s*\n\s*this\.feed\.start\(0\);/);
    });
});
