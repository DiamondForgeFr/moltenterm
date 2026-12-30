// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What follows a choice made under an agent's bar (FR-CONV-001, #3159), on the real menu, the real runner and the real store
// of the looks: a command the agent took, a refusal, the confirmation of an unsent draft. What the CLI opens in its own
// terminal is never left behind the conversation, whichever button led there, and the keyboard is never left on the bar.
// Only wavesrv, the layout and the focus are stand-ins.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStateInfo } from "../agent-state-model";
import {
    type AgentInputInfo,
    AgentInputInfoCommand,
    type AgentInputRequest,
    type AgentInputResult,
} from "../command-panel/agent-commands";
import { AgentInputs } from "../command-panel/agent-input-store";
import { type RunningComponent, runComponent, textOf } from "../component-fixture";
import { type ShownConversation, showConversation } from "../conversation/look-fixture";
import { takePendingFocus } from "../conversation/look-focus";
import { LookPours } from "../conversation/look-pour";
import { LookStore } from "../conversation/look-store";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { AgentModelMenu } from "./agent-model-menu";

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));

const m = vi.hoisted(() => ({
    refocusNode: vi.fn(),
    giveFocus: vi.fn(),
    call: vi.fn(),
    layout: null as { focusedNode: unknown },
}));

vi.mock("@/app/store/global", async (original) => ({
    ...(await original<object>()),
    refocusNode: m.refocusNode,
    getBlockComponentModel: () => ({ viewModel: { giveFocus: m.giveFocus } }),
}));
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: () => m.layout }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: m.call } }));

setTestMatrix();

const Blk = "b1";
const Wait = { timeout: 30000 };

const jules: AgentStateInfo = {
    blockid: Blk,
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    version: 1,
    model: "claude-opus-5-6",
    modelname: "Opus 5.6",
    effort: "high",
};
const alma: AgentStateInfo = {
    ...jules,
    agent: "codex",
    agentname: "Codex",
    firstname: "Alma",
    model: "gpt-6.1",
    modelname: "",
};
const claudeTakes: AgentInputInfo = {
    blockid: Blk,
    models: [{ id: "sonnet", label: "Sonnet (latest)" }],
    efforts: ["low", "high"],
};
const codexTakes: AgentInputInfo = { blockid: Blk, efforts: ["low", "high"] };

const sent: AgentInputResult = { result: "sent", message: "" };
const refused = (reason: AgentInputResult["reason"], message: string): AgentInputResult => ({
    result: "refused",
    reason,
    message,
});

let menu: RunningComponent;
let requests: AgentInputRequest[];

// The menu open on what the agent takes; wavesrv gives these answers, in order.
async function openMenu(agent: AgentStateInfo, takes: AgentInputInfo, answers: AgentInputResult[]) {
    m.call.mockImplementation(async (command: string, data: AgentInputRequest) => {
        if (command === AgentInputInfoCommand) {
            return takes;
        }
        requests.push(data);
        return answers.shift();
    });
    const onClose = vi.fn();
    menu = runComponent(AgentModelMenu, { blockId: Blk, agent, anchor: null as Element, onClose }, globalStore);
    await vi.waitFor(() => expect(menu.tree()).not.toBeNull(), Wait);
    const isButton = (label: string) => (el: { type: unknown; props: object }) =>
        el.type === MoltenButton && textOf(el) === label;
    const message = () =>
        menu
            .all((el) => el.type === Callout)
            .map(textOf)
            .join("");
    return {
        onClose,
        choose: (id: string) => menu.one(`agent-choice-${id}`).props.onClick(),
        // A button of the line that says why nothing was typed.
        press: (label: string) => menu.one(isButton(label)).props.onClick(),
        message,
        says: (text: string) => vi.waitFor(() => expect(message()).toContain(text), Wait),
        // The keyboard is given to the panel a moment after the menu closed.
        closed: async () => {
            await vi.waitFor(() => expect(m.refocusNode).toHaveBeenCalledWith(Blk), Wait);
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(m.refocusNode.mock.invocationCallOrder[0]);
        },
        stays: () => {
            expect(onClose).not.toHaveBeenCalled();
            expect(m.refocusNode).not.toHaveBeenCalled();
        },
    };
}

function terminalComesForward(shown: ShownConversation) {
    expect(shown.write.mock.calls).toEqual([[Blk, "terminal"]]);
    expect(takePendingFocus(Blk, "terminal")).toBe(true);
    // Every way there is a press of the developer, so the change pours (#3171).
    expect(LookPours.getInstance().asked.get(Blk)).toEqual({ look: "terminal" });
}

