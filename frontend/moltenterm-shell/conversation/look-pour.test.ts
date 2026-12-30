// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which changes of look pour (FR-CONV-008, #3171, AC-4, AC-5, AC-7): the ones the developer makes on a panel that shows,
// without reduced motion and once the effect is loaded, and only when the choice is saved. Every other change is made at once.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showConversation } from "./look-fixture";
import { showTerminalOf } from "./look-focus";
import { toggleFocusedLook } from "./look-keys";
import { groundLook, leavingLook, LookPours, PourEffect } from "./look-pour";
import { LookStore } from "./look-store";
import { chooseOnSwitch } from "./look-switch";

vi.mock("@/app/store/global", () => ({
    getBlockMetaKeyAtom: vi.fn(),
    getSettingsKeyAtom: vi.fn(),
    getBlockComponentModel: () => null,
}));
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: () => null }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../agent-state-store", () => ({ AgentStates: { getInstance: () => ({ blockAtom: () => null }) } }));

const Blk = "b1";
const effect: PourEffect = { playPour: vi.fn() };

function makePours({ reduced = false, load = async () => effect } = {}) {
    const quiet: (() => void)[] = [];
    const pours = new LookPours({ load, reducedMotion: () => reduced, whenQuiet: (fn) => quiet.push(fn) });
    (LookPours as unknown as { instance: LookPours }).instance = pours;
    return { pours, quiet };
}

function readyPours(options = {}) {
    const { pours } = makePours(options);
    pours.effect = effect;
    return pours;
}

beforeEach(async () => {
    await showConversation(Blk, "claude");
});

afterEach(() => {
    LookPours.resetInstance();
    LookStore.resetInstance();
});

describe("a change of look that pours", () => {
    it("is the one made on the switch, from the pointer or from its keys", () => {
        const pours = readyPours();
        for (const byKeys of [false, true]) {
            chooseOnSwitch(Blk, "terminal", byKeys);
            pours.changed(Blk, "terminal", true);
            expect(pours.pour(Blk)).toMatchObject({ to: "terminal", poured: false });
            pours.end(Blk);
        }
    });

    it("is the one made by the shortcut, which the command runs too", () => {
        const pours = readyPours();
        expect(toggleFocusedLook(Blk)).toBe(true);
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toMatchObject({ to: "terminal" });
    });

    it("is the one a button that goes to the terminal makes", () => {
        const pours = readyPours();
        showTerminalOf(Blk, "developer");
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toMatchObject({ to: "terminal" });
    });

    it("is the last gesture's, even when an earlier one fails to be saved after it", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const pours = readyPours();
        let fail: (e: Error) => void;
        const failing = pours.choose(Blk, "terminal", { choose: () => new Promise((_, reject) => (fail = reject)) });
        pours.ask(Blk, "terminal");
        fail(new Error("no"));
        await failing;
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toMatchObject({ to: "terminal" });
        log.mockRestore();
    });

    it("starts another pour when it comes during one, which the first can no longer end", () => {
        const pours = readyPours();
        pours.ask(Blk, "terminal");
        pours.changed(Blk, "terminal", true);
        const first = pours.pour(Blk);
        pours.poured(Blk, first.id);
        pours.asked.set(Blk, { look: "conversation" });
        pours.changed(Blk, "conversation", true);
        const second = pours.pour(Blk);
        expect(second).toMatchObject({ to: "conversation", poured: false });
        expect(second.id).not.toBe(first.id);
        pours.poured(Blk, first.id);
        pours.end(Blk, first.id);
        expect(pours.pour(Blk)).toEqual(second);
        pours.end(Blk, second.id);
        expect(pours.pour(Blk)).toBeNull();
    });
});

