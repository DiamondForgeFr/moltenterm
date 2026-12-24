// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rule that keeps a card that has just appeared from being answered by what was meant for what stood there before
// (FR-CONV-003, #3070, AC-14): a gesture counts only if it began after the card settled, is not a key repeat, and is the one that
// made the click. The clock is the test's own: no test waits.

import { describe, expect, it, vi } from "vitest";
import { FreshEvent, freshHandlers, Freshness, Gesture, KeyClock, SettleMs } from "./composer-fresh";

const Drawn = 10_000;
const Settled = Drawn + SettleMs;

function drawn(): Freshness {
    const fresh = new Freshness();
    fresh.draw(Drawn);
    return fresh;
}

function event(at: number, extra: Partial<FreshEvent> = {}) {
    return { timeStamp: at, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra };
}

describe("a click on a card", () => {
    it("counts when its press began after the card settled", () => {
        const fresh = drawn();
        fresh.pointerDown(Settled);
        expect(fresh.acceptClick(1)).not.toBeNull();
    });

    it("counts for nothing before the card is drawn", () => {
        const fresh = new Freshness();
        fresh.pointerDown(Number.MAX_SAFE_INTEGER);
        expect(fresh.acceptClick(1)).toBeNull();
    });

    it("is refused when its press began before the card was drawn, whenever it ends", () => {
        const fresh = drawn();
        fresh.pointerDown(Drawn - 50);
        expect(fresh.acceptClick(1)).toBeNull();
    });

    it("is refused when its press began while the card was settling, as the second press of a double click does", () => {
        const fresh = drawn();
        fresh.pointerDown(Drawn + SettleMs - 1);
        expect(fresh.acceptClick(1)).toBeNull();
    });

    it("is one gesture for one action: a click with no press of its own counts for nothing", () => {
        const fresh = drawn();
        fresh.pointerDown(Settled);
        expect(fresh.acceptClick(1)).not.toBeNull();
        expect(fresh.acceptClick(1)).toBeNull();
    });

    it("is refused when a script made it, with no press and no key", () => {
        const fresh = drawn();
        expect(fresh.acceptClick(0)).toBeNull();
    });

    it("from the keyboard counts with the key that began it, once", () => {
        const fresh = drawn();
        fresh.keyDown(Settled, false);
        expect(fresh.acceptClick(0)?.by).toBe("key");
        expect(fresh.acceptClick(0)).toBeNull();
    });

    it("from the keyboard is refused for a key that repeats, as an Enter or a Space held down does", () => {
        const fresh = drawn();
        fresh.keyDown(Settled, false);
        fresh.keyDown(Settled + 30, true);
        expect(fresh.acceptClick(0)).toBeNull();
    });

    it("from the keyboard is refused for a key that went down before the card was drawn", () => {
        const fresh = drawn();
        fresh.keyDown(Drawn - 1, false);
        expect(fresh.acceptClick(0)).toBeNull();
    });

    it("is not made by a press of the other kind", () => {
        const fresh = drawn();
        fresh.pointerDown(Settled);
        expect(fresh.acceptClick(0)).toBeNull();
        fresh.keyDown(Settled, false);
        expect(fresh.acceptClick(1)).toBeNull();
    });

    it("starts again when the card shows another question", () => {
        const fresh = drawn();
        fresh.pointerDown(Settled);
        fresh.draw(Settled + 5);
        expect(fresh.acceptClick(1)).toBeNull();
        fresh.pointerDown(Settled + 5 + SettleMs);
        expect(fresh.acceptClick(1)).not.toBeNull();
    });
});

describe("a key the card takes itself", () => {
    it("counts once the card settled, and not as a repeat", () => {
        const fresh = drawn();
        expect(fresh.acceptKey(Settled, false)).not.toBeNull();
        expect(fresh.acceptKey(Settled, true)).toBeNull();
    });

    it("is refused before the card was drawn and while it settles, so a digit or an Enter typed in the field's last moment answers nothing", () => {
        const fresh = drawn();
        expect(fresh.acceptKey(Drawn - 1, false)).toBeNull();
        expect(fresh.acceptKey(Drawn + 1, false)).toBeNull();
        expect(new Freshness().acceptKey(Number.MAX_SAFE_INTEGER, false)).toBeNull();
    });
});

