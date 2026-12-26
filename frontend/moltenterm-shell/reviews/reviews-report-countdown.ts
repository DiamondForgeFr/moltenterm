// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How long the merge report stays (#3122): it leaves by itself once it was in front of the developer for SeenMs, and
// never before. Pure over a clock the caller passes (no timer here), so the rules are tested without waiting:
//   - it counts only while it is seen (its panel is the active one and the message is in the visible part of the list);
//     leaving the view takes the count back to the full SeenMs;
//   - the pointer on it, or the focus in it, holds the count; letting go leaves HeldMs at least, so a developer who
//     was reading it is never cut short;
//   - a message that gains something (a second merge joined it) starts again from SeenMs.

export const SeenMs = 6000;
export const HeldMs = 3000;

export type Countdown = {
    // What was left at `at`.
    left: number;
    at: number;
    seen: boolean;
    held: boolean;
};

export function makeCountdown(at: number): Countdown {
    return { left: SeenMs, at, seen: false, held: false };
}

export function counting(c: Countdown): boolean {
    return c.seen && !c.held;
}

// leftAt: what is left at `at`, which only runs down while the count runs.
export function leftAt(c: Countdown, at: number): number {
    if (!counting(c)) {
        return c.left;
    }
    return Math.max(0, c.left - Math.max(0, at - c.at));
}

function settle(c: Countdown, at: number): Countdown {
    return { ...c, left: leftAt(c, at), at };
}

export function setSeen(c: Countdown, seen: boolean, at: number): Countdown {
    if (c.seen === seen) {
        return c;
    }
    const settled = settle(c, at);
    return { ...settled, seen, left: seen ? settled.left : SeenMs };
}

export function setHeld(c: Countdown, held: boolean, at: number): Countdown {
    if (c.held === held) {
        return c;
    }
    const settled = settle(c, at);
    return { ...settled, held, left: held ? settled.left : Math.max(settled.left, HeldMs) };
}

// restart: the message gained something; it stays SeenMs more from now.
export function restart(c: Countdown, at: number): Countdown {
    return { ...c, left: SeenMs, at };
}

// dueIn: the time until the message leaves, null while the count does not run.
export function dueIn(c: Countdown, at: number): number {
    return counting(c) ? leftAt(c, at) : null;
}

// drainOf: the line of the message, as a start and a duration for the Callout: running, it shrinks from what is left
// over what is left; held or unseen it stands still.
export function drainOf(c: Countdown, at: number): { from: number; ms: number; held: boolean } {
    const left = leftAt(c, at);
    return { from: left / SeenMs, ms: left, held: !counting(c) };
}