describe("a change of look that is made at once", () => {
    it("is one nobody asked for", () => {
        const pours = readyPours();
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toBeNull();
    });

    it("is MoltenTerm uncovering the terminal, even just after a gesture", () => {
        const pours = readyPours();
        pours.ask(Blk, "terminal");
        showTerminalOf(Blk, "moltenterm");
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toBeNull();
    });

    it("is one that comes after a choice that was not saved, from any of the gestures", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const gestures = [
            () => chooseOnSwitch(Blk, "terminal", false),
            () => void toggleFocusedLook(Blk),
            () => showTerminalOf(Blk, "developer"),
        ];
        for (const gesture of gestures) {
            const pours = readyPours();
            LookStore.getInstance().deps.write = () => Promise.reject(new Error("no"));
            gesture();
            expect(pours.asked.size).toBe(1);
            await vi.waitFor(() => expect(pours.asked.size).toBe(0), { timeout: 30000 });
            pours.changed(Blk, "terminal", true);
            expect(pours.pour(Blk)).toBeNull();
        }
        log.mockRestore();
    });

    it("is one on a panel that is not on screen, with reduced motion, or before the effect is loaded", () => {
        const change = (pours: LookPours, showing: boolean) => {
            pours.ask(Blk, "terminal");
            pours.changed(Blk, "terminal", showing);
            return pours.pour(Blk);
        };
        expect(change(readyPours(), false)).toBeNull();
        expect(change(readyPours({ reduced: true }), true)).toBeNull();
        expect(change(makePours().pours, true)).toBeNull();
        expect(change(readyPours(), true)).not.toBeNull();
    });

    it("is one that comes after the gesture was given up, or that undoes the gesture", () => {
        const pours = readyPours();
        pours.ask(Blk, "terminal");
        pours.forgetAsk(Blk);
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toBeNull();
        pours.ask(Blk, "terminal");
        pours.ask(Blk, "conversation");
        pours.changed(Blk, "terminal", true);
        expect(pours.pour(Blk)).toBeNull();
    });

    it("ends the pour that plays", () => {
        const pours = readyPours();
        pours.ask(Blk, "terminal");
        pours.changed(Blk, "terminal", true);
        pours.changed(Blk, "conversation", true);
        expect(pours.pour(Blk)).toBeNull();
    });
});

describe("a terminal whose view goes away", () => {
    it("leaves no pour and no gesture, and touches no other terminal", () => {
        const pours = readyPours();
        for (const id of [Blk, "b2"]) {
            pours.asked.set(id, { look: "terminal" });
            pours.changed(id, "terminal", true);
        }
        pours.asked.set(Blk, { look: "conversation" });
        pours.forget(Blk);
        expect(pours.pour(Blk)).toBeNull();
        expect(pours.asked.size).toBe(0);
        expect(pours.pour("b2")).not.toBeNull();
    });
});

describe("the code of the effect", () => {
    it("loads once, at a quiet moment", async () => {
        const load = vi.fn(async () => effect);
        const { pours, quiet } = makePours({ load });
        expect(quiet).toHaveLength(0);
        pours.prepare();
        pours.prepare();
        expect(quiet).toHaveLength(1);
        expect(load).not.toHaveBeenCalled();
        quiet[0]();
        await vi.waitFor(() => expect(pours.effect).toBe(effect), { timeout: 30000 });
        pours.prepare();
        expect(quiet).toHaveLength(1);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it("is asked again the next time when it did not load", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const { pours, quiet } = makePours({ load: () => Promise.reject(new Error("no")) });
        pours.prepare();
        quiet[0]();
        await vi.waitFor(() => expect(pours.preparing).toBe(false), { timeout: 30000 });
        pours.prepare();
        expect(quiet).toHaveLength(2);
        log.mockRestore();
    });
});

describe("what the panel draws while both views show", () => {
    it("has one view that leaves until the lava has poured", () => {
        expect(leavingLook(null)).toBeNull();
        expect(leavingLook({ id: 1, to: "conversation", poured: false })).toBe("terminal");
        expect(leavingLook({ id: 1, to: "terminal", poured: false })).toBe("conversation");
        expect(leavingLook({ id: 1, to: "terminal", poured: true })).toBeNull();
    });

    it("keeps the conversation's ground, so that a dark terminal does not turn the conversation that leaves dark", () => {
        expect(groundLook("terminal", { id: 1, to: "terminal", poured: false })).toBe("conversation");
        expect(groundLook("terminal", { id: 1, to: "terminal", poured: true })).toBe("terminal");
        expect(groundLook("terminal", null)).toBe("terminal");
        expect(groundLook("conversation", null)).toBe("conversation");
    });
});
