// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Who has the keyboard while the agent's live screen shows (FR-CONV-011, #3221), on a page of the test.

import { describe, expect, it } from "vitest";
import { LiveKeyboard } from "./live-keyboard";

const node = (name: string) => ({ name }) as unknown as HTMLElement;
const Body = node("body");
const Frame = node("frame");
const Terminal = node("terminal");
const List = node("list");

function make() {
    const heard = new Map<string, Set<(e: Event) => void>>();
    const later: (() => void)[] = [];
    const page = {
        activeElement: Body as Element,
        body: Body,
        addEventListener: (name: string, run: (e: Event) => void) =>
            heard.set(name, (heard.get(name) ?? new Set()).add(run)),
        removeEventListener: (name: string, run: (e: Event) => void) => heard.get(name)?.delete(run),
    };
    const tell = (type: string, target: Node) =>
        [...(heard.get(type) ?? [])].forEach((run) => run({ type, target } as unknown as Event));
    const focus = (el: HTMLElement) => {
        page.activeElement = el;
        tell("focusin", el);
    };
    const keyboard = new LiveKeyboard();
    const show = () =>
        keyboard.watch(page as unknown as Document, {
            holds: (target) => target === Frame || target === Terminal,
            take: () => focus(Frame),
            after: (run) => later.push(run),
        });
    return {
        page,
        keyboard,
        focus,
        tell,
        show,
        // The element that had the keyboard is hidden or gone.
        drop: (said: boolean) => {
            const was = page.activeElement;
            page.activeElement = Body;
            if (said) {
                tell("focusout", was);
            }
        },
        pass: () => later.splice(0).forEach((run) => run()),
        listeners: () => [...heard.values()].reduce((n, runs) => n + runs.size, 0),
    };
}

describe("the keyboard of the live screen", () => {
    it("comes back when the page dropped it, whether it said so or not", () => {
        const said = make();
        said.show();
        said.focus(Terminal);
        said.drop(true);
        said.pass();
        expect(said.page.activeElement).toBe(Frame);
        const drawn = make();
        drawn.show();
        drawn.focus(Terminal);
        drawn.drop(false);
        drawn.keyboard.check();
        expect(drawn.page.activeElement).toBe(Frame);
        const typed = make();
        typed.show();
        typed.focus(Terminal);
        typed.drop(false);
        typed.tell("keydown", Body);
        expect(typed.page.activeElement).toBe(Frame);
    });

    it("comes back to a frame that left and was drawn again", () => {
        const t = make();
        const leave = t.show();
        t.focus(Terminal);
        leave();
        t.drop(false);
        t.keyboard.check();
        expect(t.page.activeElement).toBe(Body);
        t.show();
        expect(t.page.activeElement).toBe(Frame);
    });

    it("is left where the developer put it", () => {
        const focused = make();
        focused.show();
        focused.focus(Terminal);
        focused.keyboard.check();
        expect(focused.page.activeElement).toBe(Terminal);
        focused.focus(List);
        focused.keyboard.check();
        expect(focused.page.activeElement).toBe(List);
        focused.drop(true);
        focused.pass();
        expect(focused.page.activeElement).toBe(Body);
        const pressed = make();
        pressed.show();
        pressed.focus(Terminal);
        pressed.tell("pointerdown", Body);
        pressed.drop(true);
        pressed.pass();
        expect(pressed.page.activeElement).toBe(Body);
    });

    it("is not taken by a frame that never had it, nor by one drawn again after it went elsewhere", () => {
        const t = make();
        const leave = t.show();
        t.keyboard.check();
        expect(t.page.activeElement).toBe(Body);
        t.focus(Terminal);
        leave();
        t.focus(List);
        expect(t.listeners()).toBe(0);
        t.drop(false);
        t.show();
        expect(t.page.activeElement).toBe(Body);
    });
});
