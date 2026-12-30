// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the bar of a panel that runs an agent says (FR-CONV-001, #3159): the agent's name, its model and effort in one
// place, and its state in a few words, only when it matters. The bar is the same over the terminal and over the
// conversation, and what it no longer shows is in the companion and in the command panel. Kept apart from the component
// so the rules are tested without the app.

import {
    agentCallName,
    agentEffortPart,
    agentModelPart,
    agentModelUnavailableLine,
    type AgentStateInfo,
    agentToolName,
} from "../agent-state-model";
import { hasAgentCommands } from "../command-panel/agent-commands";
import { t } from "../i18n/i18n";
import type { HeaderPillSpec } from "./header-model";

// The levels MoltenTerm has words for; another one a CLI reports shows as the CLI writes it.
const EffortWords = new Set(["low", "medium", "high", "xhigh", "max"]);

// The effort on the bar, after the model's name ("Opus 5.6 · high").
export function effortOnBar(level: string): string {
    return EffortWords.has(level) ? t(`agentBar.effort.${level}`) : level;
}

// The effort as the name of a choice ("High").
export function effortName(level: string): string {
    return EffortWords.has(level) ? t(`agentBar.effortName.${level}`) : level;
}

export type AgentBarModelPart = {
    // The model the agent runs on, or the word "Model" while it has not said one.
    label: string;
    effort: string;
    tip: string;
    // The choice opens from here: the agent has commands MoltenTerm can type. Without them the bar only says the model.
    chooses: boolean;
    unavailable: boolean;
};

export function agentBarModelPart(agent: AgentStateInfo): AgentBarModelPart {
    const model = agentModelPart(agent);
    const chooses = hasAgentCommands(agent);
    if (!model && !chooses) {
        return null;
    }
    const effort = agentEffortPart(agent);
    const unavailable = agentModelUnavailableLine(agent);
    const lines: string[] = [];
    if (unavailable) {
        lines.push(unavailable);
    } else if (model) {
        const full = agent.model && agent.modelname && agent.model !== agent.modelname ? ` (${agent.model})` : "";
        lines.push(t("agent.modelTitle", { model: model + full }));
        if (effort) {
            lines.push(t("agent.effortTitle", { effort: effortOnBar(effort) }));
        }
    } else {
        lines.push(t("agentBar.model.unknown", { name: agentCallName(agent) }));
    }
    lines.push(t(chooses ? "agentBar.model.click" : "agentBar.model.inTerminal", { agent: agentToolName(agent) }));
    return {
        label: model || t("cmdpanel.agent.model"),
        effort: effort ? effortOnBar(effort) : "",
        tip: lines.join("\n"),
        chooses,
        unavailable: unavailable !== "",
    };
}

// The name's tip: where the agent works, which the bar no longer spells out, then what a click does.
export function agentBarNameTip(agent: AgentStateInfo, project: string, branch: string, shortcut: string): string {
    const name = agentCallName(agent);
    let where = name;
    if (project && branch) {
        where = t("agentBar.name.onBranch", { name, project, branch });
    } else if (project) {
        where = t("agentBar.name.inProject", { name, project });
    }
    return `${where}\n${t("shell.header.clickForCompanion", { shortcut })}`;
}

// An agent that waits asks for a permission or for an answer. Its own notification is all there is to tell them apart: a
// question goes through the tool named AskUserQuestion, whose notification asks for "permission to use" it.
export function waitsForApproval(message: string): boolean {
    return /\b(permission|approval)\b/i.test(message ?? "") && !/AskUserQuestion/.test(message ?? "");
}

// The bar has room for a few words: what the agent waits for, never its whole question, which is in the tip and in the
// panel itself. short is what a narrow bar keeps.
export type AgentBarPill = HeaderPillSpec & { short?: string };

export function agentBarPill(agent: AgentStateInfo, pill: HeaderPillSpec): AgentBarPill {
    if (pill?.kind === "waiting") {
        return {
            ...pill,
            label: t(waitsForApproval(agent?.message) ? "agentBar.state.approval" : "agentBar.state.answer"),
            short: t("agentBar.state.waits"),
            title: `${pill.title}\n${t("agentBar.state.go")}`,
            action: undefined,
        };
    }
    if (pill?.kind === "error") {
        return { ...pill, label: t("shell.header.error"), title: pill.title };
    }
    return pill;
}
