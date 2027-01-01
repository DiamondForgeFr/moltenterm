// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What Brokk says of a request MoltenTerm sent (FR-BOSS-005, AC12, #2149): his sentence in the first person, where the
// request stands and where it comes from, in the interface's language. Everything comes from the record of the request, never
// from the line the agent received; an agent's own words come back in quotes. Pure: the words come through the translate
// functions the caller holds.

import type { ConvRequest, RequestKind, RequestStand, Standing } from "./request-model";
import { requestKindOf, standingOf } from "./request-model";
import { countOf, RequestWords, sentenceKindOf } from "./request-text";

const Base = "conversation.request.brokk";

// A pull request or a ticket of a sentence, which the view draws as the app's own mark.
export type SaidThing = { kind: "pr" | "ticket"; number: number; title: string };

export type Said = (string | SaidThing)[];

// Around the name of a thing in a worded sentence, which is cut there. A control character, so no text of a record holds it
// (pkg/molten/agentrequest keeps none), and none that would is let through.
const Cut = "\u0001";

function plain(text: string): string {
    return (text ?? "").split(Cut).join("");
}

function thingOf(request: ConvRequest, kind: "pr" | "ticket", value: string, markKind: string): SaidThing {
    const mark = (request.marks ?? []).find((one) => one.kind === markKind && one.label === `#${value}`);
    return { kind, number: Number(value), title: mark?.title ?? "" };
}

// The ticket a pull request is for, as its mark names it: "#48".
function ticketOf(request: ConvRequest): string {
    const label = (request.marks ?? []).find((mark) => mark.kind === "ticket")?.label ?? "";
    return /^#(\d{1,9})$/.exec(label)?.[1] ?? "";
}

// The sentences that say which ticket their pull request is for.
const ForTicket: ReadonlySet<RequestKind> = new Set<RequestKind>([
    "prresume",
    "reviewround",
    "rebase",
    "rebasesecurity",
    "checks",
    "unblock",
    "carry",
    "briefing",
]);

function thingsOf(request: ConvRequest, kind: RequestKind): Record<string, SaidThing> {
    const params = request.params ?? {};
    const ticket = kind === "ticket" ? params.ticket : ForTicket.has(kind) ? ticketOf(request) : "";
    const named: [string, SaidThing["kind"], string, string][] = [
        ["pr", "pr", params.pr, "pr"],
        ["merged", "pr", params.merged, "pr"],
        ["fix", "pr", params.fix, "security"],
        ["ticket", "ticket", ticket, "ticket"],
    ];
    const things: Record<string, SaidThing> = {};
    for (const [name, thing, value, markKind] of named) {
        if (/^\d{1,9}$/.test(value ?? "")) {
            things[name] = thingOf(request, thing, value, markKind);
        }
    }
    return things;
}

// Which sentence of the locales words a request.
function sentenceOf(kind: RequestKind, params: Record<string, string>): { name: string; counted: boolean } {
    switch (kind) {
        case "pagecomments":
            return { name: `pagecomments${params.lead ? "lead" : ""}${params.page ? "" : "Unnamed"}`, counted: true };
        case "securityfix":
        case "securitymore":
        case "translate":
            return { name: kind, counted: true };
        case "rebase":
            return { name: params.merged ? "rebaseMerged" : "rebase", counted: false };
        case "subagent":
            return { name: params.branch ? "subagent" : "subagentUnnamed", counted: false };
        case "tab":
            return { name: params.page ? "tab" : "tabUnnamed", counted: false };
        case "question":
        case "discuss":
            return { name: params.text ? `${kind}Text` : kind, counted: false };
        case "agent":
            return { name: "plain", counted: false };
    }
    return { name: kind, counted: false };
}

// The agent's name in the middle of a sentence, and at its start.
function agentIn({ t }: RequestWords, request: ConvRequest): string {
    return plain(request.to) || t(`${Base}.agent`);
}

function agentAt({ t }: RequestWords, request: ConvRequest): string {
    return plain(request.to) || t(`${Base}.agentStart`);
}

// The sentence, cut where a pull request or a ticket is named.
export function brokkSays(words: RequestWords, request: ConvRequest): Said {
    const kind = sentenceKindOf(request);
    const params = request.params ?? {};
    const things = thingsOf(request, kind);
    const vars: Record<string, string> = {};
    for (const [name, value] of Object.entries(params)) {
        vars[name] = plain(value);
    }
    for (const name of Object.keys(things)) {
        vars[name] = `${Cut}${name}${Cut}`;
    }
    vars.name = agentIn(words, request);
    vars.forTicket = ForTicket.has(kind) && things.ticket != null ? words.t(`${Base}.forTicket`, vars) : "";
    const { name, counted } = sentenceOf(kind, params);
    const key = `${Base}.kind.${name}`;
    const text = counted ? words.tCount(key, countOf(request), vars) : words.t(key, vars);
    return text
        .split(Cut)
        .map((part, index) => (index % 2 === 1 ? things[part] : part))
        .filter((part) => part !== "");
}

