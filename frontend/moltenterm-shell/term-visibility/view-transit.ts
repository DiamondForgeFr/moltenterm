// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A tab view shown again by a switch (#2685). Electron main reveals a reused view before its reinit, while it is
// still parked off screen (#454), then puts it on screen once the reinit and the switch picture's grace are over
// (#2375, #2407): the page reports "visible" from the start of the switch, and nothing tells it when it is really on
// screen but main's finishArrivingView (layout-frames.ts, __mtSwitchLayoutOnScreen). Between the two, the view is in
// transit: the reinit renders it again, and a size measured then is not the one the user will see. A terminal keeps
// its PTY size through the transit and repaints in full once the view is on screen (termwrap.ts, term-show.ts).

// A main that never says the view is on screen (a switch superseded after the reinit, an older path) ends the transit
// after this: a deferred size then reaches the PTY late, never lost.
export const ViewTransitMaxMs = 3000;

export type ViewTransitClock = {
    setTimeout: (fn: () => void, ms: number) => any;
    clearTimeout: (handle: any) => void;
};

const RealClock: ViewTransitClock = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

type TransitState = {
    clock: ViewTransitClock;
    inTransit: boolean;
    timer: any;
    listeners: Set<() => void>;
};

const state: TransitState = { clock: RealClock, inTransit: false, timer: null, listeners: new Set() };

// The reinit of a view shown again has started (wave.ts reinitWave).
export function beginViewTransit(maxMs: number = ViewTransitMaxMs) {
    state.clock.clearTimeout(state.timer);
    state.inTransit = true;
    state.timer = state.clock.setTimeout(() => {
        state.timer = null;
        viewOnScreen();
    }, maxMs);
}

export function viewInTransit(): boolean {
    return state.inTransit;
}

// Electron main put the view on screen: a reused view at the end of its switch, a new view or the spare the first
// time it is shown. Every listener runs, in transit or not.
export function viewOnScreen() {
    state.clock.clearTimeout(state.timer);
    state.timer = null;
    state.inTransit = false;
    for (const listener of Array.from(state.listeners)) {
        try {
            listener();
        } catch (e) {
            console.log("[#2685] view on screen listener failed", e);
        }
    }
}

export function onViewOnScreen(listener: () => void): () => void {
    state.listeners.add(listener);
    return () => {
        state.listeners.delete(listener);
    };
}

export function resetViewTransitForTests(clock: ViewTransitClock = RealClock) {
    state.clock.clearTimeout(state.timer);
    state.clock = clock;
    state.inTransit = false;
    state.timer = null;
    state.listeners.clear();
}
