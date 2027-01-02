// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When the agent's live screen opens and leaves (FR-CONV-011, #3221), on a terminal and a clock of the test.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom } from "jotai";
import { describe, expect, it } from "vitest";
import AgentListScreens from "../../agent-screen/agent-list-screens.json";
import { agentScreenProfile, AgentScreenProfiles } from "../../agent-screen/agent-screen";
import { CloseAfterMs, type LiveFacts, LiveScreenModel, OpenAfterMs, UnknownAfterMs } from "./live-model";
import type { PromptSeenAnswer } from "./live-proof";
import type { LiveTerm } from "./live-term";

const Cols = 40;
const Rule = "─".repeat(Cols);
const Prompt = [Rule, "❯ ", Rule, "  ? for shortcuts"];
const Menu = [Rule, "  Select model", "❯ 1. Default", "  Enter to confirm · Esc to cancel"];
const Exit = [Rule, "  Select model", "❯ 1. Default", "  Enter to confirm · Esc to exit"];
const Trust = [Rule, "  Quick safety check", "❯ 1. Yes", "  Enter to confirm · Esc to cancel"];
const Left = [Rule, "❯ ", Rule, "  a footer", "", "  Settings", "  Theme"];
const Marked = [Rule, "❯ ", Rule, "  ❯ my own status line"];
const Other = ["  Something else"];

function makeTerm() {
    let rows: string[] = [];
    const heard = new Set<() => void>();
    const typed: string[] = [];
    const writes: (() => void)[] = [];
    const terminal = {
        write: (_: string, run: () => void) => writes.push(run),
        cols: Cols,
        rows: 20,
        buffer: {
            active: {
                type: "normal",
                baseY: 0,
                getLine: (y: number) => ({ translateToString: () => rows[y] ?? "" }),
            },
        },
        onWriteParsed: (run: () => void) => {
            heard.add(run);
            return { dispose: () => heard.delete(run) };
        },
        onResize: () => ({ dispose: () => {} }),
        input: (data: string) => typed.push(data),
    };
    return {
        live: { terminal, connectElem: null } as unknown as LiveTerm,
        typed,
        heard,
        drawn: () => writes.splice(0).forEach((run) => run()),
        set: (next: string[]) => (rows = next),
        draw: (next: string[]) => {
            rows = next;
            heard.forEach((run) => run());
        },
    };
}

function makeClock() {
    let now = 1000;
    let timers: { at: number; run: () => void }[] = [];
    return {
        now: () => now,
        after: (ms: number, run: () => void) => {
            const timer = { at: now + ms, run };
            timers.push(timer);
            return () => (timers = timers.filter((t) => t !== timer));
        },
        pass: (ms: number) => {
            const end = now + ms;
            for (;;) {
                const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
                if (next == null) {
                    break;
                }
                timers = timers.filter((t) => t !== next);
                now = next.at;
                next.run();
            }
            now = end;
        },
    };
}

function make(rows: string[], patch: Partial<LiveFacts> = {}) {
    const term = makeTerm();
    term.set(rows);
    const clock = makeClock();
    const agent = AgentScreenProfiles[0].id;
    const facts = atom({ agent, run: "r1", working: false, waiting: false, ...patch }) as PrimitiveAtom<LiveFacts>;
    const asked = atom(false) as PrimitiveAtom<boolean>;
    const held = atom(false) as PrimitiveAtom<boolean>;
    const menu = atom(false) as PrimitiveAtom<boolean>;
    const outbox = atom("") as PrimitiveAtom<"" | "waits" | "held">;
    const listed: [string, unknown][] = [];
    const told: string[] = [];
    const answer = { next: {} as PromptSeenAnswer };
    const model = new LiveScreenModel({
        tellPrompt: async (mark, empty) => {
            told.push(mark + (empty ? " empty" : ""));
            return answer.next;
        },
        term: atom(term.live),
        facts,
        asked,
        held,
        menu,
        outbox,
        tellList: async (mark, word) => {
            listed.push([mark, word]);
            return { open: true, mark: "l1" };
        },
        forgetMenu: () => globalStore.set(menu, false),
        profile: agentScreenProfile,
        now: clock.now,
        after: clock.after,
    });
    const state = () => model.view().state;
    const tell = (next: Partial<LiveFacts>) => globalStore.set(facts, { ...globalStore.get(facts), ...next });
    return { term, clock, asked, held, menu, outbox, model, state, tell, told, listed, answer };
}

