// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The messages that wait for the agent, as a window shows them (#3212). wavesrv holds them and sends them by itself
// (pkg/molten/termupdate/outbox.go): a window only asks for a message to be taken, taken back, or sent after a question, and
// says where each one is. The words of a reason are the locales' (conversation.outbox.reason.*): a Go test fails when a reason has
// none (TestEveryReasonHasItsWayOut). Pure.

import type { ConversationState, ConvTurn } from "../conversation-model";
import type { Mention } from "./composer-agents";
import type { DraftImage } from "./composer-attach";
import { echoText, findEchoes } from "./composer-echo";
import { wordsSent } from "./composer-marks";
import type { ConversationKind } from "./composer-types";
import type { SharedImage } from "./shared-draft";

// must match the outPhase constants in pkg/molten/termupdate/outbox.go
export type OutboxPhase = "waiting" | "typing" | "entered" | "asking";

// must match InputReasonAgentList in pkg/molten/termupdate/outboxreasons.go
export const AgentListReason = "agentlist";

// must match OutboxItem in pkg/molten/termupdate/outbox.go. way, act, stuck: see outReason in outboxreasons.go.
export type OutboxItem = {
    id: string;
    text: string;
    images?: SharedImage[];
    at: number;
    phase: OutboxPhase;
    reason?: string;
    program?: string;
    way?: "waits" | "repairs" | "asks";
    act?: "send" | "anyway";
    stuck?: boolean;
    cancelling?: boolean;
    enteredat?: number;
    agentname?: string;
};

// must match OutboxRead in pkg/molten/termupdate/outbox.go
export type OutboxRead = { id: string; sentat: number; numbers?: number[]; kind?: ConversationKind; late?: boolean };

// What a window asks of the outbox, one thing a call: must match DraftRequest in pkg/molten/termupdate/draftdesk.go
export type OutboxAsk = { send?: { id: string; agent?: string }; cancel?: string; resend?: string };

// A message that waits, as this window draws it: with the marks of its images, and of the agents it names where it was written here.
export type OutMessage = {
    item: OutboxItem;
    text: string;
    images: DraftImage[];
    mentions?: Mention[];
    run: string;
};

type Say = (key: string, vars?: Record<string, string>) => string;

// What stands under a message. tag: where it is, "" while it is taken back, which the view says with its loader. why: the line beside it, "" for none. act: what the writer may answer, next to
// cancelling it.
export type OutWords = { tag: string; why: string; act: "" | "send" | "anyway"; cancels: boolean };

export function outWords(t: Say, item: OutboxItem, first: boolean, agent: string): OutWords {
    const vars = { agent };
    const why = item.reason ? t(`conversation.outbox.reason.${item.reason}`, vars) : "";
    if (item.cancelling) {
        return { tag: "", why: "", act: "", cancels: false };
    }
    if (item.phase === "asking") {
        return { tag: t("conversation.outbox.notSent"), why, act: item.act ?? "", cancels: true };
    }
    if (!first) {
        return { tag: t("conversation.outbox.then"), why: "", act: "", cancels: true };
    }
    if (why !== "" && item.stuck) {
        return { tag: t("conversation.outbox.notYet"), why, act: "", cancels: true };
    }
    return { tag: why !== "" ? why : t("conversation.outbox.waiting", vars), why: "", act: "", cancels: true };
}

// The messages that Enter was pressed on and that the session shows already, by the kind of what shows them: the agent records a
// message as it takes it, a moment before wavesrv reads that it did.
export function shownInSession(
    out: OutMessage[],
    turns: ConvTurn[],
    claimed?: ReadonlySet<string>
): Map<string, { key: string; kind: string }> {
    const wanted = out
        .filter((one) => one.item.enteredat > 0)
        .map((one) => ({
            id: one.item.id,
            norm: echoText(wordsSent(one.item.text)),
            sentAt: one.item.enteredat,
            images: one.images.length,
            late: true,
        }));
    const shown = new Map<string, { key: string; kind: string }>();
    if (wanted.length === 0) {
        return shown;
    }
    const kinds = new Map((turns ?? []).flatMap((turn) => (turn.items ?? []).map((item) => [item.key, item.kind])));
    for (const [id, key] of findEchoes(wanted, turns, claimed)) {
        shown.set(id, { key, kind: kinds.get(key) });
    }
    return shown;
}

// The conversation without the messages that wait under it: one the agent holds is in its record too, and shows once, where it
// can be cancelled.
export function withoutWaiting(state: ConversationState, out: OutMessage[]): ConversationState {
    const hidden = new Set(
        [...shownInSession(out, state?.turns).values()].filter((one) => one.kind === "queued").map((one) => one.key)
    );
    if (hidden.size === 0) {
        return state;
    }
    const turns = state.turns
        .map((turn) =>
            turn.items.some((item) => hidden.has(item.key))
                ? { ...turn, items: turn.items.filter((item) => !hidden.has(item.key)) }
                : turn
        )
        .filter((turn) => turn.items.length > 0);
    return { ...state, turns };
}
