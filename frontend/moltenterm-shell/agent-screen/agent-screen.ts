// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a coding agent shows in its terminal now (FR-CONV-011, #3221): its own prompt, a screen that asks the developer for
// something (a menu, a dialog, a sign-in), or something else. It is read from the terminal's rows as they stand, not from
// what the agent wrote last: an agent redraws only the cells that changed, so its output alone does not say what is on
// screen. How each agent draws its screen is a row of AgentScreenProfiles: an agent without one is never read, and nothing
// is guessed of it. Pure, so the rules are tested on drawn screens.

export type AgentScreenSubject = "" | "signin" | "trust";

export type AgentScreenProfile = {
    id: string;
    // What starts the line of the agent's own prompt, between its two rules.
    promptMarks: string[];
    // The last lines of a screen that waits for the developer, in lower case.
    askMarks: string[];
    // The same, for a screen that Escape only closes.
    closeMarks: string[];
    // The same, for a screen whose Escape leaves it, or the agent: it closes only a menu the developer opened.
    exitMarks: string[];
    // What stands before the choice the keyboard is on.
    choiceMark: string;
    // The list of its background agents, an empty row under the footer of its prompt: what the footer says of it while the
    // keyboard is in the prompt, the first row, what starts each other one, and the row that counts the rest.
    // inside: what the footer says, and nothing else, while the keyboard is in the list.
    agentList: { hints: string[]; inside: string[]; first: string; row: string; more: RegExp };
    // The screens known for certain: a line that starts with one of these, in lower case.
    subjects: { subject: Exclude<AgentScreenSubject, "">; lines: string[] }[];
};

// The ids are the agent registry's (AgentKinds in pkg/molten/agentstate.go). askMarks and the two lists after it hold
// claudeMenuMarks (pkg/molten/termupdate/agentinputwatch.go), which refuses a message on the same words. The words of the
// subjects were read in Claude Code 2.1.358.
export const AgentScreenProfiles: AgentScreenProfile[] = [
    {
        id: "claude",
        promptMarks: ["❯", ">", "!"],
        askMarks: [
            "esc to cancel",
            "enter to select",
            "to navigate",
            "esc to exit",
            "enter to confirm",
            "esc to close",
            "esc to go back",
            "enter to continue",
        ],
        closeMarks: ["esc to cancel", "esc to close", "esc to go back"],
        exitMarks: ["esc to exit"],
        choiceMark: "❯",
        agentList: {
            hints: ["↓ to manage", "/tasks to see subagents"],
            inside: ["↑/↓ to select", "enter to view · x to stop"],
            first: "⏺ main",
            row: "◯ ",
            more: /^↓ \d+ more$/,
        },
        subjects: [
            { subject: "signin", lines: ["select login method", "paste code here"] },
            { subject: "trust", lines: ["quick safety check", "do you trust the files in this folder"] },
        ],
    },
];

export function agentScreenProfile(agentId: string): AgentScreenProfile {
    return AgentScreenProfiles.find((p) => p.id === agentId) ?? null;
}

// prompt: the agent is at its own prompt. asks: the screen ends with the words of one that waits for the developer. other:
// neither. blank: nothing is drawn.
export type AgentScreenKind = "prompt" | "asks" | "other" | "blank";

export type ListPlace = { row: number; rows: number };

export type AgentScreen = {
    kind: AgentScreenKind;
    // The prompt is the last thing on the screen, with its footer alone under it, in one piece: a prompt that a text quotes, or
    // that a menu left above it, is not one.
    atPrompt: boolean;
    // That prompt holds nothing. What the agent suggests in it reads as a text.
    promptEmpty: boolean;
    // The rows the screen takes, end excluded.
    top: number;
    bottom: number;
    // The start of the screen was found. Without it, top is the first row that holds anything.
    topKnown: boolean;
    // The row of the choice the keyboard is on, -1 when none is seen.
    choice: number;
    // The columns its words take, the rules left out.
    columns: number;
    closes: "" | "close" | "exit";
    subject: AgentScreenSubject;
    // The keyboard is in the list of its background agents, on this row of so many. Null where it is not for sure.
    list: ListPlace;
};

const RuleChars = "─━▔▁";
const CornerChars = "╭╮╰╯┌┐└┘";
// The words of a footer are in the last lines of a screen.
const FooterRows = 6;
// A footer, with the developer's own status line, has at most this many rows. With more, or a line across, what is under the
// prompt may be another screen: the prompt is then not said to be the last thing, though it still is the agent's (a list of
// commands or of background agents stands there too).
const MaxFooterRows = 6;
// A line that names the subject of a screen is cut in at most this many rows.
const SubjectRows = 4;
// The tallest prompt that is looked for: above it, a rule is something else's.
const MaxPromptRows = 200;

