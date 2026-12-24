// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The calls of a message written in the conversation view (FR-CONV-003, #3070): one command types the text into the agent's
// terminal behind its checks (pkg/molten/termupdate/conversation.go); the stop is the interrupt the command panel already
// sends. The types are in composer-types.ts.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { AgentInputRoute, InterruptAction } from "../../command-panel/agent-commands";
import { AgentInputs } from "../../command-panel/agent-input-store";
import type { ConversationSendRequest, ConversationSendResult, StopResult } from "./composer-types";

// must match pkg/molten/termupdate/conversation.go
export const ConversationSendCommand = "moltenconvsend";
export const ConversationSendRoute = AgentInputRoute;

// The time the keys of a message take: a paste, a pause, Enter, a pause. Generous, since a call that outlasts it leaves the
// outcome unknown, which the window treats as a message it must look for in the session.
const SendTimeoutMs = 30000;

// Rejects when the call fails: a message whose call failed may have been typed, so the caller never takes a failure for a
// refusal.
export function sendConversationMessage(req: ConversationSendRequest): Promise<ConversationSendResult> {
    return TabRpcClient.wshRpcCall(ConversationSendCommand, req, {
        route: ConversationSendRoute,
        timeout: SendTimeoutMs,
    });
}

// Resolves to null when wavesrv could not be reached.
export function interruptAgent(blockId: string, agent: string): Promise<StopResult> {
    return AgentInputs.getInstance().send({ blockid: blockId, agent, action: InterruptAction });
}
