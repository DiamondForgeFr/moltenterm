// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Agent section of the command panel (FR-SHELL-048, DS-SHELL-088): the commands of the coding agent running in a
// terminal, typed by wavesrv's guarded moltenagentinput (pkg/molten/termupdate/agentinput.go), and what the panel
// says when a command is refused. wavesrv holds the authoritative tables and checks every action against them; this
// copy gives the labels and the order. Nothing is greyed out: a refusal explains itself.

import { currentFeatureMatrix, featureWorks } from "../agent-info/agent-features-model";
import {
    agentCallName,
    agentLabel,
    agentProviderName,
    AgentStateInfo,
    agentStateLabel,
    agentToolName,
} from "../agent-state-model";
import { t } from "../i18n/i18n";
import type { ServerText } from "../i18n/server-text";
import { termupdateMessage } from "../termupdate/termupdate-text";
import {
    PanelActionResult,
    PanelChoice,
    PanelChoiceOption,
    PanelItem,
    PanelSection,
    PanelSuggestion,
} from "./panel-types";

// must match pkg/molten/termupdate/agentinput.go
export const AgentInputRoute = "molten:termupdate";
export const AgentInputCommand = "moltenagentinput";
export const AgentInputInfoCommand = "moltenagentinputinfo";

export type AgentInputRequest = {
    blockid: string;
    agent: string;
    action: string;
    mode?: string;
    confirmeddraft?: boolean;
    effort?: string;
    model?: string;
    // The conversation view's stop: wavesrv types it only for an agent that view writes to (must match FromConversation in
    // pkg/molten/termupdate/agentinput.go).
    fromconversation?: boolean;
};

export type AgentInputReason =
    | "working"
    | "waiting"
    | "notforeground"
    | "draft"
    | "unknownaction"
    | "noagent"
    | "busy"
    | "unavailable"
    | "terminalgone"
    | "effortunknown"
    | "shellmode"
    | "clearunsafe";

export type AgentInputResult = {
    result: "sent" | "refused";
    reason?: AgentInputReason;
    offer?: "interrupt" | "goto";
    message: string;
    messagetext?: ServerText;
    agent?: string;
    agentname?: string;
    program?: string;
    mode?: string;
    presses?: number;
    effort?: string;
};

export type AgentInputInfo = {
    blockid: string;
    agent?: string;
    mode?: string;
    modes?: string[];
    draft?: boolean;
    // "working" or "waiting": the agent is proved busy whatever state it shows, and takes no typed text (#3104).
    held?: string;
    // The run's effort level and the levels MoltenTerm can set (#549); no levels: the agent's own picker only.
    effort?: string;
    efforts?: string[];
    // The models the agent's model command takes inline (#573); none: the agent's own picker only.
    models?: AgentModelOption[];
};

export type AgentModelOption = {
    id: string;
    label: string;
};

// must match pkg/molten/agentcontinuity/commands.go
export const PermissionModeAction = "permissionmode";
export const InterruptAction = "interrupt";
export const EffortAction = "effort";
export const ModelAction = "model";
// Claude Code's typed reconnect of MoltenTerm's browser server (#2724), used by the browser's share menu; not a row of
// the command panel.
export const McpReconnectAction = "mcpreconnect";
// Claude Code's own report of the room each part of its context takes (#3041), asked by the companion's Context block; not a
// row of the command panel.
export const ContextAction = "context";

export type AgentCommandDef = {
    action: string;
    // The English label identifies the command across agents (sessions-bulk.ts groups by it); labelKey is shown.
    label: string;
    labelKey: string;
    icon: string;
    // What is typed, shown in mono on the right.
    command: string;
    keywords?: string[];
};

const Interrupt: AgentCommandDef = {
    action: InterruptAction,
    label: "Interrupt",
    labelKey: "cmdpanel.agent.interrupt",
    icon: "hand",
    command: "Esc",
    keywords: ["stop", "cancel", "escape"],
};