beforeEach(() => {
    requests = [];
    vi.clearAllMocks();
    (AgentInputs as unknown as { instance: AgentInputs }).instance = null;
    m.layout = { focusedNode: atom({ data: { blockId: Blk } }) };
});

afterEach(() => {
    menu?.unmount();
    menu = null;
    LookPours.resetInstance();
    LookStore.resetInstance();
});

describe("a model or a level the agent takes as a command", () => {
    it("closes the menu, gives the keyboard back to the panel and leaves the conversation in front", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(jules, claudeTakes, [sent]);
        f.choose("model:sonnet");
        await f.closed();
        expect(requests).toMatchObject([{ blockid: Blk, agent: "claude", action: "model", model: "sonnet" }]);
        expect(shown.write).not.toHaveBeenCalled();
    });

    it("leaves the conversation in front too once an unsent draft was cleared for it", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(jules, claudeTakes, [refused("draft", "A draft waits in the prompt."), sent]);
        f.choose("model:sonnet");
        await f.says("A draft waits in the prompt.");
        f.press("Clear and send");
        await f.closed();
        expect(requests[1]).toMatchObject({ action: "model", model: "sonnet", confirmeddraft: true });
        expect(shown.write).not.toHaveBeenCalled();
    });
});

describe("the agent's own list, which opens in its terminal", () => {
    it("comes in front of the conversation with the row that opens it", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(alma, codexTakes, [sent]);
        f.choose("model:picker");
        await f.closed();
        expect(requests).toMatchObject([{ agent: "codex", action: "model" }]);
        expect(requests[0].model).toBeUndefined();
        terminalComesForward(shown);
    });

    it("comes in front with the button that clears the draft first, and not before it", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(alma, codexTakes, [refused("draft", "A draft waits in the prompt."), sent]);
        f.choose("model:picker");
        await f.says("A draft waits in the prompt.");
        expect(shown.write).not.toHaveBeenCalled();
        f.press("Clear and send");
        await f.closed();
        expect(requests[1]).toMatchObject({ action: "model", confirmeddraft: true });
        terminalComesForward(shown);
    });

    it("comes in front with the way out of a level that cannot be set", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(alma, codexTakes, [refused("effortunknown", "Its level is not known yet."), sent]);
        f.choose("effort:low");
        await f.says("Its level is not known yet.");
        f.press("Open /model");
        await f.closed();
        expect(requests.map((r) => r.action)).toEqual(["effort", "model"]);
        terminalComesForward(shown);
    });

    it("changes no look when the terminal is in front already", async () => {
        const shown = await showConversation(Blk, "claude");
        globalStore.set(shown.chosen, "terminal");
        const f = await openMenu(alma, codexTakes, [sent]);
        f.choose("model:picker");
        await f.closed();
        expect(shown.write).not.toHaveBeenCalled();
    });
});

describe("a refusal", () => {
    it("is said in the menu with what to do, and brings no terminal in front", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(alma, codexTakes, [refused("working", "Codex is working."), sent]);
        f.choose("model:picker");
        await f.says("Codex is working.");
        f.stays();
        f.press("Interrupt");
        await f.closed();
        expect(requests.map((r) => r.action)).toEqual(["model", "interrupt"]);
        expect(shown.write).not.toHaveBeenCalled();
    });

    it("goes away with Cancel, the menu still there and nothing sent", async () => {
        await showConversation(Blk, "claude");
        const f = await openMenu(jules, claudeTakes, [refused("draft", "A draft waits in the prompt.")]);
        f.choose("model:sonnet");
        await f.says("A draft waits in the prompt.");
        f.press("Cancel");
        await vi.waitFor(() => expect(f.message()).toBe(""), Wait);
        f.stays();
        expect(requests).toHaveLength(1);
    });

    it("leads to the question behind the conversation, in the terminal", async () => {
        const shown = await showConversation(Blk, "claude");
        const f = await openMenu(jules, claudeTakes, [refused("waiting", "Claude Code waits for your answer.")]);
        f.choose("model:sonnet");
        await f.says("Claude Code waits for your answer.");
        f.press("Go to the question");
        await f.closed();
        terminalComesForward(shown);
    });

    it("leads to the question with the terminal in front already: the keyboard goes there, not to the bar", async () => {
        const f = await openMenu(jules, claudeTakes, [refused("waiting", "Claude Code waits for your answer.")]);
        f.choose("model:sonnet");
        await f.says("Claude Code waits for your answer.");
        f.press("Go to the question");
        await f.closed();
        expect(requests).toHaveLength(1);
    });
});
