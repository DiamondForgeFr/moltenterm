// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TipController, watchTip, type TipControllerOptions } from "./tips-controller";
import { FakeNode } from "./tips-fixture";
import { FocusDelayMs, HoverDelayMs, TipAttr, TipOwnAttr, tipClaimed, type TextTip } from "./tips-model";

// The clock is the test's: nothing here waits for real time, so a loaded machine changes nothing.
beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

const Page = new FakeNode();
const Save = Page.add(new FakeNode({ [TipAttr]: "Save the file" }));
const SaveIcon = Save.add(new FakeNode());
const Copy = Page.add(new FakeNode({ [TipAttr]: "Copy the path" }));
const Plain = Page.add(new FakeNode());
const Chip = Page.add(new FakeNode({ "data-image": "3", [TipOwnAttr]: "" }));

// What the host's lookup answers for the fake page: the nearest element with a tip, the way tipTargetOf reads it.
function resolve(node: unknown): TextTip {
    const element = (node as FakeNode)?.closest(`[${TipAttr}]`) as unknown as HTMLElement;
    const text = (element as unknown as FakeNode)?.getAttribute(TipAttr);
    return element == null ? null : { kind: "text", element, text };
}

function make(over: Partial<TipControllerOptions<TextTip>> = {}) {
    const shown: TextTip[] = [];
    const controller = new TipController<TextTip>({
        resolve,
        claimed: (node) => tipClaimed(node as EventTarget),
        onChange: (tip) => shown.push(tip),
        describedBy: "tip-1",
        isFocusVisible: () => true,
        ...over,
    });
    return { controller, shown };
}

const over = (target: FakeNode, pointerType = "mouse") => ({ target: target as unknown as EventTarget, pointerType });
const out = (to: FakeNode) => ({ relatedTarget: to as unknown as EventTarget });
const at = (node: FakeNode) => ({ target: node as unknown as EventTarget });

describe("when a tip opens (#2455, #2642)", () => {
    it("opens after a pause of the pointer on the element, not before", () => {
        const { controller, shown } = make();
        controller.pointerOver(over(Save));
        vi.advanceTimersByTime(HoverDelayMs - 1);
        expect(controller.shown).toBeNull();
        expect(shown).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(controller.shown?.element).toBe(Save);
        expect(shown).toHaveLength(1);
    });

    it("opens sooner on the keyboard's focus, and only on a focus the keyboard made", () => {
        const { controller } = make();
        controller.focus(at(Save));
        vi.advanceTimersByTime(FocusDelayMs - 1);
        expect(controller.shown).toBeNull();
        vi.advanceTimersByTime(1);
        expect(controller.shown?.element).toBe(Save);
        expect(FocusDelayMs).toBeLessThan(HoverDelayMs);

        const pointerFocus = make({ isFocusVisible: () => false });
        pointerFocus.controller.focus(at(Save));
        vi.advanceTimersByTime(HoverDelayMs * 4);
        expect(pointerFocus.controller.shown).toBeNull();
    });

    it("stays shut when the pointer leaves before the pause is over, and for a touch", () => {
        const { controller } = make();
        controller.pointerOver(over(Save));
        vi.advanceTimersByTime(HoverDelayMs - 1);
        controller.pointerOut(out(Plain));
        vi.advanceTimersByTime(HoverDelayMs * 4);
        expect(controller.shown).toBeNull();
        controller.pointerOver(over(Save, "touch"));
        vi.advanceTimersByTime(HoverDelayMs * 4);
        expect(controller.shown).toBeNull();
    });

    it("follows the pointer to the next element at once while one is open, as a system tooltip does", () => {
        const { controller } = make();
        controller.pointerOver(over(Save));
        vi.advanceTimersByTime(HoverDelayMs);
        expect(controller.shown?.element).toBe(Save);
        controller.pointerOver(over(Copy));
        expect(controller.shown?.element).toBe(Copy);
    });

    it("does not start again for the element it is already asked for, a child of it included", () => {
        const { controller, shown } = make();
        controller.pointerOver(over(Save));
        controller.pointerOver(over(SaveIcon));
        vi.advanceTimersByTime(HoverDelayMs);
        expect(shown).toHaveLength(1);
        controller.pointerOver(over(SaveIcon));
        expect(shown).toHaveLength(1);
    });

    it("tells its host which element was asked for, before the tip shows", () => {
        const asked: HTMLElement[] = [];
        const { controller } = make({ onAsk: (tip) => asked.push(tip.element) });
        controller.pointerOver(over(Save));
        expect(asked).toEqual([Save]);
        expect(controller.shown).toBeNull();
    });
});

