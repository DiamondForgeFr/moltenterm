// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a message written in the conversation view says to wavesrv, and what it answers (FR-CONV-003, #3070), as plain types:
// the calls are in composer-wire.ts. The window never decides whether a text may be typed: wavesrv does, and says why when
// it does not, and the window gives the text back.

import type { ServerText } from "../../i18n/server-text";

// The longest message wavesrv types, in characters (MaxConversationText in pkg/molten/termupdate/conversation.go); above it,
// nothing is typed.
export const MaxMessageChars = 16000;

// must match ConversationRequest in pkg/molten/termupdate/conversation.go
export type ConversationSendRequest = {
    blockid: string;
    agent?: string;
    text: string;
    // When the agent's run started, as the window knows it (AgentStateInfo.started): wavesrv types the text only into that run.
    runstarted?: number;
    // The writer chose "clear the terminal's prompt and send" for this message. wavesrv never clears a human's text, whatever
    // this says.
    clearconfirmed?: boolean;
};

// What the text was taken for: a message, a slash command, or a command that opens a menu of the agent.
export type ConversationKind = "" | "slash" | "menu";

// must match ConversationResult in pkg/molten/termupdate/conversation.go. submitted: Enter was pressed, so the message counts
// as sent only once the session shows it. typed: the text is in the agent's prompt but Enter was not pressed.
export type ConversationSendResult = {
    result: "sent" | "refused";
    reason?: string;
    offer?: string;
    message: string;
    messagetext?: ServerText;
    agent?: string;
    agentname?: string;
    program?: string;
    submitted?: boolean;
    kind?: ConversationKind;
    sentat?: number;
    typed?: boolean;
};

// What the interrupt answers: the command panel's result, of which the window reads the refusal.
export type StopResult = {
    result: "sent" | "refused";
    reason?: string;
    offer?: string;
    message?: string;
    messagetext?: ServerText;
};
