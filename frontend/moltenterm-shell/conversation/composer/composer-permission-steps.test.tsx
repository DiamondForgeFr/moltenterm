// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two steps of a request that is always asked, on the conversation's card (FR-CONV-003, #3221): the click or the key that
// opened the risk, and what follows it too soon, never says yes to it. Synthetic data only.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PermitRequest } from "../../companion/companion-permit-model";
import { runComponent } from "../../component-fixture";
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
