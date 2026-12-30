// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Opening straight on one of the agent's choices (#573): the command panel on an item, and the panel facts read before
// the bar's own menu shows (#3159); and the calm line of a model the sign-in cannot use (#2076).

import { globalStore } from "@/app/store/jotaiStore";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: async () => ({ blockid: "b1", models: [{ id: "opus", label: "Opus (latest)" }] }) },
}));
vi.mock("@/app/store/global", async () => {
    const { globalStore } = await import("@/app/store/jotaiStore");
    return { globalStore, getFocusedBlockId: () => null, refocusNode: () => {} };
});

import { agentEffortPart, type AgentStateInfo, agentStateMessage } from "../agent-state-model";
import { EffortItemId, ModelItemId } from "./agent-commands";
import { AgentInputs } from "./agent-input-store";
import { CommandPanelModel, openCommandPanelOn } from "./command-panel-store";

describe("opening on a choice", () => {
    it("opens the command panel on the item it is asked for, under what was clicked", () => {
        const trigger = { getBoundingClientRect: () => ({ left: 10, top: 0, right: 40, bottom: 20 }) } as Element;
        openCommandPanelOn("b1", ModelItemId, trigger);
        let open = globalStore.get(CommandPanelModel.getInstance().openAtom);
        expect(open.stack).toEqual([ModelItemId]);
        expect(open.source).toBe("header");
        expect(open.anchor).toEqual({ kind: "rect", left: 10, top: 0, right: 40, bottom: 20 });
        openCommandPanelOn("b1", EffortItemId, trigger);
        open = globalStore.get(CommandPanelModel.getInstance().openAtom);
        expect(open.stack).toEqual([EffortItemId]);
    });

    it("reads the panel facts first, so the choice opens with its options", async () => {
        const inputs = AgentInputs.getInstance();
        inputs.infos.delete("b1");
        await inputs.ready("b1");
        expect(inputs.infos.get("b1").info.models).toEqual([{ id: "opus", label: "Opus (latest)" }]);
    });
});

describe("a model the sign-in cannot use (#2076)", () => {
    const lea: AgentStateInfo = {
        blockid: "b1",
        agent: "codex",
        agentname: "Codex",
        state: "idle",
        version: 1,
        model: "gpt-6-astra",
        effort: "high",
        message: "turn done",
        modelunavailable: true,
    };

    it("says so in one calm line, outranking the agent's own message", () => {
        expect(agentStateMessage(lea)).toBe("gpt-6-astra is not available with this sign-in: choose another model");
        expect(agentStateMessage(lea)).not.toContain("\n");
        expect(agentStateMessage({ ...lea, modelunavailable: false })).toBe("turn done");
    });

    it("says no effort without a model", () => {
        expect(agentEffortPart({ ...lea, model: "", modelname: "" })).toBe("");
    });
});
