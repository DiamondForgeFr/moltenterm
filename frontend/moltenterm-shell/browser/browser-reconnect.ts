// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Reconnect and share (#2724, FR-BRW-011): an agent without MoltenTerm's browser session gets, on its row of the share
// menu, the one action that gives it the browser, and the tab is shared once its session exists. This file holds the
// rules: which action an agent's situation allows, what the row says in each state, and how the answers of wavesrv's
// restart and typed-input routes read. The run itself (waiting for an idle agent, the answers, the session) is
// browser-reconnect-store.ts.
//
// What is known of giving a running agent the server (the investigation of #2724):
//   - Claude Code reads its MCP servers when the session starts. Nothing adds one to a running session without writing
//     the user's own files, which MoltenTerm never does (NFR-SHELL-019). It does reconnect a server it already has:
//     `/mcp reconnect <server>` (2.1.284 and later), typed by MoltenTerm's guarded input.
//   - Codex has no such command: its servers are the `-c` overrides of the launch, and its `/mcp` only lists them.
//   - So an agent that started without the server is restarted: the exit command, then the resume command, which
//     goes through the launcher again and gives the new run the browser with the settings of now.
//   - A link that the developer stopped from the connections menu, and that wavesrv still reaches, comes back with
//     the registry's own Reconnect: nothing is typed.

import { BuiltMatrix, featureWorks, type FeatureMatrix } from "../agent-info/agent-features-model";
import type { LinkState } from "../agent-links/agent-links-model";
import type { AgentInputResult } from "../command-panel/agent-commands";
import { t } from "../i18n/i18n";
import type { AgentRestartOutcome } from "../sessions/sessions-bulk";
import { termupdateMessage } from "../termupdate/termupdate-text";
import type { BrowserLink } from "./browser-share";

export type ReconnectPlan = "linkreconnect" | "mcpreconnect" | "restart" | "none";

// Claude Code takes `/mcp reconnect <server>` from this version on (its documentation). An older or unknown version is
// restarted instead.
export const McpReconnectMinVersion = "2.1.284";

// The launcher's reasons for leaving the browser out that a restart cures: the arguments the user typed at launch, which
// the resume command does not repeat. The others (an organisation's managed MCP, the user's own server in a file, a
// MoltenTerm without the server) would leave the browser out again.
export const RestartCuredReasons = [
    "integration.reason.strictmcp",
    "integration.reason.mcpconfigunreadable",
    "integration.reason.alreadyyoursmcpconfig",
    "integration.reason.codexmcpservers",
];

// The browser server's link of a pane as the registry says it.
export type BrowserLinkInfo = {
    key: string;
    state: LinkState;
    controllable?: boolean;
    clientversion?: string;
};

export type ReconnectFacts = {
    agentId?: string;
    link?: BrowserLink;
    // The launcher's code for leaving the browser out (browserreasontext.code).
    reasonCode?: string;
    linkInfo?: BrowserLinkInfo;
    matrix?: FeatureMatrix;
};

// versionAtLeast compares dotted numbers ("2.1.333" against "2.1.284"); a version that is not one is not enough.
export function versionAtLeast(version: string, min: string): boolean {
    const parse = (s: string) => (/^v?\d+(\.\d+)*/.exec((s ?? "").trim())?.[0] ?? "").replace(/^v/, "").split(".");
    const have = parse(version);
    if (have[0] === "") {
        return false;
    }
    const want = parse(min);
    for (let i = 0; i < Math.max(have.length, want.length); i++) {
        const a = Number(have[i] ?? 0);
        const b = Number(want[i] ?? 0);
        if (a !== b) {
            return a > b;
        }
    }
    return true;
}

// The one action of an agent's row (the table of #2724): from the cheapest, which types nothing, to the restart. Only the
// agents the compatibility matrix gives the browser server and a resume command are offered one. The matrix is the one
// wavesrv answered (the share menu passes it); the build's stands without it.
export function reconnectPlan(facts: ReconnectFacts): ReconnectPlan {
    const matrix = facts.matrix ?? BuiltMatrix;
    const agent = facts.agentId;
    if (!agent || !featureWorks(matrix, agent, "browsermcp")) {
        return "none";
    }
    const canRestart = featureWorks(matrix, agent, "resume");
    switch (facts.link) {
        case "lost":
        case "unknown":
            if (facts.linkInfo?.state === "stopped" && facts.linkInfo.controllable) {
                return "linkreconnect";
            }
            if (facts.link === "unknown") {
                return "none";
            }
            if (agent === "claude" && versionAtLeast(facts.linkInfo?.clientversion, McpReconnectMinVersion)) {
                return "mcpreconnect";
            }
            return canRestart ? "restart" : "none";
        case "without":
            return canRestart ? "restart" : "none";
        case "skipped":
            return canRestart && RestartCuredReasons.includes(facts.reasonCode ?? "") ? "restart" : "none";
    }
    return "none";
}

