// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The calls of a message written in the conversation view (FR-CONV-003, #3070): one command types the text into the agent's
// terminal behind its checks (pkg/molten/termupdate/conversation.go); the stop is the interrupt the command panel already
// sends; four more hand wavesrv the bytes of an image or take its copy away, and read the agent's folder for an @ and the agent's
// commands for a "/" (pkg/molten/termupdate/conversationattach.go). The window names no path in any of them. The types are in
// composer-types.ts. composer-window.ts is the only file that calls them: the model reaches them through its deps.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { AgentInputRoute, InterruptAction } from "../../command-panel/agent-commands";
import { AgentInputs } from "../../command-panel/agent-input-store";
import type {
    ConversationSendRequest,
    ConversationSendResult,
    FilesResult,
    SlashResult,
    StageResult,
    StopResult,
} from "./composer-types";

// must match pkg/molten/termupdate/conversation.go and conversationattach.go
export const ConversationSendCommand = "moltenconvsend";
export const ConversationImageStageCommand = "moltenconvimagestage";
export const ConversationImageDropCommand = "moltenconvimagedrop";
export const ConversationFilesCommand = "moltenconvfiles";
export const ConversationSlashCommand = "moltenconvslash";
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
