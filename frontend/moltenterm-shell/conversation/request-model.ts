// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The requests of a conversation (FR-CONV-007, #3166): the messages that are lines MoltenTerm typed in the agent's prompt, by
// itself or on a click of the developer. wavesrv alone says which messages those are, from the records it wrote when it typed
// (pkg/molten/agentrequest, whose match.go holds the rule): nothing here, nor in what draws an entry, reads the words of a
// message to tell. Pure, so it is tested without a window.

import type { CompanionImage } from "../companion/companion-tips-model";
import type { ConvTurn } from "./conversation-model";

// must match pkg/molten/agentcompanion.go
export const ConversationRequestCommand = "moltenconversationrequest";
export const ConversationPictureCommand = "moltenconversationpicture";

// must match the kinds of pkg/molten/agentrequest/request.go. A kind this version does not know is drawn as "plain".
export const RequestKinds = [
    "agent",
    "plain",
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
    "pipeline",
    "tab",
    "designchoice",
    "designskip",
    "designagree",
    "designvalidate",
    "designgiveup",
    "log",
    "briefing",
    "review",
    "question",
    "discuss",
    "translate",
    "brainstorm",
    "sentallowed",
    "sentrefused",
    "sentfailed",
] as const;

export type RequestKind = (typeof RequestKinds)[number];

// must match the marks of pkg/molten/agentrequest/request.go
export const RequestMarkKinds = ["image", "page", "pr", "ticket", "security", "file"] as const;

export type RequestMarkKind = (typeof RequestMarkKinds)[number];

// must match what is left on a pull request, in pkg/molten/agentrequest/request.go
export const RequestLeftKinds = [
    "checks",
    "conflicts",
    "cannotrebase",
    "behind",
    "changes",
    "draft",
    "report",
    "round",
    "localci",
] as const;

export type RequestLeftKind = (typeof RequestLeftKinds)[number];

// must match pkg/molten/agentrequest/files.go
export const RequestOutcomeStates = ["done", "needsyou"] as const;

// How long wavesrv keeps the whole request, in days. must match Retention in pkg/molten/agentrequest/store.go
export const RequestKeptDays = 30;

// must match Sender in pkg/molten/agentrequest/request.go
export type RequestSender = { name?: string; agent?: string; agentname?: string; project?: string };

// must match Mark in pkg/molten/agentrequest/request.go
export type RequestMark = { kind: string; n?: number; label?: string; title?: string; branch?: string };

// must match Outcome in pkg/molten/agentrequest/files.go
export type RequestOutcome = { state: string; text?: string };

// must match ConvRequest in pkg/molten/companion/requests.go: the short form.
export type ConvRequest = {
    id: string;
    kind: string;
    params?: Record<string, string>;
    // The agent that sent it; without one, MoltenTerm did.
    from?: RequestSender;
    // A click of the developer asked for it.
    click?: boolean;
    // The sender waits for an answer.
    reply?: boolean;
    marks?: RequestMark[];
    to?: string;
    at: number;
    outcome?: RequestOutcome;
    // The whole request is no longer kept.
    gone?: boolean;
};

// must match ConvRequests in pkg/molten/companion/requests.go: what the message of a key is made of, the requests and then
// the developer's own words after them.
export type ConvRequests = { key: string; requests: ConvRequest[]; rest?: string };

// must match Comment, Left, File and Kept in pkg/molten/agentrequest
export type RequestComment = { n: number; text?: string; element?: string; picture?: string };
export type RequestLeft = { kind: string; name?: string };
export type RequestFile = { name: string; lines?: string; note?: string };
export type RequestWhole = {
    context?: string;
    asked?: string;
    comments?: RequestComment[];
    left?: RequestLeft[];
    files?: RequestFile[];
    // The line as it was typed, absent when it named a page of a private browser.
    line?: string;
    brief?: string;
};

// must match ConversationRequestView in pkg/molten/companion/requests.go: no request once it is no longer kept.
export type ConversationRequestView = { request?: RequestWhole };