// The marks the sentence does not name already: the pictures, the page and the files, and a ticket it says nothing of.
export function marksBelow(request: ConvRequest, said: Said): ConvRequest["marks"] {
    const named = new Set(said.flatMap((part) => (typeof part === "string" ? [] : [`#${part.number}`])));
    return (request.marks ?? []).filter((mark) => !(mark.label && named.has(mark.label)));
}

// The requests that tell the agent what became of something: the message is its own result.
const Told: Partial<Record<RequestKind, "left" | "kept">> = {
    sentallowed: "left",
    sentrefused: "kept",
    sentfailed: "kept",
};

export function tellsItself(request: ConvRequest): boolean {
    return Told[sentenceKindOf(request)] != null;
}

export type BrokkStanding = Exclude<Standing, null> | { state: "sent" | "stopped" } | { state: "told"; left: boolean };

// What the turn of the request and the agent's state tell of it. open: the turn goes on. answered: the turn holds more than
// the request. ended: the turn is over. cut: the developer, or the end of the session, stopped it.
export type TurnFacts = { open: boolean; answered: boolean; ended: boolean; cut: boolean };

// Where a request stands, from sent to its result. null says nothing: a turn that ended with no word of the agent on the
// request is no proof of anything, and its answer is right below.
export function brokkStandingOf(
    request: ConvRequest,
    turn: TurnFacts,
    stand: RequestStand,
    since: number,
    ownWords: number
): BrokkStanding {
    const told = Told[sentenceKindOf(request)];
    if (told != null) {
        return { state: "told", left: told === "left" };
    }
    const known = standingOf(request, turn.open, stand, since, ownWords);
    if (known != null) {
        return known;
    }
    if (turn.cut) {
        return { state: "stopped" };
    }
    return turn.open || turn.ended || turn.answered ? null : { state: "sent" };
}

export type StandingWords = { lead: string; rest: string };

// How long a request is one the agent "just" received.
export const JustSentMs = 60_000;

// The words of the last line but for a running one, which shows a time. lead: what stands out.
export function standingWords(
    words: RequestWords,
    request: ConvRequest,
    standing: Exclude<BrokkStanding, { state: "running" }>,
    age: number
): StandingWords {
    const { t } = words;
    const name = agentAt(words, request);
    switch (standing.state) {
        case "told":
            return { lead: t(`${Base}.stand.${standing.left ? "left" : "kept"}`), rest: "" };
        case "sent":
            return { lead: t(`${Base}.stand.${age < JustSentMs ? "justSent" : "sent"}`, { name }), rest: "" };
        case "stopped":
            return { lead: t(`${Base}.stand.stopped`, { name }), rest: "" };
        case "done":
            return {
                lead: t(`${Base}.stand.done`),
                rest: standing.text === "" ? "" : t(`${Base}.stand.says`, { name, text: standing.text }),
            };
        case "waiting": {
            const text = standing.text;
            const quoted = text !== "" && !standing.worded;
            return {
                lead: t(`${Base}.stand.waiting`, { name }),
                rest: quoted ? t(`${Base}.stand.quote`, { text }) : text,
            };
        }
    }
}

// Who wrote what the request holds: its comments, its question or its brief may be another's than MoltenTerm's.
const Writers: Partial<Record<RequestKind, string>> = {
    pagecomments: "comments",
    reviewround: "review",
    translate: "review",
    question: "yours",
    discuss: "yours",
    ticket: "ticket",
    brainstorm: "brainstorm",
};

// Where the request comes from, for its details. A line no caller described says nothing but when: nobody knows whether a
// click asked for it. moment and clock: the request's time as time-format gives it, the same when it was today.
export function originText(
    { t }: RequestWords,
    request: ConvRequest,
    { moment, clock }: { moment: string; clock: string }
): string {
    const kind = requestKindOf(request);
    const when = t(`${Base}.origin.${moment === clock ? "at" : "on"}`, { time: moment });
    if (kind === "plain") {
        return t(`${Base}.origin.plain`, { when });
    }
    const how = t(`${Base}.origin.${request.click ? "click" : "noClick"}`, { when });
    return `${how} ${t(`${Base}.writer.${Writers[kind] ?? "none"}`)}`;
}
