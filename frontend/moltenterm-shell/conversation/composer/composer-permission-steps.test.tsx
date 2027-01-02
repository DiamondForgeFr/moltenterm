// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two steps of a request that is always asked, on the conversation's card (FR-CONV-003, #3221): the click or the key that
// opened the risk, and what follows it too soon, never says yes to it. Synthetic data only.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PermitRequestCard } from "../../companion/companion-permission";
import type { PermitRequest } from "../../companion/companion-permit-model";
import { PermitText, TextBox } from "../../companion/companion-permit-text";
import { findAll, runComponent } from "../../component-fixture";
import { SecondStepSettleMs, SettleMs } from "./composer-fresh";
import { ComposerFacts, ComposerModel } from "./composer-model";
import { PermissionSlot } from "./composer-permission";

vi.mock("react", async (original) => (await import("../../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../../component-fixture")).withAtoms(await original<object>()));

const risks = [{ code: "keepawake.risk.remove" }];
const sensitive: PermitRequest = {
    id: "one",
    blockid: "steps-block",
    tool: "Bash",
    toolinput: { command: "make one" },
    at: 1,
    state: "held",
    confirm: true,
    risks,
};

let clock = 0;

function open() {
    const request = atom(sensitive) as PrimitiveAtom<PermitRequest>;
    const answer = vi.fn(async () => ({ status: "answered" as const }));
    const facts: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: true, run: "claude|1|1" };
    const model = new ComposerModel("steps-block", {
        facts: atom(facts) as PrimitiveAtom<ComposerFacts>,
        send: (() => new Promise(() => {})) as never,
        interrupt: () => new Promise(() => {}),
        now: () => clock,
        after: () => () => {},
        gotoTerminal: () => {},
        request,
        answer,
        confirm: async () => ({ status: "opened", word: "word-1", risks }),
        watch: () => () => {},
    });
    const slot = runComponent(
        PermissionSlot,
        { model, request: sensitive, name: "Jules", now: clock, noTerminal: true },
        globalStore
    );
    const root = () => slot.one("composer-permission").props;
    const card = () => slot.one((e) => typeof e.props.onAnswer === "function").props;
    const event = (detail: number, repeat = false) => ({
        timeStamp: clock,
        detail,
        repeat,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    });
    // What the page does: the card's own look at the click first, then the control, unless the card stopped it.
    const click = async (what: "allow" | "onOpenRisk" | "onBack", detail: number) => {
        const e = event(detail);
        root().onClickCapture(e);
        if (e.stopPropagation.mock.calls.length > 0) {
            return;
        }
        if (what === "allow") {
            card().onAnswer("allow");
        } else {
            card()[what]();
        }
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }
        slot.tree();
    };
    return {
        answer,
        risk: () => card().risk as boolean,
        see: () => card().onSeen("text", true),
        press: async (what: "allow" | "onOpenRisk" | "onBack") => {
            root().onPointerDownCapture(event(1));
            await click(what, 1);
        },
        enter: async (what: "allow" | "onOpenRisk" | "onBack", repeat = false) => {
            root().onKeyDownCapture(event(0, repeat));
            await click(what, 0);
        },
    };
}

