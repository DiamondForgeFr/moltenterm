// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Share with agent (FR-BRW-011, DS-BRW-017): a tab the user opened can be given to one of the agents running in the
// panes of the browser panel's own tab (#594). The agents are the tab's agent states (the companion's and the command
// panel's source), joined with the agents connected to MoltenTerm's browser server (wavesrv's sessions). Sharing,
// moving and the Share and tell line all happen in wavesrv (pkg/molten/browseragent/share.go); these rules only build
// the menu.

import { atom, type Atom } from "jotai";
import type { FeatureMatrix } from "../agent-info/agent-features-model";
import { runsByBlock, type AgentIntegrationRun } from "../agent-integration-runs";
import { BrowserServer, type BlockLinks, type LinkState } from "../agent-links/agent-links-model";
import { agentCallName, agentLabel, agentPromptState, type AgentStateInfo } from "../agent-state-model";
import { integrationSetting } from "../companion/companion-integration-model";
import { t } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { AgentSession, AgentTab, OriginShared } from "./browser-agent";
import { isStartPage, type BrowserTab } from "./browser-model";
import {
    reconnectPlan,
    reconnectRow,
    type BrowserLinkInfo,
    type ReconnectPlan,
    type ReconnectRequestView,
} from "./browser-reconnect";
import { isPrivateStartPage, type PrivateMode } from "./private-page";

export type ShareSession = AgentSession;

// Why an agent has no browser session (#947), each with its own words and fix: the integration is off now for every
// agent or for this one, the run got the browser and lost its connection (the MCP server stopped), its link is coming
// back by itself (MoltenTerm restarted, #1541), the run started without it (before the integration, or launched
// another way), the launcher left it out, MoltenTerm's browser could not be asked (it did not answer, or a newer
// window talks to an older MoltenTerm, #1541), or MoltenTerm cannot tell.
export type BrowserLink =
    | "offall"
    | "offagent"
    | "lost"
    | "reconnecting"
    | "without"
    | "skipped"
    | "unanswered"
    | "updated"
    | "unknown";

// Why the agents connected to MoltenTerm's browser could not be listed: no agent is then said to have lost it.
export type ListFailure = "unanswered" | "updated";

// must match the unknown command error of pkg/molten/browseragent/route.go: a MoltenTerm older than this window.
const UnknownCommandText = "unknown browser agent command";

export function listFailureOf(err: unknown): ListFailure {
    const text = err instanceof Error ? err.message : String(err ?? "");
    return text.includes(UnknownCommandText) ? "updated" : "unanswered";
}

// The state of each pane's molten-browser link as the terminal's connections show it (FR-CONT-022): the share menu
// reads the same registry as the card, so the two never disagree (#1541). A connected link wins over an older one.
export function browserLinkStates(data: Record<string, BlockLinks>): Record<string, LinkState> {
    const rtn: Record<string, LinkState> = {};
    for (const [blockId, info] of Object.entries(browserLinkInfos(data))) {
        rtn[blockId] = info.state;
    }
    return rtn;
}

// The molten-browser link of each pane as the registry says it (its key, whether MoltenTerm can reconnect it, the
// version its MCP client said): what decides whether an agent that lost its browser can get it back without a restart.
// A connected link wins over an older one.
export function browserLinkInfos(data: Record<string, BlockLinks>): Record<string, BrowserLinkInfo> {
    const rank: Record<LinkState, number> = { connected: 4, reconnecting: 3, stopped: 2, broken: 1, legacy: 0 };
    const rtn: Record<string, BrowserLinkInfo> = {};
    for (const [blockId, links] of Object.entries(data ?? {})) {
        for (const agent of links?.agents ?? []) {
            for (const link of agent.links ?? []) {
                if (link.server !== BrowserServer || link.state == null) {
                    continue;
                }
                if (rtn[blockId] == null || rank[link.state] > rank[rtn[blockId].state]) {
                    rtn[blockId] = {
                        key: link.key,
                        state: link.state,
                        controllable: link.controllable,
                        clientversion: link.clientversion,
                    };
                }
            }
        }
    }
    return rtn;
}

