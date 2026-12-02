// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal's output hands to xterm (#2750), apart from xterm so it can be driven in a test. termwrap.ts is the
// host: it writes to xterm, reads wavesrv's copy of the output and asks the program to redraw.
//
// xterm parses what it is given in 12 ms slices, each started by a timer. A hidden tab view gets its timers about
// once a minute (measured for #2609), so a hidden terminal parses almost nothing while its program keeps writing, and
// past 50 MB waiting xterm throws the new output away ("write data discarded"). A full-screen program such as Claude
// Code draws by changing only the cells that differ: with updates missing, the screen mixes two redraws until the
// program redraws everything (a resize).
//
// - While the terminal is hidden, xterm is given at most HiddenFeedCapBytes waiting; the rest is held back (counted,
//   not kept: wavesrv keeps the last 2 MB of a terminal's output).
// - Shown again, the terminal catches up from wavesrv's copy, from the first byte xterm did not get. When that copy
//   no longer reaches back that far, the bytes in between are lost: the program is asked to redraw once
//   (TermShowGate.askRedraw, the one exception to #290's "send a size only when it changed").
// - A view rebuilt from a saved screen (the hidden-view budget removed it, #454) follows the same rule (restore).
// - Every hold back and every loss is logged once, through the app log.
//
// Offsets are wavesrv's: the position of a byte in the terminal's output since it started. Live output events carry
// none, so they are counted from the offset the terminal loaded at.

export const HiddenFeedCapBytes = 4 * 1024 * 1024;

export type TermFeedFetch = {
    dataStart: number;
    data: Uint8Array;
    end: number;
};

export type TermFeedHost = {
    hidden(): boolean;
    disposed(): boolean;
    // Hands bytes to xterm; done runs once xterm has parsed them; end is the offset after the last byte. Throws when
    // xterm refuses them (its discard limit).
    write(data: Uint8Array, end: number, done: () => void): void;
    // wavesrv's copy of the output from an offset (termFetchRange).
    fetchFrom(offset: number): Promise<TermFeedFetch>;
    // Asks the program to redraw everything (TermShowGate.askRedraw).
    redraw(): void;
    // One line to the app log.
    log(line: string): void;
};

type Queued = { offset: number; data: Uint8Array };

// The range wavesrv sent for a read from `requested`: a circular file keeps only its last maxsize bytes, and a read
// from before them starts at the oldest byte it still has, without saying so.
export function termFetchRange(requested: number, data: Uint8Array, info: WaveFile): TermFeedFetch {
    let dataStart = requested;
    const opts = info?.opts;
    if (opts?.circular && opts.maxsize > 0 && info.size > opts.maxsize) {
        dataStart = Math.max(dataStart, info.size - opts.maxsize);
    }
    const bytes = data ?? new Uint8Array(0);
    return { dataStart, data: bytes, end: dataStart + bytes.length };
}

export class TermFeed {
    host: TermFeedHost;
    // Offset after the last byte handed to xterm.
    handed = 0;
    // Offset after the last byte of live output received.
    received = 0;
    // Bytes handed to xterm and not parsed yet.
    waiting = 0;
    parked = false;
    heldBack = 0;
    catchingUp = false;
    queue: Queued[] = [];
    lostBytes = 0;
    generation = 0;

    constructor(host: TermFeedHost) {
        this.host = host;
    }

    // The terminal's content is xterm's up to `offset`: its first load, or the output truncated (offset 0).
    start(offset: number) {
        this.generation++;
        this.handed = offset;
        this.received = offset;
        this.waiting = 0;
        this.parked = false;
        this.heldBack = 0;
        this.catchingUp = false;
        this.queue = [];
    }

    // A view rebuilt from a saved screen: xterm has the save, up to `from`; `got` is what wavesrv still has after it.
    restore(from: number, got: TermFeedFetch): Promise<void> {
        this.start(from);
        const gap = Math.max(0, got.dataStart - from);
        if (gap > 0) {
            this.host.log(
                `reloaded from a save ${gap} bytes older than the output wavesrv keeps: ${gap} bytes lost, redraw asked`
            );
            this.redraw();
        }
        return new Promise((resolve) => {
            const wrote = this.feed(got.dataStart, got.data, resolve, true);
            this.received = Math.max(this.received, this.handed);
            if (!wrote) {
                resolve();
            }
        });
    }

