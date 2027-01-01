// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The buttons of the conversation that go to the terminal (FR-CONV-008, #3171): "Show the terminal" in the list, and "Go to the
// terminal" of the message field and its cards. Each is a switch the developer makes, so each one pours.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComponent } from "../component-fixture";
import { NoFacts, NoGate } from "./composer/composer-model";
import { resetComposers, setComposerDeps, windowComposerDeps } from "./composer/composer-window";
import { ConversationHostView } from "./conversation-host";
import { emptyConversation } from "./conversation-model";
import { ConversationView } from "./conversation-view";
import { showConversation } from "./look-fixture";
import { LookPours } from "./look-pour";
import { LookStore } from "./look-store";
// Loaded with the file: the message field asks for it with the click.
import "./look-switch";

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("@/app/store/global", async () => {
    const unset = (await import("jotai")).atom(null);
    return {
        getBlockMetaKeyAtom: vi.fn(),
        getSettingsKeyAtom: () => unset,
        getBlockComponentModel: () => null,
        openLink: vi.fn(),
    };
});
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: () => null }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("./composer/composer-wire", () => ({ sendConversationMessage: vi.fn(), interruptAgent: vi.fn() }));
vi.mock("./composer/composer-browser-focus", () => ({ lastFocusedBrowser: () => "", watchBrowserFocus: vi.fn() }));
vi.mock("../agent-state-store", async () => {
    const { atom: makeAtom } = await import("jotai");
    const { EmptyAgentStates } = await import("../agent-state-model");
    const dataAtom = makeAtom(EmptyAgentStates);
    return { AgentStates: { getInstance: () => ({ dataAtom, blockAtom: () => makeAtom(null) }) } };
});

const Blk = "b1";
const Wait = { timeout: 30000 };

function pourTo(write: ReturnType<typeof vi.fn>) {
    expect(write.mock.calls).toEqual([[Blk, "terminal"]]);
    const pours = LookPours.getInstance();
    pours.effect = { playPour: vi.fn() };
    pours.deps = { ...pours.deps, reducedMotion: () => false };
    pours.changed(Blk, "terminal", true);
    return pours.pour(Blk);
}

beforeEach(() => {
    LookPours.resetInstance();
});

afterEach(() => {
    resetComposers();
    setComposerDeps(windowComposerDeps);
    LookPours.resetInstance();
    LookStore.resetInstance();
});

describe("a button of the conversation that goes to the terminal", () => {
    it("pours from the list's Show the terminal", async () => {
        const { write } = await showConversation(Blk, "claude");
        setComposerDeps(() => ({
            facts: atom(NoFacts),
            send: vi.fn(),
            interrupt: vi.fn(),
            now: () => 0,
            after: () => () => {},
            gotoTerminal: vi.fn(),
            ...NoGate,
        }));
        const host = runComponent(
            ConversationHostView,
            { blockId: Blk, state: emptyConversation("ready") },
            globalStore
        );
        host.one((el) => el.type === ConversationView).props.onShowTerminal();
        expect(pourTo(write)).toMatchObject({ to: "terminal" });
        host.unmount();
    });

    it("pours from the message field's Go to the terminal", async () => {
        const { write } = await showConversation(Blk, "claude");
        windowComposerDeps(Blk).gotoTerminal();
        await vi.waitFor(() => expect(write).toHaveBeenCalled(), Wait);
        expect(pourTo(write)).toMatchObject({ to: "terminal" });
    });
});