// One agent of the workspace the tab can be shared with.
export type ShareAgent = {
    blockId: string;
    // agentName: how a sentence names the agent, its first name when it has one (FR-CONT-014); label: how the menu lists
    // it ("Jérôme · Claude Code").
    agentName: string;
    label?: string;
    // agentKind: the agent itself ("Claude Code"), for what concerns the agent rather than the session; agentId: its
    // id ("claude").
    agentKind?: string;
    agentId?: string;
    paneTitle: string;
    // The agent's browser session; absent when it is not connected to MoltenTerm's browser server.
    sessionId?: string;
    state?: string;
    // Without a session: why, and the launcher's reason when it left the browser out.
    link?: BrowserLink;
    linkReason?: string;
    // The one action that gives the agent its browser (#2724), absent when none helps: reconnect and restart, and the
    // stopped link a reconnect would take.
    reconnect?: ReconnectPlan;
    linkKey?: string;
};

// What a row that reconnects an agent shows: the request's state and the agent's own, read from the stores.
export type ReconnectLive = { request?: ReconnectRequestView; agentState?: string };

// The run of "Reconnect and share" and "Restart and share", given by the browser panel (browser-reconnect-store.ts).
export type ReconnectActions = {
    start: (agent: ShareAgent, plan: ReconnectPlan) => void;
    cancel: (agent: ShareAgent) => void;
    // "Restart anyway": the developer agreed to these losses, the ones of the question they read (#3041).
    accept: (agent: ShareAgent, losses: string[]) => void;
    // "Share and tell" once the tab is shared with the agent's new session.
    tell: (agent: ShareAgent, sessionId: string) => void;
    live: (blockId: string) => Atom<ReconnectLive>;
};

export type ShareActions = {
    share: (agent: ShareAgent, tell: boolean) => void;
    stopSharing: () => void;
    openAgentSettings: () => void;
    reconnect?: ReconnectActions;
    // The tab's holder as it is now: the menu's first rows follow it while a reconnect shares the tab.
    holder?: Atom<AgentTab>;
    // The mode of the panel's page when it is private or discreet (#2727): the menu says agents do not see it, and each
    // agent's entry says it asks for a confirmation.
    privateMode?: PrivateMode;
};

// What the menu knows of the agents' launch: the running agents' integration and the settings now.
export type ShareIntegration = {
    runs?: AgentIntegrationRun[];
    settings?: Record<string, unknown>;
    links?: Record<string, LinkState>;
    // The pane's molten-browser link in full: whether MoltenTerm can reconnect it, and its client's version.
    linkInfos?: Record<string, BrowserLinkInfo>;
    matrix?: FeatureMatrix;
    listFailure?: ListFailure;
};

export function noAgentReason(): string {
    return t("browser.share.noAgent");
}
export function shareLabel(): string {
    return t("browser.share.share");
}

export function isSharedTab(tab: AgentTab): boolean {
    return tab?.origin === OriginShared;
}

// The tab's sharing state, always said in the menu and on the toolbar button (#947): shared with X, opened by X (an
// agent's own tab), or not shared.
export function shareStateText(holder: AgentTab): string {
    if (holder == null) {
        return t("browser.share.stateNone");
    }
    const name = agentCallName(holder, t("browser.agent.anAgent"));
    if (isSharedTab(holder)) {
        return t("browser.share.stateShared", { name });
    }
    return t("browser.share.stateOpened", { name });
}

// Only the agents beside the browser panel, in the panes of its tab, are offered the page (#594): an agent of another
// tab is out of sight. Used for the agent states and the browser sessions alike; wavesrv refuses the rest anyway.
export function ofTab<T extends { blockid?: string }>(items: T[], tabBlockIds: string[]): T[] {
    const inTab = new Set(tabBlockIds ?? []);
    return (items ?? []).filter((item) => item?.blockid != null && inTab.has(item.blockid));
}

