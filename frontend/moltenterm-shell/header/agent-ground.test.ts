// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What paints the panel of a terminal that runs an agent (FR-CONV-001, #3159): the bar and the conversation wear the
// app's surface, as the panels beside them, and only the terminal itself keeps the terminal's background.

import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { frameGround, termGround, wearsAgentBar } from "./agent-ground";

const agent = { blockid: "b1", agent: "claude", state: "idle", version: 1 } as AgentStateInfo;
const termBg = { bg: "rgb(18, 16, 14)" };

describe("who wears the agent's bar", () => {
    it("is a terminal with MoltenTerm's header that runs an agent, never a preview, a command nor a plain shell", () => {
        expect(wearsAgentBar(true, agent, false)).toBe(true);
        expect(wearsAgentBar(true, null, false)).toBe(false);
        expect(wearsAgentBar(false, agent, false)).toBe(false);
        expect(wearsAgentBar(true, agent, true)).toBe(false);
    });
});

describe("the ground under the bar", () => {
    it("is the app's own surface under the conversation, in both themes: no background of the terminal's, no dark island", () => {
        expect(frameGround(termBg, true, "conversation")).toEqual({ bg: null, dark: false });
        expect(termGround(termBg, true, "conversation")).toEqual({ style: undefined, dark: false });
    });

    it("goes down to the terminal in the terminal's look, so the bar stays the app's", () => {
        expect(frameGround(termBg, true, "terminal")).toEqual({ bg: { bg: "transparent" }, dark: false });
        expect(termGround(termBg, true, "terminal")).toEqual({
            style: { "--mt-term-ground": "rgb(18, 16, 14)" },
            dark: true,
        });
    });

    it("changes nothing for a terminal without an agent, painted whole by its theme", () => {
        expect(frameGround(termBg, false, "terminal")).toEqual({ bg: termBg, dark: true });
        expect(termGround(termBg, false, "terminal")).toEqual({ style: undefined, dark: false });
    });

    it("lays the app's surface under the bar itself, since the frame paints nothing under the terminal", () => {
        const css = readFileSync(path.join(__dirname, "agent-bar.css"), "utf8");
        const bar = /\.block-frame-default-header\[data-mt-agent-bar\] \{([^}]*)\}/.exec(css)[1];
        expect(bar).toContain("background: var(--mt-surface-1);");
        expect(bar).toContain("border-bottom-color: var(--mt-line-1);");
    });
});