describe("the live screen opens", () => {
    it("for a screen that asks, once it has stood", () => {
        const t = make(Prompt);
        t.model.start();
        expect(t.state()).toBe("reads");
        t.term.draw(Menu);
        t.clock.pass(OpenAfterMs - 1);
        expect(t.state()).toBe("reads");
        t.clock.pass(OpenAfterMs);
        expect(t.state()).toBe("open");
    });

    it("not for one that lasts an instant", () => {
        const t = make(Prompt);
        t.model.start();
        t.term.draw(Menu);
        // A quarter of a second, whatever the constant is.
        t.clock.pass(250);
        expect(t.state()).toBe("reads");
        t.term.draw(Prompt);
        t.clock.pass(60_000);
        expect(t.state()).toBe("reads");
    });

    it("at once for one that stood there before the conversation did", () => {
        const t = make(Menu);
        t.model.start();
        expect(t.state()).toBe("open");
    });

    it("for a screen nothing here knows, when the agent says it waits or a command of the field opened it", () => {
        const waits = make(Other, { waiting: true });
        waits.model.start();
        waits.clock.pass(OpenAfterMs);
        expect(waits.state()).toBe("open");
        const menu = make(Other);
        menu.model.start();
        globalStore.set(menu.menu, true);
        menu.clock.pass(OpenAfterMs);
        expect(menu.state()).toBe("open");
    });

    it("for such a screen of an agent at rest only where its prompt was told before", () => {
        const never = make(Other);
        never.model.start();
        never.clock.pass(60_000);
        expect(never.state()).toBe("reads");
        const t = make(Prompt);
        t.model.start();
        t.term.draw(Other);
        t.clock.pass(UnknownAfterMs - 1);
        expect(t.state()).toBe("reads");
        t.clock.pass(200);
        expect(t.state()).toBe("open");
    });

    it("for a screen under a prompt that was left above it, when one is expected, and for no such prompt otherwise", () => {
        const menu = make(Prompt);
        menu.model.start();
        globalStore.set(menu.menu, true);
        menu.term.draw(Left);
        expect(menu.model.holdsField()).toBe(true);
        menu.clock.pass(OpenAfterMs + 150);
        expect(menu.state()).toBe("open");
        const waits = make(Left, { waiting: true });
        waits.model.start();
        waits.clock.pass(OpenAfterMs);
        expect(waits.state()).toBe("open");
        const rests = make(Left);
        rests.model.start();
        rests.clock.pass(60_000);
        expect(rests.state()).toBe("reads");
    });

    it("and leaves all the same where the developer's own status line looks like a screen's", () => {
        const t = make(Marked);
        t.model.start();
        globalStore.set(t.menu, true);
        t.term.draw(Menu);
        t.clock.pass(OpenAfterMs + 150);
        expect(t.state()).toBe("open");
        t.term.draw(Marked);
        t.clock.pass(CloseAfterMs + 20);
        expect(t.state()).toBe("reads");
    });

    const Under = ["  ⏸ manual mode on"];
    it.each([
        ["a list of seven rows", [...Under, ...[1, 2, 3, 4, 5, 6].map((n) => `  ◯ agent ${n}`)]],
        ["a status line with a line across", [`  ${"─".repeat(Cols - 6)}`, "  main · 42%", ...Under]],
        ["a wide gauge", [`  ${"━".repeat(14)}${"─".repeat(14)} 50%`, ...Under]],
        ["a status line with an empty row", ["  main · 42%", "", ...Under]],
    ])("never at the agent's own prompt, with %s under it", (_, under) => {
        const t = make(Prompt);
        t.model.start();
        t.term.draw([Rule, "❯ ", Rule, ...under]);
        t.clock.pass(60_000);
        expect(t.state()).toBe("reads");
    });

    it("for a long screen, or one under a line across, below a quoted prompt when one is expected", () => {
        for (const under of [
            Array.from({ length: 8 }, (_, i) => `  Setting ${i}`),
            ["", Rule, "  Settings", "  Theme"],
        ]) {
            for (const waiting of [true, false]) {
                const t = make(Prompt, { waiting });
                t.model.start();
                globalStore.set(t.menu, !waiting);
                t.term.draw([Rule, "❯ ", Rule, ...under]);
                t.clock.pass(OpenAfterMs + 150);
                expect(t.state()).toBe("open");
            }
        }
    });

    it("never while the agent works on a screen that asks nothing", () => {
        const t = make(Prompt, { working: true });
        t.model.start();
        t.term.draw(Other);
        t.clock.pass(60_000);
        expect(t.state()).toBe("reads");
    });

    it("never with the card of a request the gate holds, and leaves at once when one comes", () => {
        const t = make(Menu);
        globalStore.set(t.asked, true);
        t.model.start();
        t.clock.pass(60_000);
        expect(t.state()).toBe("reads");
        globalStore.set(t.asked, false);
        t.clock.pass(OpenAfterMs);
        expect(t.state()).toBe("open");
        globalStore.set(t.asked, true);
        expect(t.state()).toBe("reads");
    });

    it("never for an agent whose screen is not read", () => {
        const t = make(Menu, { agent: "another", waiting: true });
        t.model.start();
        t.clock.pass(60_000);
        expect(t.state()).toBe("none");
    });
});

