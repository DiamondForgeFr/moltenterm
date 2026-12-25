// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two lists the message field opens (FR-CONV-003, AC-9, #3070): the project's files after an "@", and the agent's commands
// after a "/" that starts the message. Pure: which word of the draft the writer is completing, what the lists show for what
// they typed, and the text a choice makes. The calls that fill the lists are the model's (composer-attach.ts), made from a key
// or a click of the writer.

import type { MentionFile, SlashCommandInfo } from "./composer-types";

export type PickerKind = "files" | "slash";

// The word being completed: its place in the draft ([from, to), the "@" or "/" included) and what was typed after the sign.
export type Token = { kind: PickerKind; from: number; to: number; query: string };

function isSpace(ch: string): boolean {
    return /\s/.test(ch);
}

function wordEnd(text: string, from: number): number {
    let to = from;
    while (to < text.length && !isSpace(text[to])) {
        to++;
    }
    return to;
}

// What the writer is completing at the caret: a command when the draft starts with "/" and the caret is still in that first
// word, else a file when the caret is in a word that starts with "@" (at the start of the draft or after a space). A caret
// anywhere else completes nothing. A word that holds a second sign ("@a@b") completes nothing either, since it is no mention.
export function tokenAt(text: string, caret: number): Token {
    if (text == null || caret < 0 || caret > text.length) {
        return null;
    }
    if (text.startsWith("/")) {
        const to = wordEnd(text, 0);
        if (caret >= 1 && caret <= to) {
            return { kind: "slash", from: 0, to, query: text.slice(1, caret) };
        }
    }
    let start = caret;
    while (start > 0 && !isSpace(text[start - 1])) {
        start--;
    }
    if (text[start] !== "@" || caret <= start) {
        return null;
    }
    const to = wordEnd(text, start);
    const word = text.slice(start + 1, to);
    if (word.includes("@")) {
        return null;
    }
    return { kind: "files", from: start, to, query: text.slice(start + 1, caret) };
}

// The characters a glob would take as its own, which the search reads as a pattern: they are never sent.
const GlobChars = /[*?[\]\\]/g;

// What wavesrv is asked for a typed path: the file panel's search matches the name of an entry, so the last part of the path
// is what it is given; the whole path narrows the answer here (visibleFiles).
export function serverQueryOf(query: string): string {
    const parts = query.replace(GlobChars, "").split("/").filter(Boolean);
    return query.endsWith("/") ? "" : (parts[parts.length - 1] ?? "");
}

// The entries a typed path leaves: those whose path holds it, whatever the case, the ones that start with it first.
export function visibleFiles(files: MentionFile[], query: string): MentionFile[] {
    const wanted = query.replace(GlobChars, "").toLowerCase();
    if (wanted === "") {
        return files;
    }
    const starts: MentionFile[] = [];
    const holds: MentionFile[] = [];
    for (const file of files) {
        const path = file.path.toLowerCase();
        if (path.startsWith(wanted)) {
            starts.push(file);
        } else if (path.includes(wanted)) {
            holds.push(file);
        }
    }
    return [...starts, ...holds];
}

// The commands a typed word leaves: the names that start with it first, then those that hold it or whose description does.
// Case is ignored here for finding; what is typed is the command's own name, and wavesrv compares it exactly.
export function visibleCommands(commands: SlashCommandInfo[], query: string): SlashCommandInfo[] {
    const wanted = query.toLowerCase();
    if (wanted === "") {
        return commands;
    }
    const starts: SlashCommandInfo[] = [];
    const holds: SlashCommandInfo[] = [];
    for (const command of commands) {
        const name = command.name.slice(1).toLowerCase();
        if (name.startsWith(wanted)) {
            starts.push(command);
        } else if (name.includes(wanted) || (command.description ?? "").toLowerCase().includes(wanted)) {
            holds.push(command);
        }
    }
    return [...starts, ...holds];
}

export type Completion = { text: string; caret: number };

// The draft after a choice, and where the caret goes: the word is replaced by the choice and one space, so that what the writer
// types next is a new word. A space that is there already is not doubled. A mention that ended a message would be completed by
// the agent instead of sent, which wavesrv refuses: the space is what keeps it from ending one.
export function completeToken(text: string, token: Token, replacement: string): Completion {
    const after = text.slice(token.to);
    const space = after === "" || !isSpace(after[0]) ? " " : "";
    const before = text.slice(0, token.from);
    const next = `${before}${replacement}${space}${after}`;
    return { text: next, caret: before.length + replacement.length + 1 };
}

// The "@" of the menu's "Project file": appended after what is written, with a space between when there is none.
export function withMentionSign(text: string): { text: string; token: Token } {
    const space = text !== "" && !isSpace(text[text.length - 1]) ? " " : "";
    const from = text.length + space.length;
    return { text: `${text}${space}@`, token: { kind: "files", from, to: from + 1, query: "" } };
}
