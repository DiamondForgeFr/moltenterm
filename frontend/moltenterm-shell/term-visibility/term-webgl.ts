// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which terminals hold a WebGL context (#2851). A terminal draws with xterm's WebGL renderer only while it is on screen:
// its context, its drawing buffers and its glyph pages are the GPU memory of a terminal nobody sees otherwise (#2157
// measured about 1 GB against 400 MB with a score of terminals). On screen means the document is visible (a view hidden
// for HiddenWebglReleaseMs gives its context back, #454) and the panel is not off the 360 carpet (offcarpet-model.ts:
// the carpet's view and one column of margin on each side, a column out of them for OffCarpetDelayMs). A terminal that is
// not on screen draws with xterm's DOM renderer, which paints nothing while hidden, and has a context again, before its
// first frame, when it is shown: term-show.ts then fits and repaints it as for any show. The decisions are here, apart
// from xterm, so each can be driven in a test; termwrap.ts is the host.
//
// Setting moltenterm:tabviewbudget at false keeps the previous behaviour: no terminal gives its context back for being off
// screen. The cap below holds either way.

import { HiddenWebglReleaseMs } from "./term-visibility";

// Chromium keeps at most 16 active WebGL contexts per renderer process and, when one more is asked for, loses the oldest
// with a console warning. A terminal that loses its context makes a new one (#290), which would take the next oldest:
// the terminals would pass the loss round, drawing nothing. The cap keeps this window's terminals well under that, with
// 4 left for the others of the renderer: the brainstorm 3D stage (brainstorm-scene.ts) has one, a context made again
// after a loss is made while the old one is going, and a surface that comes later needs room. A terminal past the cap
// draws with the DOM renderer until a context frees up.
export const ChromiumWebglContextLimit = 16;
export const WebglContextReserve = 4;
export const WebglContextCap = ChromiumWebglContextLimit - WebglContextReserve;

export type WebglBudgetDefer = (fn: () => void) => void;

// The contexts the terminals of this renderer hold, at most `cap`. A terminal that finds none free waits; the first to
// have waited gets the next one that frees up. Freed contexts are offered once the call that freed them has returned, so
// a batch of terminals leaving the screen together has all given theirs back before any waiting terminal takes one (it
// would take one it is about to give back, when it leaves in the same batch).
export class WebglContextBudget {
    cap: number;
    holders = new Set<string>();
    waiting = new Map<string, () => void>();
    defer: WebglBudgetDefer;
    offerQueued = false;

    constructor(cap: number = WebglContextCap, defer: WebglBudgetDefer = (fn) => queueMicrotask(fn)) {
        this.cap = cap;
        this.defer = defer;
    }

    // True when `id` holds a context now. When none is free, `onFree` is called once one is, and the terminal asks again.
    acquire(id: string, onFree: () => void): boolean {
        if (this.holders.has(id)) {
            return true;
        }
        if (this.holders.size < this.cap) {
            this.waiting.delete(id);
            this.holders.add(id);
            return true;
        }
        if (!this.waiting.has(id)) {
            this.waiting.set(id, onFree);
        }
        return false;
    }

    // The terminal gave its context back, stopped wanting one, or is gone.
    release(id: string) {
        this.waiting.delete(id);
        if (this.holders.delete(id)) {
            this.queueOffer();
        }
    }

    held(): number {
        return this.holders.size;
    }

    queueOffer() {
        if (this.offerQueued || this.waiting.size === 0) {
            return;
        }
        this.offerQueued = true;
        this.defer(() => {
            this.offerQueued = false;
            this.offer();
        });
    }

    offer() {
        for (const [id, onFree] of Array.from(this.waiting)) {
            if (this.holders.size >= this.cap) {
                return;
            }
            if (!this.waiting.delete(id)) {
                continue;
            }
            try {
                onFree();
            } catch (e) {
                console.log("[term-webgl] a waiting terminal failed to take its context", id, e);
            }
        }
    }
}

export const TermWebglContexts = new WebglContextBudget();

