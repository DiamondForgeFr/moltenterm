// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a copy puts on the clipboard (FR-CONV-002, #3069, AC-11): the text itself, as the transcript holds it, never the
// terminal's borders and line breaks and never the marks of a diff. Pure, so the rules are tested without a window.
//
// Hidden characters are never copied: a right-to-left override that makes "txt.exe" read "exe.txt", a zero-width space,
// an invisible operator, a Hangul filler, a tag character, a control character but the tab and the line feed. What the view shows of a tool call's command, path or description already has them as marks
// (<U+202E>, pkg/molten/termtext.RevealHidden), and a copy puts on the clipboard exactly what is shown, for every text it
// copies: the developer who pastes a command into a terminal pastes the command they read, never one that reads
// differently from what runs. The confirmation says how many characters were shown as marks, so it is not silent.

import type { ConvToolCall } from "./conversation-model";

// must match isHiddenRune in pkg/molten/termtext/termtext.go
export function isHiddenCodePoint(cp: number): boolean {
    return (
        (cp >= 0x0000 && cp <= 0x0008) ||
        (cp >= 0x000b && cp <= 0x001f) ||
        (cp >= 0x007f && cp <= 0x009f) ||
        cp === 0x00ad ||
        cp === 0x061c ||
        (cp >= 0x115f && cp <= 0x1160) ||
        cp === 0x180e ||
        (cp >= 0x200b && cp <= 0x200f) ||
        (cp >= 0x2028 && cp <= 0x202e) ||
        (cp >= 0x2060 && cp <= 0x2064) ||
        (cp >= 0x2066 && cp <= 0x2069) ||
        cp === 0x3164 ||
        cp === 0xfeff ||
        cp === 0xffa0 ||
        (cp >= 0xe0000 && cp <= 0xe007f)
    );
}

// must match isPictograph in pkg/molten/termtext/termtext.go
function isPictograph(cp: number): boolean {
    return (
        (cp >= 0x1f000 && cp <= 0x1faff) ||
        (cp >= 0x2190 && cp <= 0x21ff) ||
        (cp >= 0x2300 && cp <= 0x23ff) ||
        (cp >= 0x2600 && cp <= 0x27bf) ||
        (cp >= 0x2b00 && cp <= 0x2bff) ||
        cp === 0xfe0f
    );
}

const ZeroWidthJoiner = 0x200d;
const CarriageReturn = 0x000d;
const LineFeed = 0x000a;

export type CopyText = {
    text: string;
    // How many hidden characters the text had, which it shows as marks.
    hidden: number;
};

const MarkRegex = /<U\+[0-9A-F]{4,6}>/g;

// The text as it is shown: each hidden character a mark, <U+202E>. A joiner inside an emoji sequence is part of the emoji and
// stays, and so does a carriage return before a line feed, as in wavesrv's RevealHidden. marked: the text comes from wavesrv, which marked it already (a call's command, its
// path): the marks it holds are the hidden characters, and they are counted for the confirmation.
export function copyText(text: string, marked = false): CopyText {
    const value = text ?? "";
    let hidden = marked ? (value.match(MarkRegex)?.length ?? 0) : 0;
    let out = "";
    let prev = -1;
    const points = Array.from(value);
    for (let i = 0; i < points.length; i++) {
        const cp = points[i].codePointAt(0);
        const next = i + 1 < points.length ? points[i + 1].codePointAt(0) : -1;
        const keep =
            !isHiddenCodePoint(cp) ||
            (cp === ZeroWidthJoiner && isPictograph(prev) && isPictograph(next)) ||
            (cp === CarriageReturn && next === LineFeed);
        if (keep) {
            out += points[i];
        } else {
            hidden++;
            out += `<U+${cp.toString(16).toUpperCase().padStart(4, "0")}>`;
        }
        prev = cp;
    }
    return { text: out, hidden };
}

export type DiffLine = { kind: "hunk" | "add" | "del" | "ctx" | "note"; text: string };

// The lines of unified hunks as they are drawn: "@@ -1,2 +1,3 @@" opens a hunk, then lines that start with a space, + or -.
export function diffLines(diff: string): DiffLine[] {
    const lines = (diff ?? "").split("\n");
    if (lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines.map((line): DiffLine => {
        if (line.startsWith("@@")) {
            return { kind: "hunk", text: line };
        }
        if (line.startsWith("+")) {
            return { kind: "add", text: line.slice(1) };
        }
        if (line.startsWith("-")) {
            return { kind: "del", text: line.slice(1) };
        }
        if (line.startsWith("\\")) {
            return { kind: "note", text: line.slice(1).trim() };
        }
        return { kind: "ctx", text: line.startsWith(" ") ? line.slice(1) : line };
    });
}

// The new code of a diff: the lines as they stand after the change, the lines it kept and the ones it added, with no mark
// of the diff and none of its hunk headers.
export function newCodeOf(diff: string): string {
    return diffLines(diff)
        .filter((line) => line.kind === "add" || line.kind === "ctx")
        .map((line) => line.text)
        .join("\n");
}

function decodeJsonString(raw: string): string {
    let end = raw.length;
    // A string cut in the middle of an escape: the incomplete escape goes, the rest is what the agent wrote.
    const dangling = /\\(u[0-9a-fA-F]{0,3})?$/.exec(raw);
    if (dangling != null) {
        end = dangling.index;
    }
    try {
        return JSON.parse(`"${raw.slice(0, end)}"`);
    } catch {
        return raw.slice(0, end);
    }
}

// The command of a shell call, whole: the call's input is JSON, cut to what the timeline keeps, and the command's own
// string is read from it even then (cut: the end of a very long command is not shown).
export function commandOf(call: ConvToolCall): { text: string; cut: boolean } {
    const input = call?.input ?? "";
    try {
        const parsed = JSON.parse(input);
        if (typeof parsed?.command === "string") {
            return { text: parsed.command, cut: false };
        }
    } catch {
        // cut, or not JSON at all: read the string from its start
    }
    const found = /"command"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(input);
    if (found != null) {
        return { text: decodeJsonString(found[1]), cut: call?.inputcut === true };
    }
    return { text: call?.target ?? "", cut: call?.inputcut === true };
}

// A command the call's own line already says whole: one short line that is the call's target. The block under the line shows
// the command only when it says more, a longer or a several-lines command or a cut one; the result, if any, is a block of its
// own either way.
export const ShortCommandChars = 80;

export function lineSaysCommand(call: ConvToolCall, command: { text: string; cut: boolean }): boolean {
    const text = command.text.trim();
    return (
        !command.cut &&
        text !== "" &&
        text === (call.target ?? "") &&
        !text.includes("\n") &&
        Array.from(text).length <= ShortCommandChars
    );
}

// The agent's text of an answer: its Markdown as the transcript holds it, one blank line between texts.
export function answerText(texts: string[]): string {
    return texts.filter((text) => text != null && text !== "").join("\n\n");
}
