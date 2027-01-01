// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A terminal under its conversation takes nothing (FR-CONV-001, #3068, R5): a key typed in the conversation reaches neither
// the terminal's key handler, which would scroll or switch what nobody sees, nor its shell, and what is typed in another
// terminal of a multi-input group is not sent to it. The terminals here are the real view model with a spy where the
// shell and the history are.

import { registerBlockComponentModel, unregisterBlockComponentModel } from "@/app/store/global";
import { TermViewModel } from "@/app/view/term/term-model";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchKeyToBlock } from "./look-keys";
import { runKey } from "./look-model";
import { LookStore } from "./look-store";

const m = vi.hoisted(() => ({
    sent: [] as string[],
}));

const registered = new Set<string>();

function register(blockId: string, viewModel: unknown) {
    registered.add(blockId);
    registerBlockComponentModel(blockId, { viewModel } as BlockComponentModel);
}

vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: {
        SetMetaCommand: vi.fn(),
        ControllerInputCommand: (_client: unknown, data: { blockid: string }) => m.sent.push(data.blockid),
    },
}));

type Terminal = { model: TermViewModel; scrolledToBottom: ReturnType<typeof vi.fn>; keys: ReturnType<typeof vi.fn> };

function terminal(blockId: string): Terminal {
    const scrolledToBottom = vi.fn();
    const model = Object.create(TermViewModel.prototype) as TermViewModel;
    Object.assign(model, {
        blockId,
        viewType: "term",
        isBasicTerm: () => true,
        termRef: { current: { terminal: { scrollToBottom: scrolledToBottom } } },
    });
    const keys = vi.spyOn(model, "keyDownHandler");
    register(blockId, model);
    return { model, scrolledToBottom, keys };
}

function key(k: string, shift = false): WaveKeyboardEvent {
    return {
        type: "keydown",
        key: k,
        code: k,
        shift,
        control: false,
        alt: false,
        meta: false,
        cmd: false,
        option: false,
    } as WaveKeyboardEvent;
}

// The terminal of each block is under its conversation, or not, as the test says.
function lookOf(covered: Record<string, boolean>) {
    const run = atom(runKey({ agent: "claude", started: 1, hooked: true }));
    const store = new LookStore(
        {
            call: async (_command, data: { blockid: string }) => ({ blockid: data.blockid, status: "available" }),
            subscribe: () => () => {},
            write: async () => {},
            subscribeClose: () => () => {},
        },
        {
            previewAtom: atom(true),
            openAsAtom: atom([] as string[]),
            chosenAtom: (blockId) => atom(covered[blockId] ? "conversation" : "terminal") as PrimitiveAtom<unknown>,
            connectionAtom: () => atom(""),
            runKeyAtom: () => run,
            activityAtom: () => atom(""),
        }
    );
    (LookStore as unknown as { instance: LookStore }).instance = store;
    return Promise.all(
        Object.keys(covered).map(async (blockId) => {
            store.watch(blockId);
            await vi.waitFor(() => expect(store.state(blockId).shown).toBe(true), { timeout: 30000 });
            await vi.waitFor(
                () => expect(store.state(blockId).displayed).toBe(covered[blockId] ? "conversation" : "terminal"),
                {
                    timeout: 30000,
                }
            );
        })
    );
}

beforeEach(() => {
    m.sent.length = 0;
});

afterEach(() => {
    LookStore.resetInstance();
    registered.forEach(unregisterBlockComponentModel);
    registered.clear();
});

describe("a key the window dispatches to the focused terminal", () => {
    it("reaches the terminal's key handler while the terminal is in front", async () => {
        const t = terminal("b1");
        await lookOf({ b1: false });
        expect(dispatchKeyToBlock("b1", key("End", true))).toBe(true);
        expect(t.keys).toHaveBeenCalledTimes(1);
        expect(t.scrolledToBottom).toHaveBeenCalledTimes(1);
    });

    it("reaches neither the key handler nor the shell while the conversation is in front, so that Page and Home/End move the list", async () => {
        const t = terminal("b1");
        const send = vi.spyOn(t.model, "sendDataToController");
        await lookOf({ b1: true });
        for (const [k, shift] of [
            ["End", true],
            ["Home", true],
            ["PageDown", true],
            ["PageUp", false],
            ["End", false],
            ["Home", false],
            ["Enter", false],
            ["a", false],
        ] as [string, boolean][]) {
            expect(dispatchKeyToBlock("b1", key(k, shift)), `${shift ? "Shift:" : ""}${k}`).toBe(false);
        }
        expect(t.keys).not.toHaveBeenCalled();
        expect(t.scrolledToBottom).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(m.sent).toEqual([]);
    });

    it("is for the terminal that is covered only: another one in front takes its keys", async () => {
        const covered = terminal("b1");
        const front = terminal("b2");
        await lookOf({ b1: true, b2: false });
        expect(dispatchKeyToBlock("b1", key("End", true))).toBe(false);
        expect(dispatchKeyToBlock("b2", key("End", true))).toBe(true);
        expect(covered.keys).not.toHaveBeenCalled();
        expect(front.keys).toHaveBeenCalledTimes(1);
    });

    it("leaves a block that is not a terminal to its own handler", async () => {
        const handler = vi.fn(() => true);
        register("web", { viewType: "web", keyDownHandler: handler });
        await lookOf({});
        expect(dispatchKeyToBlock("web", key("a"))).toBe(true);
        expect(handler).toHaveBeenCalledTimes(1);
    });
});

describe("what is typed in a terminal of a multi-input group", () => {
    it("is sent to the other terminals that show themselves, not to one the conversation covers", async () => {
        const source = terminal("b1");
        terminal("b2");
        terminal("b3");
        await lookOf({ b1: false, b2: true, b3: false });
        source.model.multiInputHandler("ls\n");
        expect(m.sent).toEqual(["b3"]);
    });

    // #3221: the agent's live screen takes keys in the conversation, and an answer given there is for that agent alone.
    it("is sent to no other terminal from one whose conversation is in front", async () => {
        const source = terminal("b1");
        terminal("b2");
        await lookOf({ b1: true, b2: false });
        source.model.multiInputHandler("1");
        expect(m.sent).toEqual([]);
    });

    it("is sent to the terminal again once its conversation is gone", async () => {
        const source = terminal("b1");
        terminal("b2");
        await lookOf({ b1: false, b2: false });
        source.model.multiInputHandler("ls\n");
        expect(m.sent).toEqual(["b2"]);
    });
});
