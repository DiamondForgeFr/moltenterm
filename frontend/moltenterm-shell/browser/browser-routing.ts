// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Every web page Moltenterm opens inside the app goes through openInBrowserPanel (#140): it opens beside the browser
// panel the user last focused in the current tab (a panel of its own since #1187), or in a new panel when the tab has
// none.
// wsh does the same from the backend (cmd/wsh/cmd/wshcmd-molten-browser.go) through a queue in the block meta (BrowserOpenKeyPrefix).
// Interface links reach it through Wave's openLink (FR-BRW-006, DS-BRW-006); the routing never activates another tab or
// workspace. The first link to a site without an engine opens here at once and asks (DS-BRW-007); `molten open` never
// asks, a page a terminal program opens through BROWSER (molten-open) does (DS-BRW-022).

import { atoms, getBlockComponentModel, getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { BrowserEngineModel, browserOpen, BrowserRoute, EngineApp, fallbackNotice } from "./browser-engine";
import {
    browserBlockDef,
    BrowserRecentMetaKey,
    BrowserState,
    MoltentermBrowserView,
    noteBrowserFocus,
    PanelTabs,
    pickBrowserPanel,
    servingTabOf,
} from "./browser-model";
import { withFocusHandoff } from "./focus-handoff";
import { choiceSite } from "./link-choice";
import { isPrivateBrowserMeta } from "./private-page";

// What BrowserViewModel offers here, without importing the view (which imports the global store).
type BrowserPanelModel = ViewModel & {
    state: () => BrowserState;
    showUrlInTab: (id: string, url: string) => void;
    openUrlInNewTab: (url: string, askSite?: string, notice?: string) => void;
};

function currentTab(): Tab {
    const tabId = globalStore.get(atoms.staticTabId);
    return tabId ? WOS.getObjectValue<Tab>(WOS.makeORef("tab", tabId)) : null;
}

function browserPanelsOfTab(tab: Tab): string[] {
    return (tab?.blockids ?? []).filter((blockId) => {
        const block = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId));
        return block?.meta?.view === MoltentermBrowserView;
    });
}

// The browser panels a link may land in: a private or discreet panel never takes a page from a terminal or an agent
// (#2727), and is never the one a link goes to by default.
export function linkTargetPanelsOfTab(tab: Tab): string[] {
    return browserPanelsOfTab(tab).filter((blockId) => {
        const block = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId));
        return !isPrivateBrowserMeta(block?.meta);
    });
}

function browserPanelModel(blockId: string): BrowserPanelModel {
    const viewModel = getBlockComponentModel(blockId)?.viewModel as BrowserPanelModel;
    if (viewModel?.viewType !== MoltentermBrowserView || typeof viewModel.openUrlInNewTab !== "function") {
        return null;
    }
    return viewModel;
}

// A page whose site (or the default engine) is set to the installed browser opens there (FR-BRW-002); wavesrv routes
// it. Null when the page stays here, with the reason when it was meant for a browser that could not take it.
async function routeToInstalledBrowser(url: string): Promise<{ route: BrowserRoute; notice: string }> {
    if (!BrowserEngineModel.getInstance().needsRouting(url)) {
        return { route: null, notice: null };
    }
    try {
        const route = await browserOpen(url);
        return { route, notice: fallbackNotice(route) };
    } catch (e) {
        console.log("molten browser: routing failed, the page opens here", e);
        return { route: null, notice: null };
    }
}

export function openInBrowserPanel(url: string): Promise<void> {
    return withFocusHandoff(() => openInBrowserPanelNow(url));
}

// A page that must stay in MoltenTerm (a launched version, #2631): it opens in a browser panel whatever engine its site
// is set to, and never reaches the installed browser.
export function openInAppBrowserPanel(url: string): Promise<void> {
    return withFocusHandoff(() => openInBrowserPanelNow(url, true));
}

