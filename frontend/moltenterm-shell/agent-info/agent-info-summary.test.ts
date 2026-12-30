// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { t, tCount } from "../i18n/i18n";
import { linkedSummary, pagesSummary, subagentsSummary, toolkitSummary } from "./agent-info-summary";

const Words = { t, tc: tCount };

describe("the summary of the linked agents (#2641)", () => {
    it("says how many agents the agent asked for work and how many handed it work", () => {
        expect(linkedSummary(Words, "Ada", [{ dir: "out" }, { dir: "in" }])).toBe(
            "Ada asked 1 agent for work · 1 agent handed work to Ada"
        );
        expect(linkedSummary(Words, "Ada", [{ dir: "out" }, { dir: "out" }, { dir: "in" }, { dir: "in" }])).toBe(
            "Ada asked 2 agents for work · 2 agents handed work to Ada"
        );
    });

    it("leaves out the direction nobody went", () => {
        expect(linkedSummary(Words, "Ada", [{ dir: "in" }])).toBe("1 agent handed work to Ada");
        expect(linkedSummary(Words, "Ada", [])).toBeUndefined();
    });
});

describe("the summary of the shared pages (#2641)", () => {
    it("says how many pages were shared and that the agent opened none on its own", () => {
        expect(pagesSummary(Words, "Ada", [{ shared: true }])).toBe(
            "1 page you shared · none opened by Ada on its own"
        );
    });

    it("counts the pages the agent opened beside the shared ones, or alone", () => {
        expect(pagesSummary(Words, "Ada", [{ shared: true }, { shared: false }, { shared: false }])).toBe(
            "1 page you shared · 2 opened by Ada"
        );
        expect(pagesSummary(Words, "Ada", [{ shared: false }])).toBe("1 opened by Ada");
        expect(pagesSummary(Words, "Ada", [])).toBeUndefined();
    });
});

describe("the summary of what the agent can use (#2641)", () => {
    const own = (state: string) => ({ origin: "molten" as const, state: state as never });

    it("counts servers, skills and plugins, says all of MoltenTerm's servers are connected, and that it only reads them", () => {
        expect(toolkitSummary(Words, [own("connected"), own("legacy"), own("connected")], 2, 1, true)).toBe(
            "3 MCP servers, all connected · 2 skills · 1 plugin · read only"
        );
    });

    it("counts the servers that are not connected instead", () => {
        expect(toolkitSummary(Words, [own("connected"), own("broken"), own("stopped")], 0, 0, true)).toBe(
            "3 MCP servers, 2 not connected · read only"
        );
    });

    it("says nothing of the connection of servers that are only configured", () => {
        expect(toolkitSummary(Words, [own("connected"), { origin: "user", state: "configured" }], 0, 0, true)).toBe(
            "2 MCP servers · read only"
        );
        expect(toolkitSummary(Words, [{ origin: "user", state: "needsapproval" }], 0, 0, true)).toBe(
            "1 MCP server, 1 not connected · read only"
        );
        expect(toolkitSummary(Words, [{ origin: "project", state: "unknown" }], 0, 0, true)).toBe(
            "1 MCP server, 1 not connected · read only"
        );
    });

    it("has no summary when it has nothing to say", () => {
        expect(toolkitSummary(Words, [], 0, 0, false)).toBeUndefined();
        expect(toolkitSummary(Words, [], 0, 0, true)).toBe("read only");
    });
});

describe("the summary of the sub-agents (#2641)", () => {
    it("counts the ones at work and the finished ones", () => {
        expect(subagentsSummary(Words, 2, 1)).toBe("2 at work · 1 done");
        expect(subagentsSummary(Words, 0, 3)).toBe("3 done");
        expect(subagentsSummary(Words, 0, 0)).toBeUndefined();
    });
});