    // Live output.
    receive(data: Uint8Array) {
        if (data == null || data.length === 0) {
            return;
        }
        const offset = this.received;
        this.received += data.length;
        if (this.catchingUp) {
            this.queue.push({ offset, data });
            return;
        }
        if (this.parked) {
            this.heldBack += data.length;
            return;
        }
        if (this.host.hidden() && this.waiting + data.length > HiddenFeedCapBytes) {
            this.parked = true;
            this.heldBack = data.length;
            this.host.log(
                `hidden with ${this.waiting} bytes waiting in xterm: output held back until it is shown, then read again from wavesrv`
            );
            return;
        }
        this.feed(offset, data);
    }

    // The terminal is on screen again: a terminal that held output back catches up.
    shown(): Promise<void> {
        if (!this.parked || this.catchingUp || this.host.disposed() || this.host.hidden()) {
            return Promise.resolve();
        }
        return this.catchUp();
    }

    async catchUp() {
        const generation = this.generation;
        const from = this.handed;
        const heldBack = this.heldBack;
        this.parked = false;
        this.heldBack = 0;
        this.catchingUp = true;
        let got: TermFeedFetch = null;
        try {
            got = await this.host.fetchFrom(from);
        } catch (e) {
            got = null;
        }
        if (generation !== this.generation || this.host.disposed()) {
            return;
        }
        this.catchingUp = false;
        const lostBefore = this.lostBytes;
        if (got != null) {
            this.feed(got.dataStart, got.data, null, true);
        } else {
            const upTo = this.queue.length > 0 ? this.queue[0].offset : this.received;
            this.skipTo(upTo);
        }
        const queue = this.queue;
        this.queue = [];
        for (const q of queue) {
            this.feed(q.offset, q.data, null, true);
        }
        const lost = this.lostBytes - lostBefore;
        const how = got == null ? "wavesrv's copy could not be read" : "from wavesrv's copy";
        if (lost > 0) {
            this.redraw();
        }
        this.host.log(
            `shown again: caught up ${heldBack} bytes held back while hidden ${how}, ${lost} bytes lost${lost > 0 ? ", redraw asked" : ""}`
        );
    }

    // Writes the part of [offset, offset + data.length) xterm does not have yet. Returns whether it wrote anything.
    feed(offset: number, data: Uint8Array, done?: () => void, quiet = false): boolean {
        const end = offset + data.length;
        if (end <= this.handed) {
            return false;
        }
        if (offset > this.handed) {
            this.skipTo(offset, quiet);
        }
        const part = offset < this.handed ? data.subarray(this.handed - offset) : data;
        this.handed = end;
        return this.hand(part, end, done);
    }

    // The bytes up to `offset` will never reach xterm.
    skipTo(offset: number, quiet = true) {
        if (offset <= this.handed) {
            return;
        }
        const gap = offset - this.handed;
        this.lostBytes += gap;
        this.handed = offset;
        if (quiet) {
            return;
        }
        this.host.log(`a gap in the live output: ${gap} bytes lost, redraw asked`);
        this.redraw();
    }

    hand(part: Uint8Array, end: number, done?: () => void): boolean {
        const generation = this.generation;
        this.waiting += part.length;
        try {
            this.host.write(part, end, () => {
                if (generation === this.generation) {
                    this.waiting -= part.length;
                }
                done?.();
            });
            return true;
        } catch (e) {
            this.waiting -= part.length;
            this.lostBytes += part.length;
            this.host.log(`xterm refused ${part.length} bytes (${e?.message ?? e}): lost, redraw asked`);
            this.redraw();
            return false;
        }
    }

    redraw() {
        if (this.host.disposed()) {
            return;
        }
        this.host.redraw();
    }
}
