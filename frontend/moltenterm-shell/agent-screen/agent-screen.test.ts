// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal's rows say of its agent (FR-CONV-011, #3221), on invented screens drawn as the agent draws its own.

import { describe, expect, it } from "vitest";
import { agentScreenProfile, readAgentScreen } from "./agent-screen";

const Cols = 60;
const Rows = 24;
const Rule = "─".repeat(Cols);
const claude = agentScreenProfile("claude");

function read(lines: string[], alternate = false) {
    const rows = [...lines, ...Array.from({ length: Math.max(0, Rows - lines.length) }, () => "")];
    return readAgentScreen(rows, Cols, alternate, claude);
}

const Past = ["> Is the total right?", "", "⏺ Yes, it is.", ""];
const Menu = ["  Select model", "", "❯ 1. Default", "  2. Other", "", "  Enter to confirm · Esc to cancel"];

describe("the agent's prompt", () => {
    it("is its line between two rules, with what stands under it", () => {
        expect(read([...Past, Rule, "❯ ", Rule, "  ? for shortcuts"]).kind).toBe("prompt");
        expect(read([...Past, Rule, "❯ ", Rule]).kind).toBe("prompt");
    });

    it("is still one with a text of several lines, a name in its rule, a shell command, or in a box", () => {
        expect(read([Rule, "❯ a first line", "  and a second", Rule]).kind).toBe("prompt");
        expect(read([`${"─".repeat(40)} a session ${"─".repeat(9)}`, "❯", Rule]).kind).toBe("prompt");
        expect(read([Rule, "! ls", Rule]).kind).toBe("prompt");
        const line = "─".repeat(Cols - 2);
        expect(read([`╭${line}╮`, `│ >${" ".repeat(Cols - 4)}│`, `╰${line}╯`]).kind).toBe("prompt");
    });

    it("is not taken for a menu by the words of one in the conversation above it", () => {
        expect(read(["⏺ The menu says: Esc to cancel", "", Rule, "❯ ", Rule, "  ? for shortcuts"]).kind).toBe("prompt");
    });
});

describe("a screen that asks", () => {
    it("ends with its words, and is shown from its first line, without the rule over it", () => {
        const screen = read([...Past, Rule, ...Menu]);
        expect(screen).toMatchObject({ kind: "asks", top: 5, bottom: 11, topKnown: true, choice: 7, closes: "close" });
        expect(screen.columns).toBe("  Enter to confirm · Esc to cancel".length);
    });

    it("is told from the prompt it covers only in part", () => {
        expect(read([Rule, "❯ ", Rule, ...Menu]).kind).toBe("asks");
    });

    it("keeps a name written in its rule", () => {
        const named = `── A plan ${"─".repeat(Cols - 10)}`;
        expect(read([...Past, named, ...Menu]).top).toBe(4);
    });

    it("has a start that is not known without a line across, unless it has the whole terminal", () => {
        expect(read([...Past, ...Menu])).toMatchObject({ kind: "asks", top: 0, topKnown: false });
        expect(read(Menu, true)).toMatchObject({ kind: "asks", top: 0, topKnown: true });
    });

    it("says whether Escape closes it, leaves it, or is not offered", () => {
        expect(read([Rule, "  Help", "  Esc to close"]).closes).toBe("close");
        expect(read([Rule, "  Help", "  Enter to confirm · Esc to exit"]).closes).toBe("exit");
        expect(read([Rule, "  Help", "  Enter to confirm"]).closes).toBe("");
    });
});

describe("the screens known for certain", () => {
    it("are a sign-in and a folder's trust", () => {
        expect(read([Rule, "  Select login method:", "❯ 1. One", "  Esc to cancel"]).subject).toBe("signin");
        expect(read([Rule, "  Quick safety check: is it yours?", "  Enter to confirm"]).subject).toBe("trust");
        expect(read([Rule, ...Menu]).subject).toBe("");
    });

    it("are not told from words in the middle of a line, nor at the agent's prompt", () => {
        expect(read([Rule, "  It said: select login method", "  Esc to cancel"]).subject).toBe("");
        expect(read([Rule, "❯ ", Rule, "  Paste code here"]).subject).toBe("");
    });
});

it("says nothing of a screen it cannot tell, or of an empty one", () => {
    expect(read(["  Something else entirely"]).kind).toBe("other");
    expect(read([]).kind).toBe("blank");
});

it("reads the agents it has a row for, and no other", () => {
    expect(claude).not.toBeNull();
    expect(agentScreenProfile("codex")).toBeNull();
    expect(agentScreenProfile("")).toBeNull();
});
