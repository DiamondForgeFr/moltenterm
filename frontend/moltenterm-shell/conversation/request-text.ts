// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What an entry says of a request (FR-CONV-007, #3166), in the interface's language: wavesrv gives a kind and its parameters,
// never a sentence. What an agent or the developer wrote stays in their own words. Pure: the words come through the
// translate functions the caller holds.

import type { ConvRequest, RequestFile, RequestKind, RequestLeft, RequestMark } from "./request-model";
import { requestKindOf, RequestLeftKinds } from "./request-model";

export type RequestWords = {
    t: (key: string, vars?: Record<string, string | number>) => string;
    tCount: (key: string, count: number, vars?: Record<string, string | number>) => string;
};

const Base = "conversation.request";

// The parameters a sentence cannot do without. A request that lacks one is worded as a plain one.
const Needs: Partial<Record<RequestKind, string[]>> = {
    agent: ["text"],
    pagecomments: ["count"],
    prresume: ["pr"],
    reviewround: ["pr", "round"],
    rebase: ["pr"],
    rebasesecurity: ["pr", "fix"],
    rebasebatch: ["pr", "base"],
    checks: ["pr"],
    unblock: ["pr"],
    worktree: ["pr"],
    securityfix: ["count"],
    securitymore: ["count"],
    carry: ["pr", "target"],
    release: ["version"],
    ticket: ["ticket"],
    job: ["job"],
    trustgiven: ["project"],
    pipeline: ["project"],
    designchoice: ["mod"],
    designskip: ["mod"],
    designagree: ["mod"],
    designvalidate: ["mod"],
    designgiveup: ["mod"],
    briefing: ["pr"],
    review: ["pr"],
    question: ["pr"],
    discuss: ["pr"],
    translate: ["pr", "count"],
    sentallowed: ["to"],
    sentrefused: ["to"],
    sentfailed: ["to"],
};

// The kind whose sentence a request gets.
export function sentenceKindOf(request: ConvRequest): RequestKind {
    const kind = requestKindOf(request);
    const lacks = (Needs[kind] ?? []).some((name) => !request.params?.[name]);
    return lacks ? "plain" : kind;
}

export function countOf(request: ConvRequest): number {
    const count = Number(request.params?.count);
    return Number.isFinite(count) && count > 0 ? count : 1;
}

// The request in one sentence.
export function requestSentence({ t, tCount }: RequestWords, request: ConvRequest): string {
    const kind = sentenceKindOf(request);
    const params = request.params ?? {};
    const say = (name: string) => t(`${Base}.kind.${name}`, params);
    const sayCount = (name: string) => tCount(`${Base}.kind.${name}`, countOf(request), params);
    switch (kind) {
        case "agent":
            return params.text;
        case "pagecomments": {
            const where = params.page ? "" : "Unnamed";
            return sayCount(params.lead ? `pagecommentslead${where}` : `pagecomments${where}`);
        }
        case "securityfix":
        case "securitymore":
        case "translate":
            return sayCount(kind);
        case "rebase":
            return say(params.merged ? "rebaseMerged" : "rebase");
        case "subagent":
            return say(params.branch ? "subagent" : "subagentUnnamed");
        case "tab":
            return say(params.page ? "tab" : "tabUnnamed");
        case "question":
        case "discuss":
            return say(params.text ? `${kind}Text` : kind);
        default:
            return say(kind);
    }
}

// The kinds whose request MoltenTerm words itself, so that the interface can say what it asks.
const Asks: ReadonlySet<RequestKind> = new Set<RequestKind>([
    "pagecomments",
    "prresume",
    "reviewround",
    "rebase",
    "rebasesecurity",
    "rebasebatch",
    "checks",
    "unblock",
    "subagent",
    "worktree",
    "securityfix",
    "securitymore",
    "carry",
    "release",
    "ticket",
    "job",
    "trustgiven",
    "designchoice",
    "designskip",
    "designagree",
    "designgiveup",
    "translate",
    "brainstorm",
]);

// What MoltenTerm asks in its own words, "" when only the brief says it.
export function requestAsk({ t }: RequestWords, request: ConvRequest): string {
    const kind = sentenceKindOf(request);
    if (!Asks.has(kind)) {
        return "";
    }
    const params = request.params ?? {};
    if (kind === "pagecomments" && params.lead) {
        return t(`${Base}.ask.pagecommentslead`);
    }
    if (kind === "trustgiven" && params.command) {
        return t(`${Base}.ask.trustgivenCommand`, params);
    }
    return t(`${Base}.ask.${kind}`, params);
}

// What made MoltenTerm ask, for a request that follows something else, "" otherwise.
export function requestHappened({ t }: RequestWords, request: ConvRequest): string {
    const kind = sentenceKindOf(request);
    const params = request.params ?? {};
    if (kind === "rebasesecurity" || (kind === "rebase" && params.merged)) {
        return t(`${Base}.happened.${kind}`, params);
    }
    return "";
}

export function leftText({ t }: RequestWords, left: RequestLeft): string {
    if (!(RequestLeftKinds as readonly string[]).includes(left.kind)) {
        return left.name ?? "";
    }
    if (left.kind === "checks" && !left.name) {
        return t(`${Base}.left.checksUnnamed`);
    }
    return t(`${Base}.left.${left.kind}`, { name: left.name ?? "" });
}

// The lines of a file as a request gives them: "12", "12-30", or the sender's own words.
export function linesText({ t }: RequestWords, lines: string): string {
    const range = /^(\d{1,9})\s*[-–:]\s*(\d{1,9})$/.exec((lines ?? "").trim());
    if (range != null) {
        return t(`${Base}.lines.range`, { from: range[1], to: range[2] });
    }
    if (/^\d{1,9}$/.test((lines ?? "").trim())) {
        return t(`${Base}.lines.one`, { line: lines.trim() });
    }
    return lines ?? "";
}

export function fileNote(words: RequestWords, file: RequestFile): string {
    return [file.lines ? linesText(words, file.lines) : "", file.note ?? ""].filter((part) => part !== "").join(", ");
}

// What a mark's tip adds to what it shows, "" when nothing does.
export function markTip(words: RequestWords, mark: RequestMark, kind: string): string {
    if (mark.kind === "file") {
        return linesText(words, mark.title);
    }
    if (mark.kind === "page" && !mark.title && kind === "pagecomments") {
        return mark.branch ? words.t(`${Base}.mark.pageBranch`, { branch: mark.branch }) : words.t(`${Base}.mark.page`);
    }
    return mark.title ?? "";
}

// The tool and the project of the agent that sent it.
export function senderDetail(request: ConvRequest): string {
    return [request.from?.agentname, request.from?.project].filter((part) => !!part).join(" · ");
}