// asks: the restart would lose something, and waits for the developer's answer (#3041).
export type ReconnectState = "queued" | "reconnecting" | "restarting" | "waitingsession" | "shared" | "failed" | "asks";

// A request in these states runs or waits: a second click on its row does nothing more.
export function reconnectInFlight(state: ReconnectState): boolean {
    return state === "queued" || state === "reconnecting" || state === "restarting" || state === "waitingsession";
}

// The pane of the agent whose request is running for a tab, by the key the tab's share target has, or null: the
// toolbar's button shows the wait while the menu is closed.
export function reconnectWaitingBlock(views: Record<string, ReconnectRequestView>, targetKey: string): string {
    for (const view of Object.values(views ?? {})) {
        if (reconnectInFlight(view.state) && view.targets.includes(targetKey)) {
            return view.blockId;
        }
    }
    return null;
}

export type ReconnectFailure =
    | { kind: "timeout"; seconds: number }
    | { kind: "draft" }
    | { kind: "failed"; reason: string };

// What the menu knows of one agent's request: its state, why it failed, the session it got, and the tabs to share.
export type ReconnectRequestView = {
    blockId: string;
    plan: ReconnectPlan;
    state: ReconnectState;
    // queued: what the agent does that holds the action back.
    busy?: "working" | "waiting";
    failure?: ReconnectFailure;
    // asks: what the restart would lose, in words, and the losses these words tell.
    question?: string;
    losses?: string[];
    // restarted: the conversation it resumed is the most recent one of its folder, not the one it was recorded with.
    guessed?: boolean;
    sessionId?: string;
    targets: string[];
};

// What an action of the request's run answered, whatever the route that ran it: done; the agent turned busy (working or
// waiting: the action goes back to the queue); an unsent draft; a question, with what the restart would lose; or a refusal
// or failure with its words.
export type ActionResult =
    | { kind: "done"; guessed?: boolean }
    | { kind: "asks"; question: string; losses: string[] }
    | { kind: "busy"; busy: "working" | "waiting" }
    | { kind: "draft" }
    | { kind: "failed"; reason: string };

// A restart's outcome (pkg/molten/termupdate/restart.go): restarted, agentbusy (working or waiting: the store reads which
// from the agent's state), or a refusal.
export function restartActionResult(out: AgentRestartOutcome): ActionResult {
    if (out == null) {
        return { kind: "failed", reason: t("sessions.bulk.unreachable") };
    }
    if (out.status === "restarted") {
        return { kind: "done", guessed: !!out.guessed };
    }
    if (out.status === "agentbusy") {
        return { kind: "busy", busy: "working" };
    }
    if (out.status === "needconfirm") {
        return { kind: "asks", question: termupdateMessage(out), losses: out.losses ?? [] };
    }
    return { kind: "failed", reason: termupdateMessage(out) || t("sessions.bulk.notRestarted") };
}

// A typed line's result (pkg/molten/termupdate/agentinput.go).
export function inputActionResult(out: AgentInputResult): ActionResult {
    if (out == null) {
        return { kind: "failed", reason: t("sessions.bulk.unreachable") };
    }
    if (out.result === "sent") {
        return { kind: "done" };
    }
    switch (out.reason) {
        case "working":
        case "waiting":
            return { kind: "busy", busy: out.reason };
        case "draft":
            return { kind: "draft" };
    }
    return { kind: "failed", reason: termupdateMessage(out) || t("sessions.bulk.nothingTyped") };
}

export function reconnectActionLabel(plan: ReconnectPlan): string {
    return t(
        plan === "restart" ? "browser.share.reconnect.restartAndShare" : "browser.share.reconnect.reconnectAndShare"
    );
}

export function reconnectTip(name: string, plan: ReconnectPlan): string {
    return t(plan === "restart" ? "browser.share.reconnect.tipRestart" : "browser.share.reconnect.tipReconnect", {
        name,
    });
}

