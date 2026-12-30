// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window's "Reconnect and share" (#2724, FR-BRW-011): browser-reconnect-store.ts wired to wavesrv's routes, the agent
// states, the link registry and the toasts. The store holds the rules and is tested without any of this.

import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, type Atom } from "jotai";
import { AgentLinks } from "../agent-links/agent-links-store";
import { agentPromptState } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import {
    AgentInputInfoCommand,
    AgentInputRoute,
    McpReconnectAction,
    type AgentInputInfo,
    type AgentInputResult,
} from "../command-panel/agent-commands";
import { AgentInputs } from "../command-panel/agent-input-store";
import { t } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { AgentRestartCommand, AgentRestartRoute, type AgentRestartOutcome } from "../sessions/sessions-bulk";
import { showToast } from "../toast-store";
import type { AgentSession } from "./browser-agent";
import { inputActionResult, reconnectFailureText, restartActionResult, type ActionResult } from "./browser-reconnect";
import {
    ReconnectCoordinator,
    shareTargetKey,
    type ReconnectDeps,
    type ReconnectOutcome,
} from "./browser-reconnect-store";
import { browserLinkStates, type ReconnectActions, type ReconnectLive, type ShareAgent } from "./browser-share";

// wavesrv gives a restart a minute: the agent's exit, the new shell's prompt.
const RestartTimeoutMs = 70000;
const InfoTimeoutMs = 3000;

const AgentStateAtoms = new Map<string, Atom<string | undefined>>();
const LinkStateAtoms = new Map<string, Atom<ReturnType<typeof browserLinkStates>[string]>>();
const LiveAtoms = new Map<string, Atom<ReconnectLive>>();
let Instance: ReconnectCoordinator = null;

// The agent's prompt state: what holds an action back, and what "Share and tell" waits for.
export function agentPromptAtom(blockId: string): Atom<string | undefined> {
    let rtn = AgentStateAtoms.get(blockId);
    if (rtn == null) {
        const info = AgentStates.getInstance().blockAtom(blockId);
        rtn = atom((get) => agentPromptState(get(info)));
        AgentStateAtoms.set(blockId, rtn);
    }
    return rtn;
}

function linkStateAtom(blockId: string) {
    let rtn = LinkStateAtoms.get(blockId);
    if (rtn == null) {
        const links = AgentLinks.getInstance().blockAtom(blockId);
        rtn = atom((get) => {
            const block = get(links);
            return browserLinkStates(block ? { [blockId]: block } : {})[blockId];
        });
        LinkStateAtoms.set(blockId, rtn);
    }
    return rtn;
}

async function hasDraft(blockId: string): Promise<boolean> {
    const info: AgentInputInfo = await TabRpcClient.wshRpcCall(
        AgentInputInfoCommand,
        { blockid: blockId },
        { route: AgentInputRoute, timeout: InfoTimeoutMs }
    );
    return info?.draft === true;
}

async function restart(blockId: string, agentId: string, accepted?: string[]): Promise<ActionResult> {
    const out: AgentRestartOutcome = await TabRpcClient.wshRpcCall(
        AgentRestartCommand,
        { blockid: blockId, agent: agentId, accepted },
        { route: AgentRestartRoute, timeout: RestartTimeoutMs }
    );
    return restartActionResult(out);
}

async function typeReconnect(blockId: string, agentId: string): Promise<ActionResult> {
    const out: AgentInputResult = await AgentInputs.getInstance().send({
        blockid: blockId,
        agent: agentId,
        action: McpReconnectAction,
    });
    return inputActionResult(out);
}

async function linkReconnect(blockId: string, linkKey: string): Promise<ActionResult> {
    await AgentLinks.getInstance().control(blockId, linkKey, "reconnect");
    return { kind: "done" };
}

// The outcome, seen with the menu closed (or in a native menu, which shows no change in place): shared, a question about what
// the restart would lose, or failed with a way to try again.
function notify(outcome: ReconnectOutcome): void {
    const name = outcome.agentName;
    if (outcome.outcome === "shared") {
        showToast({
            kind: "info",
            title: t("browser.share.reconnect.toastShared", { name }),
            message: outcome.guessed ? t("browser.share.reconnect.sharedGuessed") : undefined,
        });
        return;
    }
    if (outcome.outcome === "asks") {
        showToast({
            // One question an agent: a new one takes the place of the one before.
            id: `browser-reconnect-asks:${outcome.blockId}`,
            kind: "warning",
            title: t("browser.share.reconnect.toastAsks", { name }),
            message: outcome.question,
            actions: [
                {
                    id: "accept",
                    label: t("browser.share.reconnect.restartAnyway"),
                    run: () => browserReconnects().accept(outcome.blockId, outcome.losses),
                },
            ],
        });
        return;
    }
    showToast({
        kind: "warning",
        title: t("browser.share.reconnect.toastFailed", { name }),
        message: reconnectFailureText(outcome.failure, name),
        actions: [
            {
                id: "retry",
                label: t("browser.share.reconnect.retry"),
                run: () => browserReconnects().retry(outcome.blockId),
            },
        ],
    });
}

export function reconnectDeps(): ReconnectDeps {
    return {
        store: globalStore,
        agentState: agentPromptAtom,
        linkState: linkStateAtom,
        hasDraft,
        restart,
        typeReconnect,
        linkReconnect,
        errorText: serverErrorText,
        timer: (fn, ms) => {
            const id = setTimeout(fn, ms);
            return () => clearTimeout(id);
        },
        notify,
    };
}

export function browserReconnects(): ReconnectCoordinator {
    Instance ??= new ReconnectCoordinator(reconnectDeps());
    return Instance;
}

function liveAtom(blockId: string): Atom<ReconnectLive> {
    let rtn = LiveAtoms.get(blockId);
    if (rtn == null) {
        const request = browserReconnects().viewAtom(blockId);
        const state = agentPromptAtom(blockId);
        rtn = atom((get) => ({ request: get(request), agentState: get(state) }));
        LiveAtoms.set(blockId, rtn);
    }
    return rtn;
}

export type ReconnectPanel = {
    panelBlockId: string;
    tabId: string;
    sessions: () => Promise<AgentSession[]>;
    // Shares the tab with the agent's session, and tells it when asked to.
    share: (agent: ShareAgent, sessionId: string, tell: boolean) => void;
};

// What a browser panel's share menu runs for one of its tabs.
export function reconnectActionsFor(panel: ReconnectPanel): ReconnectActions {
    const coordinator = browserReconnects();
    return {
        start: (agent, plan) =>
            coordinator.start({
                blockId: agent.blockId,
                agentId: agent.agentId,
                agentName: agent.agentName,
                plan,
                linkKey: agent.linkKey,
                target: {
                    key: shareTargetKey(panel.panelBlockId, panel.tabId),
                    share: (sessionId) => panel.share(agent, sessionId, false),
                    sessions: panel.sessions,
                },
            }),
        cancel: (agent) => coordinator.cancel(agent.blockId),
        accept: (agent, losses) => coordinator.accept(agent.blockId, losses),
        tell: (agent, sessionId) => panel.share(agent, sessionId, true),
        live: liveAtom,
    };
}
