// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Giving the selected files to an agent (FR-FILE-006 AC-13..17): what the dialog knows and decides, without React. The
// message is built and typed only by wavesrv (pkg/molten/filegive); the dialog shows what the agent would receive with
// the same rules, which give-cases.json holds once for both sides, so that what the developer reads is what is typed.

import { atom, type Atom } from "jotai";
import { agentPromptState, type AgentStateInfo, type AgentStatesData } from "../agent-state-model";
import { readAgentsOfBlocks } from "../agent-state-slices";

// Must match RouteId, CheckCommand and GiveCommand in pkg/molten/filegive/filegive.go.
export const GiveRoute = "molten:filegive";
export const GiveCheckCommand = "moltenfilegivecheck";
export const GiveCommand = "moltenfilegive";

// Must match FilesHeading and termupdate.MaxTypedMessage; the check's `limit` is what the dialog compares with.
export const FilesHeading = "Files:";
export const DefaultMessageLimit = 4000;

export type GiveFileStatus = "ok" | "control" | "space" | "invalid" | "relative" | "hidden" | "mention" | "backslash";

export type GiveAgentStatus =
    | "ready"
    | "working"
    | "waiting"
    | "error"
    | "notlocal"
    | "noadapter"
    | "noagent"
    | "othertab"
    | "gone";

export type GiveFileCheck = { path: string; text?: string; status: GiveFileStatus; outside?: boolean };

// agent, started and sessionid name the run wavesrv saw: the giving carries them back (GiveRequest), so that another
// agent started in the same pane meanwhile never receives what was meant for this one.
export type GiveAgentCheck = {
    blockid: string;
    status: GiveAgentStatus;
    agent?: string;
    started?: number;
    sessionid?: string;
};

export type GiveCheck = { files: GiveFileCheck[]; agents: GiveAgentCheck[]; limit: number };

export type GiveCheckRequest = {
    panelblockid: string;
    paths: string[];
    conn?: string;
    project?: string;
    agentblockids: string[];
};

// The message is not part of it: wavesrv builds it from the instruction and the paths.
export type GiveRequest = {
    panelblockid: string;
    agentblockid: string;
    instruction: string;
    paths: string[];
    conn?: string;
    agent: string;
    started?: number;
    sessionid?: string;
};

export type GiveResponse = {
    result: string;
    submitted?: boolean;
    code?: string;
    agentname?: string;
    message: string;
    messagetext?: { code: string; vars?: Record<string, string> };
    count?: number;
    limit?: number;
    left?: number;
};