export type TermWebglHost = {
    // WebGL2 exists at all in this renderer.
    supported(): boolean;
    // moltenterm:tabviewbudget is not false.
    budgetEnabled(): boolean;
    documentVisible(): boolean;
    offCarpet(): boolean;
    disposed(): boolean;
    loaded(): boolean;
    // Loads the WebGL renderer and draws the terminal's rows with it; false when no context could be made.
    load(): boolean;
    // Drops the WebGL renderer and its context, and the DOM renderer takes over.
    unload(): void;
    // A terminal that was on screen without a context got one: the new renderer measures its cells, so it fits again.
    granted(): void;
    // Runs `fn` once after `ms`; returns the cancel.
    later(fn: () => void, ms: number): () => void;
};

export class TermWebglGate {
    host: TermWebglHost;
    budget: WebglContextBudget;
    id: string;
    // What the terminal itself asks for: the setting, the debug toggle, and not a settled loss. The screen decides the rest.
    wanted: boolean;
    // The document has been hidden for HiddenWebglReleaseMs.
    hiddenLong = false;
    cancelHiddenTimer: (() => void) | null = null;

    constructor(host: TermWebglHost, budget: WebglContextBudget, id: string, wanted: boolean) {
        this.host = host;
        this.budget = budget;
        this.id = id;
        this.wanted = wanted;
    }

    shouldHold(): boolean {
        const host = this.host;
        if (!this.wanted || host.disposed() || !host.supported()) {
            return false;
        }
        if (!host.budgetEnabled()) {
            return true;
        }
        return !host.offCarpet() && !this.hiddenLong;
    }

    // The terminal is made: it takes a context whatever the screen says, so that its first fit measures the cells it will
    // have once shown (the DOM renderer's cells are a column or two wider over a line, and the PTY would start at that
    // size). `sync` after the first fit gives it back if the terminal is off screen.
    begin() {
        if (this.wanted && this.host.supported() && !this.host.disposed()) {
            this.take();
        }
    }

    // Brings the renderer to what the screen asks for. Every path that shows or hides the terminal ends here.
    sync() {
        if (this.host.disposed()) {
            return;
        }
        if (!this.shouldHold()) {
            this.drop();
            return;
        }
        if (this.host.loaded()) {
            return;
        }
        this.take();
    }

    setWanted(wanted: boolean) {
        this.wanted = wanted;
        this.sync();
    }

    // The context was lost: a new one is made if the terminal is still on screen.
    reload() {
        this.drop();
        this.sync();
    }

    // The document changed visibility. Visible: the context is back before the terminal is repainted. Hidden: it goes
    // after HiddenWebglReleaseMs, so quick switches back and forth do not rebuild renderers.
    documentChanged() {
        this.cancelHiddenTimer?.();
        this.cancelHiddenTimer = null;
        if (this.host.disposed()) {
            return;
        }
        if (this.host.documentVisible()) {
            this.hiddenLong = false;
            this.sync();
            return;
        }
        this.cancelHiddenTimer = this.host.later(() => {
            this.cancelHiddenTimer = null;
            if (this.host.documentVisible()) {
                return;
            }
            this.hiddenLong = true;
            this.sync();
        }, HiddenWebglReleaseMs);
    }

    dispose() {
        this.cancelHiddenTimer?.();
        this.cancelHiddenTimer = null;
        this.budget.release(this.id);
    }

    drop() {
        if (this.host.loaded()) {
            this.host.unload();
        }
        this.budget.release(this.id);
    }

    take() {
        if (!this.budget.acquire(this.id, () => this.freed())) {
            return;
        }
        if (this.host.load()) {
            return;
        }
        this.budget.release(this.id);
    }

    freed() {
        if (this.host.disposed() || this.host.loaded() || !this.shouldHold()) {
            return;
        }
        this.take();
        if (this.host.loaded()) {
            this.host.granted();
        }
    }
}

// xterm's WebGL renderer takes its canvas out of the page when it is disposed, but the context lives until the
// canvas is collected, and Chromium counts it until then. Losing it on purpose hands the context back at once. Reached
// through the renderer's `_gl`, which the addon's bundle keeps by name; a version that renames it only loses the
// early release.
export function loseWebglContext(addon: unknown) {
    try {
        const gl = (addon as any)?._renderer?._gl as WebGL2RenderingContext | undefined;
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch (e) {
        console.log("[term-webgl] the context could not be given back", e);
    }
}

// For the performance harness and DevTools: how many terminals hold a context, and how many wait for one.
(globalThis as any).moltenWebgl = {
    held: () => TermWebglContexts.held(),
    waiting: () => TermWebglContexts.waiting.size,
    cap: () => TermWebglContexts.cap,
};
