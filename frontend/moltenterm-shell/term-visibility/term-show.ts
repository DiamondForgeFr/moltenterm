// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a terminal is sized and shown again (#290, #618, #2685), apart from xterm so every show path can be driven in a
// test. termwrap.ts is the host: it measures, fits, sends the size to the PTY and repaints.
//
// - Hidden: the document is hidden, the panel is off the carpet (#618), or the view is in transit (view-transit.ts). A
//   size measured while hidden is deferred: the PTY keeps the size it had (decideResize, term-visibility.ts).
// - Shown again: the document becomes visible, the panel comes back on the carpet, or Electron main says the view is
//   on screen at the end of a switch. Each runs the same step: the size gained meanwhile is applied, then a full
//   repaint on the next frame and once more after ShowRepaintFollowUpMs.
// - The PTY hears a size only when the terminal's size really changed (its first sync excepted): showing a terminal
//   again at the size it had sends the program nothing, so a full-screen program is never asked to redraw for nothing.
// - The one exception (#2750): a terminal that lost part of its output (held back while hidden beyond what wavesrv
//   keeps, a view rebuilt from an old save, term-feed.ts) asks the program to redraw everything once it is on
//   screen, with one size nudge: another size, then its own after RedrawNudgeMs. It never happens on a plain switch,
//   and not at all when showing the terminal already sent a new size (the program redraws for that one).

import { decideResize, ShowRepaintFollowUpMs } from "./term-visibility";

// Long enough for the program to read the passing size before its own comes back: a program that reads both at once
// sees no change and does not redraw.
export const RedrawNudgeMs = 250;

export type TermShowMeasure = {
    elemWidth: number;
    elemHeight: number;
    proposedCols: number;
    proposedRows: number;
};

export type TermShowHost = {
    documentVisible(): boolean;
    offCarpet(): boolean;
    inTransit(): boolean;
    disposed(): boolean;
    measure(): TermShowMeasure;
    size(): { cols: number; rows: number };
    hasSized(): boolean;
    // Gives xterm the proposed size.
    fit(): void;
    // To the PTY: the new size, or null for the first sync of a terminal whose size did not change.
    sendSize(termSize: TermSize): void;
    repaint(): void;
    nextFrame(fn: () => void): void;
    later(fn: () => void, ms: number): void;
};

export class TermShowGate {
    host: TermShowHost;
    redrawOwed = false;

    constructor(host: TermShowHost) {
        this.host = host;
    }

    hidden(): boolean {
        return !this.host.documentVisible() || this.host.offCarpet() || this.host.inTransit();
    }

    // Returns the size sent to the PTY, null when none was.
    resize(): TermSize {
        const host = this.host;
        const before = host.size();
        const m = host.measure();
        const decision = decideResize({
            hidden: this.hidden(),
            hasSized: host.hasSized(),
            elemWidth: m.elemWidth,
            elemHeight: m.elemHeight,
            proposedCols: m.proposedCols,
            proposedRows: m.proposedRows,
            curCols: before.cols,
            curRows: before.rows,
        });
        if (decision === "defer") {
            return null;
        }
        if (decision === "apply") {
            host.fit();
        }
        const after = host.size();
        const changed = after.cols !== before.cols || after.rows !== before.rows;
        if (changed) {
            const termSize: TermSize = { rows: after.rows, cols: after.cols };
            host.sendSize(termSize);
            return termSize;
        }
        if (!host.hasSized()) {
            host.sendSize(null);
        }
        return null;
    }

    // The terminal is shown again, by whichever path: nothing happens while it is still hidden by another one.
    shown(): boolean {
        if (this.host.disposed() || this.hidden()) {
            return false;
        }
        if (this.resize() != null) {
            this.redrawOwed = false;
        }
        this.redrawIfOwed();
        this.host.nextFrame(() => this.repaint());
        this.host.later(() => this.repaint(), ShowRepaintFollowUpMs);
        return true;
    }

    // The terminal lost part of its output (#2750): the program redraws everything, now or once it is on screen.
    askRedraw() {
        this.redrawOwed = true;
        this.redrawIfOwed();
    }

    redrawIfOwed() {
        if (!this.redrawOwed || this.host.disposed() || this.hidden() || !this.host.hasSized()) {
            return;
        }
        const { cols, rows } = this.host.size();
        if (cols <= 0 || rows <= 0) {
            return;
        }
        this.redrawOwed = false;
        this.host.sendSize({ cols, rows: rows > 1 ? rows - 1 : rows + 1 });
        this.host.later(() => {
            if (this.host.disposed()) {
                return;
            }
            const own = this.host.size();
            this.host.sendSize({ cols: own.cols, rows: own.rows });
        }, RedrawNudgeMs);
    }

    repaint() {
        if (this.host.disposed() || this.hidden()) {
            return;
        }
        this.host.repaint();
    }
}
