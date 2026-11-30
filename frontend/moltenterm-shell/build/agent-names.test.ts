// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Naming an agent (#2648): four modules each wrote a function called agentName, for four different things. A session's
// agent is named by agentCallName (its first name, else its tool: agent-state-model.ts), the tool alone by
// agentToolName, a coding agent known by its id by codingAgentName (coding-agent/coding-agent.ts), and what the avatar
// shows by AgentAvatar (sidebar/sidebar-agents.tsx). The guard reads every source of the frontend and fails when a
// function called agentName is written again, and when the surfaces that had one stop using the shared helpers.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");

// A function (a declaration, or a constant holding an arrow or a function) called agentName. A local variable that holds
// a name is not one.
const AgentNameFunction = /\bfunction\s+agentName\s*\(|\bconst\s+agentName\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|\w+\s*=>)/;

// Where each surface that had its own agentName takes the name now.
const Uses: Record<string, string[]> = {
    "frontend/moltenterm-shell/command-panel/agent-commands.ts": ["agentToolName("],
    "frontend/moltenterm-shell/browser/browser-agent.ts": ["agentCallName("],
    "frontend/moltenterm-shell/browser/browser-share.ts": ["agentCallName("],
    "frontend/moltenterm-shell/browser/browser-nav-buttons.tsx": ["agentCallName("],
    "frontend/moltenterm-shell/companion/companion-task-model.ts": ["codingAgentName("],
    "frontend/moltenterm-shell/boss/brokk-usage-block.tsx": ["codingAgentName("],
    "frontend/moltenterm-shell/boss/brokk-usage-hidden.tsx": ["codingAgentName("],
    "frontend/moltenterm-shell/boss/brokk-usage-tab.tsx": ["codingAgentName("],
    "frontend/moltenterm-shell/command-panel/providers/molten-widgets.ts": ["codingAgentName("],
    "frontend/moltenterm-shell/reviews/reviews-card-model.ts": ["agentCardName("],
};

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

describe("an agent is named by the shared helpers (#2648)", () => {
    // Scanned while the file is collected: collection has no timeout, and a loaded machine stretches this whole-tree read
    // past a test's 5 s. The tests below only read the results.
    const offenders: string[] = [];
    for (const rel of readdirSync(join(Root, "frontend"), { recursive: true }) as string[]) {
        const path = `frontend/${rel.split("\\").join("/")}`;
        if (/\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && AgentNameFunction.test(read(path))) {
            offenders.push(path);
        }
    }

    it("writes no function called agentName", () => {
        expect(offenders).toEqual([]);
    });

    it("recognises a function called agentName and not a variable that holds a name", () => {
        expect(AgentNameFunction.test("export function agentName(tab: AgentTab): string {")).toBe(true);
        expect(AgentNameFunction.test("const agentName = (agent: string) => agent;")).toBe(true);
        expect(AgentNameFunction.test("const agentName = preview.agentname || '';")).toBe(false);
        expect(AgentNameFunction.test("function agentNameOf(fix: SecurityFix): string {")).toBe(false);
    });

    it("takes the name of a session, a page, a coding agent and a card from the shared helpers", () => {
        for (const [path, calls] of Object.entries(Uses)) {
            for (const call of calls) {
                expect(read(path), `${path} lost ${call}`).toContain(call);
            }
        }
    });

    it("keeps the shared helpers where the surfaces import them from", () => {
        expect(read("frontend/moltenterm-shell/agent-state-model.ts")).toMatch(/export function agentCallName\(/);
        expect(read("frontend/moltenterm-shell/agent-state-model.ts")).toMatch(/export function agentToolName\(/);
        expect(read("frontend/moltenterm-shell/coding-agent/coding-agent.ts")).toMatch(/export function codingAgentName\(/);
        expect(read("frontend/moltenterm-shell/sidebar/sidebar-agents.tsx")).toMatch(/export function AgentAvatar\(/);
    });
});
