// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({ call: vi.fn(), subscribe: vi.fn() }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: Mocks.call } }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: Mocks.subscribe }));

import { AgentInputCommand, AgentInputRoute, InterruptAction } from "../../command-panel/agent-commands";
import {
    askConversationDraft,
    followConversationDraft,
    interruptAgent,
    readConversationImage,
    sendConversationMessage,
    tellConversationList,
    tellConversationPrompt,
} from "./composer-wire";

describe("the stop of the conversation (#3071)", () => {
    beforeEach(() => {
        Mocks.call.mockReset();
        Mocks.call.mockResolvedValue({ result: "sent", message: "" });
    });

    it("says it comes from the conversation, so that wavesrv types it only for an agent the view writes to", async () => {
        await interruptAgent("b1", "codex");
        expect(Mocks.call).toHaveBeenCalledTimes(1);
        const [command, request] = Mocks.call.mock.calls[0];
        expect(command).toBe(AgentInputCommand);
        expect(request).toEqual({ blockid: "b1", agent: "codex", action: InterruptAction, fromconversation: true });
    });
});

// The names and the fields are those TestRouteOfADraft asks wavesrv for (pkg/molten/termupdate/route_test.go).
describe("the terminal's draft (#3197)", () => {
    const edit = { client: "w1", seq: 2, heard: 1, was: { text: "" }, now: { text: "hello" } };

    beforeEach(() => {
        Mocks.call.mockReset();
        Mocks.call.mockResolvedValue({});
        Mocks.subscribe.mockReset();
    });

    it("is changed, and told of the switch, by one call of its terminal", async () => {
        await askConversationDraft("b1", edit, "terminal");
        await askConversationDraft("b1", undefined, null);
        await askConversationDraft("b1", undefined, null, "aa");
        const asked = Mocks.call.mock.calls.map(([command, request, opts]) => [command, request, opts.route]);
        expect(JSON.parse(JSON.stringify(asked))).toEqual([
            ["moltenconvdraft", { blockid: "b1", edit, shows: "terminal" }, AgentInputRoute],
            ["moltenconvdraft", { blockid: "b1" }, AgentInputRoute],
            ["moltenconvdraft", { blockid: "b1", retry: "aa" }, AgentInputRoute],
        ]);
    });

    it("goes with the message that leaves it", async () => {
        await sendConversationMessage({ blockid: "b1", agent: "claude", text: "hello", draft: edit });
        expect(Mocks.call.mock.calls[0][1]).toMatchObject({ blockid: "b1", text: "hello", draft: edit });
    });

    it("gives the bytes of an image by its id, never by a path", async () => {
        await readConversationImage("b1", "aa");
        expect(Mocks.call.mock.calls[0].slice(0, 2)).toEqual(["moltenconvimageread", { blockid: "b1", id: "aa" }]);
    });

    it("is heard of by its number alone, whatever the event holds", () => {
        const heard: number[] = [];
        followConversationDraft("b1", (rev) => heard.push(rev));
        const [{ eventType, scope, handler }] = Mocks.subscribe.mock.calls[0];
        expect([eventType, scope]).toEqual(["molten:conversationdraft", "block:b1"]);
        handler({ data: { blockid: "b1", rev: 7 } });
        handler({ data: { rev: "no number" } });
        handler({});
        expect(heard).toEqual([7, 0, 0]);
    });
});

describe("the prompt that is back on the screen (#3221)", () => {
    beforeEach(() => {
        Mocks.call.mockReset();
        Mocks.call.mockResolvedValue({});
    });

    // The name and the fields of pkg/molten/termupdate/promptseen.go.
    it("says where the keyboard is in the list of background agents (#3212)", async () => {
        await tellConversationList("b1", "", { row: 1, rows: 3 });
        await tellConversationList("b1", "list:1:2:3", { left: true });
        const asked = Mocks.call.mock.calls.map(([command, request]) => [command, request]);
        expect(JSON.parse(JSON.stringify(asked))).toEqual([
            ["moltenconvprompt", { blockid: "b1", list: { row: 1, rows: 3 } }],
            ["moltenconvprompt", { blockid: "b1", mark: "list:1:2:3", list: { left: true } }],
        ]);
    });

    it("goes to wavesrv with the mark it gave, if it gave one", async () => {
        await tellConversationPrompt("b1", "", false);
        await tellConversationPrompt("b1", "1:2:3", true);
        const asked = Mocks.call.mock.calls.map(([command, request, opts]) => [command, request, opts.route]);
        expect(JSON.parse(JSON.stringify(asked))).toEqual([
            ["moltenconvprompt", { blockid: "b1" }, AgentInputRoute],
            ["moltenconvprompt", { blockid: "b1", mark: "1:2:3", empty: true }, AgentInputRoute],
        ]);
    });
});
