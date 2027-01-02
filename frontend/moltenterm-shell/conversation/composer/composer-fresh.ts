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
// the rule does not compile. The number of a choice and Escape, which the card takes from its own focus, also need the keyboard
// to have rested for SettleMs before them (KeyClock): the card may have taken the focus from a field the developer was typing in.
//
// The times are the events' own (Event.timeStamp) against the clock the card was drawn on (performance.now()), so that a
// press queued before the card was drawn but handled after it is still refused. Pure, so the rule is tested without a window.

import { useEffect, useLayoutEffect, useRef } from "react";

// Long enough for a double click or a key held down to end, short enough that nobody notices it.
export const SettleMs = 400;

// For a second step that stands where the first one stood: longer than the second click of a slow double click, and than it
// takes to see that the card now says something else.
export const SecondStepSettleMs = 900;

declare const proof: unique symbol;

export type Gesture = { readonly [proof]: true; readonly by: "pointer" | "key" };

function gestureBy(by: Gesture["by"]): Gesture {
    return { by } as unknown as Gesture;
}

// A modifier alone is not typing: Shift is pressed a moment before a digit on a keyboard whose number row needs it (French
// AZERTY), and counting it would refuse every such digit, every time. Every other key counts, the ones that write, Backspace, the
// arrows, Enter and the rest.
const ModifierKeys = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock"]);

// When the keyboard was last used, in the clock of the events: a number or Escape answers a card only after the keyboard rested,
// and a key typed into the field a moment before the card took its place is a key of the keyboard too (so the clock is the
// window's, not the card's: it was running before the card existed). Each key down is told to it (useKeyClock); it keeps the
// two last, so the key being judged can ask how long the keyboard was quiet before it, whether or not it was told of it yet.
export class KeyClock {
    private last = Number.NEGATIVE_INFINITY;
    private before = Number.NEGATIVE_INFINITY;

    keyDown(at: number, key: string) {
        if (ModifierKeys.has(key)) {
            return;
        }
        if (at > this.last) {
            this.before = this.last;
            this.last = at;
        }
    }

    // How long the keyboard had been quiet when the key at `at` went down: the time since the key before it.
    quietFor(at: number): number {
        return at - (this.last >= at ? this.before : this.last);
    }
}

// The window's keyboard.
export const Keyboard = new KeyClock();

// Tells the keyboard's clock of every key that goes down in the window, in the capture phase so that no field's own handler can
// keep one from it.
export function useKeyClock(clock: KeyClock = Keyboard) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => clock.keyDown(e.timeStamp, e.key);
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, [clock]);
}

export class Freshness {
    // Nothing is fresh before the card is drawn.
    private drawnAt = Number.POSITIVE_INFINITY;
    private settle = SettleMs;
    private pointer = false;
    private key = false;
    private clock: KeyClock;

    constructor(clock: KeyClock = Keyboard) {
        this.clock = clock;
    }

    // The card, or the question it shows, was drawn at `at`.
    draw(at: number, settle = SettleMs) {
        this.drawnAt = at;
        this.settle = settle;
        this.pointer = false;
        this.key = false;
    }

    private settled(at: number): boolean {
        return at >= this.drawnAt + this.settle;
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

    // A key the card takes inside its own field (Enter, Escape typed there): the developer is writing in it on purpose.
    acceptKey(at: number, repeat: boolean): Gesture {
        return !repeat && this.settled(at) ? gestureBy("key") : null;
    }

    // A key the card takes from its own focus (the number of a choice, Escape): besides the settled card, the keyboard rested
    // for SettleMs before the key, so a developer who was typing when the card took the field's place never answers it with the
    // digit or the Escape that was meant for what they wrote. Every key keeps pushing it back, the ones that do nothing here too,
    // except a modifier alone (KeyClock).
    acceptShortcut(at: number, repeat: boolean): Gesture {
        return !repeat && this.settled(at) && this.clock.quietFor(at) >= SettleMs ? gestureBy("key") : null;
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
export function useFresh(drawn: string, settle = SettleMs): FreshCard {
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
        fresh.current.draw(performance.now(), settle);
        held.current = null;
    }, [drawn]);
    const take = () => {
        const gesture = held.current;
        held.current = null;
        return gesture;
    };
    return { fresh: fresh.current, handlers: handlers.current, take };
}