function countOf(row: string, chars: string): number {
    let n = 0;
    for (const c of row) {
        if (chars.includes(c)) {
            n++;
        }
    }
    return n;
}

function wordsOf(row: string): string {
    return row
        .replace(/^[\s│┃]+|[\s│┃]+$/g, "")
        .replace(/\s+/g, " ")
        .toLowerCase();
}

// A narrow terminal cuts a sentence at any word: the rows of one are read together, and an empty row parts two.
function joined(words: string[]): string {
    return words.map((row) => (row === "" ? "\n" : `${row} `)).join("");
}

// A line across the terminal. A name may stand in it ("──── session ──"), which the agent writes in its prompt's.
function isRule(row: string, cols: number, corners: boolean): boolean {
    const line = row.trim();
    const length = Array.from(line).length;
    const chars = corners ? RuleChars + CornerChars : RuleChars;
    return (
        length >= cols / 2 &&
        chars.includes(line[0]) &&
        RuleChars.includes(line[1]) &&
        countOf(line, chars) >= length * 0.6
    );
}

function startsPrompt(row: string, marks: string[]): boolean {
    const line = row.replace(/^[\s│┃]{0,3}/, "");
    return marks.some((mark) => line.startsWith(mark) && /^(\s|$)/.test(line.slice(mark.length)));
}

// The row of the agent's prompt and the row under it, -1 when its prompt is not on screen: a line across, the prompt's own line,
// and a line across again.
function promptAt(rows: string[], bottom: number, cols: number, marks: string[]): { start: number; end: number } {
    const rules: number[] = [];
    for (let y = bottom - 1; y >= 0 && y >= bottom - MaxPromptRows; y--) {
        if (isRule(rows[y], cols, true)) {
            rules.push(y);
        }
    }
    for (let i = 0; i + 1 < rules.length; i++) {
        if (rules[i] - rules[i + 1] >= 2 && startsPrompt(rows[rules[i + 1] + 1], marks)) {
            return { start: rules[i + 1] + 1, end: rules[i] + 1 };
        }
    }
    return { start: -1, end: -1 };
}

// Where the screen starts: its first line across, or what stands under it when the line says nothing. Everything from there is
// shown, and never less than what the agent asks.
function screenTop(rows: string[], first: number, bottom: number, cols: number): number {
    for (let y = first; y < bottom; y++) {
        if (!isRule(rows[y], cols, false)) {
            continue;
        }
        let top = y;
        while (
            top < bottom - 1 &&
            (rows[top].trim() === "" || countOf(rows[top], RuleChars) === rows[top].trim().length)
        ) {
            top++;
        }
        return top;
    }
    // The dialogs of older versions stand in a box.
    let end = -1;
    for (let y = bottom - 1; y >= first; y--) {
        const line = rows[y].trim();
        if (end < 0 && line.startsWith("╰")) {
            end = y;
        } else if (end >= 0 && line.startsWith("╭")) {
            return y;
        }
    }
    return -1;
}

// Whether one of the parts of a footer is one of these hints. A narrow terminal cuts the last part, and ends it with "…".
function saysOne(footer: string, hints: string[]): boolean {
    return footer.split(" · ").some((part) => {
        const start = part.endsWith("…") ? part.slice(0, -1).trimEnd() : "";
        return hints.some((hint) => part === hint || (start !== "" && hint.startsWith(start)));
    });
}

// Where the list of the agent's background agents starts among the rows under its prompt, -1 for none. sure: it is that list
// whole, with the keyboard in the prompt. Once the developer went in the list, a letter is for it.
function agentListAt(under: string[], list: AgentScreenProfile["agentList"]): { at: number; sure: boolean } {
    const lines = under.map((row) => row.trim());
    const at = lines.findIndex((line) => line === list.first || line.startsWith(list.row));
    if (at < 0) {
        return { at, sure: false };
    }
    const rows = lines.slice(at + 1);
    if (rows.length > 1 && list.more.test(rows.at(-1))) {
        rows.pop();
    }
    const sure =
        at > 1 &&
        lines[at - 1] === "" &&
        saysOne(lines[at - 2], list.hints) &&
        lines[at] === list.first &&
        rows.length > 0 &&
        rows.every((line) => line.startsWith(list.row));
    return { at, sure };
}

