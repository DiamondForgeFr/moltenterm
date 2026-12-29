// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A tip shows itself (FR-BOSS-015, #2941). The showing runs on the real rules of brokk-tips.ts and a clock moved by hand:
// nothing here waits.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { QueueQuestion } from "../agent-queue/queue-model";
import { BubbleLeaveMs, speechDuration } from "./brokk-bubble-model";
import {
    afterAsked,
    afterTipSeen,
    EmptyTips,
    IdleCheckMs,
    TipBubble,
    TipFacts,
    TipMemory,
    TypingQuietMs,
    UpCheckMs,
} from "./brokk-tips";
import { escapeCloses, TipShow } from "./use-brokk-tip";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const Start = at(10, 14);

const Calm: Omit<TipFacts, "now" | "lastInputAt"> = {
    on: true,
    visible: true,
    front: true,
    quiet: false,
    overlay: false,
    groupOpen: false,
    sceneUp: false,
    cue: false,
    helloWaiting: false,
    helloUp: false,
    talking: false,
    lastKeyAt: null,
    queue: null,
};

const TipText = "x".repeat(20);
const OffText = "y".repeat(10);
const AskText = "z".repeat(30);

const Priorities: QueueQuestion = { ask: "priorities", dir: "", ticket: 0, projects: 3, tasks: 9 };
const Notes: QueueQuestion = { ask: "project:/work/notes", dir: "/work/notes", ticket: 12, projects: 1, tasks: 1 };

// The memory of the tips, the world's facts, the avatar's showing, and what reached the screen.
function rig(motion = true) {
    const state = {
        now: Start,
        facts: { ...Calm } as Partial<TipFacts>,
        here: true,
        memory: EmptyTips as TipMemory,
        motion,
        smiles: 0,
        turnOffs: 0,
        seen: [] as string[],
        bubbles: [] as TipBubble[],
        ups: [] as boolean[],
        asked: [] as string[],
        answered: [] as string[],
    };
    const timers: { at: number; run: () => void }[] = [];
    const show = new TipShow({
        now: () => state.now,
        facts: () =>
            ({
                ...Calm,
                ...state.facts,
                now: state.now,
                lastInputAt: state.here ? state.now - 1000 : null,
            }) as TipFacts,
        memory: () => state.memory,
        seen: (entry, when) => {
            state.seen.push(entry.id);
            state.memory = afterTipSeen(state.memory, entry.id, when);
        },
        asked: (question, when) => {
            state.asked.push(question.ask);
            state.memory = afterAsked(state.memory, question.ask, when);
        },
        answer: (question) => state.answered.push(question.ask),
        turnOff: () => {
            state.turnOffs++;
            state.facts = { ...state.facts, on: false };
        },
        smile: () => state.smiles++,
        motion: () => state.motion,
        text: (bubble) => (bubble.kind === "tip" ? TipText : bubble.kind === "ask" ? AskText : OffText),
        onBubble: (bubble) => state.bubbles.push(bubble),
        onUp: (up) => state.ups.push(up),
        setTimer: (run, ms) => {
            const timer = { at: state.now + ms, run };
            timers.push(timer);
            return timer;
        },
        clearTimer: (timer) => {
            const i = timers.indexOf(timer as (typeof timers)[number]);
            if (i >= 0) {
                timers.splice(i, 1);
            }
        },
    });
    const advance = (ms: number) => {
        const target = state.now + ms;
        for (;;) {
            const due = timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
            if (due == null) {
                break;
            }
            timers.splice(timers.indexOf(due), 1);
            state.now = Math.max(state.now, due.at);
            due.run();
        }
        state.now = target;
    };
    const shown = () => state.bubbles.filter((b) => b != null).map((b) => (b.kind === "tip" ? b.entry.id : b.kind));
    return { state, show, timers, advance, shown };
}

describe("a tip shows itself", () => {
    it("smiles and shows the first tip once nothing else is up, and asks nothing more while it stands", () => {
        const r = rig();
        r.show.update();
        expect(r.shown()).toEqual(["topfield"]);
        expect(r.state.smiles).toBe(1);
        expect(r.state.ups).toEqual([true]);
        r.show.update();
        r.advance(UpCheckMs * 3);
        expect(r.shown()).toEqual(["topfield"]);
        expect(r.state.smiles).toBe(1);
        expect(r.state.seen).toEqual([]);
    });

    it("is seen when its time ran out, which is the time of its line, and then it leaves", () => {
        const r = rig();
        r.show.update();
        const stay = speechDuration(TipText, false);
        r.advance(stay - 1);
        expect(r.state.seen).toEqual([]);
        expect(r.state.bubbles.at(-1)).not.toBeNull();
        r.advance(1);
        expect(r.state.seen).toEqual(["topfield"]);
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.ups).toEqual([true]);
        r.advance(BubbleLeaveMs);
        expect(r.state.ups).toEqual([true, false]);
    });

    it("is seen when it is closed, once, and the day is spent", () => {
        const r = rig();
        r.show.update();
        r.show.close();
        r.show.close();
        expect(r.state.seen).toEqual(["topfield"]);
        r.advance(IdleCheckMs * 3);
        expect(r.shown()).toEqual(["topfield"]);
    });

    it("tells the next tip the next day, from 05:00, and not before", () => {
        const r = rig();
        r.show.update();
        r.show.close();
        r.advance(at(11, 4, 59) - r.state.now);
        expect(r.shown()).toEqual(["topfield"]);
        r.advance(at(11, 5, 0) - r.state.now + IdleCheckMs);
        expect(r.shown()).toEqual(["topfield", "newview"]);
    });

    it("tells all four in four days and then starts again, never the same one twice in a row", () => {
        const r = rig();
        r.show.update();
        for (let day = 0; day < 8; day++) {
            r.show.close();
            r.advance(at(11 + day, 5, 0) - r.state.now + IdleCheckMs);
        }
        expect(r.shown().slice(0, 9)).toEqual([
            "topfield",
            "newview",
            "menu",
            "quiet",
            "topfield",
            "newview",
            "menu",
            "quiet",
            "topfield",
        ]);
    });
});