// Same cleaning as termupdate.CleanMessage: line breaks are kept (a carriage return and the line and paragraph
// separators become one), a tab stays (inside a bracketed paste it is a character), every other control character is
// dropped, and the edges are trimmed the way Go trims white space, which is not the way String.trim does (a byte order
// mark is not white space).
// eslint-disable-next-line no-control-regex
const ControlChars = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const EdgeSpace =
    /^[\t\n \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\t\n \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$/g;

export function cleanInstruction(text: string): string {
    return (text ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(/[\u2028\u2029]/g, "\n")
        .replace(ControlChars, "")
        .replace(EdgeSpace, "");
}

// The message wavesrv types: the cleaned instruction, the Files: line, one path as the message names it per line.
export function composeMessage(instruction: string, texts: string[]): string {
    return `${cleanInstruction(instruction)}\n${FilesHeading}\n${texts.join("\n")}`;
}

// The limit counts characters, not UTF-16 code units.
export function messageLength(message: string): number {
    return Array.from(message ?? "").length;
}

function hex(code: number): string {
    return code.toString(16).toUpperCase().padStart(4, "0");
}

// Every character that draws nothing or turns the text around: the format characters (Cf: direction marks, joiners, the
// soft hyphen, tag characters, the byte order mark...) and the default ignorable ones (the variation selectors, the
// Hangul fillers...), which no font shows. pkg/molten/filegive leaves out of the message the ones that have no ordinary
// use in a name (hiddenInName); the others are sent and shown, so that a crafted name never passes for another one.
const DrawsNothing = /^[\p{Cf}\p{Default_Ignorable_Code_Point}]$/u;

function isHidden(ch: string): boolean {
    const code = ch.codePointAt(0);
    return (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029 || DrawsNothing.test(ch);
}

type GraphemeSegmenter = { segment(text: string): Iterable<{ segment: string }> };

// Not through the lib's types (the project targets ES6), and absent where the engine lacks them: the callers then draw
// every character apart, which only tells more.
const Graphemes: GraphemeSegmenter = (() => {
    const Segmenter = (
        Intl as unknown as {
            Segmenter?: new (locale: string, options: { granularity: "grapheme" }) => GraphemeSegmenter;
        }
    ).Segmenter;
    return Segmenter == null ? null : new Segmenter("en", { granularity: "grapheme" });
})();

// A grapheme that is one whole emoji of Unicode's recommended set (RGI: a family, a heart, a flag, a thumb with a skin
// tone). The `v` flag is written in a string: the project's target is below the one that has it as a literal.
const WholeEmoji: RegExp = (() => {
    try {
        return new RegExp("^\\p{RGI_Emoji}$", "v");
    } catch {
        return null;
    }
})();

const TagCharacters = /[\u{E0000}-\u{E007F}]/u;

// Emoji need joiners and U+FE0F: a name that holds one as a whole emoji would read as a row of code points if each were
// told. A whole emoji draws as the picture it is, so nothing in it passes for something else. Tag characters are kept
// apart: the only emoji that holds them is a flag of a region (England, Scotland, Wales), and wavesrv leaves out every
// name with a tag character (hiddenInName), which the row then has to explain.
function isWholeEmoji(grapheme: string): boolean {
    return WholeEmoji != null && WholeEmoji.test(grapheme) && !TagCharacters.test(grapheme);
}

function graphemesOf(text: string): string[] {
    return Graphemes == null ? Array.from(text) : Array.from(Graphemes.segment(text), (part) => part.segment);
}

// A name or a path as the developer can read it: a control character is its control picture (an escape is ␛), and a
// character that draws nothing or turns the text around (a direction mark) is its code point, so that a crafted name
// cannot pass for another one. A whole standard emoji is drawn as it is; a joiner between letters, U+FE0F after a
// letter, a second U+FE0F, a lone joiner, a direction override or a tag stay told.
export function visibleText(text: string): string {
    const source = text ?? "";
    if (Graphemes == null || WholeEmoji == null || !Array.from(source).some(isHidden)) {
        return revealed(source);
    }
    let rtn = "";
    for (const grapheme of graphemesOf(source)) {
        rtn += isWholeEmoji(grapheme) ? grapheme : revealed(grapheme);
    }
    return rtn;
}

function revealed(text: string): string {
    let rtn = "";
    for (const ch of text) {
        const code = ch.codePointAt(0);
        if (code < 0x20) {
            rtn += String.fromCodePoint(0x2400 + code);
        } else if (code === 0x7f) {
            rtn += "\u2421";
        } else if (isHidden(ch)) {
            rtn += `\u27e8U+${hex(code)}\u27e9`;
        } else {
            rtn += ch;
        }
    }
    return rtn;
}

// The message shown line by line: its own line breaks stay, whatever else is hidden is told.
export function visibleMessage(message: string): string {
    return (message ?? "").split("\n").map(visibleText).join("\n");
}

function trimmedPath(path: string): string {
    const clean = (path ?? "").replace(/\/+$/, "");
    return clean === "" && (path ?? "").startsWith("/") ? "/" : clean;
}

export function isFolderPath(path: string): boolean {
    return (path ?? "").length > 1 && path.endsWith("/");
}

export function fileName(path: string): string {
    const clean = trimmedPath(path);
    if (clean === "/") {
        return "/";
    }
    return clean.slice(clean.lastIndexOf("/") + 1);
}

// How many characters of a long name keep their place at its end when the line is too short for it.
export const NameTail = 12;

// A name in two parts, so that a line too short for it cuts the head and keeps the tail: its end (the extension, which
// tells what a file is) shows as well as its start. A short name is one part. The cut falls between two graphemes, never
// inside an emoji, which each part would then draw as code points.
export function splitName(name: string, tail = NameTail): [string, string] {
    const chars = graphemesOf(name ?? "");
    if (chars.length <= tail * 2) {
        return [name ?? "", ""];
    }
    return [chars.slice(0, chars.length - tail).join(""), chars.slice(chars.length - tail).join("")];
}

// The folder that holds the entry, with the home folder as ~ (a remote panel has no home of this computer).
export function fileFolder(path: string, home: string, remote: boolean): string {
    const clean = trimmedPath(path);
    const at = clean.lastIndexOf("/");
    if (at < 0) {
        return "";
    }
    const folder = at === 0 ? "/" : clean.slice(0, at);
    const base = (home ?? "").replace(/\/+$/, "");
    if (remote || base === "") {
        return folder;
    }
    if (folder === base) {
        return "~";
    }
    return folder.startsWith(`${base}/`) ? `~${folder.slice(base.length)}` : folder;
}

export function leftOutKey(status: GiveFileStatus): string {
    return `fileSelect.giveDialog.left.${status}`;
}

// The files that are named to the agent, in the listing's order.
export function sendableTexts(check: GiveCheck): string[] {
    return (check?.files ?? []).filter((file) => file.status === "ok").map((file) => file.text ?? "");
}

export function outsideCount(check: GiveCheck): number {
    return (check?.files ?? []).filter((file) => file.status === "ok" && file.outside).length;
}

// The agents of the blocks of one tab, and no others: the dialog never offers an agent of another view.
export function tabAgentsAtom(tabAtom: Atom<Tab>, dataAtom: Atom<AgentStatesData>): Atom<AgentStateInfo[]> {
    return atom((get) => readAgentsOfBlocks(get, dataAtom, get(tabAtom)?.blockids ?? []));
}

// pin: the run wavesrv saw in this pane (provider, start, session), which the giving names again.
export type GiveAgentPin = { agent: string; started?: number; sessionid?: string };

export type GiveAgentRow = { blockId: string; info: AgentStateInfo; status: GiveAgentStatus; pin?: GiveAgentPin };

// What an agent's state says before wavesrv has answered; the answer replaces it.
function statusOfState(info: AgentStateInfo): GiveAgentStatus {
    switch (agentPromptState(info)) {
        case "working":
            return "working";
        case "waiting":
            return "waiting";
        case "error":
            return "error";
    }
    return "ready";
}

// The agents of the panel's own tab, each with what wavesrv says of it. An agent that cannot receive is listed with its
// reason and cannot be chosen.
export function giveAgentRows(infos: AgentStateInfo[], check: GiveCheck): GiveAgentRow[] {
    const answered = new Map<string, GiveAgentCheck>((check?.agents ?? []).map((a) => [a.blockid, a]));
    return (infos ?? [])
        .filter((info) => info != null && !info.own)
        .map((info) => {
            const answer = answered.get(info.blockid);
            const pin = answer?.agent
                ? { agent: answer.agent, started: answer.started, sessionid: answer.sessionid }
                : null;
            return { blockId: info.blockid, info, status: answer?.status ?? statusOfState(info), pin };
        });
}

export function canReceive(row: GiveAgentRow): boolean {
    return row.status === "ready";
}

// Changes when what the check depends on changes: the agents of the tab and the state of each.
export function agentsKey(infos: AgentStateInfo[]): string {
    return (infos ?? [])
        .filter((info) => info != null && !info.own)
        .map((info) => `${info.blockid}:${agentPromptState(info) ?? ""}`)
        .join("|");
}

export type SendBlock = "need" | "checking" | "nofiles" | "toolong";

// Why Send is off, null when it is on: it waits for words and an agent, for wavesrv's check, for a file it can name and
// for a message that fits.
export function sendBlock(instruction: string, chosen: GiveAgentRow, check: GiveCheck, limit: number): SendBlock {
    if (cleanInstruction(instruction) === "" || chosen == null || !canReceive(chosen)) {
        return "need";
    }
    if (check == null || chosen.pin == null) {
        return "checking";
    }
    const texts = sendableTexts(check);
    if (texts.length === 0) {
        return "nofiles";
    }
    if (messageLength(composeMessage(instruction, texts)) > limit) {
        return "toolong";
    }
    return null;
}

export type GiveOutcomeKind = "sent" | "typed" | "refused";

// Typed and submitted once, typed without Enter (the prompt may hold a draft, or its shell mode is not known), or
// nothing typed.
export function outcomeKind(res: GiveResponse): GiveOutcomeKind {
    if (res?.result !== "sent") {
        return "refused";
    }
    return res.submitted ? "sent" : "typed";
}
