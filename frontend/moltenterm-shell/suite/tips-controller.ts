// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What decides when a tip opens and closes (FR-SHELL-018, #2455, #2642), with no React and no DOM of its own, so a test
// drives it with a clock and a few fake elements. An element that asks for a tip (the pointer rests on it, the keyboard
// focuses it) is asked for after a delay: the tip opens after a pause on hover and sooner on keyboard focus, follows the
// pointer to the next element at once while one is open, and closes on leaving, on blur, on a press and on Escape.

import {
    describe,
    FocusDelayMs,
    focusVisible,
    HoverDelayMs,
    TipAccentAttr,
    TipAnchorAttr,
    TipAccentColourAttr,
    TipAttr,
    TipOwnAttr,
    TipPlacementAttr,
    tipStandsOn,
    undescribe,
} from "./tips-model";

export type TipSubject = { element: HTMLElement };

export type TipControllerOptions<T extends TipSubject> = {
    // What an event's target asks for, null when it asks for nothing.
    resolve: (node: EventTarget) => T;
    // The target is an element another host draws a popover for: a tip open for the element around it closes.
    claimed?: (node: EventTarget) => boolean;
    // The tip to draw changed; null: none.
    onChange: (shown: T) => void;
    // An element was asked for, before its tip shows (a host that reads something for it starts reading).
    onAsk?: (target: T) => void;
    // The id of the surface that draws the tip: the element it describes names it in its aria-describedby while it is open.
    describedBy?: string;
    hoverDelayMs?: number;
    focusDelayMs?: number;
    isFocusVisible?: (element: HTMLElement) => boolean;
};

export class TipController<T extends TipSubject> {
    shown: T = null;
    // The element a tip is asked for or shown, whose leaving closes it.
    active: HTMLElement = null;
    timer: ReturnType<typeof setTimeout> = null;
    options: TipControllerOptions<T>;

    constructor(options: TipControllerOptions<T>) {
        this.options = options;
    }

    get asked(): boolean {
        return this.active != null;
    }

    show(next: T) {
        const id = this.options.describedBy;
        const previous = this.shown?.element;
        this.shown = next;
        if (id != null) {
            if (previous != null && previous !== next?.element) {
                undescribe(previous, id);
            }
            if (next != null) {
                describe(next.element, id);
            }
        }
        this.options.onChange(next);
    }

    close() {
        clearTimeout(this.timer);
        this.timer = null;
        this.active = null;
        if (this.shown != null) {
            this.show(null);
        }
    }

    // A tip already open follows the pointer to the next element at once, as a system tooltip does.
    ask(next: T, delay: number) {
        if (this.active === next.element) {
            return;
        }
        clearTimeout(this.timer);
        this.active = next.element;
        this.options.onAsk?.(next);
        if (this.shown != null) {
            this.show(next);
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            this.show(next);
        }, delay);
    }

    pointerOver(e: { target: EventTarget; pointerType?: string }) {
        if (e.pointerType === "touch") {
            return;
        }
        if (this.options.claimed?.(e.target)) {
            this.close();
            return;
        }
        const next = this.options.resolve(e.target);
        if (next == null) {
            if (this.active != null && !this.active.contains(e.target as Node)) {
                this.close();
            }
            return;
        }
        this.ask(next, this.options.hoverDelayMs ?? HoverDelayMs);
    }

    pointerOut(e: { relatedTarget: EventTarget }) {
        const active = this.active;
        if (active == null || (e.relatedTarget != null && active.contains(e.relatedTarget as Node))) {
            return;
        }
        this.close();
    }

    focus(e: { target: EventTarget }) {
        if (this.options.claimed?.(e.target)) {
            this.close();
            return;
        }
        const next = this.options.resolve(e.target);
        const visible = this.options.isFocusVisible ?? focusVisible;
        if (next == null || !visible(next.element)) {
            return;
        }
        this.ask(next, this.options.focusDelayMs ?? FocusDelayMs);
    }

    blur(e: { target: EventTarget }) {
        if (this.active != null && this.active.contains(e.target as Node)) {
            this.close();
        }
    }

    // Closes the tip, true when there was one to close.
    escape(): boolean {
        if (this.active == null) {
            return false;
        }
        this.close();
        return true;
    }

    // The element's words or place changed while its tip is open: the tip says the new ones, or closes when it has none.
    refresh() {
        if (this.active == null || this.shown == null) {
            return;
        }
        const next = this.options.resolve(this.active);
        if (next == null) {
            this.close();
            return;
        }
        this.active = next.element;
        this.show(next);
    }
}

export type TipWatchEnv = {
    MutationObserver: typeof MutationObserver;
    ResizeObserver?: typeof ResizeObserver;
    document: Document;
};

// Watches the element an open tip describes: when its words change the tip says the new ones, and when the element
// leaves the page or has nothing to stand on any more the tip closes. No timer: the page tells.
export function watchTip(
    element: HTMLElement,
    handlers: { onGone: () => void; onChange: () => void },
    env: TipWatchEnv = globalThis as unknown as TipWatchEnv
): () => void {
    const words = new env.MutationObserver(() => handlers.onChange());
    words.observe(element, {
        attributes: true,
        attributeFilter: [TipAttr, TipAccentAttr, TipAccentColourAttr, TipPlacementAttr, TipAnchorAttr, TipOwnAttr],
    });
    // Any change of the page ends in this check, so it stays cheap: no layout is read, only whether the element is there.
    const tree = new env.MutationObserver(() => {
        if (!element.isConnected) {
            handlers.onGone();
        }
    });
    tree.observe(env.document.body, { childList: true, subtree: true });
    const box =
        typeof env.ResizeObserver === "function"
            ? new env.ResizeObserver(() => {
                  if (!tipStandsOn(element)) {
                      handlers.onGone();
                  }
              })
            : null;
    box?.observe(element);
    return () => {
        words.disconnect();
        tree.disconnect();
        box?.disconnect();
    };
}