// Why an agent without a session has none: the settings now come first (restarting would not help), then what its
// run got at launch, then whether the list could be read at all, then its link.
export function browserLink(
    agentId: string,
    run: AgentIntegrationRun,
    settings: Record<string, unknown>,
    linkState?: LinkState,
    listFailure?: ListFailure
): BrowserLink {
    if (agentId) {
        const setting = integrationSetting(settings, agentId);
        if (setting === "alloff") {
            return "offall";
        }
        if (setting === "agentoff") {
            return "offagent";
        }
    }
    switch (run?.browser) {
        case "skipped":
            return "skipped";
        case "none":
            return "without";
    }
    if (listFailure) {
        return listFailure;
    }
    if (linkState === "reconnecting") {
        return "reconnecting";
    }
    return run?.browser === "added" ? "lost" : "unknown";
}

// The agents of the workspace: one per pane running an agent, then the connected panes MoltenTerm detected no agent
// in (an MCP client of its own), by name and pane.
export function shareAgents(
    states: AgentStateInfo[],
    sessions: ShareSession[],
    paneTitle: (blockId: string) => string,
    integration?: ShareIntegration
): ShareAgent[] {
    const byBlock = new Map<string, ShareSession>();
    for (const s of sessions ?? []) {
        if (s?.blockid && s.sessionid) {
            byBlock.set(s.blockid, s);
        }
    }
    const runs = runsByBlock(integration?.runs);
    const rtn: ShareAgent[] = [];
    const seen = new Set<string>();
    for (const info of states ?? []) {
        if (info?.blockid == null || seen.has(info.blockid) || !(info.agent || info.agentname)) {
            continue;
        }
        seen.add(info.blockid);
        const agent: ShareAgent = {
            blockId: info.blockid,
            agentName: agentCallName(info),
            label: agentLabel(info),
            agentKind: info.agentname || info.agent,
            agentId: info.agent,
            paneTitle: paneTitle(info.blockid),
            sessionId: byBlock.get(info.blockid)?.sessionid,
            state: agentPromptState(info),
        };
        if (!agent.sessionId) {
            const run = runs.get(info.blockid);
            agent.link = browserLink(
                info.agent,
                run,
                integration?.settings,
                integration?.links?.[info.blockid],
                integration?.listFailure
            );
            if (agent.link === "skipped") {
                agent.linkReason = serverText(run.browserreasontext, run.browserreason ?? "");
            }
            const linkInfo = integration?.linkInfos?.[info.blockid];
            const plan = reconnectPlan({
                agentId: info.agent,
                link: agent.link,
                reasonCode: run?.browserreasontext?.code,
                linkInfo,
                matrix: integration?.matrix,
            });
            if (plan !== "none") {
                agent.reconnect = plan;
                agent.linkKey = linkInfo?.key;
            }
        }
        rtn.push(agent);
    }
    for (const s of byBlock.values()) {
        if (seen.has(s.blockid)) {
            continue;
        }
        rtn.push({
            blockId: s.blockid,
            agentName: s.agentname || t("browser.agent.anAgent"),
            paneTitle: paneTitle(s.blockid),
            sessionId: s.sessionid,
        });
    }
    return rtn.sort(
        (a, b) =>
            (a.label || a.agentName).localeCompare(b.label || b.agentName) ||
            a.paneTitle.localeCompare(b.paneTitle) ||
            a.blockId.localeCompare(b.blockId)
    );
}

export function agentEntryLabel(agent: ShareAgent): string {
    const label = agent.label || agent.agentName;
    return agent.paneTitle ? `${label} — ${agent.paneTitle}` : label;
}

// Why the agent cannot take the tab, in the user's terms and with its fix, or "" when it can (FR-BRW-011 AC2, #947).
export function unconnectedReason(agent: ShareAgent): string {
    if (agent.sessionId) {
        return "";
    }
    const name = agent.agentName;
    switch (agent.link) {
        case "offall":
            return t("browser.share.offAll", { name });
        case "offagent":
            return t("browser.share.offAgent", { agent: agent.agentKind || name, name });
        case "lost":
            return t("browser.share.lost", { name });
        case "reconnecting":
            return t("browser.share.reconnecting", { name });
        case "unanswered":
            return t("browser.share.unanswered");
        case "updated":
            return t("browser.share.updated");
        case "without":
            return t("browser.share.startedWithout", { name });
        case "skipped":
            return agent.linkReason
                ? t("browser.share.skipped", { name, reason: agent.linkReason })
                : t("browser.share.startedWithout", { name });
    }
    return t("browser.share.notConnected", { name });
}

