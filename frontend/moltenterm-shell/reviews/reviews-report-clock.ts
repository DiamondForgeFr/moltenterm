// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The timer behind the merge report's countdown (#3122): reviews-report-countdown.ts holds the rules, this runs them on a
// clock it is given, one timer at a time, set to the moment the message is due and set again whenever what counts changes.
// No polling and no frame loop: the line that runs down the message is a CSS animation started from the numbers the
// clock hands out on each change. The hook (use-report-countdown.ts) gives it the window's clock and what the window sees;
// the tests give it a clock of their own.

import type { CalloutDrain } from "../suite/labels";
import { drainOf, dueIn, makeCountdown, restart, setHeld, setSeen, type Countdown } from "./reviews-report-countdown";

export type ClockEnv = {
    now: () => number;
    setTimer: (run: () => void, ms: number) => unknown;
    clearTimer: (timer: unknown) => void;
};

export type ClockInputs = {
    // The message leaves by itself: it asks nothing and is not on its way out already.
    enabled: boolean;
    // Grows when the message gains something: the count starts again.
    seq: number;
    // The panel is the active one and the message is in the visible part of the list.
    seen: boolean;
    // The pointer is on the message or the focus is in it.
    held: boolean;
};

export class ReportClock {
    private countdown: Countdown = null;
    private lastSeq: number = null;
    private timer: unknown = null;
    private drainId = 0;
    private fired = false;

    // drawn: false under reduced motion, where there is no line to run down.
    constructor(
        private env: ClockEnv,
        private onDue: () => void,
        private onDrain: (drain: CalloutDrain) => void,
        private drawn = true
    ) {}

    update(inputs: ClockInputs) {
        this.cancel();
        if (!inputs.enabled) {
            this.countdown = null;
            this.lastSeq = null;
            this.fired = false;
            this.onDrain(null);
            return;
        }
        const at = this.env.now();
        let c = this.countdown ?? makeCountdown(at);
        if (this.lastSeq !== inputs.seq) {
            c = restart(c, at);
            this.lastSeq = inputs.seq;
            this.fired = false;
        }
        c = setHeld(setSeen(c, inputs.seen, at), inputs.held, at);
        this.countdown = c;
        this.arm(at);
        this.onDrain(this.drawn ? { id: ++this.drainId, ...drainOf(c, at) } : null);
    }

    stop() {
        this.cancel();
        this.countdown = null;
        this.lastSeq = null;
    }

    private cancel() {
        if (this.timer != null) {
            this.env.clearTimer(this.timer);
            this.timer = null;
        }
    }

    private arm(at: number) {
        const left = this.countdown == null || this.fired ? null : dueIn(this.countdown, at);
        if (left == null) {
            return;
        }
        this.timer = this.env.setTimer(() => this.fire(), left);
    }

    private fire() {
        this.timer = null;
        const left = this.countdown == null || this.fired ? null : dueIn(this.countdown, this.env.now());
        if (left == null) {
            return;
        }
        if (left > 0) {
            this.timer = this.env.setTimer(() => this.fire(), left);
            return;
        }
        this.fired = true;
        this.onDue();
    }
}
