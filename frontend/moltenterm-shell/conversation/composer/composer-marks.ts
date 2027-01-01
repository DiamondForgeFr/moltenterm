// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The marks in the text of a message being written (FR-CONV-003, #3159, #842): an image or an agent is one character of the
// text, a private one that is its own, so that the field stays a plain text field. Typing, undo, a selection, an input method,
// a cut and a delete treat a mark as they treat a letter, and the draft that is kept, sent or given back is a string that holds
// the places of its images and of the agents it names. The character is drawn as a blank as wide as the mark (composer-mark.ttf,
// scripts/moltenterm-mark-font.mjs) and the picture or the name stands over it (composer-field.tsx). Pure: what a text holds,
// what a key does beside a mark, and the texts that leave the field.

// must match scripts/moltenterm-mark-font.mjs. The end of the last private plane: no icon font of a terminal goes there.
export const FirstMark = 0x10f000;
export const MarkCount = 256;
// The marks of the agents, after those of the images. A name is as long as it is, so the character says how wide its blank is:
// each run of AgentMarkWidths characters goes from the narrowest to the widest, and the runs are the same, so that several
// agents have a mark of the same width each. In pixels, at the field's text size.
export const FirstAgentMark = 0x10f100;
export const AgentMarkWidths = 80;
export const AgentMarkSlots = 16;
export const AgentMarkMin = 44;
export const AgentMarkStep = 2;
// What an agent's mark is wide of besides its name: the pixel each side that parts two marks, the logo's tile and the space
// around them. must match agent-mark.css
export const AgentMarkChrome = 29;

// What stands for an image in the text wavesrv is given, one per image, in their order. must match imageMark in
// pkg/molten/termupdate/conversationimages.go
export const ImageSlot = "\uFFFC";

const Marks = /[\u{10F000}-\u{10F5FF}]/gu;
const ImageMarks = /[\u{10F000}-\u{10F0FF}]/gu;
const AgentMarks = /[\u{10F100}-\u{10F5FF}]/gu;
const Slots = /\uFFFC/g;
const MarksAndSlots = /[\u{10F000}-\u{10F5FF}\uFFFC]/gu;
// Every mark is outside the first plane: two units of a string.
export const MarkLength = 2;

export type MarkRange = { mark: string; from: number; to: number };

export type TextPart = { text: string } | { mark: string };

export function markOf(sequence: number): string {
    return String.fromCodePoint(FirstMark + (sequence % MarkCount));
}

// The mark of an agent whose name is drawn labelWidth pixels wide: the narrowest that holds it, else the widest, where the name
// is cut. slot: which of the marks of that width.
export function agentMarkOf(labelWidth: number, slot: number): string {
    const wanted = Math.ceil((labelWidth + AgentMarkChrome - AgentMarkMin) / AgentMarkStep);
    const width = Math.max(0, Math.min(AgentMarkWidths - 1, wanted));
    return String.fromCodePoint(FirstAgentMark + slot * AgentMarkWidths + width);
}

function codeOf(ch: string): number {
    return ch?.length === MarkLength ? ch.codePointAt(0) : 0;
}

export function isAgentMark(ch: string): boolean {
    const code = codeOf(ch);
    return code >= FirstAgentMark && code < FirstAgentMark + AgentMarkWidths * AgentMarkSlots;
}

export function isImageMark(ch: string): boolean {
    const code = codeOf(ch);
    return code >= FirstMark && code < FirstMark + MarkCount;
}

export function isMark(ch: string): boolean {
    return isImageMark(ch) || isAgentMark(ch);
}

export function marksOf(text: string): string[] {
    return text.match(Marks) ?? [];
}

export function imageMarksOf(text: string): string[] {
    return text.match(ImageMarks) ?? [];
}

export function agentMarksOf(text: string): string[] {
    return text.match(AgentMarks) ?? [];
}

