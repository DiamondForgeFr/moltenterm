// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Invented contexts for the tests of the Context block and its preview (#3041): the figures of the validated mockup, for an
// agent that tells everything (Claude Code), one that only tells its total (Codex), one that only tells the files it reads
// (Kimi) and one that tells nothing. Synthetic data only.

import type { ContextPart, ContextRoom, ContextView } from "./companion-context-model";

export const ContextTerminal = "preview-terminal";
export const ContextFolder = "/work/lantern";

const Window = 200_000;

// The start of the invented agent.
export const ContextRunAt = 1_759_990_000_000;

export function contextRoom(at: number): ContextRoom {
    return {
        at,
        used: 76_000,
        window: Window,
        conversation: 34_000,
        instructions: 8_000,
        skills: 6_000,
        servers: 10_000,
        own: 18_000,
        files: [
            { name: `${ContextFolder}/AGENTS.md`, tokens: 6_000 },
            { name: `${ContextFolder}/rules/style.md`, tokens: 2_000 },
        ],
    };
}

export function skill(name: string, patch: Partial<ContextPart> = {}): ContextPart {
    return {
        kind: "skill",
        name,
        scope: "project",
        description: `What ${name} does`,
        path: `${ContextFolder}/.agent/skills/${name}/SKILL.md`,
        ...patch,
    };
}

export function server(name: string, tools: string[], patch: Partial<ContextPart> = {}): ContextPart {
    return {
        kind: "server",
        name,
        scope: "project",
        transport: "stdio",
        used: tools.length > 0 || undefined,
        tools: tools.map((tool) => ({ name: tool, used: true })),
        ...patch,
    };
}

const Skills = [
    skill("review", { description: "Reads a change again", used: true, tokens: 2_600 }),
    skill("browser-tests", { description: "Checks a page", tokens: 180 }),
    skill("release-notes", { description: "Writes what is new", tokens: 90 }),
    skill("translation", { description: "French and English", off: true, wantoff: true }),
];

const Servers = [
    server("browser", ["open_page", "read_page", "take_screenshot"]),
    server("demo-database", []),
    server("calendar", []),
];

// An agent that tells everything. at: when it was asked for the room of each part, 0 when it was not.
export function fullContext(at: number): ContextView {
    return {
        blockid: ContextTerminal,
        rev: "1",
        agent: "claude",
        agentname: "Claude Code",
        run: ContextRunAt,
        running: true,
        tells: { total: true, detail: true, files: true, skillsused: "all" },
        percent: 38,
        room: at > 0 ? contextRoom(at) : undefined,
        reads: [
            `${ContextFolder}/src/cart/total.ts`,
            `${ContextFolder}/src/cart/promo.ts`,
            `${ContextFolder}/src/cart/total.test.ts`,
        ],
        listed: true,
        online: true,
        skills: Skills,
        servers: Servers,
    };
}

export function withPart(view: ContextView, name: string, patch: Partial<ContextPart>): ContextView {
    const change = (parts: ContextPart[]) => parts.map((p) => (p.name === name ? { ...p, ...patch } : p));
    const next = { ...view, skills: change(view.skills), servers: change(view.servers) };
    return { ...next, waiting: [...next.skills, ...next.servers].filter((p) => p.waiting).length || undefined };
}

// One skill turned off, one turned on again: both wait for the next start.
export function waitingContext(at: number): ContextView {
    return withPart(withPart(fullContext(at), "browser-tests", { wantoff: true, waiting: true }), "translation", {
        wantoff: undefined,
        waiting: true,
    });
}

// An agent that tells how full it is and nothing of what fills it.
export function totalContext(): ContextView {
    return {
        blockid: ContextTerminal,
        rev: "1",
        agent: "codex",
        agentname: "Codex",
        running: true,
        tells: { total: true, skillsused: "named" },
        percent: 81,
        listed: true,
        skills: [skill("review", { used: true }), skill("release-notes")],
        servers: [server("browser", ["open_page"]), server("demo-database", [], { off: true, noswitch: "config" })],
    };
}

// An agent that tells the files it reads, not its total, and that has no way to start without a skill.
export function filesContext(): ContextView {
    return {
        blockid: ContextTerminal,
        rev: "1",
        agent: "kimi",
        agentname: "Kimi Code",
        running: true,
        tells: { files: true, skillsused: "all" },
        reads: [`${ContextFolder}/src/cart/total.ts`],
        readsbefore: 4,
        listed: true,
        skills: [skill("review", { noswitch: "agent", used: true })],
        servers: [server("browser", [], { noswitch: "agent" })],
        noswitch: "agent",
    };
}

// Two parts whose switch is not offered: one MoltenTerm cannot tell about, one that would turn off something else too.
export function unsureContext(at: number): ContextView {
    const view = withPart(fullContext(at), "demo-database", { noswitch: "unknown" });
    return withPart(view, "review", { noswitch: "alias" });
}

export function silentContext(): ContextView {
    return {
        blockid: ContextTerminal,
        rev: "1",
        agent: "gemini",
        agentname: "Gemini CLI",
        running: true,
        tells: {},
        noswitch: "agent",
    };
}
