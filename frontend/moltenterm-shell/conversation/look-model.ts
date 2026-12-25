// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The look of a terminal that runs an agent: Terminal, or Conversation drawn over it (FR-CONV-001, #3068). The pure
// rules, tested without a window: which look the terminal is given, whether its switch shows, and what shows while the
// conversation cannot. The conversation is never shown on a guess: it shows only when wavesrv says the terminal's session
// is the one it reads.

import { featureWorks, matrixNow, type FeatureMatrix } from "../agent-info/agent-features-model";
import type { ServerText } from "../i18n/server-text";

// must match pkg/molten/agentcompanion.go
export const ConversationAvailableCommand = "moltenconversationavailable";
export const LookMetaKey = "molten:look";

export type Look = "terminal" | "conversation";

// The matrix feature that says an agent's session is one the view reads (pkg/molten/agentcontinuity/features.go): the view
// holds no list of agents, so that adding one is its adapter and its recorded samples, nothing here (FR-CONV-004, AC-3).
export const ConversationFeature = "conversation";
// What the field of the view does for an agent: it writes only where this feature works.
export const ConversationWriteFeature = "conversationwrite";
// The view answers the agent's permission requests where this feature works.
export const ConversationAnswerFeature = "conversationanswer";

// must match the Conv* constants of pkg/molten/companion/convavailable.go; "error" is the window's own: wavesrv could
// not be asked.
export type AvailabilityStatus =
    | "available"
    | "noagent"
    | "agent"
    | "remote"
    | "searching"
    | "guessed"
    | "gone"
    | "error";

// must match ConversationAvailability in pkg/molten/companion/convavailable.go
export type Availability = {
    blockid: string;
    status: AvailabilityStatus;
    message?: string;
    messagetext?: ServerText;
    // The companion's "Choose the session" is the way out.
    choose?: boolean;
};

// Why the conversation does not show: the words, and what the developer can do about it.
export type LookReason = {
    message: string;
    messagetext?: ServerText;
    // The companion's "Choose the session" is the way out.
    choose: boolean;
    // Asking again can change the answer: not for a remote terminal, whose session is on another machine.
    retry: boolean;
    // Only the view can see it (a session format it cannot read), so wavesrv saying the session is there does not clear it:
    // it stays until the developer tries again or the agent's run changes.
    unseen?: boolean;
};

export type LookInputs = {
    preview: boolean;
    // The agent the terminal runs, "" when none does.
    agent: string;
    remote: boolean;
    wanted: Look;
    // What wavesrv answered for the run now, null before it did.
    availability: Availability;
    // What the view itself found once it read the session (an unsupported format), null when it found nothing.
    refusal: LookReason;
    // The compatibility matrix the agent is read in, the one the window holds when none is given.
    matrix?: FeatureMatrix;
};

// The one reason the view alone can give: the probe of wavesrv reads no record, so it never sees a format it cannot read.
// Every other reason the view gives (a session being searched for, one that is guessed, a new session that has not
// written yet) is a state wavesrv can see for itself, and its answer replaces the view's.
export const UnseenReasonCode = "conversation.unsupported";

// What the view found when it read the session and could not show it.
export function refusalOf(message: string, messagetext?: ServerText): LookReason {
    return {
        message: message ?? "",
        messagetext,
        choose: false,
        retry: true,
        unseen: messagetext?.code === UnseenReasonCode,
    };
}

export type LookState = {
    // The switch is drawn.
    shown: boolean;
    wanted: Look;
    // What is in front: the conversation only when it is wanted and wavesrv reads the terminal's own session.
    displayed: Look;
    // The Conversation segment can be chosen. A choice it cannot honour yet is kept, and says why.
    conversationEnabled: boolean;
    // Why the terminal shows although the conversation is wanted, or null.
    banner: LookReason;
    // Why the conversation is not available now, for the segment's tip, or null.
    reason: LookReason;
    // The conversation is wanted and ready, and the terminal, which has the keyboard, keeps the front until it lets go of
    // it or the developer chooses: no banner, since nothing is wrong.
    waiting?: boolean;
};