export const ClaudeCommands: AgentCommandDef[] = [
    {
        action: "clear",
        label: "New conversation",
        labelKey: "cmdpanel.agent.newConversation",
        icon: "plus",
        command: "/clear",
        keywords: ["clear", "reset"],
    },
    {
        action: "compact",
        label: "Compact",
        labelKey: "cmdpanel.agent.compact",
        icon: "compress",
        command: "/compact",
        keywords: ["summarize", "context"],
    },
    { action: "model", label: "Model", labelKey: "cmdpanel.agent.model", icon: "microchip", command: "/model" },
    {
        action: "resume",
        label: "Resume",
        labelKey: "cmdpanel.agent.resume",
        icon: "clock-rotate-left",
        command: "/resume",
        keywords: ["session"],
    },
    {
        action: "copy",
        label: "Copy last answer",
        labelKey: "cmdpanel.agent.copy",
        icon: "copy",
        command: "/copy",
        keywords: ["response"],
    },
    { action: "status", label: "Status", labelKey: "cmdpanel.agent.status", icon: "circle-info", command: "/status" },
    {
        action: "review",
        label: "Review",
        labelKey: "cmdpanel.agent.review",
        icon: "code-pull-request",
        command: "/review",
        keywords: ["pull request"],
    },
    Interrupt,
    {
        action: "quit",
        label: "Quit",
        labelKey: "cmdpanel.agent.quit",
        icon: "right-from-bracket",
        command: "/exit",
        keywords: ["exit"],
    },
];

// Codex's table, read on codex-cli 0.163.0 (#990): /permissions replaced /approvals; /clear also clears the terminal
// view, /new does not.
export const CodexCommands: AgentCommandDef[] = [
    {
        action: "permissions",
        label: "Permissions",
        labelKey: "cmdpanel.agent.permissions",
        icon: "shield-halved",
        command: "/permissions",
        keywords: ["approvals", "sandbox"],
    },
    {
        action: "new",
        label: "New conversation",
        labelKey: "cmdpanel.agent.newConversation",
        icon: "plus",
        command: "/new",
        keywords: ["reset"],
    },
    {
        action: "clear",
        label: "Clear and start over",
        labelKey: "cmdpanel.agent.clearAndStartOver",
        icon: "eraser",
        command: "/clear",
        keywords: ["clear", "reset", "new conversation"],
    },
    {
        action: "compact",
        label: "Compact",
        labelKey: "cmdpanel.agent.compact",
        icon: "compress",
        command: "/compact",
        keywords: ["summarize", "context"],
    },
    { action: "model", label: "Model", labelKey: "cmdpanel.agent.model", icon: "microchip", command: "/model" },
    {
        action: "resume",
        label: "Resume",
        labelKey: "cmdpanel.agent.resume",
        icon: "clock-rotate-left",
        command: "/resume",
        keywords: ["session"],
    },
    {
        action: "fork",
        label: "Fork conversation",
        labelKey: "cmdpanel.agent.fork",
        icon: "code-branch",
        command: "/fork",
        keywords: ["branch", "duplicate", "session"],
    },
    {
        action: "rename",
        label: "Rename conversation",
        labelKey: "cmdpanel.agent.rename",
        icon: "pen",
        command: "/rename",
        keywords: ["name", "title", "session"],
    },
    {
        action: "copy",
        label: "Copy last answer",
        labelKey: "cmdpanel.agent.copy",
        icon: "copy",
        command: "/copy",
        keywords: ["response"],
    },
    { action: "status", label: "Status", labelKey: "cmdpanel.agent.status", icon: "circle-info", command: "/status" },
    {
        action: "review",
        label: "Review",
        labelKey: "cmdpanel.agent.review",
        icon: "code-pull-request",
        command: "/review",
        keywords: ["changes"],
    },
    {
        action: "diff",
        label: "Diff",
        labelKey: "cmdpanel.agent.diff",
        icon: "code-compare",
        command: "/diff",
        keywords: ["changes"],
    },
    Interrupt,
    {
        action: "quit",
        label: "Quit",
        labelKey: "cmdpanel.agent.quit",
        icon: "right-from-bracket",
        command: "/exit",
        keywords: ["exit"],
    },
];

