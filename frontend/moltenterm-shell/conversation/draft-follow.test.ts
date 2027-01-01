// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The draft goes with the display (#3197): each change of a terminal's look tells wavesrv which side is in front, after what the
// message field holds, whoever made the change, and the look waits for none of it. On the app's own layer, look store and message
// field, over calls that stay in the test.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComponent } from "../component-fixture";
import { NoFacts, NoGate } from "./composer/composer-model";
import { composerOf, resetComposers, setComposerDeps, windowComposerDeps } from "./composer/composer-window";
import type { SharedEdit, SharedView } from "./composer/shared-draft";
import { forgetKept } from "./conversation-kept";
import { ConversationLayer } from "./conversation-layer";
import { showConversation } from "./look-fixture";
import { LookPours } from "./look-pour";
import { LookStore } from "./look-store";

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("@/app/store/global", () => ({
    getBlockMetaKeyAtom: vi.fn(),
    getSettingsKeyAtom: vi.fn(),
    getBlockComponentModel: () => null,
    openLink: vi.fn(),
}));
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: () => null }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../agent-state-store", () => ({ AgentStates: { getInstance: () => ({ blockAtom: () => null }) } }));
vi.mock("../companion/companion-open", () => ({ findCompanionBlock: vi.fn(), toggleCompanion: vi.fn() }));
vi.mock("../tab-activity-model", () => ({ isShowing: () => false }));
vi.mock("../view360/offcarpet-model", async () => {
    const { atom: makeAtom } = await import("jotai");
    const activityAtom = makeAtom("");
    return { panelActivityAtom: () => activityAtom };
});
vi.mock("./composer/composer-browser-focus", () => ({ lastFocusedBrowser: () => "", watchBrowserFocus: vi.fn() }));

const Blk = "follow1";
const Wait = { timeout: 30000 };

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
    resetComposers();
    forgetKept(Blk);
    setComposerDeps(windowComposerDeps);
    LookPours.resetInstance();
    LookStore.resetInstance();
});

// The calls of the draft, in their order. An answer that never comes is one the look must not wait for.
function shareDraft(answer: (edit: SharedEdit) => Promise<SharedView>) {
    const asked: string[] = [];
    setComposerDeps(() => ({
        facts: atom(NoFacts),
        send: vi.fn(),
        interrupt: vi.fn(),
        now: () => 0,
        after: () => () => {},
        gotoTerminal: vi.fn(),
        ...NoGate,
        draft: {
            ask: (edit, shows) => {
                asked.push(`${edit?.now.text ?? ""}>${shows ?? ""}`);
                return answer(edit);
            },
            follow: () => () => {},
        },
    }));
    return asked;
}

describe("the draft of a terminal whose look changes", () => {
    it("is read where the conversation is in front already, then goes with each switch, after what the field holds", async () => {
        const { chosen } = await showConversation(Blk, "claude");
        let held = "";
        const asked = shareDraft(async (edit) => {
            held = edit?.now.text ?? held;
            return { text: held, rev: 1 };
        });
        const layer = runComponent(ConversationLayer, { blockId: Blk }, globalStore);
        await vi.waitFor(() => expect(asked.at(-1)).toBe(">conversation"), Wait);
        composerOf(Blk).edit("not sent yet");
        globalStore.set(chosen, "terminal");
        await vi.waitFor(() => expect(asked.at(-1)).toBe("not sent yet>terminal"), Wait);
        const before = asked.length;
        globalStore.set(chosen, "conversation");
        await vi.waitFor(() => expect(asked.slice(before)).toEqual([">conversation"]), Wait);
        layer.unmount();
    });

    it("never holds the look back, whether the answer is long to come or never does", async () => {
        const { store, chosen } = await showConversation(Blk, "claude");
        const asked = shareDraft(() => new Promise(() => {}));
        const layer = runComponent(ConversationLayer, { blockId: Blk }, globalStore);
        globalStore.set(chosen, "terminal");
        expect(store.state(Blk).displayed).toBe("terminal");
        globalStore.set(chosen, "conversation");
        expect(store.state(Blk).displayed).toBe("conversation");
        await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), Wait);
        layer.unmount();
    });

    it("leaves the look alone when the message field cannot be made", async () => {
        const { store, chosen } = await showConversation(Blk, "claude");
        setComposerDeps(() => {
            throw new Error("no field");
        });
        const layer = runComponent(ConversationLayer, { blockId: Blk }, globalStore);
        globalStore.set(chosen, "terminal");
        expect(store.state(Blk).displayed).toBe("terminal");
        await vi.waitFor(() => expect(vi.mocked(console.error)).toHaveBeenCalled(), Wait);
        layer.unmount();
    });
});