// The page's own report of what is on screen, which it gives once to each observer that is made.
class Ends {
    static made: Ends[] = [];
    constructor(private heard: (entries: unknown[]) => void) {
        Ends.made.push(this);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    // The marks of a box that no page drew are both null: one entry stands for the two.
    shown() {
        this.heard([{ target: null, isIntersecting: true, intersectionRatio: 1 }]);
    }
}

class Sizes {
    observe() {}
    disconnect() {}
}

describe("a card whose request changes under a text that stays the same", () => {
    beforeEach(() => {
        Ends.made = [];
        vi.stubGlobal("IntersectionObserver", Ends);
        vi.stubGlobal("ResizeObserver", Sizes);
    });
    afterEach(() => vi.unstubAllGlobals());

    const first: PermitRequest = { ...sensitive, confirm: undefined, risks: undefined };
    it.each<[string, PermitRequest]>([
        ["another request with the same text", { ...first, id: "two" }],
        ["the same request, always asked by now", sensitive],
        ["the same request with one more risk", { ...sensitive, risks: [...risks, { code: "keepawake.risk.opaque" }] }],
        ["another request with another text", { ...first, id: "two", toolinput: { command: "make two" } }],
    ])("has a new box for %s, and is allowed once its text was read", (_, next) => {
        const request = atom(first) as PrimitiveAtom<PermitRequest>;
        const model = new ComposerModel("steps-block", {
            facts: atom({ agent: "claude" } as ComposerFacts) as PrimitiveAtom<ComposerFacts>,
            send: (() => new Promise(() => {})) as never,
            interrupt: () => new Promise(() => {}),
            now: () => clock,
            after: () => () => {},
            gotoTerminal: () => {},
            request,
            answer: async () => ({ status: "answered" as const }),
            watch: () => () => {},
        });
        const slotProps = { model, request: first, name: "Jules", now: clock, noTerminal: true };
        const slot = runComponent(PermissionSlot, slotProps, globalStore);
        const card = () => slot.one((e) => e.type === PermitRequestCard).props as any;
        // As React does: an element with another key is another box, and the one before it is gone.
        const box = () => {
            const text = findAll(PermitRequestCard(card()), (e) => e.type === PermitText)[0];
            return PermitText(text.props as any);
        };
        const draw = (element: ReturnType<typeof box>) => {
            expect(element.type).toBe(TextBox);
            return runComponent(TextBox, element.props as any, globalStore);
        };
        const read = box();
        const former = draw(read);
        expect(card().read).toBe(null);
        const formerEnds = Ends.made.at(-1);
        formerEnds.shown();
        expect(card().read).toBe(true);
        globalStore.set(request, next);
        slotProps.request = next;
        expect(box().key).not.toBe(read.key);
        former.unmount();
        draw(box());
        expect(card().read).toBe(null);
        formerEnds.shown();
        expect(card().read).toBe(null);
        Ends.made.at(-1).shown();
        expect(card().read).toBe(true);
    });

    it("has a box of its own for each text, the agent's words and the unknown options too", () => {
        const draw = (id: string) => {
            const asked: PermitRequest = {
                ...first,
                id,
                toolinput: { command: "make one", dangerouslyDisableSandbox: true, justification: "why", other: "x" },
            };
            const progress = { of: "", seen: {}, word: "", sending: false };
            return findAll(
                PermitRequestCard({
                    request: asked,
                    t: (key: string) => key,
                    now: clock,
                    read: null,
                    onSeen: () => progress,
                    onOpenRisk: () => {},
                    onBack: () => {},
                    onAnswer: () => {},
                    onShowTerminal: () => {},
                } as any),
                (e) => e.type === PermitText
            ).map((e) => PermitText(e.props as any).key);
        };
        const keys = draw("one");
        expect(keys.length).toBeGreaterThan(1);
        draw("two").forEach((key, i) => expect(key).not.toBe(keys[i]));
    });
});

describe("a request that is always asked, on the conversation's card", () => {
    beforeEach(() => {
        clock = 10_000;
        vi.spyOn(performance, "now").mockImplementation(() => clock);
    });
    afterEach(() => vi.restoreAllMocks());

    it("is not allowed by the clicks that follow the one that opened the risk", async () => {
        const card = open();
        card.see();
        clock += SettleMs;
        await card.press("onOpenRisk");
        expect(card.risk()).toBe(true);
        for (const wait of [0, SettleMs, SecondStepSettleMs - SettleMs - 1]) {
            clock += wait;
            await card.press("allow");
            expect(card.answer).not.toHaveBeenCalled();
        }
        clock += 1;
        await card.press("allow");
        expect(card.answer).toHaveBeenCalledExactlyOnceWith(
            { id: "one", blockid: "steps-block" },
            "allow",
            undefined,
            "word-1"
        );
    });

    it("is not allowed by an Enter that is still held down", async () => {
        const card = open();
        card.see();
        clock += SettleMs;
        await card.enter("onOpenRisk");
        expect(card.risk()).toBe(true);
        for (let i = 0; i < 5; i++) {
            clock += SecondStepSettleMs;
            await card.enter("allow", true);
        }
        expect(card.answer).not.toHaveBeenCalled();
        await card.enter("allow");
        expect(card.answer).toHaveBeenCalledOnce();
    });

    it("goes back to the first step, where one click is not enough again", async () => {
        const card = open();
        card.see();
        clock += SettleMs;
        await card.press("onOpenRisk");
        clock += SecondStepSettleMs;
        await card.press("onBack");
        expect(card.risk()).toBe(false);
        clock += SecondStepSettleMs;
        await card.press("allow");
        expect(card.answer).not.toHaveBeenCalled();
    });
});
