// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of an agent's session (FR-CONV-002, #3069): what wavesrv builds of the session's transcript
// (pkg/molten/companion/timeline.go, conversation.go) and the pure rules of the window that shows it. wavesrv answers
// with the turns that changed since the revision the window holds, and the window folds them into what it keeps. Pure,
// so it is tested without a window.

import type { ServerText } from "../i18n/server-text";
import { ConvRequests, keepRequests } from "./request-model";

// must match pkg/molten/agentcompanion.go
export const ConversationCommand = "moltenconversation";
export const ConversationCloseCommand = "moltenconversationclose";
export const ConversationEarlierCommand = "moltenconversationearlier";
export const ConversationEvent = "molten:conversation";

// must match pkg/molten/companion/conversation.go
export type ConversationStatus = "loading" | "ready" | "reason";

// must match pkg/molten/companion/timeline.go
export type ConvItemKind = "user" | "text" | "tool" | "compact" | "clear" | "queued" | "unknown" | "plan";
export type ConvFamily = "read" | "edit" | "command" | "search" | "web" | "agent" | "question" | "other";

// must match ConvImage in pkg/molten/companion/timeline.go: the number of an image in the session and the time of its
// message, which wavesrv reads it by, and its place in the item's text (#3159), 0 at its start. Never a path or an address.
export type ConvImage = { n: number; at?: number; pos?: number };

// must match ConvEdit in pkg/molten/companion/timeline.go: what one call changed in one file, as unified hunks.
export type ConvEdit = {
    path: string;
    kind?: string;
    added?: number;
    removed?: number;
    diff?: string;
    cut?: boolean;
};

// must match Todo in pkg/molten/companion/session.go
export type ConvPlanStep = { text: string; status: string; at?: number };

// must match ConvAsked in pkg/molten/companion/timeline.go: one question of the agent's question tool and the answer the
// transcript records for it.
export type ConvAsked = { question: string; answer?: string; answered?: boolean };

// must match ConvToolCall in pkg/molten/companion/timeline.go
export type ConvToolCall = {
    name: string;
    family: ConvFamily;
    target?: string;
    input?: string;
    inputcut?: boolean;
    result?: string;
    resultcut?: boolean;
    toolarge?: boolean;
    error?: boolean;
    added?: number;
    removed?: number;
    path?: string;
    edits?: ConvEdit[];
    // How many files the call changed in all: more than edits holds when it changed more than the timeline keeps.
    files?: number;
    approval?: boolean;
    done?: boolean;
    asked?: ConvAsked[];
};

// must match ConvItem in pkg/molten/companion/timeline.go
export type ConvItem = {
    key: string;
    rev: number;
    kind: ConvItemKind;
    at?: number;
    id?: string;
    // The agent's message a call was made in: the calls of one message are steps of their own.
    msgid?: string;
    text?: string;
    tool?: ConvToolCall;
    images?: ConvImage[];
    plan?: ConvPlanStep[];
    count?: number;
    cut?: boolean;
};

// must match ConvSubagent in pkg/molten/companion/timeline.go
export type ConvSubagent = {
    id: string;
    description?: string;
    kind?: string;
    state: string;
    background?: boolean;
    started?: number;
    ended?: number;
    since?: number;
    waiting?: boolean;
    parentid?: string;
};

// must match ConvTurn in pkg/molten/companion/timeline.go. In an answer, items holds the items that changed and
// itemkeys all of them, in order; what the window keeps holds every item, in order.
export type ConvTurn = {
    key: string;
    rev: number;
    start?: number;
    end?: number;
    ended?: boolean;
    interrupted?: boolean;
    cut?: boolean;
    items?: ConvItem[];
    itemkeys?: string[];
};

// must match ConversationSession in pkg/molten/companion/conversation.go
export type ConversationSession = {
    name?: string;
    title?: string;
    command?: string;
    model?: string;
    effort?: string;
    format?: string;
    started?: number;
    past?: boolean;
};

// must match ConversationContext in pkg/molten/companion/contextuse.go: the share of the context window the agent says the
// session uses, whole percent. Absent when the agent did not say: the view draws no gauge then (FR-CONV-003, AC-10).
export type ConversationContext = { percent: number };

// must match ConversationView in pkg/molten/companion/conversation.go
export type ConversationView = {
    blockid: string;
    status: ConversationStatus;
    message?: string;
    messagetext?: ServerText;
    rev: number;
    session?: ConversationSession;
    ended?: boolean;
    turns?: ConvTurn[];
    keys?: string[];
    earlier?: boolean;
    subagents?: ConvSubagent[];
    context?: ConversationContext;
    // The messages that are requests MoltenTerm typed (FR-CONV-007, #3166), whole at every answer.
    requests?: ConvRequests[];
};

