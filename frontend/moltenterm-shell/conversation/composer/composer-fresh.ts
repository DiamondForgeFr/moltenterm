// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A card that has just appeared is not answered by what was meant for what stood there before (FR-CONV-003, #3070, AC-14). The
// developer may be typing in the field when a question or a permission request arrives: the field goes, the card takes its
// place under the same fingers, and a digit, an Enter, a Space held down or a click begun a moment ago must answer nothing.
//
// The rule: a card takes a gesture only if it began (the key went down, the pointer was pressed) at least SettleMs after the
// card was drawn, and the gesture is not a key repeat. A click counts only with the press that began it, a click from the
// keyboard only with the key that began it; a click made by a script (no press, no key) counts for nothing. Every decision of a
// card takes a Gesture, which only this rule makes: the model cannot be called without the proof, and a handler that forgets
// the rule does not compile.
//
// The times are the events' own (Event.timeStamp) against the clock the card was drawn on (performance.now()), so that a
// press queued before the card was drawn but handled after it is still refused. Pure, so the rule is tested without a window.

import { useLayoutEffect, useRef } from "react";

// Long enough for a double click or a key held down to end, short enough that nobody notices it.
export const SettleMs = 400;

declare const proof: unique symbol;

export type Gesture = { readonly [proof]: true; readonly by: "pointer" | "key" };

function gestureBy(by: Gesture["by"]): Gesture {
    return { by } as unknown as Gesture;
}

export class Freshness {
    // Nothing is fresh before the card is drawn.
    private drawnAt = Number.POSITIVE_INFINITY;
    private pointer = false;
    private key = false;

    // The card, or the question it shows, was drawn at `at`.
    draw(at: number) {
        this.drawnAt = at;
        this.pointer = false;
        this.key = false;
    }

    private settled(at: number): boolean {
        return at >= this.drawnAt + SettleMs;
    }

    pointerDown(at: number) {
        this.pointer = this.settled(at);
        this.key = false;
    }

    keyDown(at: number, repeat: boolean) {
        this.key = !repeat && this.settled(at);
        this.pointer = false;
    }

    // A click: from a pointer when it counts presses (detail), from a key when it counts none. One gesture makes one action.
    acceptClick(detail: number): Gesture {
        const by = detail > 0 ? "pointer" : "key";
        const ok = by === "pointer" ? this.pointer : this.key;
        this.pointer = false;
        this.key = false;
        return ok ? gestureBy(by) : null;
    }

    // A key the card itself takes (a number, Escape, Enter in its field).
    acceptKey(at: number, repeat: boolean): Gesture {
        return !repeat && this.settled(at) ? gestureBy("key") : null;
    }
}

// The part of an event the rule reads.
export type FreshEvent = {
    timeStamp: number;
    detail?: number;
    repeat?: boolean;
    preventDefault: () => void;
    stopPropagation: () => void;
};

export type FreshHandlers = {
    onPointerDownCapture: (e: FreshEvent) => void;
    onKeyDownCapture: (e: FreshEvent) => void;
    onClickCapture: (e: FreshEvent) => void;
};

// The card's handlers, in the capture phase so that they run before the control's own: a click the rule refuses stops there
// and never reaches the control, and one it accepts leaves its proof in `held` for the control's handler to take.
export function freshHandlers(fresh: Freshness, held: { current: Gesture }): FreshHandlers {
    return {
        onPointerDownCapture: (e) => {
            held.current = null;
            fresh.pointerDown(e.timeStamp);
        },
        onKeyDownCapture: (e) => {
            held.current = null;
            fresh.keyDown(e.timeStamp, e.repeat === true);
        },
        onClickCapture: (e) => {
            const gesture = fresh.acceptClick(e.detail ?? 0);
            held.current = gesture;
            if (gesture == null) {
                e.preventDefault();
                e.stopPropagation();
            }
        },
    };
}

export type FreshCard = {
    fresh: Freshness;
    handlers: FreshHandlers;
    // The proof of the click that reached the control, once: the handler of the control takes it.
    take: () => Gesture;
};

// drawn: changes when the card, or the question it shows, is another one: the rule starts again.
export function useFresh(drawn: string): FreshCard {
    const fresh = useRef<Freshness>(null);
    const held = useRef<Gesture>(null);
    if (fresh.current == null) {
        fresh.current = new Freshness();
    }
    const handlers = useRef<FreshHandlers>(null);
    if (handlers.current == null) {
        handlers.current = freshHandlers(fresh.current, held);
    }
    useLayoutEffect(() => {
        fresh.current.draw(performance.now());
        held.current = null;
    }, [drawn]);
    const take = () => {
        const gesture = held.current;
        held.current = null;
        return gesture;
    };
    return { fresh: fresh.current, handlers: handlers.current, take };
}