// What the agent's row says before anything is asked: how it came to have no browser.
export function reconnectStateText(link: BrowserLink, linkReason: string): string {
    switch (link) {
        case "without":
            return t("browser.share.reconnect.stateWithout");
        case "skipped":
            return linkReason
                ? t("browser.share.reconnect.stateSkipped", { reason: linkReason })
                : t("browser.share.reconnect.stateWithout");
    }
    return t("browser.share.reconnect.stateLost");
}

export function reconnectFailureText(failure: ReconnectFailure, name: string): string {
    switch (failure?.kind) {
        case "timeout":
            return t("browser.share.reconnect.failedTimeout", { name, seconds: failure.seconds });
        case "draft":
            return t("browser.share.reconnect.failedDraft");
    }
    return t("browser.share.reconnect.failed", { reason: failure?.reason ?? "" });
}

// What a queued row says: the agent's turn, or its question, comes first.
export function reconnectQueuedText(plan: ReconnectPlan, busy: "working" | "waiting"): string {
    const suffix = plan === "restart" ? "" : "Reconnect";
    return t(`browser.share.reconnect.${busy === "waiting" ? "queuedWaiting" : "queuedWorking"}${suffix}`);
}

export type ReconnectRowFacts = {
    // The row's label, "Albane · Claude Code — Atelier".
    label: string;
    name: string;
    link?: BrowserLink;
    linkReason?: string;
    plan: ReconnectPlan;
};

// accept: the losses the row showed, never those of a later question.
export type ReconnectRowHandlers = { start: () => void; cancel: () => void; accept: (losses: string[]) => void };

const NoAction = () => {};

// The agent's row in the state its request is in. Every click leaves the menu open (the row changes in place), and a
// state that does nothing on a click says so with an action that does nothing.
export function reconnectRow(
    facts: ReconnectRowFacts,
    req: ReconnectRequestView,
    handlers: ReconnectRowHandlers
): ContextMenuItem {
    const { label, name, plan } = facts;
    const icon = plan === "restart" ? "rotate" : "plug";
    const row: ContextMenuItem = { label, stays: true, tone: "muted", click: NoAction };
    switch (req?.state) {
        case "queued":
            return {
                ...row,
                dot: req.busy === "waiting" ? "waiting" : "running",
                sublabel: reconnectQueuedText(req.plan, req.busy),
                action: { label: t("browser.share.reconnect.cancel"), kind: "secondary" },
                click: handlers.cancel,
            };
        case "reconnecting":
        case "restarting":
        case "waitingsession": {
            const key =
                req.state === "restarting"
                    ? "restarting"
                    : req.state === "waitingsession"
                      ? "waitingSession"
                      : "reconnecting";
            const text = t(`browser.share.reconnect.${key}`);
            return { ...row, sublabel: text, action: { label: text, kind: "busy" } };
        }
        case "shared":
            return {
                ...row,
                sublabel: t(req.guessed ? "browser.share.reconnect.sharedGuessed" : "browser.share.reconnect.shared"),
                action: { label: t("browser.share.reconnect.tagShared"), kind: "done" },
            };
        case "asks":
            return {
                ...row,
                sublabel: req.question,
                action: { label: t("browser.share.reconnect.restartAnyway"), kind: "primary", icon: "rotate" },
                click: () => handlers.accept(req.losses),
                tooltip: reconnectTip(name, plan),
            };
        case "failed":
            return {
                ...row,
                tone: "danger",
                sublabel: reconnectFailureText(req.failure, name),
                action: { label: t("browser.share.reconnect.retry"), kind: "primary", icon: "rotate" },
                click: handlers.start,
                tooltip: reconnectTip(name, plan),
            };
    }
    return {
        ...row,
        sublabel: reconnectStateText(facts.link, facts.linkReason),
        action: { label: reconnectActionLabel(plan), kind: "primary", icon },
        click: handlers.start,
        tooltip: reconnectTip(name, plan),
    };
}

// The toast of an outcome seen with the menu closed, or in a native menu that cannot show the row's change.
export function reconnectToast(
    name: string,
    outcome: "shared" | "failed",
    reason: string
): { title: string; message: string } {
    if (outcome === "shared") {
        return { title: t("browser.share.reconnect.toastShared", { name }), message: reason };
    }
    return { title: t("browser.share.reconnect.toastFailed", { name }), message: reason };
}

// The toolbar button while the wait runs with the menu closed.
export function reconnectButtonText(name: string): string {
    return t("browser.share.reconnect.buttonWaiting", { name });
}