describe("what comes up over a tip sends it away and spends nothing", () => {
    it("a menu or a dialog sends it away at once, and it comes back when things are calm", () => {
        const r = rig();
        r.show.update();
        r.state.facts = { overlay: true };
        r.advance(UpCheckMs);
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.seen).toEqual([]);
        expect(r.state.memory).toEqual(EmptyTips);
        r.advance(IdleCheckMs * 2);
        expect(r.shown()).toEqual(["topfield"]);
        r.state.facts = {};
        // A step is shorter than the time a tip stays, so the tip is looked at the moment it shows.
        for (let step = 0; step < 30 && r.shown().length < 2; step++) {
            r.advance(500);
        }
        expect(r.shown()).toEqual(["topfield", "topfield"]);
        expect(r.state.seen).toEqual([]);
    });

    it.each([
        ["his group", { groupOpen: true }],
        ["a visit", { sceneUp: true }],
        ["a hello waiting", { helloWaiting: true }],
        ["a hello standing", { helloUp: true }],
        ["a talk", { talking: true }],
        ["a cue", { cue: true }],
        ["the quiet hours", { quiet: true }],
        ["another window in front", { front: false }],
        ["the avatar out of sight", { visible: false }],
    ] as [string, Partial<TipFacts>][])("%s does the same", (_name, blocker) => {
        const r = rig();
        r.show.update();
        r.state.facts = blocker;
        r.show.update();
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.seen).toEqual([]);
    });

    it("never shows while one of them stands", () => {
        for (const blocker of [
            { groupOpen: true },
            { sceneUp: true },
            { helloUp: true },
            { talking: true },
            { overlay: true },
        ]) {
            const r = rig();
            r.state.facts = blocker;
            r.show.update();
            r.advance(IdleCheckMs * 6);
            expect(r.state.bubbles).toEqual([]);
            expect(r.state.smiles).toBe(0);
        }
    });

    it("waits for a developer who is here: not for an empty room", () => {
        const r = rig();
        r.state.here = false;
        r.show.update();
        r.advance(IdleCheckMs * 6);
        expect(r.state.bubbles).toEqual([]);
        r.state.here = true;
        r.advance(IdleCheckMs);
        expect(r.shown()).toEqual(["topfield"]);
    });

    it("waits for the typing to stop, and looks again exactly then", () => {
        const r = rig();
        r.state.facts = { lastKeyAt: Start - 2000 };
        r.show.update();
        expect(r.state.bubbles).toEqual([]);
        r.advance(TypingQuietMs - 2000);
        expect(r.state.bubbles).toEqual([]);
        r.advance(1);
        expect(r.shown()).toEqual(["topfield"]);
    });
});

describe("Don't show tips again", () => {
    it("turns the tips off, counts the tip as seen and says where to turn them back on", () => {
        const r = rig();
        r.show.update();
        r.show.turnOff();
        expect(r.state.turnOffs).toBe(1);
        expect(r.state.seen).toEqual(["topfield"]);
        expect(r.shown()).toEqual(["topfield", "off"]);
        r.show.turnOff();
        expect(r.state.turnOffs).toBe(1);
    });

    it("keeps the confirmation for the time of its line, then leaves and tells nothing more", () => {
        const r = rig();
        r.show.update();
        r.show.turnOff();
        r.advance(speechDuration(OffText, false) - 1);
        expect(r.state.bubbles.at(-1)?.kind).toBe("off");
        r.advance(1);
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.seen).toEqual(["topfield"]);
        r.advance(BubbleLeaveMs);
        expect(r.state.ups.at(-1)).toBe(false);
        r.advance(at(12, 6) - r.state.now);
        expect(r.shown()).toEqual(["topfield", "off"]);
        expect(r.timers).toHaveLength(0);
    });

    it("is sent away like any bubble when something comes up, and spends nothing more", () => {
        const r = rig();
        r.show.update();
        r.show.turnOff();
        r.state.facts = { ...r.state.facts, overlay: true };
        r.advance(UpCheckMs);
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.seen).toEqual(["topfield"]);
    });

    it("has no action on the confirmation itself", () => {
        const r = rig();
        r.show.update();
        r.show.turnOff();
        r.show.turnOff();
        expect(r.state.turnOffs).toBe(1);
        r.show.close();
        expect(r.state.seen).toEqual(["topfield"]);
    });
});