// must match ConversationEarlier in pkg/molten/companion/timeline_page.go: the turns before the oldest one the window
// holds, oldest first, each one over.
export type ConversationEarlierPage = {
    blockid: string;
    turns?: ConvTurn[];
    requests?: ConvRequests[];
    earlier?: boolean;
    unreadable?: boolean;
};

// What the window keeps of the conversation: complete turns, oldest first, and the revision it holds.
export type ConversationState = {
    status: ConversationStatus;
    message: string;
    messagetext?: ServerText;
    rev: number;
    session?: ConversationSession;
    ended: boolean;
    turns: ConvTurn[];
    earlier: boolean;
    subagents: ConvSubagent[];
    context?: ConversationContext;
    requests?: ConvRequests[];
};

export function emptyConversation(status: ConversationStatus = "loading"): ConversationState {
    return { status, message: "", rev: 0, ended: false, turns: [], earlier: false, subagents: [] };
}

export type Folded = {
    state: ConversationState;
    // What wavesrv sent does not fit what the window holds (a turn or an item it never received, a revision that went
    // back): ask again from the start.
    reset: boolean;
};

function mergeTurn(held: ConvTurn, delta: ConvTurn): ConvTurn {
    const changed = delta.items ?? [];
    if (delta.itemkeys == null) {
        return { ...delta, items: changed, itemkeys: undefined };
    }
    const byKey = new Map<string, ConvItem>();
    for (const item of held?.items ?? []) {
        byKey.set(item.key, item);
    }
    for (const item of changed) {
        byKey.set(item.key, item);
    }
    const items: ConvItem[] = [];
    for (const key of delta.itemkeys) {
        const item = byKey.get(key);
        if (item == null) {
            return null;
        }
        items.push(item);
    }
    return { ...delta, items, itemkeys: undefined };
}

const SessionFields: (keyof ConversationSession)[] = [
    "name",
    "title",
    "command",
    "model",
    "effort",
    "format",
    "started",
    "past",
];

function sameSession(a: ConversationSession, b: ConversationSession): boolean {
    return SessionFields.every((field) => a?.[field] === b?.[field]);
}

// The answer of a lease's renewal, when nothing happened since: the window keeps what it holds, so the view is not drawn
// again every 15 s.
function unchanged(state: ConversationState, view: ConversationView): boolean {
    if (state.status !== "ready" || view.rev !== state.rev || (view.turns?.length ?? 0) > 0) {
        return false;
    }
    const keys = view.keys ?? [];
    return (
        keys.length === state.turns.length &&
        keys.every((key, index) => state.turns[index].key === key) &&
        state.ended === (view.ended === true) &&
        state.earlier === (view.earlier === true) &&
        sameSession(state.session, view.session) &&
        sameSubagents(state.subagents, view.subagents ?? []) &&
        keepRequests(state.requests, view.requests) === state.requests &&
        state.context?.percent === view.context?.percent
    );
}