describe("when a tip closes (#2455, #2642)", () => {
    function open() {
        const made = make();
        made.controller.pointerOver(over(Save));
        vi.advanceTimersByTime(HoverDelayMs);
        expect(made.controller.shown?.element).toBe(Save);
        return made;
    }

    it("closes when the pointer leaves the element, and not when it moves to what is inside it", () => {
        const { controller } = open();
        controller.pointerOut(out(SaveIcon));
        expect(controller.shown?.element).toBe(Save);
        controller.pointerOut(out(Plain));
        expect(controller.shown).toBeNull();
    });

    it("closes when the pointer leaves the window", () => {
        const { controller } = open();
        controller.pointerOut({ relatedTarget: null });
        expect(controller.shown).toBeNull();
    });

    it("closes when the pointer moves to an element with no tip that is not inside the one it described", () => {
        const { controller } = open();
        controller.pointerOver(over(Plain));
        expect(controller.shown).toBeNull();
    });

    it("closes on a press, on blur of its element and on Escape, which says there was a tip to close", () => {
        const pressed = open();
        pressed.controller.close();
        expect(pressed.controller.shown).toBeNull();

        const blurred = open();
        blurred.controller.blur(at(Copy));
        expect(blurred.controller.shown?.element).toBe(Save);
        blurred.controller.blur(at(SaveIcon));
        expect(blurred.controller.shown).toBeNull();

        const escaped = open();
        expect(escaped.controller.escape()).toBe(true);
        expect(escaped.controller.shown).toBeNull();
        expect(escaped.controller.escape()).toBe(false);
    });

    it("closes a tip still waiting for its pause, which then never opens", () => {
        const { controller } = make();
        controller.pointerOver(over(Save));
        controller.close();
        vi.advanceTimersByTime(HoverDelayMs * 4);
        expect(controller.shown).toBeNull();
        expect(controller.asked).toBe(false);
    });

    it("closes when the pointer or the focus reaches an element another host draws a popover for", () => {
        const { controller } = open();
        controller.pointerOver(over(Chip));
        expect(controller.shown).toBeNull();
        controller.focus(at(Chip));
        vi.advanceTimersByTime(HoverDelayMs * 4);
        expect(controller.shown).toBeNull();
    });
});

describe("the element a tip describes (#2642)", () => {
    it("names the tip in its aria-describedby while it is open, next to what describes it already", () => {
        const described = new FakeNode({ [TipAttr]: "Delete", "aria-describedby": "hint" });
        Page.add(described);
        const { controller } = make();
        controller.pointerOver(over(described));
        // Asked, not shown yet: nothing refers to a tip that is not on screen.
        expect(described.getAttribute("aria-describedby")).toBe("hint");
        vi.advanceTimersByTime(HoverDelayMs);
        expect(described.getAttribute("aria-describedby")).toBe("hint tip-1");
        controller.close();
        expect(described.getAttribute("aria-describedby")).toBe("hint");
    });

    it("gives the description to the next element as the tip follows the pointer, and takes it from the last", () => {
        const { controller } = make();
        controller.pointerOver(over(Save));
        vi.advanceTimersByTime(HoverDelayMs);
        expect(Save.getAttribute("aria-describedby")).toBe("tip-1");
        controller.pointerOver(over(Copy));
        expect(Save.getAttribute("aria-describedby")).toBeNull();
        expect(Copy.getAttribute("aria-describedby")).toBe("tip-1");
        controller.close();
        expect(Copy.getAttribute("aria-describedby")).toBeNull();
    });

    it("leaves an element alone when the host names no surface", () => {
        const { controller } = make({ describedBy: undefined });
        controller.pointerOver(over(Save));
        vi.advanceTimersByTime(HoverDelayMs);
        expect(Save.getAttribute("aria-describedby")).toBeNull();
    });
});