// Kimi Code 2.6.3's documented commands. /permission opens its own mode picker; MoltenTerm does not generalize
// Claude's permission-mode cycling here (#1493).
export const KimiCommands: AgentCommandDef[] = [
    {
        action: "permissions",
        label: "Permissions",
        labelKey: "cmdpanel.agent.permissions",
        icon: "shield-halved",
        command: "/permission",
    },
    {
        action: "new",
        label: "New conversation",
        labelKey: "cmdpanel.agent.newConversation",
        icon: "plus",
        command: "/new",
        keywords: ["reset"],
    },
    {
        action: "clear",
        label: "Clear and start over",
        labelKey: "cmdpanel.agent.clearAndStartOver",
        icon: "eraser",
        command: "/clear",
        keywords: ["clear", "reset", "new conversation"],
    },
    {
        action: "compact",
        label: "Compact",
        labelKey: "cmdpanel.agent.compact",
        icon: "compress",
        command: "/compact",
        keywords: ["summarize", "context"],
    },
    { action: "model", label: "Model", labelKey: "cmdpanel.agent.model", icon: "microchip", command: "/model" },
    {
        action: "resume",
        label: "Resume",
        labelKey: "cmdpanel.agent.resume",
        icon: "clock-rotate-left",
        command: "/resume",
        keywords: ["session"],
    },
    {
        action: "fork",
        label: "Fork conversation",
        labelKey: "cmdpanel.agent.fork",
        icon: "code-branch",
        command: "/fork",
        keywords: ["branch", "duplicate", "session"],
    },
    {
        action: "rename",
        label: "Rename conversation",
        labelKey: "cmdpanel.agent.rename",
        icon: "pen",
        command: "/rename",
        keywords: ["name", "title", "session"],
    },
    {
        action: "copy",
        label: "Copy last answer",
        labelKey: "cmdpanel.agent.copy",
        icon: "copy",
        command: "/copy",
        keywords: ["response"],
    },
    { action: "status", label: "Status", labelKey: "cmdpanel.agent.status", icon: "circle-info", command: "/status" },
    Interrupt,
    {
        action: "quit",
        label: "Quit",
        labelKey: "cmdpanel.agent.quit",
        icon: "right-from-bracket",
        command: "/exit",
        keywords: ["exit"],
    },
    { action: "mcp", label: "MCP", labelKey: "cmdpanel.agent.mcp", icon: "plug", command: "/mcp" },
];

// How an agent takes an effort level (#549), told in the submenu: Claude Code keeps what /effort sets as its default
// for new sessions (max excepted); Codex's effort keys change this session only.
export type EffortStyle = "claude" | "codex";

const Tables: Record<string, { commands: AgentCommandDef[]; modes: boolean; effort?: EffortStyle }> = {
    claude: { commands: ClaudeCommands, modes: true, effort: "claude" },
    codex: { commands: CodexCommands, modes: false, effort: "codex" },
    kimi: { commands: KimiCommands, modes: false },
};

// The agent's table, offered only where the compatibility matrix says its commands work (FR-AGC-003): the tables are
// the adapter the matrix points to, not the list of the agents that have one.
function agentTable(agent: string): { commands: AgentCommandDef[]; modes: boolean; effort?: EffortStyle } {
    if (!agent || !featureWorks(currentFeatureMatrix(), agent, "commands")) {
        return null;
    }
    return Tables[agent] ?? null;
}

export function agentCommandTable(agent: string): AgentCommandDef[] {
    return agentTable(agent)?.commands ?? null;
}

export function hasAgentCommands(agent: AgentStateInfo): boolean {
    return agentTable(agent?.agent) != null;
}

// The agent takes a permission mode at restart (Claude Code's Shift+Tab modes); the others keep their own settings.
export function agentTakesModes(agent: string): boolean {
    return agentTable(agent)?.modes === true;
}