// At most a couple of dozen small entries, which wavesrv sends whole at every answer: told apart by their content.
function sameSubagents(a: ConvSubagent[], b: ConvSubagent[]): boolean {
    return a === b || JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

// foldConversation puts wavesrv's answer into what the window holds. A turn or an item that did not change keeps its
// object, so the rows of a long conversation that a delta leaves alone are not drawn again. fresh: the answer is to a
// request from the start, which holds every turn whole, so it replaces what the window held.
export function foldConversation(state: ConversationState, view: ConversationView, fresh = false): Folded {
    if (view == null) {
        return { state, reset: false };
    }
    if (view.status === "loading") {
        // wavesrv has not looked yet: what the window already shows stays, as the companion's does (#2154).
        return { state: state.status === "ready" ? state : emptyConversation("loading"), reset: false };
    }
    if (view.status === "reason") {
        return {
            state: {
                ...emptyConversation("reason"),
                message: view.message ?? "",
                messagetext: view.messagetext,
                rev: view.rev ?? 0,
            },
            reset: false,
        };
    }
    if (view.status !== "ready") {
        return { state, reset: false };
    }
    if (!fresh && state.status === "ready" && (view.rev ?? 0) < state.rev) {
        return { state, reset: true };
    }
    if (!fresh && unchanged(state, view)) {
        return { state, reset: false };
    }
    const held = new Map<string, ConvTurn>();
    for (const turn of fresh ? [] : state.turns) {
        held.set(turn.key, turn);
    }
    const changed = new Map<string, ConvTurn>();
    for (const turn of view.turns ?? []) {
        changed.set(turn.key, turn);
    }
    const turns: ConvTurn[] = [];
    for (const key of view.keys ?? []) {
        const delta = changed.get(key);
        const before = held.get(key);
        if (delta == null) {
            if (before == null) {
                return { state, reset: true };
            }
            turns.push(before);
            continue;
        }
        const merged = mergeTurn(before, delta);
        if (merged == null) {
            return { state, reset: true };
        }
        turns.push(merged);
    }
    return {
        state: {
            status: "ready",
            message: "",
            rev: view.rev ?? 0,
            session: view.session,
            ended: view.ended === true,
            turns,
            earlier: view.earlier === true,
            subagents: sameSubagents(state.subagents, view.subagents ?? []) ? state.subagents : (view.subagents ?? []),
            context: view.context,
            requests: keepRequests(state.requests, view.requests),
        },
        reset: false,
    };
}

// The sub-agents the strip lists: the ones at work, quiet, stopped or failed stay, and one that finished leaves once the turn
// it ended in is over and the next has begun (it ended before the last turn started; its start stands for its end when that is
// not known). With no turn to tell, all stay.
export function visibleSubagents(subagents: ConvSubagent[], last: ConvTurn | undefined): ConvSubagent[] {
    const begun = last?.start;
    if (begun == null || subagents == null) {
        return subagents;
    }
    const kept = subagents.filter((sub) => sub.state !== "done" || (sub.ended ?? sub.started ?? begun) >= begun);
    return kept.length === subagents.length ? subagents : kept;
}

export type ToolState = "done" | "failed" | "waiting" | "pending" | "unknown";

// What the list holds of the turns before the ones wavesrv keeps (conversation-earlier.ts): the turns read so far, oldest
// first, whether more can be read, whether a page is being read, and whether the rest is left to the terminal.
export type EarlierHeld = {
    turns: ConvTurn[];
    more: boolean;
    loading: boolean;
    terminal: boolean;
    // The requests of these turns' messages.
    requests?: ConvRequests[];
};

export const NoEarlier: EarlierHeld = { turns: [], more: false, loading: false, terminal: false };

// A row of the list: a turn with what it holds, or one of the lines the view adds around them.
export type ConversationRowKind = "turn" | "earlier" | "ended";

export type ConversationRow = {
    key: string;
    kind: ConversationRowKind;
    turn?: ConvTurn;
    // The turn is the last one and nothing says it is over: what it does goes on.
    open?: boolean;
    // For the row of the earlier turns: what it offers.
    earlier?: "more" | "loading" | "terminal";
};

export type AskedLine = { question: string; answer: string; notAnswered: boolean };

// What a finished call of the question tool leaves in the conversation (FR-CONV-003, AC-12): each question and the answer
// the transcript records for it, so the lines are the same whoever answered and in whichever window. A question with no answer
// says it was not answered when the call was declined (it ended in error) or another question of the call was answered; a
// call that ended with no answer recorded at all (a record this version does not read) shows its questions alone, never a
// claim it was declined. null while the call waits, or for any other call.
export function askedLines(call: ConvToolCall): AskedLine[] | null {
    if (call == null || call.family !== "question" || !call.done || (call.asked?.length ?? 0) === 0) {
        return null;
    }
    const some = call.asked.some((asked) => asked.answered);
    return call.asked.map((asked) => ({
        question: asked.question,
        answer: asked.answered ? (asked.answer ?? "") : "",
        notAnswered: !asked.answered && (call.error === true || some),
    }));
}

// What the agent asks now and waits for: the questions of a call of its question tool that has no result, in a turn that is
// open, each as the record holds it (one line, its hidden characters as marks, cut at the adapter's cap). Empty when it asks
// nothing the record shows. For a session the view cannot answer, this is the only place the whole question is drawn.
export function waitingQuestions(state: ConversationState): string[] {
    const turns = state?.turns ?? [];
    const last = turns[turns.length - 1];
    if (last == null || last.ended) {
        return [];
    }
    for (const item of last.items ?? []) {
        const call = item.tool;
        if (call != null && call.family === "question" && !call.done && (call.asked?.length ?? 0) > 0) {
            return call.asked.map((asked) => asked.question);
        }
    }
    return [];
}

// The states of a sub-agent that is finished (ConvSubagent.state): it asks nothing more.
const SubagentFinished = new Set(["done", "failed", "stopped"]);

// The wait the agent's state tells is a question the transcript shows answered (#3104): the last call of the open turn is a
// question with its result, so nothing the transcript shows asks anything more. Codex runs no hook when its question is
// answered, and its state may still say it waits; a new dialog of the main session comes with a call of its own after that
// question. A sub-agent's dialog shows no call here, so while a sub-agent has not finished the wait is never proved answered.
export function waitAnswered(state: ConversationState): boolean {
    if ((state?.subagents ?? []).some((sub) => !SubagentFinished.has(sub.state) || sub.waiting === true)) {
        return false;
    }
    const turns = state?.turns ?? [];
    const last = turns[turns.length - 1];
    if (last == null || last.ended) {
        return false;
    }
    const calls = (last.items ?? []).filter((item) => item.tool != null);
    const call = calls[calls.length - 1]?.tool;
    return call != null && call.family === "question" && call.done === true;
}

// The last turn holds messages the agent queued and has not taken yet: stopping the agent sends them to it at once (the real
// trials of #3070), which the stop says before it is pressed (#3097).
export function holdsQueued(state: ConversationState): boolean {
    const turns = state?.turns ?? [];
    const last = turns[turns.length - 1];
    return (last?.items ?? []).some((item) => item.kind === "queued");
}

// What a call's row says of its outcome, never more than the transcript shows: a call with no result in a turn that went
// on, or in a session whose agent has stopped, says nothing, instead of claiming it still runs.
export function toolState(call: ConvToolCall, open: boolean): ToolState {
    if (call == null) {
        return "unknown";
    }
    if (call.error) {
        return "failed";
    }
    if (call.done) {
        return "done";
    }
    if (call.approval) {
        return open ? "waiting" : "unknown";
    }
    return open ? "pending" : "unknown";
}

// One row per turn: a turn is drawn as a whole (its messages, its steps, its answer), so that the list's heights are
// those of the turns. The turns held earlier come first, with the line that offers the ones before them.
export function conversationRows(state: ConversationState, earlier: EarlierHeld = NoEarlier): ConversationRow[] {
    const rows: ConversationRow[] = [];
    const offered = earlier.turns.length === 0 ? state.earlier : earlier.more || earlier.terminal;
    if (offered && state.turns.length > 0) {
        rows.push({
            key: "earlier",
            kind: "earlier",
            earlier: earlier.loading ? "loading" : earlier.terminal ? "terminal" : "more",
        });
    }
    const held = new Set(state.turns.map((turn) => turn.key));
    for (const turn of earlier.turns) {
        if (!held.has(turn.key)) {
            rows.push({ key: turn.key, kind: "turn", turn });
        }
    }
    const last = state.turns.length - 1;
    state.turns.forEach((turn, index) => {
        rows.push({ key: turn.key, kind: "turn", turn, open: index === last && !turn.ended && !state.ended });
    });
    if (state.ended && state.turns.length > 0) {
        rows.push({ key: "ended", kind: "ended" });
    }
    return rows;
}

// What names the session in the dialog: the agent's own name for it, else the first prompt, else the first command.
export function sessionTitle(session: ConversationSession): string {
    return (session?.name || session?.title || session?.command || "").trim();
}

function isControlChar(char: string): boolean {
    const code = char.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
}

// A link of the agent's text that the view makes clickable: http and https only, with a host. Any other address is
// shown as text, never opened (javascript:, file:, data:, a custom scheme). Returns the address to open, "" otherwise.
export function linkUrl(href: string): string {
    const text = (href ?? "").trim();
    // A host right after the slashes, and nothing the address parser would quietly drop or repair (a newline, a third
    // slash): what is shown and what is opened are then the same address.
    if (!/^https?:\/\/[^/\s?#]/i.test(text) || /\s/.test(text) || Array.from(text).some(isControlChar)) {
        return "";
    }
    try {
        const url = new URL(text);
        if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") {
            return "";
        }
        return url.href;
    } catch {
        return "";
    }
}

// Whether a link's text already says the address that opens: the same characters, or the same with the slash the
// parser adds to a bare host. A text that only looks like it (a look-alike letter in the host, which the parser turns
// into another address) is not the address, and the view shows the one that opens.
export function saysAddress(label: string, url: string): boolean {
    return label === url || `${label}/` === url;
}

// How near the end of the list the developer must be for the list to follow what arrives (px).
export const FollowThresholdPx = 48;

export function isNearEnd(scrollHeight: number, scrollTop: number, clientHeight: number): boolean {
    return scrollHeight - scrollTop - clientHeight <= FollowThresholdPx;
}
