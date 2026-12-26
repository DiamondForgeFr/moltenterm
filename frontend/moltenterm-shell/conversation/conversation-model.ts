// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of an agent's session (FR-CONV-002, #3069): what wavesrv builds of the session's transcript
// (pkg/molten/companion/timeline.go, conversation.go) and the pure rules of the window that shows it. wavesrv answers
// with the turns that changed since the revision the window holds, and the window folds them into what it keeps. Pure,
// so it is tested without a window.

import type { ServerText } from "../i18n/server-text";

// must match pkg/molten/agentcompanion.go
export const ConversationCommand = "moltenconversation";
export const ConversationCloseCommand = "moltenconversationclose";
export const ConversationEvent = "molten:conversation";

// must match pkg/molten/companion/conversation.go
export type ConversationStatus = "loading" | "ready" | "reason";

// must match pkg/molten/companion/timeline.go
export type ConvItemKind = "user" | "text" | "tool" | "compact" | "queued" | "unknown" | "image";
export type ConvFamily = "read" | "edit" | "command" | "search" | "web" | "agent" | "question" | "other";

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
    approval?: boolean;
    done?: boolean;
};

// must match ConvItem in pkg/molten/companion/timeline.go
export type ConvItem = {
    key: string;
    rev: number;
    kind: ConvItemKind;
    at?: number;
    id?: string;
    text?: string;
    tool?: ConvToolCall;
    count?: number;
    cut?: boolean;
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
};

export function emptyConversation(status: ConversationStatus = "loading"): ConversationState {
    return { status, message: "", rev: 0, ended: false, turns: [], earlier: false };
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
        sameSession(state.session, view.session)
    );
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
        },
        reset: false,
    };
}

// A row of the list: an item of a turn, or one of the lines the view adds around them.
export type ConversationRowKind = ConvItemKind | "interrupted" | "earlier" | "ended";

export type ConversationRow = {
    key: string;
    kind: ConversationRowKind;
    item?: ConvItem;
    // The tool call's state, for a row of kind tool.
    tool?: ToolState;
};

export type ToolState = "done" | "failed" | "waiting" | "pending" | "unknown";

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

export function conversationRows(state: ConversationState): ConversationRow[] {
    const rows: ConversationRow[] = [];
    if (state.earlier) {
        rows.push({ key: "earlier", kind: "earlier" });
    }
    const last = state.turns.length - 1;
    state.turns.forEach((turn, index) => {
        const open = index === last && !turn.ended && !state.ended;
        for (const item of turn.items ?? []) {
            rows.push({
                key: item.key,
                kind: item.kind,
                item,
                tool: item.kind === "tool" ? toolState(item.tool, open) : undefined,
            });
        }
        if (turn.interrupted) {
            rows.push({ key: `${turn.key}.interrupted`, kind: "interrupted" });
        }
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
