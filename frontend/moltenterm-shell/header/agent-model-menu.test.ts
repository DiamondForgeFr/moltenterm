// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The model and the effort chosen under an agent's bar (FR-CONV-001, #3159): the command panel's own choices, in place when
// the CLI takes them, and its own list, in the terminal, when it does not.

import { describe, expect, it, vi } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStateInfo } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { modelMenuGroups } from "./agent-model-menu";

setTestMatrix();

const jules: AgentStateInfo = {
    blockid: "b1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    version: 1,
    model: "claude-opus-5-6",
    modelname: "Opus 5.6",
    effort: "high",
};
const models = [
    { id: "sonnet", label: "Sonnet (latest)" },
    { id: "haiku", label: "Haiku (latest)" },
];
const efforts = ["low", "medium", "high", "max"];

function handlers() {
    return {
        run: vi.fn(async () => "close" as const),
        setMode: vi.fn(async () => "close" as const),
        setEffort: vi.fn(async () => "close" as const),
        setModel: vi.fn(async () => "close" as const),
    };
}

describe("an agent that takes its model and its effort as commands", () => {
    it("lists the models and the levels, the current ones ticked, and chooses them in place", () => {
        const h = handlers();
        const [model, effort] = modelMenuGroups(jules, { blockid: "b1", models, efforts }, h, t);
        expect(model.title).toBe("Model");
        expect(model.choices.map((c) => [c.label, c.current])).toEqual([
            ["Opus 5.6", true],
            ["Sonnet (latest)", false],
            ["Haiku (latest)", false],
            ["Choose in Claude Code", false],
        ]);
        expect(effort.title).toBe("Effort");
        expect(effort.choices.map((c) => [c.label, c.current])).toEqual([
            ["Low", false],
            ["Medium", false],
            ["High", true],
            ["Maximum", false],
        ]);
        void model.choices[1].run();
        expect(h.setModel).toHaveBeenCalledWith("sonnet");
        void effort.choices[3].run();
        expect(h.setEffort).toHaveBeenCalledWith("max");
        expect(h.run).not.toHaveBeenCalled();
    });

    it("says once what most choices do, and on its row what one does differently", () => {
        const [model, effort] = modelMenuGroups(jules, { blockid: "b1", models, efforts }, handlers(), t);
        expect(model.note).toBe("Saved as your default");
        expect(model.choices.slice(1, 3).every((c) => c.detail == null)).toBe(true);
        expect(effort.note).toBe("Saved as your default");
        expect(effort.choices.map((c) => c.detail)).toEqual([undefined, undefined, undefined, "This session"]);
    });

    it("leaves the agent's own list last, and says that it opens in the terminal", () => {
        const h = handlers();
        const [model] = modelMenuGroups(jules, { blockid: "b1", models, efforts }, h, t);
        const own = model.choices[model.choices.length - 1];
        expect(own.detail).toBe("in the terminal");
        void own.run();
        expect(h.run).toHaveBeenCalledWith("model");
    });
});

describe("an agent that only takes its model from its own list", () => {
    it("offers that list alone, with no row that would do nothing", () => {
        const codex: AgentStateInfo = { ...jules, agent: "codex", agentname: "Codex", modelname: "", model: "gpt-6.1" };
        const groups = modelMenuGroups({ ...codex, effort: "" }, { blockid: "b1" }, handlers(), t);
        expect(groups.map((g) => g.id)).toEqual(["model"]);
        expect(groups[0].choices.map((c) => [c.label, c.run != null])).toEqual([
            ["gpt-6.1", false],
            ["Choose in Codex", true],
        ]);
    });

    it("offers nothing for an agent MoltenTerm has no commands for", () => {
        expect(modelMenuGroups({ ...jules, agent: "other" }, { blockid: "b1" }, handlers(), t)).toEqual([]);
    });
});