// Why a tab cannot be shared at all, or "" when it can (AC8): a page handed off to an installed browser (or bridged
// from it) is not in MoltenTerm's engine, where the agents act.
export function unshareableReason(tab: BrowserTab, engineLabel: string): string {
    if (tab == null) {
        return t("browser.share.tabGone");
    }
    if (tab.engine) {
        return t("browser.share.openElsewhere", { browser: engineLabel || t("browser.share.anotherBrowser") });
    }
    // The start page has no web content of its own: an agent would get nothing to read (#1554).
    if (isStartPage(tab.url) || isPrivateStartPage(tab.url)) {
        return t("browser.share.startPage");
    }
    return "";
}

// Share and tell types into the agent's prompt: only while it waits for the user's next message, never while it works
// or waits for an answer to its own question (AC6).
export function tellReason(agent: ShareAgent): string {
    if (!agent.sessionId) {
        return unconnectedReason(agent);
    }
    if (agent.state === "working") {
        return t("browser.share.working", { name: agent.agentName });
    }
    if (agent.state === "waiting") {
        return t("browser.share.waiting", { name: agent.agentName });
    }
    if (agent.state === "error") {
        return t("browser.share.error", { name: agent.agentName });
    }
    return "";
}

// The reason the whole control is unavailable, "" when it opens its list (AC2, AC8).
export function shareControlReason(tab: BrowserTab, engineLabel: string, agents: ShareAgent[]): string {
    return unshareableReason(tab, engineLabel) || ((agents ?? []).length === 0 ? noAgentReason() : "");
}

// The entries of an agent that has no browser session and that MoltenTerm can give one (#2724): its row, in the state of
// its request, with the action at its end; and "Share and tell" under it once the tab is shared. Both follow the request
// while the menu stays open. The "tell" row is part of the menu from the start and hidden by its live atom: a menu is
// laid out once, and a row cannot join it later.
function reconnectEntries(agent: ShareAgent, plan: ReconnectPlan, reconnect: ReconnectActions): ContextMenuItem[] {
    const facts = {
        label: agentEntryLabel(agent),
        name: agent.agentName,
        link: agent.link,
        linkReason: agent.linkReason,
        plan,
    };
    const handlers = {
        start: () => reconnect.start(agent, plan),
        cancel: () => reconnect.cancel(agent),
        accept: (losses: string[]) => reconnect.accept(agent, losses),
    };
    const row = (live: ReconnectLive) => reconnectRow(facts, live?.request, handlers);
    const tellLabel = t("browser.share.andTell", { name: agent.agentName });
    const tell = (live: ReconnectLive): ContextMenuItem => {
        const sessionId = live?.request?.state === "shared" ? live.request.sessionId : null;
        if (!sessionId) {
            return { label: tellLabel, stays: true, visible: false };
        }
        const shared: ShareAgent = { ...agent, sessionId, state: live.agentState };
        const item: ContextMenuItem = { label: tellLabel, visible: true };
        const why = tellReason(shared);
        if (why) {
            item.enabled = false;
            item.sublabel = why;
        } else {
            item.click = () => reconnect.tell(shared, sessionId);
        }
        return item;
    };
    const view = reconnect.live(agent.blockId);
    return [
        { ...row(null), live: atom((get) => row(get(view))) },
        { label: tellLabel, live: atom((get) => tell(get(view))) },
    ];
}