// Where the keyboard is in that list: its footer alone says so, and one row has the mark. A list whose first rows are scrolled away is
// not read.
function listPlaceOf(under: string[], { agentList: list, choiceMark }: AgentScreenProfile): ListPlace {
    const lines = under.map((row) => row.trim());
    const footer = lines.indexOf("") - 1;
    const said = lines[footer] ?? "";
    const cut = said.endsWith("…") ? said.slice(0, -1).trimEnd() : "";
    if (!list.inside.some((words) => said === words || (cut.length > 5 && words.startsWith(cut)))) {
        return null;
    }
    const rows = lines.slice(footer + 2);
    const more = rows.length > 1 && list.more.test(rows.at(-1)) ? parseInt(rows.pop().slice(1)) : 0;
    const mark = `${choiceMark} `;
    const names = rows.map((row) => (row.startsWith(mark) ? row.slice(mark.length).trimStart() : row));
    const known = names.every((name, y) => (y === 0 ? name === list.first : name.startsWith(list.row)));
    if (rows.length < 2 || !known || rows.filter((row) => row.startsWith(mark)).length !== 1) {
        return null;
    }
    return { row: rows.findIndex((row) => row.startsWith(mark)), rows: rows.length + more };
}

export function readAgentScreen(
    rows: string[],
    cols: number,
    alternate: boolean,
    profile: AgentScreenProfile
): AgentScreen {
    const first = rows.findIndex((row) => row.trim() !== "");
    if (first < 0) {
        return {
            kind: "blank",
            atPrompt: false,
            promptEmpty: false,
            top: 0,
            bottom: 0,
            topKnown: false,
            choice: -1,
            columns: 0,
            closes: "",
            subject: "",
            list: null,
        };
    }
    let bottom = rows.length;
    while (rows[bottom - 1].trim() === "") {
        bottom--;
    }
    const { start, end: prompt } = promptAt(rows, bottom, cols, profile.promptMarks);
    const below = rows.slice(Math.max(0, prompt), bottom);
    const agents = prompt >= 0 ? agentListAt(below, profile.agentList) : { at: -1, sure: false };
    const under = agents.sure ? below.slice(0, agents.at - 1) : below;
    const footer: string[] = [];
    let said = 0;
    // The names of the background agents are anybody's words.
    for (
        let y = (agents.sure ? prompt + agents.at : bottom) - 1;
        y >= Math.max(first, prompt) && said < FooterRows;
        y--
    ) {
        const words = wordsOf(rows[y]);
        footer.unshift(words);
        if (words !== "") {
            said++;
        }
    }
    const ending = joined(footer);
    const says = (marks: string[]) => marks.some((mark) => ending.includes(mark));
    const asks = says(profile.askMarks);
    const found = screenTop(rows, first, bottom, cols);
    const top = found >= 0 ? found : first;
    let choice = -1;
    let columns = 0;
    let subject: AgentScreenSubject = "";
    for (let y = top; y < bottom; y++) {
        const line = rows[y].trim();
        if (line.startsWith(profile.choiceMark)) {
            choice = y;
        }
        if (!isRule(rows[y], cols, true)) {
            columns = Math.max(columns, rows[y].trimEnd().length);
        }
        const words = joined(rows.slice(y, Math.min(bottom, y + SubjectRows)).map(wordsOf));
        subject ||= profile.subjects.find((s) => s.lines.some((start) => words.startsWith(start)))?.subject ?? "";
    }
    const short =
        under.filter((row) => row.trim() !== "").length <= MaxFooterRows &&
        !under.some((row) => isRule(row, cols, true));
    const parted = under.some((row, y) => row.trim() === "" && under.slice(0, y).some((r) => r.trim() !== ""));
    const kind = asks ? "asks" : prompt >= 0 ? "prompt" : "other";
    const atPrompt = kind === "prompt" && short && (agents.at < 0 || agents.sure) && choice < prompt && !parted;
    return {
        kind,
        atPrompt,
        // A shell command's mark is no empty prompt of the agent's.
        promptEmpty: atPrompt && prompt - start === 2 && ["❯", ">"].includes(wordsOf(rows[start])),
        top,
        bottom,
        topKnown: found >= 0 || alternate,
        choice,
        columns,
        closes: says(profile.closeMarks) ? "close" : says(profile.exitMarks) ? "exit" : "",
        subject: kind === "prompt" ? "" : subject,
        list: kind === "prompt" && !below.some((row) => isRule(row, cols, true)) ? listPlaceOf(below, profile) : null,
    };
}