// How the agent takes an effort level, null for one that takes none.
export function effortStyleOf(agent: string): EffortStyle {
    return agentTable(agent)?.effort ?? null;
}

// Claude Code's permission modes in its Shift+Tab order; the last two show only once the agent drew them (they
// depend on how it was started).
export const PermissionModes: { id: string; labelKey: string; optional?: boolean }[] = [
    { id: "default", labelKey: "cmdpanel.mode.default" },
    { id: "acceptEdits", labelKey: "cmdpanel.mode.acceptEdits" },
    { id: "plan", labelKey: "cmdpanel.mode.plan" },
    { id: "auto", labelKey: "cmdpanel.mode.auto", optional: true },
    { id: "bypassPermissions", labelKey: "cmdpanel.mode.bypassPermissions", optional: true },
];

export function permissionModeLabel(mode: string): string {
    const known = PermissionModes.find((m) => m.id === mode);
    return known != null ? t(known.labelKey) : (mode ?? "");
}

// What the section's commands do; the provider binds them to wavesrv.
export type AgentCommandHandlers = {
    run: (action: string) => Promise<PanelActionResult>;
    setMode: (mode: string) => Promise<PanelActionResult>;
    setEffort?: (effort: string) => Promise<PanelActionResult>;
    setModel?: (model: string) => Promise<PanelActionResult>;
};

export const ModelItemId = "agent:model";
export const EffortItemId = "agent:effort";

// The Model choice (#573), built like Effort: the model the agent reported, checked, then the models its model
// command takes inline (Claude Code's `/model <alias>`, which Claude Code keeps as the default for new sessions),
// then the agent's own picker, the only way for Codex, whose /model takes no argument.
export function modelItem(
    agent: AgentStateInfo,
    info: AgentInputInfo,
    def: AgentCommandDef,
    handlers: AgentCommandHandlers
): PanelChoice {
    const options: PanelChoiceOption[] = [];
    const current = (agent?.model || "").trim();
    const currentLabel = (agent?.modelname || agent?.model || "").trim();
    if (currentLabel) {
        options.push({
            id: "model:current",
            label: currentLabel,
            detail: current && current !== currentLabel ? current : undefined,
            checked: true,
            disabled: true,
        });
    }
    const models = info?.models ?? [];
    const behind = nativeListNote(agent, "model");
    // The adapters label their choices in English for molten's output; the window words its own parts of them.
    const modelChoiceLabel = (m: { id: string; label: string }): string => {
        if (!m.id) {
            return t("cmdpanel.agent.defaultModel");
        }
        const latest = /^(.+) \(latest\)$/.exec(m.label);
        return latest ? t("cmdpanel.agent.latestModel", { name: latest[1] }) : m.label;
    };
    for (const m of models) {
        options.push({
            id: `model:${m.id}`,
            label: modelChoiceLabel(m),
            detail: behind || t("cmdpanel.agent.savedDefault"),
            checked: false,
            run: () => handlers.setModel?.(m.id),
        });
    }
    options.push({
        id: "model:picker",
        label: t("cmdpanel.agent.chooseIn", { agent: agentToolName(agent, t("cmdpanel.agent.agent")) }),
        detail: def.command,
        checked: false,
        run: () => handlers.run(ModelAction),
    });
    return {
        id: ModelItemId,
        type: "choice",
        label: t(def.labelKey),
        icon: def.icon,
        keywords: [def.command, "model", ...models.map((m) => m.id)],
        awaitResult: true,
        options,
    };
}

// FR-AGC-008: behind another provider, the models and levels MoltenTerm offers are the agent's own provider's; each
// says so ("Anthropic level: GLM may ignore it"). "" for a run that talks to its own provider.
function nativeListNote(agent: AgentStateInfo, kind: "model" | "level"): string {
    const provider = agentProviderName(agent);
    const native = (agent?.nativeprovider ?? "").trim();
    if (!provider || !native) {
        return "";
    }
    return kind === "model"
        ? t("cmdpanel.agent.nativeModel", { native, provider })
        : t("cmdpanel.agent.nativeLevel", { native, provider });
}

