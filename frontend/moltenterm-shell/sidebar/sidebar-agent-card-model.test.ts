// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2908 (FR-SHELL-163): what an agent card of the side panel says, in synthetic data. The words come from the interface
// language, English here; no clock is read, the tests pass the time.

import { describe, expect, it } from "vitest";
import type { SubagentRow } from "../agent-info/agent-info-model";
import type { AgentStateInfo } from "../agent-state-model";
import type { CompanionView } from "../companion/companion-model";
import { t } from "../i18n/i18n";
import {
    agentCardSentence,
    agentRuns,
    agentWorkingOn,
    initialOf,
    subagentCardLine,
    subagentStateMark,
    upperFirst,
} from "./sidebar-agent-card-model";

const Minute = 60_000;

const Info: AgentStateInfo = {
    blockid: "b1",
    tabid: "t1",
    workspaceid: "ws1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Clara",
    state: "working",
    version: 1,
};

function view(session: Partial<NonNullable<CompanionView["session"]>>): CompanionView {
    return { blockid: "b1", version: 1, status: "ok", session } as unknown as CompanionView;
}

function sub(extra: Partial<SubagentRow>): SubagentRow {
    return { id: "s1", name: "Wire the filter", kind: "general-purpose", model: "", state: "working", ...extra };
}

describe("the first letter, in capitals", () => {
    it("lifts the first letter of a sentence and leaves the rest as it is", () => {
        expect(upperFirst("fixing the tests of #2812")).toBe("Fixing the tests of #2812");
        expect(upperFirst("2 sub-agents at work")).toBe("2 sub-agents at work");
        expect(upperFirst("éteint")).toBe("Éteint");
        expect(upperFirst("")).toBe("");
        expect(upperFirst(undefined)).toBe("");
    });

    it("takes a whole letter, not half of a pair of code units", () => {
        expect(upperFirst("\u{10428}x")).toBe("\u{10400}x");
        expect(initialOf("  éloïse ")).toBe("É");
        expect(initialOf("\u{10428}bc")).toBe("\u{10400}");
    });

    it("says a sentence for the card: what the agent says it does, trimmed", () => {
        expect(agentCardSentence("  waiting for you ")).toBe("Waiting for you");
        expect(agentCardSentence(undefined)).toBe("");
    });
});

describe("the medallion's letter", () => {
    it("is the first letter of the name, a question mark for no name", () => {
        expect(initialOf("clara")).toBe("C");
        expect(initialOf("")).toBe("?");
        expect(initialOf(undefined)).toBe("?");
    });
});

describe("what the agent works on", () => {
    it("is the ticket and the name its session states", () => {
        expect(agentWorkingOn(view({ ticket: 2814, name: "A search filter for the settings" }))).toBe(
            "#2814 A search filter for the settings"
        );
    });

    it("falls back on the session's title, and says the ticket or the name alone", () => {
        expect(agentWorkingOn(view({ ticket: 2814, title: "Filter" }))).toBe("#2814 Filter");
        expect(agentWorkingOn(view({ ticket: 2814 }))).toBe("#2814");
        expect(agentWorkingOn(view({ name: "  Release notes " }))).toBe("Release notes");
    });

    it("is nothing when the session states neither, or there is no session", () => {
        expect(agentWorkingOn(view({ ticket: 0 }))).toBe("");
        expect(agentWorkingOn(view({}))).toBe("");
        expect(agentWorkingOn(null)).toBe("");
    });
});

describe("what the agent runs", () => {
    it("is the CLI, the model and the effort the run reported", () => {
        expect(agentRuns({ ...Info, model: "claude-opus-5-5", effort: "high" })).toBe("Claude Code · Opus 5.5 · high");
    });

    it("leaves out what the run did not report", () => {
        expect(agentRuns({ ...Info, model: "gpt-5.5" })).toBe("Claude Code · gpt-5.5");
        expect(agentRuns(Info)).toBe("Claude Code");
        expect(agentRuns({ ...Info, agent: undefined, agentname: undefined })).toBe("");
    });
});

describe("a sub-agent's line under its description", () => {
    const now = 100 * Minute;

    it("says its kind and how long it has run, in whole minutes, while it works", () => {
        expect(subagentCardLine(t, sub({ started: now - 9 * Minute + 5_000 }), now)).toBe("General purpose · 8 min");
        expect(subagentCardLine(t, sub({ started: now - 9 * Minute }), now)).toBe("General purpose · 9 min");
        expect(subagentCardLine(t, sub({ started: now - 20_000 }), now)).toBe("General purpose · less than a minute");
    });

    it("says its kind alone while it works and has no start", () => {
        expect(subagentCardLine(t, sub({ started: 0 }), now)).toBe("General purpose");
    });

    it("says how it ended once it did: finished, failed or quiet", () => {
        expect(subagentCardLine(t, sub({ kind: "explore", state: "done" }), now)).toBe("Exploration · finished");
        expect(subagentCardLine(t, sub({ kind: "worker", state: "error" }), now)).toBe("Execution · failed");
        expect(subagentCardLine(t, sub({ kind: "plan", state: "idle" }), now)).toBe("Planning · quiet");
    });

    it("shows the kind a user's own agent names, unless it only repeats the description", () => {
        expect(subagentCardLine(t, sub({ kind: "reviewer", state: "done" }), now)).toBe("reviewer · finished");
        expect(subagentCardLine(t, sub({ name: "reviewer", kind: "reviewer", state: "done" }), now)).toBe("finished");
        expect(subagentCardLine(t, sub({ kind: "", state: "done" }), now)).toBe("finished");
    });
});

describe("a sub-agent's mark on its portrait", () => {
    it("is the heat scale's: working runs, finished is ready, failed is blocked, quiet is a hollow dot", () => {
        expect(subagentStateMark("working")).toBe("running");
        expect(subagentStateMark("done")).toBe("ready");
        expect(subagentStateMark("error")).toBe("blocked");
        expect(subagentStateMark("idle")).toBe("draft");
    });
});
