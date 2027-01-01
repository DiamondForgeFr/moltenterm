// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal's rows say of its agent (FR-CONV-011, #3221), on invented screens drawn as the agent draws its own.

import { describe, expect, it } from "vitest";
import { agentScreenProfile, AgentScreenProfiles, readAgentScreen } from "./agent-screen";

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

    it("is the last thing on the screen, or is not said to be back", () => {
        expect(read([...Past, Rule, "❯ ", Rule, "  ? for shortcuts"]).atPrompt).toBe(true);
        expect(read([...Past, Rule, "❯ half a message", Rule, "  a status line", "  manual mode on"]).atPrompt).toBe(
            true
        );
        // A prompt that a text quotes, over a menu whose footer nothing here knows.
        const quoted = [Rule, "❯ ", Rule, "  a footer", ""];
        expect(read([...quoted, "  Settings", "❯ 1. Theme", "  2. Model"]).atPrompt).toBe(false);
        expect(read([...quoted, Rule, "  Settings", "  Theme"]).atPrompt).toBe(false);
        expect(read([Rule, "❯ ", Rule, "  a footer", Rule, "  Settings"]).atPrompt).toBe(false);
        expect(read([...Past, Rule, ...Menu]).atPrompt).toBe(false);
        expect(read(["  Something else"]).atPrompt).toBe(false);
    });

    // A menu with no choice mark, whose footer is none of the marks.
    const Unknown = ["  Settings  Config", "", "  ⌕ compact", "  Auto-compact   true", "", "  Type to filter"];

    it("is not one that a text quotes, or that a resize left, above a menu nothing here knows", () => {
        const quoted = ["⏺ It draws this:", `  ${"─".repeat(40)}`, "  ❯ hello", ""];
        expect(read([...quoted, Rule, ...Unknown]).atPrompt).toBe(false);
        for (const left of [
            [Rule, "❯ ", Rule, "  ? for shortcuts", "", Rule, ...Unknown],
            [Rule, "❯ ", Rule, ...Array.from({ length: 7 }, (_, i) => `  Setting ${i}`)],
        ]) {
            expect(read(left)).toMatchObject({ kind: "prompt", atPrompt: false });
        }
    });

    // The screen Claude Code 2.1.358 drew at rest in a terminal of 61 columns, with agents at work in the background.
    const Names = ["un : …", "deux …", "trois…", "quatr…", "cinq …", "six  …", "sept …"];
    const withAgents = (count: number, patch: { hint?: string; main?: string; row?: string } = {}) => [
        ...Past,
        "─".repeat(61),
        "❯",
        "─".repeat(61),
        "  no-git • …/p/project • Haiku 5.5 • S: $0.0 56k ⣶⣀⣀⣀⣀…",
        `  ⏸ manual mode on${patch.hint ?? " · ↓ to manage"}`,
        patch.main ?? "  ⏺ main",
        ...Names.slice(0, Math.min(count, 5)).map(
            (name, i) => patch.row ?? `  ◯ general-purpose  Sous-agent ${name} ${22 - i}s · ↓ 32.2k tokens`
        ),
        ...(count > 5 ? [`  ↓ ${count - 5} more`] : []),
    ];
    const at61 = (rows: string[]) => readAgentScreen([...rows, "", ""], 61, false, claude);

    it.each([1, 3, 7])("is the agent's with the list of %i background agents under it", (count) => {
        expect(at61(withAgents(count))).toMatchObject({ kind: "prompt", atPrompt: true, promptEmpty: true });
        // No status line of the developer's, one of three rows, and a footer cut by a narrow terminal.
        const rows = withAgents(count);
        const line = rows.findIndex((row) => row.includes("no-git"));
        expect(at61([...rows.slice(0, line), ...rows.slice(line + 1)]).atPrompt).toBe(true);
        expect(at61([...rows.slice(0, line), "  a", "  b", ...rows.slice(line)]).atPrompt).toBe(true);
        for (const hint of [" · ↓ to man…", " · ↓…"]) {
            expect(at61(withAgents(count, { hint })).atPrompt).toBe(true);
        }
    });

    it("is not said to be back while the keyboard is in that list, nor over one that is not it", () => {
        for (const count of [1, 3, 7]) {
            for (const patch of [
                { hint: "" },
                { hint: " · Enter to view" },
                { main: "  ◯ main" },
                { main: "❯ ⏺ main" },
                { row: "❯ ◯ general-purpose  One" },
                { row: "  Something else" },
            ]) {
                expect(at61(withAgents(count, patch)).atPrompt, JSON.stringify(patch)).toBe(false);
            }
            expect(at61([...withAgents(count), "  Something else"]).atPrompt).toBe(false);
        }
    });

    it("is not taken for a menu by the name of a background agent", () => {
        expect(at61(withAgents(3, { row: "  ◯ general-purpose  Esc to cancel, arrows to navigate" }))).toMatchObject({
            kind: "prompt",
            atPrompt: true,
        });
    });

    it("says when it holds nothing", () => {
        const line = "─".repeat(Cols - 2);
        for (const [rows, empty] of [
            [[Rule, "❯ ", Rule], true],
            [[`╭${line}╮`, `│ >${" ".repeat(Cols - 4)}│`, `╰${line}╯`], true],
            [[Rule, "❯ a", Rule], false],
            [[Rule, "❯", "  a second line", Rule], false],
            [[Rule, "! ", Rule], false],
            [[Rule, ...Menu], false],
        ] as [string[], boolean][]) {
            expect(read(rows).promptEmpty).toBe(empty);
        }
    });

    it("keeps the developer's own status line under it", () => {
        for (const lines of [
            ["  main • 42% • $1.20", "  ⏸ plan mode on (shift+tab to cycle)"],
            ["  Opus │ ctx 12%", "  ~/project ⎇ main ✔", "  ⏵⏵ accept edits on"],
            ["  ▁▂▃ 30% ━━━━━━━───", "  ⏸ manual mode on"],
        ]) {
            expect(read([...Past, Rule, "❯ ", Rule, ...lines])).toMatchObject({ kind: "prompt", atPrompt: true });
        }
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

// The rows Claude Code 2.1.358 drew for /model in a terminal of 61 columns, and the same screen narrower and wider.
const RealModel: Record<number, string[]> = {
    40: [
        "  Select model",
        "  Your pick is the default for new",
        "  sessions. For other models, use",
        "  --model.",
        "",
        "    1.  Default        Opus 5.6 · For",
        "        (recommended)  complex work",
        "  ❯ 5.  Haiku 5.5 ✔    Fastest for",
        "                       quick answers",
        "    ▸   More models",
        "",
        "  ◉ xHigh effort ←/→ to adjust",
        "",
        "  s to use this session only · enter",
        "  to save · esc",
        "  to cancel",
    ],
    61: [
        "  Select model",
        "  Your pick is the default for new sessions. For other",
        "  models, use --model.",
        "",
        "    1.  Default (recommended)  Opus 5.6 · For complex work",
        "                               and everyday tasks",
        "    2.  Opus 5.6               For complex work and",
        "                               everyday tasks",
        "    3.  Fable 5.2              For your toughest challenges",
        "    4.  Sonnet 5.6             Most efficient for simpler",
        "                               tasks",
        "  ❯ 5.  Haiku 5.5 ✔            Fastest for quick answers",
        "    ▸   More models",
        "",
        "  ◉ xHigh effort ←/→ to adjust",
        "",
        "  s to use this session only · enter to save · esc to",
        "  cancel",
    ],
    120: [
        "  Select model",
        "  Your pick is the default for new sessions. For other models, use --model.",
        "",
        "    1.  Default (recommended)  Opus 5.6 · For complex work and everyday tasks",
        "  ❯ 5.  Haiku 5.5 ✔            Fastest for quick answers",
        "    ▸   More models",
        "",
        "  ◉ xHigh effort ←/→ to adjust",
        "",
        "  s to use this session only · enter to save · esc to cancel",
    ],
};

describe("a sentence cut by a narrow terminal", () => {
    it.each(Object.keys(RealModel).map(Number))("is read whole in the model menu at %i columns", (cols) => {
        const rows = [...Past, "─".repeat(cols), ...RealModel[cols]];
        const screen = readAgentScreen([...rows, "", ""], cols, false, claude);
        expect(screen).toMatchObject({ kind: "asks", top: 5, bottom: rows.length, topKnown: true, closes: "close" });
        expect(rows[screen.choice]).toContain("❯ 5.");
    });

    // Every mark of every agent, cut between any two of its words.
    const cuts = AgentScreenProfiles.flatMap((profile) =>
        [...profile.askMarks, ...profile.closeMarks, ...profile.exitMarks].flatMap((mark) => {
            const words = mark.split(" ");
            return words.slice(1).map((_, i) => ({
                profile,
                mark,
                rows: [`  x · ${words.slice(0, i + 1).join(" ")}`, `  ${words.slice(i + 1).join(" ")}`],
            }));
        })
    );
    it("is read whole wherever it is cut, for every mark", () => {
        expect(cuts.length).toBeGreaterThan(10);
        for (const { profile, mark, rows } of cuts) {
            const screen = readAgentScreen([Rule, "  Help", "", ...rows], Cols, false, profile);
            expect(screen.kind, mark).toBe("asks");
            expect(screen.closes !== "", mark).toBe([...profile.closeMarks, ...profile.exitMarks].includes(mark));
        }
    });

    it("is read whole for the subject of a screen, and in a box", () => {
        expect(read([Rule, "  Select login", "  method:", "", "  Esc to cancel"]).subject).toBe("signin");
        expect(read([Rule, "  Quick", "  safety", "  check", "", "  Enter to confirm"]).subject).toBe("trust");
        expect(read(["│ Enter to │", "│ confirm  │"]).kind).toBe("asks");
    });

    it("is not made of two sentences that an empty row parts", () => {
        expect(read([Rule, "  Press esc to", "", "  cancel"]).kind).toBe("other");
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