export function readLook(value: unknown): Look {
    return value === "terminal" || value === "conversation" ? value : null;
}

export function readsConversation(agent: string, matrix: FeatureMatrix = matrixNow()): boolean {
    return agent != null && featureWorks(matrix, agent, ConversationFeature);
}

// The field writes into the agent's terminal only where the matrix says it can; anywhere else it says so and sends the writer to
// the terminal.
export function writesConversation(agent: string, matrix: FeatureMatrix = matrixNow()): boolean {
    return agent != null && featureWorks(matrix, agent, ConversationWriteFeature);
}

export function answersConversation(agent: string, matrix: FeatureMatrix = matrixNow()): boolean {
    return agent != null && featureWorks(matrix, agent, ConversationAnswerFeature);
}

// The look a terminal is given: the one its developer chose, else the agent's default, else the terminal.
export function wantedLook(chosen: unknown, agent: string, openAsConversation: unknown): Look {
    const own = readLook(chosen);
    if (own != null) {
        return own;
    }
    return Array.isArray(openAsConversation) && agent && openAsConversation.includes(agent)
        ? "conversation"
        : "terminal";
}

// What identifies the agent's run, so that what is known of its session is not carried to another run.
export function runKey(run: { agent?: string; started?: number; hooked?: boolean }): string {
    if (!run?.agent) {
        return "";
    }
    return `${run.agent}|${run.started ?? 0}|${run.hooked ? 1 : 0}`;
}

export function agentOfKey(key: string): string {
    return key ? key.split("|")[0] : "";
}

const RemoteReason: LookReason = {
    message: "The conversation view is not available for a remote terminal.",
    messagetext: { code: "conversation.remote" },
    choose: false,
    retry: false,
};

// What makes two reasons the same one: the line a developer closed comes back for another.
export function reasonSignature(reason: LookReason): string {
    return reason == null ? "" : `${reason.messagetext?.code ?? ""}|${reason.message}`;
}

export function availabilityReason(availability: Availability): LookReason {
    if (availability == null || availability.status === "available") {
        return null;
    }
    return {
        message: availability.message ?? "",
        messagetext: availability.messagetext,
        choose: availability.choose === true,
        retry: true,
    };
}

// wavesrv's word comes first: it knows the way out (choose the session) that the view, which only saw it fail, does not.
function reasonOf(i: LookInputs): LookReason {
    if (i.remote) {
        return RemoteReason;
    }
    return availabilityReason(i.availability) ?? i.refusal;
}

export function lookState(i: LookInputs): LookState {
    const status = i.availability?.status;
    const supported = i.preview && readsConversation(i.agent, i.matrix) && status !== "noagent" && status !== "agent";
    if (!supported) {
        return {
            shown: false,
            wanted: i.wanted,
            displayed: "terminal",
            conversationEnabled: false,
            banner: null,
            reason: null,
        };
    }
    const reason = reasonOf(i);
    const displayed: Look =
        i.wanted === "conversation" && reason == null && status === "available" ? "conversation" : "terminal";
    return {
        shown: true,
        wanted: i.wanted,
        displayed,
        conversationEnabled: !i.remote,
        banner: i.wanted === "conversation" && displayed === "terminal" ? reason : null,
        reason,
    };
}

export const HiddenLook: LookState = {
    shown: false,
    wanted: "terminal",
    displayed: "terminal",
    conversationEnabled: false,
    banner: null,
    reason: null,
};

// A view's own refusal, kept for the run it was made for.
export type LookRecord = {
    key: string;
    availability: Availability;
    refusal: LookReason;
};

export const EmptyRecord: LookRecord = { key: "", availability: null, refusal: null };

// Whether wavesrv's word on the session can change without the run changing: the window then asks again when the agent's
// state changes (a prompt sent is what writes a session, and nothing else tells the window) and on the companion's
// events, which wavesrv publishes only while a companion view holds the block.
export function mayBecomeAvailable(record: LookRecord): boolean {
    if (record.refusal != null && !record.refusal.unseen) {
        return true;
    }
    const status = record.availability?.status;
    return status === "searching" || status === "guessed" || status === "gone" || status === "error";
}
