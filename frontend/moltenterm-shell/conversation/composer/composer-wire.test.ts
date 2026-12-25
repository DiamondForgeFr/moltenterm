// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: Mocks.call } }));

import { AgentInputCommand, InterruptAction } from "../../command-panel/agent-commands";
import { interruptAgent } from "./composer-wire";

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