describe("a tip whose element changes while it is open (#2473)", () => {
    it("says the new words, or closes when there are none", () => {
        const words = new FakeNode({ [TipAttr]: "Session used: 72 %" });
        Page.add(words);
        const { controller } = make();
        controller.pointerOver(over(words));
        vi.advanceTimersByTime(HoverDelayMs);
        expect(controller.shown?.text).toBe("Session used: 72 %");
        words.setAttribute(TipAttr, "Session used: 73 %");
        controller.refresh();
        expect(controller.shown?.text).toBe("Session used: 73 %");
        expect(controller.shown?.element).toBe(words);
        words.removeAttribute(TipAttr);
        controller.refresh();
        expect(controller.shown).toBeNull();
        expect(controller.asked).toBe(false);
    });

    it("refreshes nothing while no tip is open", () => {
        const { controller, shown } = make();
        controller.refresh();
        expect(shown).toEqual([]);
    });
});

describe("watching the element of an open tip", () => {
    beforeEach(() => {
        vi.stubGlobal("getComputedStyle", () => ({ display: "block" }));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    class FakeObserver {
        static all: FakeObserver[] = [];
        observed: { target: unknown; options: unknown }[] = [];
        disconnected = false;
        constructor(public callback: () => void) {
            FakeObserver.all.push(this);
        }
        observe(target: unknown, options?: unknown) {
            this.observed.push({ target, options });
        }
        disconnect() {
            this.disconnected = true;
        }
    }
    class FakeElement {
        isConnected = true;
        shown = true;
        getClientRects() {
            return this.shown ? [{}] : [];
        }
    }
    const env = () => {
        FakeObserver.all = [];
        const body = {};
        return {
            body,
            env: {
                MutationObserver: FakeObserver as unknown as typeof MutationObserver,
                ResizeObserver: FakeObserver as unknown as typeof ResizeObserver,
                document: { body } as unknown as Document,
            },
        };
    };

    it("tells when the words change, and stops when it is done", () => {
        const { env: e } = env();
        const element = new FakeElement();
        const calls: string[] = [];
        const stop = watchTip(
            element as unknown as HTMLElement,
            { onGone: () => calls.push("gone"), onChange: () => calls.push("change") },
            e
        );
        const [words, tree, box] = FakeObserver.all;
        expect(words.observed[0].target).toBe(element);
        expect(JSON.stringify(words.observed[0].options)).toContain(TipAttr);
        words.callback();
        expect(calls).toEqual(["change"]);
        tree.callback();
        box.callback();
        expect(calls).toEqual(["change"]);
        stop();
        expect(FakeObserver.all.every((o) => o.disconnected)).toBe(true);
    });

    it("tells when the element leaves the page, or has nothing to stand on", () => {
        const { env: e, body } = env();
        const element = new FakeElement();
        const calls: string[] = [];
        watchTip(
            element as unknown as HTMLElement,
            { onGone: () => calls.push("gone"), onChange: () => calls.push("change") },
            e
        );
        const [, tree, box] = FakeObserver.all;
        expect(tree.observed[0].target).toBe(body);
        element.shown = false;
        box.callback();
        expect(calls).toEqual(["gone"]);
        element.shown = true;
        element.isConnected = false;
        tree.callback();
        expect(calls).toEqual(["gone", "gone"]);
    });
});