// The keyboard's clock is the window's: every key goes down in it, the ones typed in the field before the card took its place
// included, and a key judged by the card asks how long the keyboard had been quiet before it.
describe("the number or Escape of a card that took the field's place", () => {
    function seat() {
        const clock = new KeyClock();
        const fresh = new Freshness(clock);
        fresh.draw(Drawn);
        // A key, as the window sees it: the clock is told first (capture phase), then the card judges it.
        const press = (at: number, repeat = false) => {
            clock.keyDown(at);
            return fresh.acceptShortcut(at, repeat) != null;
        };
        return { clock, fresh, press };
    }

    it("counts once the card settled and the keyboard rested", () => {
        const { press } = seat();
        expect(press(Settled)).toBe(true);
    });

    it("is refused while the card settles, even when the keyboard was quiet", () => {
        const { press } = seat();
        expect(press(Drawn + SettleMs - 1)).toBe(false);
    });

    it("is refused when the previous key went down less than SettleMs before, whatever that key was", () => {
        const { clock, press } = seat();
        clock.keyDown(Settled + 100);
        expect(press(Settled + 100 + SettleMs - 1)).toBe(false);
    });

    it("counts when the previous key went down SettleMs before", () => {
        const { clock, press } = seat();
        clock.keyDown(Settled + 100);
        expect(press(Settled + 100 + SettleMs)).toBe(true);
    });

    it("is refused when a key went down while the card settled, and the refused key pushes the quiet time back again", () => {
        const { clock, press } = seat();
        clock.keyDown(Settled - 50);
        const gap = SettleMs - 1;
        const refused = [Settled, Settled + gap, Settled + 2 * gap, Settled + 3 * gap, Settled + 4 * gap];
        expect(refused.map((at) => press(at))).toEqual([false, false, false, false, false]);
        expect(press(Settled + 4 * gap + SettleMs)).toBe(true);
    });

    it("counts a key typed in the field before the card was drawn once the card settled, as the keyboard has rested since", () => {
        const { clock, press } = seat();
        clock.keyDown(Drawn - 30);
        expect(press(Settled)).toBe(true);
    });

    // A burst of typing across the change, at several rhythms: a key every `every` ms from before the card was drawn to well
    // after it settled, ending in a digit. None of the digits or Escapes in it answers, and the first one after the keyboard rested does.
    it.each([20, 60, 120, 250, 399])(
        "answers nothing in a burst of typing a key every %i ms, and answers after it",
        (every) => {
            const { press } = seat();
            let at = Drawn - 5 * every;
            let answered = 0;
            while (at <= Settled + 4 * SettleMs) {
                if (press(at)) {
                    answered++;
                }
                at += every;
            }
            expect(answered).toBe(0);
            expect(press(at - every + SettleMs)).toBe(true);
        }
    );

    it("answers in a burst whose keys are further apart than SettleMs, because the keyboard rests between them", () => {
        const { press } = seat();
        expect([Settled, Settled + 500, Settled + 1000, Settled + 1000 + SettleMs - 1].map((at) => press(at))).toEqual([
            true,
            true,
            true,
            false,
        ]);
    });

    it("never counts as a repeat, as a key held down makes", () => {
        const { press } = seat();
        expect(press(Settled, true)).toBe(false);
        expect(press(Settled + 10 * SettleMs, true)).toBe(false);
        expect(press(Settled + 20 * SettleMs)).toBe(true);
    });

    it("is judged against the key before it whether or not the clock was told of this key first", () => {
        const clock = new KeyClock();
        const fresh = new Freshness(clock);
        fresh.draw(Drawn);
        clock.keyDown(Settled + 10);
        expect(fresh.acceptShortcut(Settled + 100, false)).toBeNull();
        expect(fresh.acceptShortcut(Settled + 10 + SettleMs, false)).not.toBeNull();
        clock.keyDown(Settled + 10 + SettleMs);
        expect(fresh.acceptShortcut(Settled + 10 + SettleMs, false)).not.toBeNull();
    });

    it("keeps one key from being told twice to the clock, as several fields of the window would", () => {
        const { clock, fresh } = seat();
        clock.keyDown(Settled - 1000);
        clock.keyDown(Settled);
        clock.keyDown(Settled);
        expect(fresh.acceptShortcut(Settled, false)).not.toBeNull();
    });

    it("leaves the Enter of the card's own field to the settled card alone", () => {
        const { clock, fresh } = seat();
        clock.keyDown(Settled + 5);
        expect(fresh.acceptKey(Settled + 10, false)).not.toBeNull();
        expect(fresh.acceptShortcut(Settled + 10, false)).toBeNull();
    });
});

describe("the handlers of a card", () => {
    it("stop a click the rule refuses before it reaches the control", () => {
        const held = { current: null as Gesture };
        const handlers = freshHandlers(drawn(), held);
        handlers.onPointerDownCapture(event(Drawn + 1));
        const click = event(Settled + 10, { detail: 1 });
        handlers.onClickCapture(click);
        expect(click.stopPropagation).toHaveBeenCalledTimes(1);
        expect(click.preventDefault).toHaveBeenCalledTimes(1);
        expect(held.current).toBeNull();
    });

    it("let a click the rule accepts reach the control, with its proof", () => {
        const held = { current: null as Gesture };
        const handlers = freshHandlers(drawn(), held);
        handlers.onPointerDownCapture(event(Settled));
        const click = event(Settled + 10, { detail: 1 });
        handlers.onClickCapture(click);
        expect(click.stopPropagation).not.toHaveBeenCalled();
        expect(held.current?.by).toBe("pointer");
    });

    it("stop an Enter that repeats on a control the keyboard reached", () => {
        const held = { current: null as Gesture };
        const handlers = freshHandlers(drawn(), held);
        handlers.onKeyDownCapture(event(Settled, { repeat: false }));
        handlers.onKeyDownCapture(event(Settled + 30, { repeat: true }));
        const click = event(Settled + 30, { detail: 0 });
        handlers.onClickCapture(click);
        expect(click.stopPropagation).toHaveBeenCalledTimes(1);
        expect(held.current).toBeNull();
    });

    it("leave no proof from an earlier click for the next one", () => {
        const held = { current: null as Gesture };
        const handlers = freshHandlers(drawn(), held);
        handlers.onPointerDownCapture(event(Settled));
        handlers.onClickCapture(event(Settled + 1, { detail: 1 }));
        expect(held.current).not.toBeNull();
        handlers.onPointerDownCapture(event(Settled + 2));
        expect(held.current).toBeNull();
    });
});