export function partsOf(text: string): TextPart[] {
    const parts: TextPart[] = [];
    let from = 0;
    for (const match of text.matchAll(Marks)) {
        if (match.index > from) {
            parts.push({ text: text.slice(from, match.index) });
        }
        parts.push({ mark: match[0] });
        from = match.index + MarkLength;
    }
    if (from < text.length) {
        parts.push({ text: text.slice(from) });
    }
    return parts;
}

// The text with only the marks that stand for something: a mark that came from another field, or one whose image is gone, is a
// blank that means nothing. An image is in a message once; an agent is named as often as the writer likes, and so is an image
// that often says may be.
export function keepMarks(
    text: string,
    known: (mark: string) => boolean,
    often: (mark: string) => boolean = () => false
): string {
    const seen = new Set<string>();
    return text.replace(Marks, (mark) => {
        if (seen.has(mark) || !known(mark)) {
            return "";
        }
        if (!isAgentMark(mark) && !often(mark)) {
            seen.add(mark);
        }
        return mark;
    });
}

export function withoutMarks(text: string): string {
    return text.replace(Marks, "");
}

// The text with a space for each unit of a mark, so that every place in it stays the same: what the words beside a mark are
// read in.
export function blankMarks(text: string): string {
    return text.replace(Marks, (mark) => " ".repeat(mark.length));
}

export const EndsInWord = /[\p{L}\p{N}_\uFFFC\u{10F000}-\u{10F0FF}]$/u;
export const StartsWithWord = /^[\p{L}\p{N}_\uFFFC\u{10F000}-\u{10F5FF}]/u;

// An agent's mark in words ("@Zoé"). A mark shows where the name ends and words do not: one that touches a word, an image or
// another mark is parted from it, so that the name that is read is the agent's.
function spelledAgent(words: string, before: string, after: string): string {
    return (EndsInWord.test(before) ? " " : "") + words + (StartsWithWord.test(after) ? " " : "");
}

function spellAgents(text: string, words: (mark: string) => string): string {
    return text.replace(AgentMarks, (mark, at: number) =>
        spelledAgent(words(mark), text.slice(0, at), text.slice(at + MarkLength))
    );
}

// A stretch of the field's text, and what stands for it in the text that leaves the field. plain: its own words.
export type SpelledPart = { from: number; to: number; words: string; plain?: boolean };

// The text in its parts: its words as they are, each agent by the words the caller says, each image by what image gives. A slot
// the writer pasted from a document is not one of an image: nothing stands for it.
export function spelledParts(
    text: string,
    words: (mark: string) => string,
    image: (mark: string) => string
): SpelledPart[] {
    const parts: SpelledPart[] = [];
    let from = 0;
    for (const match of text.matchAll(MarksAndSlots)) {
        const [mark] = match;
        if (match.index > from) {
            parts.push({ from, to: match.index, words: text.slice(from, match.index), plain: true });
        }
        const part = { from: match.index, to: match.index + mark.length, words: "" };
        if (isAgentMark(mark)) {
            const before = text.slice(0, part.from).replace(Slots, "");
            part.words = spelledAgent(words(mark), before, text.slice(part.to).replace(Slots, ""));
        } else if (mark !== ImageSlot) {
            part.words = image(mark);
        }
        parts.push(part);
        from = part.to;
    }
    if (from < text.length) {
        parts.push({ from, to: text.length, words: text.slice(from), plain: true });
    }
    return parts;
}

// The text as wavesrv is given it: a slot for each image, and each agent by the words the caller says. goes: the image goes with
// the text.
export function textToSend(
    text: string,
    words: (mark: string) => string = () => "",
    goes: (mark: string) => boolean = () => true
): string {
    return spelledParts(text, words, (mark) => (goes(mark) ? ImageSlot : ""))
        .map((part) => part.words)
        .join("");
}

// A text wavesrv gave, with the mark of an image in the place of each slot. A character of the marks' plane that it holds is none.
export function textWithImages(text: string, marks: string[]): string {
    let n = 0;
    return withoutMarks(text).replace(Slots, () => marks[n++] ?? "");
}