async function openInBrowserPanelNow(url: string, stayInApp?: boolean): Promise<void> {
    const tab = currentTab();
    const targetId = pickBrowserPanel(linkTargetPanelsOfTab(tab), tab?.meta?.[BrowserRecentMetaKey]);
    const model = targetId ? browserPanelModel(targetId) : null;
    const { route, notice } = stayInApp ? { route: null, notice: null } : await routeToInstalledBrowser(url);
    if (route != null && route.engine !== EngineApp) {
        // The page is in the installed browser; no panel opens just for it.
        return;
    }
    // A page sent back by a browser that could not take it had an engine already: it never asks. Neither does a page
    // that stays here: the choice it would offer is the installed browser.
    const askSite = route == null && !stayInApp ? linkChoiceSite(url) : null;
    if (model != null) {
        model.openUrlInNewTab(url, askSite, notice);
        return;
    }
    // The page opens to the right of the panel it was clicked in (#1844); loaded on use, as app-panel.ts reaches this file.
    const { createBesideFocused } = await import("../app-panel");
    await createBesideFocused(browserBlockDef(url, notice, askSite != null));
}

// A launched version's page (FR-REV-031, #1005): the tab of this window tab that already shows a page the launch
// serves loads it instead of a second tab; with none, it opens in a browser panel, never in the installed browser
// (#2631): the version is reviewed beside its pull request.
export function openLaunchInBrowserPanel(url: string, serves: (tabUrl: string) => boolean): Promise<void> {
    return withFocusHandoff(async () => {
        const tab = currentTab();
        const panels: PanelTabs[] = [];
        for (const blockId of linkTargetPanelsOfTab(tab)) {
            const model = browserPanelModel(blockId);
            if (model != null && typeof model.showUrlInTab === "function") {
                panels.push({ blockId, state: model.state() });
            }
        }
        const found = servingTabOf(panels, tab?.meta?.[BrowserRecentMetaKey], serves);
        if (found == null) {
            await openInBrowserPanelNow(url, true);
            return;
        }
        browserPanelModel(found.blockId).showUrlInTab(found.tabId, url);
    });
}

function linkChoiceSite(url: string): string {
    return choiceSite(
        globalStore.get(getSettingsKeyAtom("browser:default")),
        globalStore.get(getSettingsKeyAtom("browser:sites")),
        url
    );
}

// The browser panel a palette action applies to: the pane it was opened from when that is a browser panel, else the
// one links go to.
export function browserPanelForAction(originBlockId: string): string {
    const tab = currentTab();
    const panels = browserPanelsOfTab(tab);
    if (originBlockId && panels.includes(originBlockId)) {
        return originBlockId;
    }
    return pickBrowserPanel(linkTargetPanelsOfTab(tab), tab?.meta?.[BrowserRecentMetaKey]);
}

// The palette's "Open in <browser>" (FR-BRW-002): hands the panel's active page off.
export async function handOffActivePage(originBlockId: string): Promise<void> {
    const panelId = browserPanelForAction(originBlockId);
    const model = panelId ? (browserPanelModel(panelId) as BrowserPanelModel & HandOffModel) : null;
    if (model == null || typeof model.handOffActiveTab !== "function") {
        return;
    }
    await model.handOffActiveTab();
}

type HandOffModel = { handOffActiveTab: () => Promise<void> };

// Called by a browser panel when it gains focus: the tab remembers it as the target of the next link.
export function noteBrowserPanelFocus(blockId: string): void {
    const tab = currentTab();
    if (tab == null || isPrivateBrowserMeta(WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta)) {
        return;
    }
    const recent = noteBrowserFocus(tab.meta?.[BrowserRecentMetaKey], blockId);
    if (recent == null) {
        return;
    }
    fireAndForget(() =>
        RpcApi.SetMetaCommand(TabRpcClient, {
            oref: WOS.makeORef("tab", tab.oid),
            meta: { [BrowserRecentMetaKey]: recent } as MetaType,
        })
    );
}
