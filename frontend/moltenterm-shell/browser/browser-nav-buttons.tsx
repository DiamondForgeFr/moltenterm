// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The buttons of the navigation row that concern the agents and the engine of a page: the mark of an agent's page,
// the share button (FR-BRW-011) and the engine button (FR-BRW-002).

import { atoms, getSettingsKeyAtom } from "@/app/store/global";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { agentCallName, agentStatesOfWorkspace } from "../agent-state-model";
import { useSharedAgents, useWorkspaceAgentsData } from "../agent-state-reads";
import { Pill } from "../header/pill";
import { t, useLocale, useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import {
    agentSiteDecision,
    AgentTab,
    AgentTabs,
    controlBarView,
    permissionBarView,
    reuseBarView,
} from "./browser-agent";
import { browserIconClass, EngineApp, engineName, siteEngine, siteOf } from "./browser-engine";
import { BrowserTab } from "./browser-model";
import { reconnectButtonText, reconnectWaitingBlock } from "./browser-reconnect";
import { shareTargetKey } from "./browser-reconnect-store";
import { browserReconnects } from "./browser-reconnect-wire";
import { isSharedTab, noAgentReason, ofTab, shareLabel, shareStateText, unshareableReason } from "./browser-share";
import type { BrowserViewModel } from "./browser-view-model";

// A page an agent controls carries its mark in the panel's row.
export function AgentTabMarker({
    model,
    agentTabs,
    tabId,
}: {
    model: BrowserViewModel;
    agentTabs: AgentTabs;
    tabId: string;
}) {
    useLocale();
    const reuseAsks = useAtomValue(model.agents.asksAtom);
    const agentTab = agentTabs[tabId];
    if (isSharedTab(agentTab)) {
        return <SharedTabBadge model={model} agentTab={agentTab} tabId={tabId} />;
    }
    const view = controlBarView(agentTab);
    if (view == null) {
        // An agent asks to use this page, which is the user's (#2333).
        const asking = reuseBarView(reuseAsks[tabId]);
        if (asking == null) {
            return null;
        }
        return (
            <i
                role="img"
                aria-label={asking.title}
                data-tip={asking.title}
                className="fa fa-solid fa-circle-question shrink-0 text-11 text-[var(--mt-state-waiting)]"
            />
        );
    }
    const asking = permissionBarView(agentTab);
    if (asking != null) {
        return (
            <i
                role="img"
                aria-label={asking.title}
                data-tip={asking.title}
                className="fa fa-solid fa-circle-question shrink-0 text-11 text-[var(--mt-state-waiting)]"
            />
        );
    }
    return (
        <i
            role="img"
            aria-label={view.title}
            data-tip={view.title}
            className={cn(
                "fa fa-solid fa-robot shrink-0 text-11",
                view.takenOver ? "text-secondary" : "text-[var(--mt-state-running)]"
            )}
        />
    );
}

// A tab the user shared carries a calm badge with the agent's name (FR-BRW-011 AC3); a click on it stops sharing (AC4).
function SharedTabBadge({ model, agentTab, tabId }: { model: BrowserViewModel; agentTab: AgentTab; tabId: string }) {
    const t = useT();
    const name = agentCallName(agentTab, t("browser.agent.anAgent"));
    const asking = permissionBarView(agentTab);
    return (
        <>
            {asking != null ? (
                <i
                    role="img"
                    aria-label={asking.title}
                    data-tip={asking.title}
                    className="fa fa-solid fa-circle-question shrink-0 text-11 text-[var(--mt-state-waiting)]"
                />
            ) : null}
            <Pill
                label={name}
                icon="share-nodes"
                title={t("browser.share.badgeTitle", { name })}
                className="molten-browser-share-badge"
                testId="browser-share-badge"
                onClick={() => model.controlAgent(tabId, "stop")}
            />
        </>
    );
}

// Share with agent in the toolbar (FR-BRW-011 AC1): disabled with its reason when no agent runs in the panel's tab
// (#594) or the page is not in MoltenTerm's engine (AC2, AC8).
export function ShareButton({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    useLocale();
    const workspace = useAtomValue(atoms.workspace);
    const agentData = useWorkspaceAgentsData(workspace?.oid);
    const list = useAtomValue(model.engines.listAtom);
    const sessions = useAtomValue(model.agents.sessionsAtom);
    const tabBlockIds = useAtomValue(model.tabBlockIdsAtom);
    // An agent of this tab whose workspace is not known yet changes the sessions too.
    const tabAgents = useSharedAgents(tabBlockIds);
    const agentTabs = useAtomValue(model.agents.tabsAtom);
    const reconnects = useAtomValue(browserReconnects().dataAtom);
    useEffect(() => {
        model.agents.refreshSessions();
    }, [model, agentData, tabAgents, tabBlockIds]);
    if (tab == null) {
        return null;
    }
    const state = shareStateText(agentTabs[tab.id] ?? null);
    const running = ofTab(agentStatesOfWorkspace(agentData, workspace?.oid), tabBlockIds).filter(
        (s) => s.agent || s.agentname
    );
    // A reconnect that will share this tab runs: the wait stays visible with the menu closed (#2724).
    const waitingBlock = reconnectWaitingBlock(reconnects, shareTargetKey(model.blockId, tab.id));
    const waiting = waitingBlock != null;
    const waitingName = waiting
        ? agentCallName(
              running.find((s) => s.blockid === waitingBlock),
              ""
          )
        : "";
    const reason =
        unshareableReason(tab, tab.engine ? engineName(tab.engine, list) : "") ||
        (running.length === 0 && ofTab(sessions, tabBlockIds).length === 0 ? noAgentReason() : "");
    // FR-SHELL-086: with one agent in the tab and the page not shared yet, the button names it ("Share with Valentin").
    const named = !reason && agentTabs[tab.id] == null && running.length === 1 ? agentCallName(running[0], "") : "";
    const label = named ? t("browser.share.shareWith", { name: named }) : shareLabel();
    return (
        <button
            type="button"
            aria-label={label}
            aria-disabled={reason ? true : undefined}
            data-tip={
                waiting
                    ? reconnectButtonText(waitingName)
                    : t("browser.share.buttonTitle", { action: reason || label, state })
            }
            onMouseEnter={() => model.agents.refreshSessions()}
            onClick={(e) => {
                if (!reason) {
                    model.showShareMenu(e, tab);
                }
            }}
            data-testid="browser-share-button"
            className={cn(
                "flex h-6 shrink-0 items-center justify-center gap-1.5 rounded-6 text-secondary",
                named ? "bg-hover px-2 text-12" : "w-6",
                reason ? "opacity-40" : "cursor-pointer hover:bg-hover hover:text-primary"
            )}
        >
            {waiting ? (
                <DominoLoader className="mt-dominos-node" />
            ) : (
                <i className="fa fa-solid fa-share-nodes text-12" />
            )}
            {named ? <span className="molten-fold-1 truncate">{label}</span> : null}
        </button>
    );
}

// "Open in <browser>" (FR-BRW-002): one click hands the page off; the caret holds the per-site choice. Hidden when no
// Chromium browser is installed, and on a handed-off entry, whose page offers the way back.
export function EngineButton({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const list = useAtomValue(model.engines.listAtom);
    const sites = useAtomValue(getSettingsKeyAtom("browser:sites"));
    const agentSites = useAtomValue(getSettingsKeyAtom("browser:agentsites"));
    const chosen = list?.chosen;
    if (chosen == null && tab != null && agentSiteDecision(agentSites, tab.url) != null) {
        return <AgentSiteButton model={model} tab={tab} />;
    }
    if (chosen == null || tab == null || siteOf(tab.url) == null) {
        return null;
    }
    const routed = siteEngine(sites, tab.url);
    const always = routed.engine !== "" && routed.engine !== EngineApp;
    const label = tab.engine ? t("browser.menu.openHere") : t("browser.choice.openIn", { browser: chosen.name });
    return (
        <div className="molten-browser-engine flex h-6 min-w-0 shrink items-center rounded-4 border border-border text-12 text-secondary">
            <button
                type="button"
                data-tip={
                    tab.engine
                        ? t("browser.engine.showHereTitle")
                        : t("browser.choice.handOffTitle", { browser: chosen.name })
                }
                onClick={() => (tab.engine ? model.openHere(tab.id) : fireAndForget(() => model.handOffTab(tab.id)))}
                className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-l-6 px-2 hover:bg-hover hover:text-primary"
            >
                <i
                    className={cn(
                        tab.engine ? "fa-solid fa-window-maximize" : browserIconClass(chosen.id),
                        "text-11",
                        always && !tab.engine && "text-accent"
                    )}
                />
                <span className="molten-fold-1 min-w-0 truncate whitespace-nowrap">{label}</span>
            </button>
            <button
                type="button"
                aria-label={t("browser.engine.options")}
                data-tip={
                    always
                        ? t("browser.engine.alwaysOpens", {
                              site: routed.site,
                              browser: engineName(routed.engine, list),
                          })
                        : t("browser.engine.options")
                }
                onClick={(e) => model.showEngineMenu(e, tab)}
                className="flex h-full cursor-pointer items-center rounded-r-6 border-l border-border px-1.5 hover:bg-hover hover:text-primary"
            >
                <i className="fa fa-solid fa-chevron-down text-11" />
            </button>
        </div>
    );
}

// Without an installed browser there is no engine button: the agents' site decision keeps a caret of its own.
function AgentSiteButton({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    return (
        <MoltenButton
            type="button"
            aria-label={t("browser.engine.agentSitePermission")}
            data-tip={t("browser.engine.agentSitePermission")}
            onClick={(e) => model.showAgentSiteMenu(e, tab)}
            className="molten-browser-engine flex h-6 shrink-0 items-center gap-1 px-1.5 py-0"
        >
            <i className="fa fa-solid fa-robot text-11" />
            <i className="fa fa-solid fa-chevron-down text-11" />
        </MoltenButton>
    );
}