// The message ends on an agent's name, whatever punctuation follows it.
export function endsOnAgent(text: string): boolean {
    const last = agentMarksOf(text).pop();
    return last != null && !/\s/.test(text.trimEnd().slice(text.lastIndexOf(last)));
}

// The words of a text that was sent (textToSend), its images out: what the session's record of it is compared with.
export function wordsSent(sent: string): string {
    return sent.replace(Slots, "");
}

// The text as another application is given it: a mark reads as words there, never as a blank.
export function textToCopy(text: string, words: (mark: string) => string): string {
    return spellAgents(text, words).replace(ImageMarks, (mark) => words(mark));
}

export function markBefore(text: string, pos: number): MarkRange {
    const from = pos - MarkLength;
    const mark = from >= 0 ? text.slice(from, pos) : "";
    return isMark(mark) ? { mark, from, to: pos } : null;
}

export function markAfter(text: string, pos: number): MarkRange {
    const to = pos + MarkLength;
    const mark = text.slice(pos, to);
    return isMark(mark) ? { mark, from: pos, to } : null;
}

// What is typed where marks go in: a space after each, unless one follows already, so that the writer goes on with a word.
export function marksToInsert(marks: string[], after: string): string {
    return marks.length === 0 ? "" : marks.join(" ") + (/^\s/.test(after) ? "" : " ");
}

// Where a mark stands in the text, with the space that was typed after it: what goes when its image could not be kept.
export function placeOfMark(text: string, mark: string): MarkRange {
    const from = text.indexOf(mark);
    if (from < 0) {
        return null;
    }
    const to = from + MarkLength;
    return { mark, from, to: text[to] === " " ? to + 1 : to };
}

// A mark the arrows stopped on: it is the selection of the field, and `back` is where the caret came from.
export type PickedMark = MarkRange & { back: number };

// The selection of the field is still the mark the arrows stopped on.
export function isPickedMark(selection: { start: number; end: number }, picked: PickedMark): boolean {
    return picked != null && selection.start === picked.from && selection.end === picked.to;
}

export type MarkKeyFacts = {
    key: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
};

export type MarkKeyIntent =
    | { kind: "pick"; picked: PickedMark }
    | { kind: "leave"; pos: number }
    | { kind: "open"; mark: string }
    | { kind: "none" };

const NoIntent: MarkKeyIntent = { kind: "none" };
const ComposingKeyCode = 229;

// What a key does beside a mark, before the field does what it does with every key. An arrow stops on the mark (pick), and the
// next one passes it, which the field does by itself: it leaves a selection by the side of the arrow. Enter shows the image it
// stopped on full size, as a click does, and sends nothing; an agent has nothing more to show, and Enter there is the field's.
// A key that writes leaves the mark first, since it would replace the selection, and so the image or the agent. A delete takes
// the selection, as it takes a letter.
export function markKeyIntent(
    e: MarkKeyFacts,
    text: string,
    selection: { start: number; end: number },
    picked: PickedMark
): MarkKeyIntent {
    const composing = e.isComposing === true || e.keyCode === ComposingKeyCode;
    if (isPickedMark(selection, picked)) {
        if (e.key === "Enter" && isImageMark(picked.mark) && !composing && e.shiftKey !== true && e.altKey !== true) {
            return { kind: "open", mark: picked.mark };
        }
        const writes =
            composing ||
            e.key === "Dead" ||
            e.key === "Enter" ||
            (Array.from(e.key).length === 1 && e.ctrlKey !== true && e.metaKey !== true);
        return writes ? { kind: "leave", pos: picked.back } : NoIntent;
    }
    if (selection.start !== selection.end || composing) {
        return NoIntent;
    }
    if (e.shiftKey === true || e.altKey === true || e.ctrlKey === true || e.metaKey === true) {
        return NoIntent;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
        return NoIntent;
    }
    const pos = selection.start;
    const beside = e.key === "ArrowLeft" ? markBefore(text, pos) : markAfter(text, pos);
    return beside == null ? NoIntent : { kind: "pick", picked: { ...beside, back: pos } };
}
