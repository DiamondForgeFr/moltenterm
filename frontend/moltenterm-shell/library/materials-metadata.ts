// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The metadata index of a material (FR-MAT-020): the keywords the developer edits, the about line an agent gave, the
// ticket's title, and what was read out of the copy, all kept by wavesrv on this computer (pkg/molten/materials). This
// file is the rules the viewer's information column shows them by; the calls to the registry are in
// materials-metadata-calls.ts.

import { pathBaseName } from "../workspace-project";
import { type Material, MaterialCopySecret } from "./materials-model";

// must match pkg/molten/agentmaterials.go and pkg/molten/materials/tags.go
export const MaterialTagCommand = "moltenmaterialtag";
export const MaterialTextCommand = "moltenmaterialtext";
export const MaterialMaxKeywords = 20;
export const MaterialKeywordMaxLength = 32;

// A file refused for a possible secret has no index entry: its text, its name, its keywords and its about line are never
// read nor shown, and its viewer has no metadata block (AC8).
export function materialIndexed(m: Material): boolean {
    return m != null && m.copy !== MaterialCopySecret;
}

// A keyword as the registry keeps it (CleanTag in tags.go): lower case, one word (the spaces and the signs that are not
// part of a word become a dash), at most 32 characters. The registry is the judge; this is what the field shows before it
// answers, so that a keyword already there is told at once.
export function normalizeKeyword(input: string): string {
    const raw = (input ?? "").trim().replace(/^#+/, "").toLowerCase();
    let out = "";
    let dash = false;
    for (const ch of raw) {
        if (/[\p{L}\p{Nd}\p{M}_+]/u.test(ch)) {
            out += ch;
            dash = false;
        } else if (ch === "." && out.length > 0 && !dash) {
            out += ch;
        } else if (!dash && out.length > 0) {
            out += "-";
            dash = true;
        }
    }
    const trim = (text: string) => text.replace(/^[-.]+|[-.]+$/g, "");
    const word = trim(out);
    const chars = Array.from(word);
    return chars.length > MaterialKeywordMaxLength ? trim(chars.slice(0, MaterialKeywordMaxLength).join("")) : word;
}

export function materialKeywords(m: Material): string[] {
    return materialIndexed(m) ? (m?.tags ?? []) : [];
}

export type KeywordCount = { keyword: string; count: number };

// The keywords the materials of a project use, the most used first: what the field proposes as the developer types.
export function projectKeywords(materials: Material[], project: string): KeywordCount[] {
    const counts = new Map<string, number>();
    for (const m of materials ?? []) {
        if (m == null || m.project !== project) {
            continue;
        }
        for (const keyword of materialKeywords(m)) {
            counts.set(keyword, (counts.get(keyword) ?? 0) + 1);
        }
    }
    return Array.from(counts, ([keyword, count]) => ({ keyword, count })).sort(
        (a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword)
    );
}

// The keywords to propose for what is typed: those that start with it, then those that hold it; never one the material has.
export function keywordSuggestions(known: KeywordCount[], typed: string, current: string[], limit = 6): KeywordCount[] {
    const text = normalizeKeyword(typed);
    if (!text) {
        return [];
    }
    const has = new Set(current ?? []);
    const starts: KeywordCount[] = [];
    const holds: KeywordCount[] = [];
    for (const entry of known ?? []) {
        if (has.has(entry.keyword) || entry.keyword === text) {
            continue;
        }
        if (entry.keyword.startsWith(text)) {
            starts.push(entry);
        } else if (entry.keyword.includes(text)) {
            holds.push(entry);
        }
    }
    return starts.concat(holds).slice(0, limit);
}

// What the field does with a keystroke (AC5): Enter adds the keyword that is typed, or the proposed one that is
// highlighted, Escape cancels, the arrows walk the proposals.
export type KeywordKey =
    | { do: "add"; keyword: string }
    | { do: "cancel" }
    | { do: "highlight"; index: number }
    | { do: "type" };

export function keywordKey(key: string, typed: string, suggestions: KeywordCount[], highlighted: number): KeywordKey {
    const count = suggestions?.length ?? 0;
    switch (key) {
        case "Escape":
            return { do: "cancel" };
        case "Enter": {
            if (highlighted >= 0 && highlighted < count) {
                return { do: "add", keyword: suggestions[highlighted].keyword };
            }
            const keyword = normalizeKeyword(typed);
            return keyword ? { do: "add", keyword } : { do: "cancel" };
        }
        case "ArrowDown":
            return count > 0
                ? { do: "highlight", index: highlighted + 1 >= count ? 0 : highlighted + 1 }
                : { do: "type" };
        case "ArrowUp":
            return count > 0
                ? { do: "highlight", index: highlighted <= 0 ? count - 1 : highlighted - 1 }
                : { do: "type" };
    }
    return { do: "type" };
}

// Why a keyword cannot be added to a material: "" when it can.
export type KeywordRefusal = "" | "empty" | "present" | "full";

export function keywordRefusal(current: string[], typed: string): KeywordRefusal {
    const keyword = normalizeKeyword(typed);
    if (!keyword) {
        return "empty";
    }
    if ((current ?? []).includes(keyword)) {
        return "present";
    }
    if ((current ?? []).length >= MaterialMaxKeywords) {
        return "full";
    }
    return "";
}

// The ticket row: its number and, when it is known, its title (AC2). Null for a material of no ticket.
export type TicketRow = { ticket: number; title: string };

export function materialTicketRow(m: Material): TicketRow {
    if (!materialIndexed(m) || !(m?.ticket > 0)) {
        return null;
    }
    return { ticket: m.ticket, title: (m.tickettitle ?? "").trim() };
}

export function materialAbout(m: Material): string {
    return materialIndexed(m) ? (m?.about ?? "").trim() : "";
}

// The text row (AC3): the first line of what was read, and what it is made of. Null for a kind that has no text, or a
// file with none to read (a scanned PDF): the row is not shown.
export type TextRow = { lead: string; words: number; headings: number; pages: number };

export function materialTextRow(m: Material): TextRow {
    const index = materialIndexed(m) ? m?.index : null;
    if (index == null || !(index.words > 0)) {
        return null;
    }
    return {
        lead: (index.lead ?? "").trim(),
        words: index.words,
        headings: index.headings ?? 0,
        pages: index.pages ?? 0,
    };
}

// The file row of "Where it comes from": the name of the file the material is, never the folder it is in. Empty for a link.
export function materialFileName(m: Material): string {
    if (m == null) {
        return "";
    }
    const name = (m.originalname ?? "").trim();
    if (name) {
        return name;
    }
    const path = m.original || m.shown || m.copypath || "";
    return path ? pathBaseName(path) : "";
}

// What a column asks the registry for answers later, and by then another material may be shown, or a later call may have
// begun: an answer is for the call that asked it. `start` begins a call and gives the check to make when it ends (false:
// drop the answer); `cancel` ends every call in flight, as when the column shows another material.
export type LatestCall = { start: () => () => boolean; cancel: () => void };

export function makeLatestCall(): LatestCall {
    let current = 0;
    return {
        start: () => {
            const mine = ++current;
            return () => mine === current;
        },
        cancel: () => {
            current++;
        },
    };
}

// How a call ended, and whether it ended too late to be shown (another material is shown, or a later call began). A failure
// is still a failure when it is late: the one who asked is told, but nothing of the old material is drawn in the new one.
export type Answer<T> = { late: boolean; ok: boolean; value?: T; error?: unknown };

export async function answerOf<T>(latest: LatestCall, call: () => Promise<T>): Promise<Answer<T>> {
    const current = latest.start();
    try {
        const value = await call();
        return { late: !current(), ok: true, value };
    } catch (error) {
        return { late: !current(), ok: false, error };
    }
}
