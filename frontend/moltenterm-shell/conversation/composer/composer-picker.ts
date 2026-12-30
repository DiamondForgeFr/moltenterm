// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two lists the message field opens (FR-CONV-003, #3070, #3159): the agents that run (composer-agents.ts) and the project's
// files after an "@", and after a "/" what can be added to the message (an image, a captured page), with the agent's commands
// when the "/" starts it. Pure: which word of the draft the writer is completing, what the lists show for what they typed, and
// the text a choice makes. The calls that fill the lists are the model's (composer-attach.ts), made from a key or a click of the
// writer.

import type { MentionAgent } from "./composer-agents";
import { blankMarks } from "./composer-marks";
import type { MentionFile, SlashCommandInfo } from "./composer-types";

export type PickerKind = "files" | "slash";

// The word being completed: its place in the draft ([from, to), the "@" or "/" included) and what was typed after the sign.
export type Token = { kind: PickerKind; from: number; to: number; query: string };

// What a "/" adds to the message, which is not a command of the agent: its words are the interface's own.
export type AddEntry = { add: "image" | "page"; label: string; hint: string };

const AddKeys: { add: AddEntry["add"]; label: string; hint: string }[] = [
    { add: "image", label: "conversation.composer.addImage", hint: "conversation.composer.addImageHint" },
    { add: "page", label: "conversation.composer.addCapture", hint: "conversation.composer.addCaptureHint" },
];

function isSpace(ch: string): boolean {
    return /\s/.test(ch);
}

export function wordEnd(text: string, from: number): number {
    const read = blankMarks(text);
    let to = from;
    while (to < read.length && !isSpace(read[to])) {
        to++;
    }
    return to;
}

// What the writer is completing at the caret, in the word the caret is in: a command, an image or a page when the word starts
// with "/", an agent or a file when it starts with "@". A "/" word that holds another "/" is a path, unless it starts the
// message, and an "@" word that holds a second sign ("@a@b") is no mention: they complete nothing, as a caret anywhere else
// does. A mark ends a word as a space does.
export function tokenAt(text: string, caret: number): Token {
    if (text == null || caret < 0 || caret > text.length) {
        return null;
    }
    const read = blankMarks(text);
    let start = caret;
    while (start > 0 && !isSpace(read[start - 1])) {
        start--;
    }
    if (caret <= start || (read[start] !== "@" && read[start] !== "/")) {
        return null;
    }
    const to = wordEnd(text, start);
    const query = text.slice(start + 1, caret);
    const word = text.slice(start + 1, to);
    if (read[start] === "/") {
        return start > 0 && word.includes("/") ? null : { kind: "slash", from: start, to, query };
    }
    return word.includes("@") ? null : { kind: "files", from: start, to, query };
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

// A word as it is compared: without its case and its accents, which few people type in a search. Each letter keeps its place.
export function plainWord(text: string): string {
    return Array.from(text)
        .map((ch) => {
            const plain = ch
                .normalize("NFD")
                .replace(/\p{Diacritic}/gu, "")
                .toLowerCase();
            return plain.length === ch.length ? plain : ch;
        })
        .join("");
}

// What can be added to the message for a typed word: the entries whose name holds it, in the interface's language.
export function visibleAdds(query: string, t: (key: string) => string): AddEntry[] {
    const wanted = plainWord(query);
    return AddKeys.map((entry) => ({ add: entry.add, label: t(entry.label), hint: t(entry.hint) })).filter((entry) =>
        plainWord(entry.label).includes(wanted)
    );
}

// The part of a name the writer typed, for the row to show it: none when it is found elsewhere (a description).
export function matchedPart(name: string, query: string): [string, string, string] {
    const at = query === "" ? -1 : plainWord(name).indexOf(plainWord(query));
    return at < 0
        ? [name, "", ""]
        : [name.slice(0, at), name.slice(at, at + query.length), name.slice(at + query.length)];
}

// The row a list opens on: the first command whose name starts with what was typed, since a command is what a "/" and a name
// mean, else the first row.
export function startIndexOf(
    entries: (MentionFile | SlashCommandInfo | AddEntry | MentionAgent)[],
    query: string
): number {
    if (query === "") {
        return 0;
    }
    const wanted = `/${query}`.toLowerCase();
    const at = entries.findIndex((entry) => "name" in entry && entry.name.toLowerCase().startsWith(wanted));
    return Math.max(0, at);
}

// The text a choice writes in the place of the word that starts at from: the choice and one space, so that what the writer
// types next is a new word. A space that is there already is taken in, never doubled. A mention that ended a message would be
// completed by the agent instead of sent, which wavesrv refuses: the space is what keeps it from ending one.
export function replacementOf(text: string, from: number, choice: string): { to: number; text: string } {
    const to = wordEnd(text, from);
    const after = text[to] ?? "";
    return isSpace(after) ? { to: to + 1, text: choice + after } : { to, text: `${choice} ` };
}