function effortDetail(style: EffortStyle, level: string): string {
    if (style === "codex" || level === "max") {
        return t("cmdpanel.agent.thisSession");
    }
    return t("cmdpanel.agent.savedDefault");
}

// The Effort entry below Model (#549): the level the agent reported on the right, its levels in the submenu. Codex
// without a known level (before its first turn, or with its effort keys moved) offers its own picker instead.
export function effortItem(
    agent: AgentStateInfo,
    info: AgentInputInfo,
    style: EffortStyle,
    handlers: AgentCommandHandlers
): PanelChoice {
    const current = agent?.effort || info?.effort || "";
    const levels = info?.efforts ?? [];
    const behind = nativeListNote(agent, "level");
    let options: PanelChoiceOption[] = levels.map((level) => ({
        id: `effort:${level}`,
        label: level,
        detail: behind || effortDetail(style, level),
        checked: level === current,
        run: () => handlers.setEffort?.(level),
    }));
    if (options.length === 0) {
        options = [
            {
                id: "effort:model",
                label:
                    style === "codex"
                        ? t("cmdpanel.agent.chooseIn", { agent: agentToolName(agent, t("cmdpanel.agent.agent")) })
                        : t("cmdpanel.agent.chooseLevel"),
                detail: "/model",
                checked: false,
                run: () => handlers.run(ModelAction),
            },
        ];
        if (current) {
            options.unshift({ id: `effort:${current}`, label: current, checked: true, disabled: true });
        }
    }
    return {
        id: EffortItemId,
        type: "choice",
        label: t("cmdpanel.agent.effort"),
        icon: "gauge-high",
        keywords: ["effort", "reasoning", "thinking", "/effort", ...levels],
        awaitResult: true,
        options,
    };
}

export function permissionModeItem(info: AgentInputInfo, handlers: AgentCommandHandlers): PanelChoice {
    const current = info?.mode ?? "";
    const seen = new Set(info?.modes ?? []);
    let options: PanelChoiceOption[];
    if (current === "") {
        // The mode was never drawn in this run: each press moves to the next mode (FR-SHELL-048-AC3).
        options = [
            {
                id: "mode:next",
                label: t("cmdpanel.mode.next"),
                detail: "Shift+Tab",
                checked: false,
                run: () => handlers.setMode(""),
            },
        ];
    } else {
        options = PermissionModes.filter((m) => !m.optional || seen.has(m.id) || m.id === current).map((m) => ({
            id: `mode:${m.id}`,
            label: t(m.labelKey),
            checked: m.id === current,
            run: () => handlers.setMode(m.id),
        }));
    }
    return {
        id: "agent:permissionmode",
        type: "choice",
        label: t("cmdpanel.mode.title"),
        icon: "shield-halved",
        keywords: ["plan", "accept edits", "shift+tab", "auto"],
        awaitResult: true,
        options,
    };
}

export function agentSection(
    agent: AgentStateInfo,
    info: AgentInputInfo,
    handlers: AgentCommandHandlers
): PanelSection {
    const table = agentTable(agent?.agent);
    if (table == null) {
        return null;
    }
    const items: PanelItem[] = [];
    if (table.modes) {
        items.push(permissionModeItem(info, handlers));
    }
    for (const def of table.commands) {
        if (def.action === ModelAction) {
            items.push(modelItem(agent, info, def, handlers));
            if (table.effort != null) {
                items.push(effortItem(agent, info, table.effort, handlers));
            }
            continue;
        }
        items.push({
            id: `agent:${def.action}`,
            type: "action",
            label: t(def.labelKey),
            icon: def.icon,
            shortcut: def.command,
            keywords: [def.command, ...(def.keywords ?? [])],
            awaitResult: true,
            run: () => handlers.run(def.action),
        });
    }
    const state = agent.state && agent.state !== "idle" ? agentStateLabel(agent.state) : null;
    return {
        id: "agent",
        kind: "agent",
        title: t("cmdpanel.agent.sectionTitle", { agent: agentLabel(agent) }),
        state,
        stateTone: agent.state === "waiting" || agent.state === "error" ? "warning" : "muted",
        items,
    };
}