// One agent's entries: the share itself, then its "and tell" right under it (#947: one list, never two). An agent
// without a browser session is one disabled entry saying why and how to fix it, or, when MoltenTerm can give it its
// browser, a row with the action that does (#2724).
function agentEntries(agent: ShareAgent, actions: ShareActions): ContextMenuItem[] {
    const label = agentEntryLabel(agent);
    if (!agent.sessionId && agent.reconnect && agent.reconnect !== "none" && actions.reconnect) {
        return reconnectEntries(agent, agent.reconnect, actions.reconnect);
    }
    const why = unconnectedReason(agent);
    if (why) {
        return [{ label, enabled: false, sublabel: why }];
    }
    const tell: ContextMenuItem = { label: t("browser.share.andTell", { name: agent.agentName }) };
    const tellWhy = tellReason(agent);
    if (tellWhy) {
        tell.enabled = false;
        tell.sublabel = tellWhy;
    } else {
        tell.click = () => actions.share(agent, true);
    }
    const share: ContextMenuItem = { label, click: () => actions.share(agent, false) };
    if (actions.privateMode != null) {
        share.sublabel = t("browser.private.shareAsks");
    }
    return [share, tell];
}

// The tab menu's and the toolbar button's items (AC1, #947): the tab's sharing state, Stop sharing on a shared tab,
// then one Share with… submenu listing each agent by name and pane with its "and tell" entry. Unavailable entries stay,
// disabled with their reason (AC2); the integration settings follow when the settings are the reason.
export function shareMenuItems(
    tab: BrowserTab,
    holder: AgentTab,
    agents: ShareAgent[],
    engineLabel: string,
    actions: ShareActions
): ContextMenuItem[] {
    const stateRow = (h: AgentTab): ContextMenuItem => ({
        label: shareStateText(h),
        icon: isSharedTab(h) ? "share-nodes" : undefined,
        enabled: false,
    });
    const stopRow = (h: AgentTab): ContextMenuItem => ({
        label: t("browser.share.stop", { name: agentCallName(h, t("browser.agent.anAgent")) }),
        icon: "link-slash",
        click: () => actions.stopSharing(),
    });
    // While a reconnect shares the tab with an agent, the menu stays open and its first rows follow the tab's holder:
    // "Not shared" turns to "Shared with Albane" and "Stop sharing" appears.
    const followed = actions.holder;
    const follows =
        followed != null && actions.reconnect != null && (agents ?? []).some((a) => !a.sessionId && a.reconnect);
    const menu: ContextMenuItem[] = [stateRow(holder)];
    if (actions.privateMode != null && !isSharedTab(holder)) {
        menu.push({
            label: t(
                actions.privateMode === "discreet" ? "browser.private.shareRowDiscreet" : "browser.private.shareRow"
            ),
            sublabel: t("browser.private.shareRowHint"),
            icon: "user-secret",
            enabled: false,
        });
    }
    if (follows) {
        menu[0].live = atom((get) => stateRow(get(followed)));
        menu.push({
            ...stopRow(holder),
            live: atom((get) => ({ ...stopRow(get(followed)), visible: isSharedTab(get(followed)) })),
        });
    } else if (isSharedTab(holder)) {
        menu.push(stopRow(holder));
    }
    const reason = shareControlReason(tab, engineLabel, agents);
    if (reason) {
        menu.push({ label: shareLabel(), icon: "share-nodes", enabled: false, sublabel: reason });
        return menu;
    }
    const entries: ContextMenuItem[] = [];
    for (const agent of agents) {
        if (entries.length > 0) {
            entries.push({ type: "separator" });
        }
        entries.push(...agentEntries(agent, actions));
    }
    if (agents.some((a) => a.link === "offall" || a.link === "offagent")) {
        entries.push(
            { type: "separator" },
            { label: t("browser.share.integrationSettings"), icon: "gear", click: () => actions.openAgentSettings() }
        );
    }
    menu.push({ type: "submenu", label: shareLabel(), icon: "share-nodes", submenu: entries });
    return menu;
}

// The question before a tab moves from the agent that holds it (AC5).
export function moveQuestion(holder: string, target: string): { title: string; message: string } {
    return {
        title: t("browser.share.moveTitle", { target }),
        message: t("browser.share.moveMessage", { holder }),
    };
}