describe("the live screen leaves", () => {
    it("once the prompt is back, and no menu is expected any more", () => {
        const t = make(Menu);
        t.model.start();
        globalStore.set(t.menu, true);
        t.term.draw(Prompt);
        t.clock.pass(CloseAfterMs + 20);
        expect(t.state()).toBe("reads");
        expect(globalStore.get(t.menu)).toBe(false);
    });

    it("not between two screens of the agent, nor for a blank one", () => {
        const t = make(Menu);
        t.model.start();
        const { since } = t.model.view();
        t.term.draw(Prompt);
        t.clock.pass(90);
        expect(t.state()).toBe("open");
        t.term.draw([]);
        t.clock.pass(5000);
        t.term.draw(Trust);
        t.clock.pass(5000);
        expect(t.model.view()).toMatchObject({ state: "open", since, screen: { subject: "trust" } });
    });

    it("with the view, which hears nothing of the terminal after it, and comes back with its time", () => {
        const t = make(Menu);
        const stop = t.model.start();
        const { since } = t.model.view();
        stop();
        expect(t.state()).toBe("none");
        expect(t.term.heard.size).toBe(0);
        t.clock.pass(9000);
        t.model.start();
        expect(t.model.view()).toMatchObject({ state: "open", since });
    });
});

describe("a command sent from the field", () => {
    it("opens what takes the prompt's place fast, even when it is known after the screen was drawn", () => {
        for (const late of [false, true]) {
            const t = make(Prompt);
            t.model.start();
            globalStore.set(t.menu, !late);
            t.term.draw(Other);
            t.clock.pass(1000 * Number(late));
            globalStore.set(t.menu, true);
            t.clock.pass(OpenAfterMs + 150);
            expect(t.state()).toBe("open");
        }
    });
});

describe("the field, while the agent's screen is there and not yet in its place", () => {
    it("is held for a screen that asks, or that a command opened, and for no other", () => {
        const t = make(Prompt);
        t.model.start();
        expect(t.model.holdsField()).toBe(false);
        t.term.set(Menu);
        expect(t.model.holdsField()).toBe(true);
        t.term.set(Other);
        expect(t.model.holdsField()).toBe(false);
        globalStore.set(t.menu, true);
        expect(t.model.holdsField()).toBe(true);
        t.term.set(Prompt);
        expect(t.model.holdsField()).toBe(false);
        t.term.set(Menu);
        globalStore.set(t.asked, true);
        expect(t.model.holdsField()).toBe(false);
    });

    it("gives the developer's Escape to the menu, once, where the close control would", () => {
        const t = make(Prompt);
        t.model.start();
        expect(t.model.closeFromScreen()).toBe(false);
        t.term.set(Menu);
        expect(t.model.closeFromScreen()).toBe(true);
        expect(t.model.closeFromScreen()).toBe(false);
        expect(t.term.typed).toEqual(["\x1b"]);
        for (const [rows, facts] of [
            [Trust, {}],
            [Menu, { working: true }],
            [Menu, { waiting: true }],
            [Other, {}],
        ] as [string[], Partial<LiveFacts>][]) {
            const other = make(Prompt, facts);
            other.model.start();
            other.term.set(rows);
            expect(other.model.closeFromScreen()).toBe(false);
            expect(other.term.typed).toEqual([]);
        }
    });
});

it("forgets a menu that never showed", () => {
    const t = make(Prompt);
    t.model.start();
    globalStore.set(t.menu, true);
    t.clock.pass(60_000);
    expect(globalStore.get(t.menu)).toBe(false);
});