describe("reduced motion", () => {
    it("shows the bubble without the smile, and the strip goes back with it", () => {
        const r = rig(false);
        r.show.update();
        expect(r.shown()).toEqual(["topfield"]);
        expect(r.state.smiles).toBe(0);
        r.show.close();
        r.advance(0);
        expect(r.state.ups).toEqual([true, false]);
    });
});

describe("the face leaves the page", () => {
    it("drops every timer, tells nothing and spends nothing", () => {
        const r = rig();
        r.show.update();
        r.show.dispose();
        expect(r.timers).toHaveLength(0);
        expect(r.state.seen).toEqual([]);
        expect(r.state.ups).toEqual([true, false]);
        r.advance(IdleCheckMs * 10);
        expect(r.shown()).toEqual(["topfield"]);
    });
});

describe("Brokk's question about the queue shows itself (FR-MC-055)", () => {
    it("is put in his bubble before a tip, and stays while the queue still needs the answer", () => {
        const r = rig();
        r.state.facts = { queue: Priorities };
        r.show.update();
        expect(r.shown()).toEqual(["ask"]);
        expect(r.state.smiles).toBe(1);
        r.advance(UpCheckMs * 3);
        expect(r.shown()).toEqual(["ask"]);
        expect(r.state.asked).toEqual([]);
    });

    it("is closed for later: it is never put again, no tip follows it that day, and the round of tips is untouched", () => {
        const r = rig();
        r.state.facts = { queue: Priorities };
        r.show.update();
        r.show.close();
        r.show.close();
        expect(r.state.asked).toEqual(["priorities"]);
        expect(r.state.seen).toEqual([]);
        r.advance(IdleCheckMs * 3);
        expect(r.shown()).toEqual(["ask"]);
        r.advance(at(11, 5, 0) - r.state.now + IdleCheckMs);
        expect(r.shown()).toEqual(["ask", "topfield"]);
    });

    it("is answered by a click: what answers it opens, it is asked no more, and the bubble leaves", () => {
        const r = rig();
        r.state.facts = { queue: Notes };
        r.show.update();
        r.show.answer();
        expect(r.state.answered).toEqual([Notes.ask]);
        expect(r.state.asked).toEqual([Notes.ask]);
        expect(r.state.bubbles.at(-1)).toBeNull();
        r.show.answer();
        expect(r.state.answered).toHaveLength(1);
        r.advance(IdleCheckMs * 3);
        expect(r.shown()[0]).toBe("ask");
        expect(r.state.asked).toEqual([Notes.ask]);
    });

    it("is closed for later when its time ran out, as a tip is seen", () => {
        const r = rig();
        r.state.facts = { queue: Priorities };
        r.show.update();
        r.advance(speechDuration(AskText, false));
        expect(r.state.asked).toEqual(["priorities"]);
        expect(r.state.bubbles.at(-1)).toBeNull();
    });

    it("leaves, asking nothing, when the queue has nothing left to ask", () => {
        const r = rig();
        r.state.memory = afterAsked(EmptyTips, "project:/work/other", Start);
        r.state.facts = { queue: Priorities };
        r.show.update();
        expect(r.shown()).toEqual(["ask"]);
        r.state.facts = { queue: null };
        r.advance(UpCheckMs);
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.asked).toEqual([]);
    });

    it("gives way to what comes up over it and comes back once things are calm, still not asked", () => {
        const r = rig();
        r.state.facts = { queue: Priorities };
        r.show.update();
        r.state.facts = { queue: Priorities, overlay: true };
        r.advance(UpCheckMs);
        expect(r.state.bubbles.at(-1)).toBeNull();
        expect(r.state.asked).toEqual([]);
        r.state.facts = { queue: Priorities };
        r.advance(IdleCheckMs + UpCheckMs);
        expect(r.shown()).toEqual(["ask", "ask"]);
    });
});

describe("Escape closes the bubble that is up", () => {
    it("closes on Escape and on no other key", () => {
        const closed: string[] = [];
        const onKey = escapeCloses(() => closed.push("closed"));
        onKey({ key: "a" });
        onKey({ key: "Enter" });
        expect(closed).toEqual([]);
        onKey({ key: "Escape" });
        expect(closed).toEqual(["closed"]);
    });

    it("listens to the document only while a bubble is up, and does not swallow the key", () => {
        const source = readFileSync(join(__dirname, "use-brokk-tip.ts"), "utf8");
        expect(source).toMatch(/document\.addEventListener\("keydown", onKey, true\)/);
        expect(source).toMatch(/document\.removeEventListener\("keydown", onKey, true\)/);
        expect(source).not.toMatch(/preventDefault|stopPropagation/);
    });
});
