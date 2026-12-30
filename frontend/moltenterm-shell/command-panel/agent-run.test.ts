// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The command panel's model row over a conversation (#3159): the list the CLI opens in its own terminal comes in front, from
// the row, from the question about an unsent draft and from the way out of a level that cannot be set. A model named in the
// command, and a refusal, change no look.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentInputRequest, AgentInputResult } from "./agent-commands";
import { agentHandlers } from "./agent-run";
import type { PanelActionResult, PanelFeedback } from "./panel-types";

const m = vi.hoisted(() => ({ showTerminalOf: vi.fn(), send: vi.fn() }));

vi.mock("../conversation/look-focus", () => ({ showTerminalOf: m.showTerminalOf }));
vi.mock("./agent-input-store", () => ({ AgentInputs: { getInstance: () => ({ send: m.send }) } }));

const Blk = "b1";
const sent: AgentInputResult = { result: "sent", message: "" };
const refused = (reason: AgentInputResult["reason"]): AgentInputResult => ({
    result: "refused",
    reason,
    message: "refused",
});

function answering(...answers: AgentInputResult[]) {
    const requests: AgentInputRequest[] = [];
    m.send.mockImplementation(async (req: AgentInputRequest) => {
        requests.push(req);
        return answers.shift();
    });
    return { requests, handlers: agentHandlers({ blockId: Blk, agent: "codex" }) };
}

const press = (feedback: PanelActionResult, id: string) =>
    (feedback as PanelFeedback).actions.find((action) => action.id === id).run();

beforeEach(() => {
    vi.clearAllMocks();
});

describe("the CLI's own list of models, over a conversation", () => {
    it("comes in front once the command is typed", async () => {
        const f = answering(sent);
        expect(await f.handlers.run("model")).toBe("close");
        expect(m.showTerminalOf.mock.calls).toEqual([[Blk, "developer"]]);
    });

    it("comes in front with the draft cleared for it, and not while the question is asked", async () => {
        const f = answering(refused("draft"), sent);
        const asked = await f.handlers.run("model");
        expect(m.showTerminalOf).not.toHaveBeenCalled();
        expect(await press(asked, "confirm")).toBe("close");
        expect(f.requests[1]).toMatchObject({ action: "model", confirmeddraft: true });
        expect(m.showTerminalOf.mock.calls).toEqual([[Blk, "developer"]]);
    });

    it("comes in front when a level led to it", async () => {
        const f = answering(refused("effortunknown"), sent);
        const asked = await f.handlers.setEffort("low");
        expect(m.showTerminalOf).not.toHaveBeenCalled();
        await press(asked, "model");
        expect(m.showTerminalOf.mock.calls).toEqual([[Blk, "developer"]]);
    });
});

describe("a command that opens no list of its own", () => {
    it("leaves the look as it is, its draft cleared or not", async () => {
        const f = answering(sent, sent, refused("draft"), sent);
        await f.handlers.setModel("sonnet");
        await f.handlers.setEffort("low");
        await press(await f.handlers.setModel("sonnet"), "confirm");
        expect(f.requests).toHaveLength(4);
        expect(m.showTerminalOf).not.toHaveBeenCalled();
    });

    it("leaves the look as it is when wavesrv does not answer", async () => {
        const f = answering(null);
        await f.handlers.run("model");
        expect(m.showTerminalOf).not.toHaveBeenCalled();
    });
});