describe("the prompt that wavesrv is told of", () => {
    const Settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it("is the one on the screen after a menu, read again once the terminal drew everything", async () => {
        const t = make(Menu);
        t.answer.next = { open: true, mark: "m1" };
        t.model.start();
        t.clock.pass(60_000);
        expect(t.told).toEqual([]);
        t.term.draw(Prompt);
        t.clock.pass(1000);
        expect(t.told).toEqual([""]);
        await Settled();
        t.clock.pass(1000);
        t.term.drawn();
        expect(t.told).toEqual(["", "m1 empty"]);
    });

    it("is the one over the list of background agents, and never while the keyboard is in that list", async () => {
        for (const [name, rows] of Object.entries(AgentListScreens).filter(([key]) => key !== "about")) {
            const t = make(rows as string[]);
            t.answer.next = { open: true, mark: "m1" };
            t.model.start();
            await Settled();
            t.clock.pass(1000);
            t.term.drawn();
            const empty = name.startsWith("seven") || name.startsWith("two");
            const told = empty ? ["", "m1 empty"] : ["", "m1"];
            expect(t.told, name).toEqual(name.startsWith("keyboard in the list") ? [] : told);
        }
    });

    it("is not one that left since it was first read, whether the terminal said so or not", async () => {
        for (const late of [Menu, Trust, Other, []]) {
            const t = make(Prompt);
            t.answer.next = { open: true, mark: "m1" };
            t.model.start();
            await Settled();
            t.term.set(late);
            t.clock.pass(1000);
            t.term.drawn();
            expect(t.told.some((mark) => mark.startsWith("m1"))).toBe(false);
        }
    });

    it("is not told while the gate holds a request that no card shows", () => {
        const t = make(Prompt);
        globalStore.set(t.held, true);
        t.model.start();
        t.clock.pass(60_000);
        expect(t.told).toEqual([]);
    });

    it("is not told while the gate holds a request, and not after the view left", async () => {
        const t = make(Prompt);
        t.answer.next = { open: true, mark: "m1" };
        globalStore.set(t.asked, true);
        const stop = t.model.start();
        t.clock.pass(60_000);
        expect(t.told).toEqual([]);
        globalStore.set(t.asked, false);
        expect(t.told).toEqual([""]);
        stop();
        await Settled();
        t.clock.pass(60_000);
        t.term.drawn();
        expect(t.told).toEqual([""]);
    });
});

describe("the list of background agents that has the keyboard (#3212)", () => {
    const Settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const Second = AgentListScreens["keyboard in the list, second row: x stops that agent"];
    const AtPrompt = AgentListScreens["two, the main turn works, keyboard in the prompt"];

    it("is told of while a message waits, until wavesrv waits for it no more", async () => {
        const t = make(Second);
        t.model.start();
        t.clock.pass(5000);
        t.term.drawn();
        expect(t.listed).toEqual([]);
        globalStore.set(t.outbox, "waits");
        t.term.drawn();
        await Settled();
        globalStore.set(t.outbox, "held");
        t.term.draw(AtPrompt);
        t.clock.pass(1000);
        t.term.drawn();
        await Settled();
        expect(t.listed).toEqual([
            ["", { row: 1, rows: 2 }],
            ["l1", { left: true }],
        ]);
        globalStore.set(t.outbox, "waits");
        t.clock.pass(60_000);
        t.term.drawn();
        expect(t.listed).toHaveLength(2);
        expect(t.term.typed).toEqual([]);
    });

    it("is not told of a menu, nor after the view left", async () => {
        const t = make(Menu);
        globalStore.set(t.outbox, "held");
        const stop = t.model.start();
        t.term.drawn();
        t.clock.pass(1000);
        t.term.drawn();
        stop();
        t.term.set(Second);
        t.clock.pass(60_000);
        t.term.drawn();
        await Settled();
        expect(t.listed).toEqual([]);
    });
});

describe("the close control", () => {
    it("presses Escape once, and nothing else ever types", () => {
        const t = make(Menu);
        t.model.start();
        t.clock.pass(60_000);
        expect(t.term.typed).toEqual([]);
        expect(t.model.view().closes).toBe(true);
        t.model.closeFromScreen();
        expect(t.term.typed).toEqual(["\x1b"]);
    });

    it("is not there for a trust, for an agent that waits or works, nor for a screen Escape leaves that nobody opened", () => {
        for (const [rows, facts] of [
            [Trust, {}],
            [Menu, { waiting: true }],
            [Menu, { working: true }],
            [Exit, {}],
        ] as [string[], Partial<LiveFacts>][]) {
            const t = make(rows, facts);
            t.model.start();
            expect(t.model.view()).toMatchObject({ state: "open", closes: false });
            t.model.closeFromScreen();
            expect(t.term.typed).toEqual([]);
        }
        const asked = make(Exit);
        globalStore.set(asked.menu, true);
        asked.model.start();
        expect(asked.model.view().closes).toBe(true);
    });

    it("presses nothing when the screen changed under the click", () => {
        const t = make(Menu);
        t.model.start();
        for (const rows of [Trust, Prompt]) {
            t.term.set(rows);
            t.model.closeFromScreen();
        }
        expect(t.term.typed).toEqual([]);
    });
});
