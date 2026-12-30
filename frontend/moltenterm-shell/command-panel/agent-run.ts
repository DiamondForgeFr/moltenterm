// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A command of the running agent, typed by wavesrv into its verified foreground prompt, and what the surface that asked
// does next (FR-SHELL-048). The command panel's Agent section and the bar's model and effort choice (#3159) share it: the
// same refusals, the same question before an unsent draft is cleared.

import { showTerminalOf } from "../conversation/look-focus";
import {
    type AgentCommandHandlers,
    EffortAction,
    feedbackFor,
    InterruptAction,
    ModelAction,
    PermissionModeAction,
} from "./agent-commands";
import { AgentInputs } from "./agent-input-store";
import type { PanelActionResult } from "./panel-types";

export type AgentRunTarget = {
    blockId: string;
    // The agent's id, checked by wavesrv against the one that runs there.
    agent: string;
    // Shows the agent's terminal when it is another panel than the one that asks (#916).
    reveal?: () => void;
};

export type AgentRunOpts = { mode?: string; effort?: string; model?: string; confirmedDraft?: boolean };

export async function runAgentAction(
    target: AgentRunTarget,
    action: string,
    opts: AgentRunOpts = {}
): Promise<PanelActionResult> {
    const result = await AgentInputs.getInstance().send({
        blockid: target.blockId,
        agent: target.agent,
        action,
        mode: opts.mode || undefined,
        effort: opts.effort || undefined,
        model: opts.model || undefined,
        confirmeddraft: opts.confirmedDraft || undefined,
    });
    // A model command with no model opens the CLI's own list in its terminal, whichever button led to it (the menu's last row,
    // "Clear and send", "Open the model list"): behind the conversation it would wait for an answer nobody sees. Each of them is
    // a press of the developer.
    if (action === ModelAction && !opts.model && result?.result === "sent") {
        showTerminalOf(target.blockId, "developer");
    }
    return feedbackFor(
        result,
        action,
        {
            interrupt: () => runAgentAction(target, InterruptAction),
            confirmDraft: () => runAgentAction(target, action, { ...opts, confirmedDraft: true }),
            openModel: () => runAgentAction(target, ModelAction),
            gotoAgent: target.reveal,
        },
        { mode: opts.mode }
    );
}

export function agentHandlers(target: AgentRunTarget): AgentCommandHandlers {
    return {
        run: (action) => runAgentAction(target, action),
        setMode: (mode) => runAgentAction(target, PermissionModeAction, { mode }),
        setEffort: (effort) => runAgentAction(target, EffortAction, { effort }),
        setModel: (model) => runAgentAction(target, ModelAction, { model }),
    };
}