// A waiting agent's question, with Go, which closes the panel and focuses the terminal (FR-SHELL-048-AC8); goToAgent
// shows that terminal when it is another panel than the command panel's (#916).
export function agentSuggestions(agent: AgentStateInfo, goToAgent?: () => void): PanelSuggestion[] {
    if (!hasAgentCommands(agent) || agent.state !== "waiting") {
        return [];
    }
    const question = (agent.message ?? "").trim() || t("cmdpanel.agent.waitingAnswer", { name: agentCallName(agent) });
    return [
        {
            id: "agent:question",
            label: question,
            icon: "circle-question",
            tone: "warning",
            action: t("cmdpanel.agent.go"),
            run: () => goToAgent?.(),
        },
    ];
}

export type FeedbackHandlers = {
    interrupt: () => Promise<PanelActionResult>;
    confirmDraft: () => Promise<PanelActionResult>;
    openModel?: () => Promise<PanelActionResult>;
    // Shows the agent's terminal when it is another panel (#916).
    gotoAgent?: () => void;
};

// What the panel does with wavesrv's answer: close on a command sent, or say why nothing was typed and offer what
// fits (FR-SHELL-048-AC4, AC5, AC6).
export function feedbackFor(
    result: AgentInputResult,
    action: string,
    handlers: FeedbackHandlers,
    opts?: { mode?: string }
): PanelActionResult {
    if (result == null) {
        return {
            id: "agent:error",
            tone: "danger",
            role: "alert",
            message: t("cmdpanel.agent.unreachable"),
        };
    }
    if (result.result === "sent") {
        if (action === EffortAction && result.presses > 0) {
            // Codex's effort keys: the header shows the level from the agent's next turn, and says nothing until then.
            return { id: "agent:effort", tone: "muted", role: "alert", message: termupdateMessage(result) };
        }
        if (action !== PermissionModeAction) {
            return "close";
        }
        if (opts?.mode && result.mode === opts.mode) {
            return "close";
        }
        // One press with the mode unseen, or a target not reached: the panel stays on the modes with the outcome.
        return { id: "agent:mode", tone: "muted", role: "alert", message: termupdateMessage(result) };
    }
    switch (result.reason) {
        case "working":
            return {
                id: "agent:working",
                tone: "warning",
                role: "alert",
                message: termupdateMessage(result),
                actions: [
                    { id: "interrupt", label: t("cmdpanel.agent.interrupt"), primary: true, run: handlers.interrupt },
                ],
            };
        case "waiting":
            return {
                id: "agent:waiting",
                tone: "warning",
                role: "alert",
                message: termupdateMessage(result),
                actions: [
                    {
                        id: "goto",
                        label: t("cmdpanel.agent.gotoQuestion"),
                        primary: true,
                        run: () => {
                            if (handlers.gotoAgent == null) {
                                return "close";
                            }
                            handlers.gotoAgent();
                            return "away";
                        },
                    },
                ],
            };
        case "draft":
            return {
                id: "agent:draft",
                tone: "warning",
                role: "alertdialog",
                message: termupdateMessage(result),
                actions: [
                    { id: "cancel", label: t("common.cancel"), run: () => "dismiss" },
                    {
                        id: "confirm",
                        label: t("cmdpanel.agent.clearAndSend"),
                        primary: true,
                        run: handlers.confirmDraft,
                    },
                ],
            };
        case "effortunknown":
            return {
                id: "agent:effortunknown",
                tone: "warning",
                role: "alert",
                message: termupdateMessage(result),
                actions: handlers.openModel
                    ? [{ id: "model", label: t("cmdpanel.agent.openModel"), primary: true, run: handlers.openModel }]
                    : undefined,
            };
        default:
            return {
                id: `agent:${result.reason ?? "refused"}`,
                tone: "danger",
                role: "alert",
                message: termupdateMessage(result),
            };
    }
}
