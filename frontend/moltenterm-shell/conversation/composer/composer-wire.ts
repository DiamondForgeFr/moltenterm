// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The calls of a message written in the conversation view (FR-CONV-003, #3070): one command types the text into the agent's
// terminal behind its checks (pkg/molten/termupdate/conversation.go); the stop is the interrupt the command panel already
// sends; five more hand wavesrv the bytes of an image, give them back or take its copy away, and read the agent's folder for an @
// and the agent's commands for a "/" (pkg/molten/termupdate/conversationattach.go); one is the terminal's draft, as the field and
// the agent's prompt share it (pkg/molten/termupdate/draftdesk.go). The window names no path in any of them. The types are in
// composer-types.ts and shared-draft.ts. composer-window.ts is the only file that calls them: the model reaches them through its deps.

import { makeORef } from "@/app/store/wos";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { AgentInputRoute, InterruptAction } from "../../command-panel/agent-commands";
import { AgentInputs } from "../../command-panel/agent-input-store";
import type { ListWord } from "../live/live-list";
import type { PromptSeenAnswer } from "../live/live-proof";
import type { Look } from "../look-model";
import type {
    ConversationSendRequest,
    ConversationSendResult,
    FilesResult,
    ImageBytes,
    SlashResult,
    StageResult,
    StopResult,
} from "./composer-types";
import type { OutboxAsk } from "./outbox";
import type { SharedEdit, SharedView } from "./shared-draft";

// must match pkg/molten/termupdate/conversation.go and conversationattach.go
export const ConversationSendCommand = "moltenconvsend";
export const ConversationImageStageCommand = "moltenconvimagestage";
export const ConversationImageDropCommand = "moltenconvimagedrop";
export const ConversationFilesCommand = "moltenconvfiles";
export const ConversationSlashCommand = "moltenconvslash";
export const ConversationImageReadCommand = "moltenconvimageread";
// must match pkg/molten/termupdate/draftdesk.go
export const ConversationDraftCommand = "moltenconvdraft";
export const ConversationDraftEvent = "molten:conversationdraft";
// must match pkg/molten/termupdate/promptseen.go
export const ConversationPromptCommand = "moltenconvprompt";
export const ConversationSendRoute = AgentInputRoute;

// The time the keys of a message take: a paste, a pause, Enter, a pause, and for an image the wait for the agent to draw its
// placeholder, up to 5 s each. Generous, since a call that outlasts it leaves the outcome unknown, which the window treats as a
// message it must look for in the session.
const SendTimeoutMs = 90000;
// An image crosses the socket once, in base64: a few seconds on a slow link.
const StageTimeoutMs = 60000;
const ListTimeoutMs = 15000;

// Rejects when the call fails: a message whose call failed may have been typed, so the caller never takes a failure for a
// refusal.
export function sendConversationMessage(req: ConversationSendRequest): Promise<ConversationSendResult> {
    return TabRpcClient.wshRpcCall(ConversationSendCommand, req, {
        route: ConversationSendRoute,
        timeout: SendTimeoutMs,
    });
}

// data: the bytes of the image, in base64. wavesrv tells the type from them.
export function stageConversationImage(blockId: string, data: string): Promise<StageResult> {
    return TabRpcClient.wshRpcCall(
        ConversationImageStageCommand,
        { blockid: blockId, data },
        { route: ConversationSendRoute, timeout: StageTimeoutMs }
    );
}

export function dropConversationImages(blockId: string, ids: string[]): Promise<void> {
    return TabRpcClient.wshRpcCall(
        ConversationImageDropCommand,
        { blockid: blockId, ids },
        { route: ConversationSendRoute, timeout: ListTimeoutMs }
    );
}

// project: the bound the file panel keeps for the terminal's workspace, "" for none.
export function listConversationFiles(blockId: string, query: string, project: string): Promise<FilesResult> {
    return TabRpcClient.wshRpcCall(
        ConversationFilesCommand,
        { blockid: blockId, query, project: project || undefined },
        { route: ConversationSendRoute, timeout: ListTimeoutMs }
    );
}

export function readConversationImage(blockId: string, id: string): Promise<ImageBytes> {
    return TabRpcClient.wshRpcCall(
        ConversationImageReadCommand,
        { blockid: blockId, id },
        { route: ConversationSendRoute, timeout: StageTimeoutMs }
    );
}

// Makes a change of the terminal's draft, says which display it switched to, has a refused image tried again, and gives the draft
// (shared-draft.ts). out: what is asked of the messages that wait, a new one among them (outbox.ts). It waits for no key in the
// terminal.
export function askConversationDraft(
    blockId: string,
    edit: SharedEdit,
    shows: Look,
    retry?: string,
    out?: OutboxAsk
): Promise<SharedView> {
    return TabRpcClient.wshRpcCall(
        ConversationDraftCommand,
        { blockid: blockId, edit, shows: shows ?? undefined, retry, ...out },
        { route: ConversationSendRoute, timeout: ListTimeoutMs }
    );
}

// heard is called with the revision of each change of the terminal's draft. Any program of a terminal may send such an event, so
// it is only a reason to read the draft.
export function followConversationDraft(blockId: string, heard: (rev: number) => void): () => void {
    return waveEventSubscribeSingle({
        eventType: ConversationDraftEvent as WaveEventName,
        scope: makeORef("block", blockId),
        handler: (event) => heard(Number((event?.data as { rev?: number })?.rev) || 0),
    });
}

// The agent's prompt is back on the rendered screen, and holds nothing (empty): wavesrv answers whether a menu still counts as open (live-proof.ts).
export function tellConversationPrompt(blockId: string, mark: string, empty: boolean): Promise<PromptSeenAnswer> {
    return TabRpcClient.wshRpcCall(
        ConversationPromptCommand,
        { blockid: blockId, mark: mark || undefined, empty: empty || undefined },
        { route: ConversationSendRoute, timeout: ListTimeoutMs }
    );
}

// Where the keyboard is in the agent's list of background agents, while a message waits (live-list.ts).
export function tellConversationList(blockId: string, mark: string, word: ListWord): Promise<PromptSeenAnswer> {
    return TabRpcClient.wshRpcCall(
        ConversationPromptCommand,
        { blockid: blockId, mark: mark || undefined, list: word },
        { route: ConversationSendRoute, timeout: ListTimeoutMs }
    );
}

export function listConversationCommands(blockId: string): Promise<SlashResult> {
    return TabRpcClient.wshRpcCall(
        ConversationSlashCommand,
        { blockid: blockId },
        { route: ConversationSendRoute, timeout: ListTimeoutMs }
    );
}

// Resolves to null when wavesrv could not be reached.
export function interruptAgent(blockId: string, agent: string): Promise<StopResult> {
    return AgentInputs.getInstance().send({ blockid: blockId, agent, action: InterruptAction, fromconversation: true });
}