// The two questions a window asks of a request it shows.
export type RequestReader = {
    // null: the whole request is no longer kept.
    whole: (id: string) => Promise<RequestWhole>;
    picture: (id: string, n: number) => Promise<CompanionImage>;
};

type RequestCall = (command: string, data: unknown) => Promise<unknown>;

// wavesrv answers only the view that holds the lease of the terminal's session, for a request that session shows.
export function makeRequestReader(blockId: string, viewId: string, call: RequestCall): RequestReader {
    const args = (id: string) => ({ blockid: blockId, viewid: viewId, id });
    return {
        whole: async (id) => {
            const answer = (await call(ConversationRequestCommand, args(id))) as ConversationRequestView;
            return answer?.request ?? null;
        },
        picture: async (id, n) => (await call(ConversationPictureCommand, { ...args(id), n })) as CompanionImage,
    };
}

// The kind an entry is worded by: one this version knows, or the plain one.
export function requestKindOf(request: ConvRequest): RequestKind {
    return (RequestKinds as readonly string[]).includes(request.kind) ? (request.kind as RequestKind) : "plain";
}

// A few small entries, which wavesrv sends whole at every answer: told apart by their content, so that an answer that changed
// none of them draws no entry again.
export function keepRequests(held: ConvRequests[], next: ConvRequests[]): ConvRequests[] {
    const same = JSON.stringify(held ?? []) === JSON.stringify(next ?? []);
    return same ? held : next;
}

// The requests of the messages these turns hold.
export function requestsOfTurns(list: ConvRequests[], turns: ConvTurn[]): ConvRequests[] {
    if ((list?.length ?? 0) === 0) {
        return undefined;
    }
    const keys = new Set(turns.flatMap((turn) => (turn.items ?? []).map((item) => item.key)));
    const of = list.filter((entry) => keys.has(entry.key));
    return of.length > 0 ? of : undefined;
}

// Every request of the list, by the message it is: the turns wavesrv keeps say it last.
export function requestsByKey(earlier: ConvRequests[], live: ConvRequests[]): Map<string, ConvRequests> {
    return new Map([...(earlier ?? []), ...(live ?? [])].map((entry) => [entry.key, entry]));
}

// What the agent does now, for the entry of the turn that goes on. worded: the reason is MoltenTerm's words, not the agent's.
export type RequestStand = { state: "running" } | { state: "waiting"; reason: string; worded?: boolean };

// When the developer last wrote to the agent themselves, 0 when the turns hold no message of theirs.
export function lastOwnWords(turns: ConvTurn[], byKey: Map<string, ConvRequests>): number {
    for (let i = (turns?.length ?? 0) - 1; i >= 0; i--) {
        const own = [...(turns[i].items ?? [])]
            .reverse()
            .find((item) => item.kind === "user" && (!byKey.has(item.key) || !!byKey.get(item.key).rest));
        if (own != null) {
            return own.at ?? 0;
        }
    }
    return 0;
}

// Where a request stands, as its entry says it. The agent's own line comes first; else, in the turn that goes on, what the
// agent does now. null says nothing: nothing recorded tells.
export type Standing =
    | { state: "done"; text: string }
    | { state: "waiting"; text: string; worded?: boolean }
    | { state: "running"; since: number }
    | null;

// since: when the agent took the request. ownWords: when the developer last wrote to it. A line that says the agent needs
// the developer holds until they write to it: what it needed was answered then, and the line says nothing of what followed.
export function standingOf(
    request: ConvRequest,
    open: boolean,
    stand: RequestStand,
    since: number,
    ownWords = 0
): Standing {
    const outcome = request.outcome;
    if (outcome?.state === "done") {
        return { state: "done", text: outcome.text ?? "" };
    }
    if (outcome?.state === "needsyou" && ownWords <= (since ?? 0)) {
        return { state: "waiting", text: outcome.text ?? "" };
    }
    if (!open || stand == null) {
        return null;
    }
    return stand.state === "waiting"
        ? { state: "waiting", text: stand.reason, worded: stand.worded }
        : { state: "running", since };
}
