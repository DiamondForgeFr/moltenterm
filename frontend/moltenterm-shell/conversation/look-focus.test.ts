// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the keyboard goes when a terminal changes look (FR-CONV-001, #3068): to the side that comes in front, while the
// developer stays in the block, and when the side that goes behind held it; nowhere for a developer who moved elsewhere.
// A keyboard that was nowhere in the block is not given one.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    conversationInFront,
    focusConversation,
    focusLook,
    handOverFocus,
    registerConversationFocus,
    takePendingFocus,
} from "./look-focus";
import { runKey } from "./look-model";
import { LookStore } from "./look-store";

const m = vi.hoisted(() => ({
    giveFocus: vi.fn(),
    layout: null as { focusedNode: unknown },
}));

vi.mock("@/app/store/global", () => ({
    getBlockMetaKeyAtom: vi.fn(),
    getSettingsKeyAtom: vi.fn(),
    getBlockComponentModel: () => ({ viewModel: { giveFocus: m.giveFocus } }),
}));
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: () => m.layout }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../agent-state-store", () => ({ AgentStates: { getInstance: () => ({ blockAtom: () => null }) } }));

const Blk = "b1";
const Other = "b2";

type Fixture = {
    store: LookStore;
    chosen: PrimitiveAtom<unknown>;
    focused: PrimitiveAtom<{ data: { blockId: string } }>;
};

// A terminal whose conversation is ready: wanted, and wavesrv says its session is there.
async function makeFixture(): Promise<Fixture> {
    const chosen = atom("conversation" as unknown) as PrimitiveAtom<unknown>;
    const run = atom(runKey({ agent: "claude", started: 1, hooked: true }));
    const store = new LookStore(
        {
            call: async () => ({ blockid: Blk, status: "available" }),
            subscribe: () => () => {},
            write: async () => {},
            subscribeClose: () => () => {},
        },
        {
            previewAtom: atom(true),
            openAsAtom: atom([] as string[]),
            chosenAtom: () => chosen,
            connectionAtom: () => atom(""),
            runKeyAtom: () => run,
            activityAtom: () => atom(""),
        }
    );
    (LookStore as unknown as { instance: LookStore }).instance = store;
    const focused = atom({ data: { blockId: Blk } }) as PrimitiveAtom<{ data: { blockId: string } }>;
    m.layout = { focusedNode: focused };
    store.watch(Blk);
    await vi.waitFor(() => expect(store.state(Blk).displayed).toBe("conversation"), { timeout: 30000 });
    return { store, chosen, focused };
}

beforeEach(() => {
    m.giveFocus.mockClear();
    m.layout = null;
});

afterEach(() => {
    LookStore.resetInstance();
});

describe("where the keyboard goes after the developer chose a look", () => {
    it("goes at once to the look that is in front already", async () => {
        await makeFixture();
        focusLook(Blk, "conversation");
        expect(m.giveFocus).toHaveBeenCalledTimes(1);
    });

    it("goes to the look that comes in front, once, while the developer stays in the block", async () => {
        await makeFixture();
        focusLook(Blk, "terminal");
        expect(m.giveFocus).not.toHaveBeenCalled();
        expect(takePendingFocus(Blk, "conversation")).toBe(false);
        focusLook(Blk, "terminal");
        expect(takePendingFocus(Blk, "terminal")).toBe(true);
        expect(takePendingFocus(Blk, "terminal")).toBe(false);
    });

    it("is dropped for a developer who moved to another block since the choice", async () => {
        const f = await makeFixture();
        focusLook(Blk, "terminal");
        globalStore.set(f.focused, { data: { blockId: Other } });
        globalStore.set(f.focused, { data: { blockId: Blk } });
        expect(takePendingFocus(Blk, "terminal")).toBe(false);
    });

    it("is not honoured when the block is not the focused one by the time the look changes", async () => {
        const f = await makeFixture();
        focusLook(Blk, "terminal");
        m.layout = { focusedNode: atom({ data: { blockId: Other } }) };
        expect(takePendingFocus(Blk, "terminal")).toBe(false);
        expect(f.store.state(Blk).displayed).toBe("conversation");
    });

    it("is the last choice: a second choice replaces the first", async () => {
        await makeFixture();
        focusLook(Blk, "terminal");
        focusLook(Blk, "conversation");
        expect(m.giveFocus).toHaveBeenCalledTimes(1);
        expect(takePendingFocus(Blk, "terminal")).toBe(false);
    });
});

describe("where the keyboard goes when the side that goes behind held it", () => {
    const conversation = (holds: boolean) => {
        const focus = vi.fn(() => true);
        const stop = registerConversationFocus(Blk, { focus, holdsFocus: () => holds });
        return { focus, stop };
    };

    it("goes to the terminal when the conversation was in front with the keyboard and goes behind", async () => {
        await makeFixture();
        const side = conversation(true);
        handOverFocus(Blk, "conversation", "terminal");
        expect(takePendingFocus(Blk, "terminal")).toBe(true);
        side.stop();
    });

    it("is given to nothing when the conversation did not hold the keyboard", async () => {
        await makeFixture();
        const side = conversation(false);
        handOverFocus(Blk, "conversation", "terminal");
        expect(takePendingFocus(Blk, "terminal")).toBe(false);
        side.stop();
    });

    it("goes to the conversation when the terminal held the keyboard and goes behind", async () => {
        const f = await makeFixture();
        f.store.setKeyboard(Blk, true);
        handOverFocus(Blk, "terminal", "conversation");
        expect(takePendingFocus(Blk, "conversation")).toBe(true);
        f.store.setKeyboard(Blk, false);
        handOverFocus(Blk, "terminal", "conversation");
        expect(takePendingFocus(Blk, "conversation")).toBe(false);
    });

    it("changes nothing when the look did not change", async () => {
        const f = await makeFixture();
        f.store.setKeyboard(Blk, true);
        handOverFocus(Blk, "terminal", "terminal");
        expect(takePendingFocus(Blk, "terminal")).toBe(false);
    });
});

describe("the conversation in front takes the keyboard of its terminal", () => {
    it("focuses the conversation, never the terminal, and says so even before it could take the focus", async () => {
        await makeFixture();
        expect(conversationInFront(Blk)).toBe(true);
        expect(focusConversation(Blk)).toBe(true);
        const focus = vi.fn(() => true);
        const stop = registerConversationFocus(Blk, { focus, holdsFocus: () => false });
        expect(focusConversation(Blk)).toBe(true);
        expect(focus).toHaveBeenCalledTimes(1);
        stop();
        expect(focusConversation("another")).toBe(false);
    });
});
