// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a message written in the conversation view says to wavesrv, and what it answers (FR-CONV-003, #3070), as plain types:
// the calls are in composer-wire.ts. The window never decides whether a text may be typed: wavesrv does, and says why when
// it does not, and the window gives the text back.

import type { ServerText } from "../../i18n/server-text";
import type { SharedEdit } from "./shared-draft";

// The longest message wavesrv types, in characters (MaxConversationText in pkg/molten/termupdate/conversation.go); above it,
// nothing is typed.
export const MaxMessageChars = 16000;

// How many images a message holds (MaxConversationImages in pkg/molten/termupdate/placeholders.go) and the largest one, in bytes
// (MaxBytes in pkg/molten/convimage/convimage.go): wavesrv enforces both, the window only spares a call that cannot succeed.
export const MaxImages = 10;
export const MaxImageBytes = 6 * 1024 * 1024;
// How many copies wavesrv keeps for a terminal at once (MaxPerBlock in pkg/molten/convimage/convimage.go): the images of the
// draft, of the messages that wait for the agent, and those taken out of the text that may still come back.
export const MaxHeldImages = 48;

// must match ConversationRequest in pkg/molten/termupdate/conversation.go
export type ConversationSendRequest = {
    blockid: string;
    agent?: string;
    // The message, with one ImageSlot (composer-marks.ts) where each of its images stands.
    text: string;
    // The ids wavesrv gave the images of the message (ConversationImageStageCommand), in the order of their slots; never a path,
    // which wavesrv builds from them itself.
    images?: string[];
    // When the agent's run started, as the window knows it (AgentStateInfo.started): wavesrv types the text only into that run.
    runstarted?: number;
    // The writer chose "clear the terminal's prompt and send" for this message. wavesrv never clears a human's text, whatever
    // this says.
    clearconfirmed?: boolean;
    // The change of the terminal's draft that the message is: all the field held (shared-draft.ts). Its images are then keys of
    // the draft, which an image that only the prompt holds has too.
    draft?: SharedEdit;
};

// What the text was taken for: a message, a slash command, or a command that opens a menu of the agent.
export type ConversationKind = "" | "slash" | "menu";

// must match ConversationResult in pkg/molten/termupdate/conversation.go. submitted: Enter was pressed, so the message counts
// as sent only once the session shows it. typed: the text is in the agent's prompt but Enter was not pressed. pasted: what was
// pasted for the images is, or may be, in the prompt; a refusal whose own words say what is there sets neither.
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
    pasted?: boolean;
    // The "[Image #N]" numbers the agent gave the images of a message that was sent: its record in the session holds them.
    imagenumbers?: number[];
    // The agent's prompt held a text that the message does not: it is in the draft now.
    brought?: boolean;
};

// What the interrupt answers: the command panel's result, of which the window reads the refusal.
export type StopResult = {
    result: "sent" | "refused";
    reason?: string;
    offer?: string;
    message?: string;
    messagetext?: ServerText;
};

// must match StageResult in pkg/molten/convimage/convimage.go: the answer to the bytes of an image. mime is the type wavesrv
// told from the bytes, which the thumbnail is made by, never the type the window thought.
export type StageResult = {
    result: "staged" | "refused";
    id?: string;
    mime?: string;
    bytes?: number;
    width?: number;
    height?: number;
    reason?: string;
    message?: string;
    messagetext?: ServerText;
};

// must match ConversationImage in pkg/molten/termupdate/conversationattach.go: the bytes of a copy, in base64, and the type
// wavesrv told from them. No data: the copy is gone.
export type ImageBytes = { mime?: string; data?: string };

// must match ConversationFile in pkg/molten/termupdate/conversationattach.go: an entry an @ can name. path is relative to the
// agent's folder, a folder's ends with a slash. reason: why it cannot be typed ("name": the characters of its name, "link": it
// is a link).
export type MentionFile = { path: string; isdir?: boolean; reason?: string };

// must match ConversationFilesResult in pkg/molten/termupdate/conversationattach.go
export type FilesResult = {
    result: "ok" | "refused";
    files?: MentionFile[];
    truncated?: boolean;
    reason?: string;
    message?: string;
    messagetext?: ServerText;
};

// must match SlashCommand in pkg/molten/termupdate/conversationattach.go: a command the "/" list offers, with its slash.
export type SlashCommandInfo = {
    name: string;
    description?: string;
    source: "builtin" | "command" | "skill";
    scope?: string;
    plugin?: string;
    // "menu": the command opens a menu in the terminal.
    opens?: string;
};

// must match ConversationSlashResult in pkg/molten/termupdate/conversationattach.go
export type SlashResult = {
    result: "ok" | "refused";
    commands?: SlashCommandInfo[];
    reason?: string;
    message?: string;
    messagetext?: ServerText;
};
