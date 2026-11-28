// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel (FR-SHELL-007, DS-SHELL-007): one page per panel since #1187 (FR-SHELL-083), with no tab strip;
// what opened a tab opens a panel to the right. The tab list of the block meta stays, holding that one page, so the
// agents' tab ids, sharing and the handed-off entries keep their model. Every web page Moltenterm opens lands here
// (#132): Wave's web view is no longer created, and saved ones are migrated at startup.
//
// The panel has no Wave block header (FR-SHELL-012, DS-SHELL-012): its navigation row carries the header's roles
// (moving the panel, magnify, close, the header menu).

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { OptMagnifyButton } from "@/app/block/blockutil";
import { Button } from "@/app/element/button";
import { IconButton } from "@/app/element/iconbutton";
import { Search, useSearch } from "@/app/element/search";
import { ClientModel } from "@/app/store/client-model";
import { ContextMenuModel } from "@/app/store/contextmenu";
import { atoms, getApi, getSettingsKeyAtom, openLink as openInterfaceLink, refocusNode } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { uxCloseBlock } from "@/app/store/keymodel";
import * as WOS from "@/app/store/wos";
import { makeORef } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { type NodeModel } from "@/layout/index";
import { checkKeyPressed } from "@/util/keyutil";
import { isMacOS } from "@/util/platformutil";
import { cn, fireAndForget, useAtomValueSafe } from "@/util/util";
import type { WebviewTag } from "electron";
import { atom, Atom, PrimitiveAtom, useAtomValue } from "jotai";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { loadIntegrationRuns, type AgentIntegrationRun } from "../agent-integration-runs";
import { AgentLinks } from "../agent-links/agent-links-store";
import { agentCallName, agentStatesOfWorkspace } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { openHeaderCommandPanel } from "../command-panel/block-menus";
import { openCommandPanelFromTrigger } from "../command-panel/command-panel-store";
import type { BrowserCommandState } from "../command-panel/providers/browser";
import { getContexts } from "../contexts/context-store";
import { DownloadPill } from "../downloads/download-pill";
import { captureFavicon, faviconsAtom, noteSiteLoading, requestFavicons } from "../favicon/favicon-store";
import { HeaderCloseButton } from "../header/header-close-button";
import { contentBoxWidth } from "../header/header-fold";
import { Pill } from "../header/pill";
import { I18nModel, t, useLocale, useT } from "../i18n/i18n";
import { translate } from "../i18n/i18n-core";
import { serverErrorText, serverText } from "../i18n/server-text";
import { guestEditMenu, guestMenuEvent } from "../menu/guest-menu";
import { anchoredMenuEvent, buttonMenuAnchor } from "../menu/menu-anchor";
import { openSettingsKey, openSettingsSection } from "../settings/settings-open";
import { formatShortcutById } from "../shortcuts/format";
import { panelViewMenuItems } from "../sidebar/panel-view-menu";
import { SidebarModel } from "../sidebar/sidebar-store";
import { openTopField } from "../sidebar/top-field-store";
import { splitPanel } from "../split/split";
import { splitMenuItems } from "../split/split-menu";
import { DominoLoader } from "../suite/suite";
import { PanelWaitingMaxMs } from "../switch-layout/panel-ready";
import { TabActivity } from "../tab-activity";
import { isShowing } from "../tab-activity-model";
import { PanelMeta, panelTitle } from "../tab-identity";
import { showToast } from "../toast-store";
import { attachCarpetWheel } from "../view360/carpet-wheel-webview";
import { isOffCarpet, offCarpetAtom, setKeepLive } from "../view360/offcarpet-model";
import { CarpetHeaderButton } from "../view360/view360-places";
import { AddressHold, takeAddressFocus } from "./address-focus";
import { AgentActionCueOverlay, AgentControlBar } from "./agent-control-bar";
import { AgentPermissionBar } from "./agent-permission-bar";
import { AgentPressApi, keepUserFocus, listenAgentPresses, onInputHeld } from "./agent-press-focus";
import { showAgentAsk, showAgentPage, type AgentShowTarget } from "./agent-show";
import { CommentEntry } from "./annotate-entry";
import { annotatablePage, annotateLayers, AnnotateSession, closedTabs } from "./annotate-session";
import { ClientCertificateHost, SitePermissionHost } from "./ask-bar-hosts";
import { BookmarkAddButton, BookmarkPopoverHost, BookmarksPanelButton } from "./bookmark-buttons";
import { addFlow, type PopoverRequest } from "./bookmark-popover-model";
import { bookmarkablePage, hereOf, readStore } from "./bookmarks";
import { addBookmarkAt } from "./bookmarks-store";
import {
    AgentControlAction,
    agentName,
    AgentSession,
    agentSiteDecision,
    AgentTab,
    AgentTabs,
    BrowserAgentModel,
    controlBarView,
    permissionBarView,
    reuseBarView,
    setAgentSite,
    ShareResult,
} from "./browser-agent";
import {
    browserActivate,
    BrowserEngineModel,
    browserIconClass,
    browserOpen,
    BrowserRoute,
    browserSetSite,
    EngineApp,
    EngineInstalled,
    engineName,
    fallbackNotice,
    fallbackReason,
    InstalledBrowser,
    siteEngine,
    siteOf,
} from "./browser-engine";
import { BrowserErrorModel, isPageFailure } from "./browser-error";
import { BrowserErrorPage } from "./browser-error-page";
import {
    BrowserInspectorModel,
    inspectorApi,
    onInspectorGone,
    type ClearDataResult,
    type InspectorPoint,
} from "./browser-inspector";
import {
    browserKeyAction,
    BrowserKeyAddress,
    BrowserKeyAnnotate,
    BrowserKeyBack,
    BrowserKeyFind,
    BrowserKeyForward,
    BrowserKeyHardReload,
    BrowserKeyInspect,
    BrowserKeyReload,
    BrowserKeyStop,
    BrowserKeyZoomIn,
    BrowserKeyZoomOut,
    BrowserKeyZoomReset,
    nextZoomStep,
} from "./browser-keys";
import {
    BrowserLifecycleModel,
    PageScroll,
    reportWebviewShown,
    scrollScript,
    shouldRestore,
} from "./browser-lifecycle";
import { LinkCopy } from "./browser-link-copy";
import {
    BrowserLoadModel,
    reloadAction,
    ReloadIgnoringCache,
    ReloadNormal,
    ReloadStop,
    runReload,
    tabFaviconSrc,
    TabLoad,
} from "./browser-loading";
import {
    activateTab,
    addressOfPage,
    besideBlockDef,
    BesideOpts,
    BrowserAskMetaKey,
    BrowserKeepFocusMetaKey,
    browserMeta,
    BrowserDownloadOpener,
    BrowserNoticeMetaKey,
    BrowserState,
    BrowserTab,
    browserTabTitle,
    closeTab,
    consumeCloseRequestsMeta,
    consumeOpenRequestsMeta,
    consumeShowRequestsMeta,
    isAgentTabId,
    isBlankPage,
    isStartPage,
    makeTabId,
    MoltentermBrowserView,
    readBrowserState,
    readCloseRequests,
    readOpenRequests,
    readShowRequests,
    setTabEngine,
    shownAddress,
    splitOutTabs,
    StartPageUrl,
    toBrowserUrl,
    updateTab,
} from "./browser-model";
import { pageOpenTarget, WindowOpenSystem, WindowOpenTab, type SignInBar } from "./browser-popup";
import { noteBrowserPanelFocus } from "./browser-routing";
import { menuPartsAt } from "./browser-row-folds";
import {
    browserLinkStates,
    isSharedTab,
    ListFailure,
    listFailureOf,
    moveQuestion,
    noAgentReason,
    ofTab,
    ShareAgent,
    shareAgents,
    shareLabel,
    shareMenuItems,
    shareStateText,
    unshareableReason,
} from "./browser-share";
import { BrowserStartPage } from "./browser-start-page";
import { browserTabMenu } from "./browser-tab-menu";
import "./browser.css";
import { ClearDataDialog, type ClearDataRequest } from "./clear-data-dialog";
import { ClientCertificateModel, isCertificateAsk } from "./client-certificate-store";
import { CommentButton } from "./comment-button";
import { ConnectionButton } from "./connection-button";
import { InsecurePasswordChannel, isConnectionState } from "./connection-security";
import { ConnectionModel, connectionView, ConnectionView, LookalikeModel } from "./connection-store";
import { BrowserChoiceModel, EngineChoiceBar } from "./engine-choice-bar";
import { blockIdOfORef, focusWhenPlaced } from "./focus-placed";
import { InsecurePasswordBar } from "./insecure-password-bar";
import { inspectorMenuItems } from "./inspector-menu";
import { InspectorPane } from "./inspector-pane";
import { choiceEngineId, EngineChoice } from "./link-choice";
import {
    allowedWhenNavigated,
    canRememberLocalPage,
    isLocalPage,
    localPageOf,
    LocalPagesKey,
    withRememberedLocalPage,
} from "./local-page";
import { GatedPage } from "./local-page-ask";
import { isLookalikeHold, shownAddressHost, shownHost } from "./lookalike";
import { startLookalikeKnownSync } from "./lookalike-known";
import { LookalikePage } from "./lookalike-page";
import { PageAddressFrame } from "./page-address-frame";
import {
    DefaultSearchSettingKey,
    isSearchPage,
    searchEngineInfo,
    SearchEngineNoteKey,
    searchNoteDue,
    webSearchTemplate,
} from "./search-engine";
import { BrowserSignInModel, SignInRefusalBar } from "./signin-bar";
import { ClearCacheKind, ClearSiteKind, siteOriginOf } from "./site-data";
import { isSiteAsk, SitePermissionModel } from "./site-permission-store";
import { TestContextChip } from "./test-context";

export { MoltentermBrowserView };

// The annotate mode's layer, its model and its painting load the first time the mode starts, never with the window
// (NFR-PERF-003, build/on-demand-imports.test.ts).
const AnnotateHost = lazy(() => import("./annotate-layer").then((m) => ({ default: m.AnnotateHost })));
// The bookmarks panel loads the first time the book button opens it, so it stays out of the code every panel loads (NFR-PERF-003).
const BookmarksDrawer = lazy(() => import("./bookmarks-drawer").then((m) => ({ default: m.BookmarksDrawer })));

const PersistDelayMs = 400;
// Chromium's error for a request a webRequest listener cancelled: how a navigation held as a lookalike domain fails
// (#2482). A first navigation waits this long for its webview's id before it shows the usual error page.
const ErrBlockedByClient = -20;
const BlockedSettleMs = 3000;
const FirstHeldCheckMs = 1500;
// Without a home page set (web:defaulturl), a new browser opens MoltenTerm's start page, never a site (FR-SHELL-110).
const FallbackUrl = StartPageUrl;

// What the preload exposes for the page's connection and the lookalike warning (emain/preload.ts, #1980, #2482).
type PageSecurityApi = {
    moltentermConnectionGet?: (webContentsId: number) => Promise<unknown>;
    moltentermLookalikeHeld?: (webContentsId: number) => Promise<unknown>;
    moltentermLookalikeContinue?: (webContentsId: number) => void;
};

// The agents' DevTools controller needs each tab's webview (emain/moltenterm-browseragent.ts, FR-BRW-008).
type BrowserAgentElectronApi = ElectronApi &
    AgentPressApi & {
        moltentermRegisterWebview?: (
            blockId: string,
            browserTabId: string,
            webContentsId: number,
            tabId?: string,
            workspaceId?: string,
            downloadOpener?: BrowserDownloadOpener
        ) => void;
    };

// The workspace and view of the panel travel with the registration: a download that starts in this page remembers
// where it came from (#1992).
function registerWebview(
    blockId: string,
    browserTabId: string,
    webContentsId: number,
    tabId: string,
    downloadOpener?: BrowserDownloadOpener
): void {
    listenAgentPresses(getApi() as BrowserAgentElectronApi);
    (getApi() as BrowserAgentElectronApi).moltentermRegisterWebview?.(
        blockId,
        browserTabId,
        webContentsId,
        tabId,
        globalStore.get(atoms.workspace)?.oid,
        downloadOpener
    );
}

function webviewPreloadUrl(): string {
    const path = getApi().getWebviewPreload();
    return path ? "file://" + path : undefined;
}

export class BrowserViewModel implements ViewModel {
    viewType = MoltentermBrowserView;
    blockId: string;
    // The workspace tab holding the panel, where pages opened beside it go.
    tabId: string;
    nodeModel: BlockNodeModel;
    // A panel in the layout gets the layout's node, which also carries the drag handle and the ephemeral state the
    // header used; the narrower interface leaves them out, so they are read as optional.
    layoutNode: Partial<NodeModel>;
    viewIcon = atom("globe");
    viewName = atom((get) => translate(get(I18nModel.getInstance().localeAtom), "browser.viewName"));
    noPadding = atom(true);
    noHeader = atom(true);
    stateAtom: PrimitiveAtom<BrowserState>;
    // The panes of the workspace tab holding this panel: Share with agent offers only their agents (#594).
    tabBlockIdsAtom: Atom<string[]>;
    webviews = new Map<string, WebviewTag>();
    urlInputRef: React.RefObject<HTMLInputElement> = { current: null };
    // A panel opened from a chooser's Web page keeps the focus on its address field until the developer acts or an address
    // has loaded (#1742); idle for every other panel.
    addressHold = new AddressHold();
    // The find bar (#1722), set by the view while it is mounted.
    searchAtoms: SearchAtoms;
    persistTimer: ReturnType<typeof setTimeout> = null;
    blockAtom: Atom<Block>;
    handledOpenIds = new Set<string>();
    // Why a page meant for the installed browser opened here instead (FR-BRW-002).
    noticeAtom = atom(null) as PrimitiveAtom<string>;
    // The name of the default search engine, while the one-time note about it shows (#2312).
    searchNoteAtom = atom(null) as PrimitiveAtom<string>;
    linkCopy = new LinkCopy();
    engines = BrowserEngineModel.getInstance();
    // Sign-in refusals per tab (FR-BRW-003).
    signIn = new BrowserSignInModel();
    sitePermissions = new SitePermissionModel();
    // The client certificate a site asks for, per tab (#1979).
    clientCertificates = new ClientCertificateModel();
    // Load state and favicon per tab (#210).
    loads = new BrowserLoadModel();
    // The page that failed to load per tab, drawn as MoltenTerm's error page (FR-SHELL-051).
    errors = new BrowserErrorModel();
    // How each tab's page is served, and the password warning (#1980, FR-BRW-023).
    connection = new ConnectionModel();
    // The navigations held as a lookalike domain, per tab (#2482, FR-BRW-024).
    lookalike = new LookalikeModel();
    // What the connection button shows for the shown tab; the sidebar's top field reads it too.
    connectionViewAtom: Atom<ConnectionView>;
    // The first-link engine choice per tab (FR-BRW-006).
    choices = new BrowserChoiceModel();
    // The tabs agents drive, and their control bars (FR-BRW-008).
    agents: BrowserAgentModel;
    handledCloseIds = new Set<string>();
    handledShowIds = new Set<string>();
    // Hidden pages frozen and discarded by the main process (#459).
    lifecycle: BrowserLifecycleModel;
    // The popover of the add button (FR-BRW-019, #2531): the button or the "⋯" it folds into anchors it, the request says
    // what it shows.
    bookmarkPopoverAtom = atom(null) as PrimitiveAtom<{ anchor: Element; request: PopoverRequest }>;
    // The bookmarks panel beside the page, opened by the book button.
    bookmarkPanelAtom = atom(false) as PrimitiveAtom<boolean>;
    // The pages whose developer tools are docked below them (FR-BRW-022).
    inspector = new BrowserInspectorModel();
    // The confirmation of Clear this site's data… or Clear the browser cache… (FR-BRW-022).
    clearDataAtom = atom(null) as PrimitiveAtom<ClearDataRequest>;
    // Comment mode (#2327, #2422): marks and comments on the live page, anchored to it.
    annotate = new AnnotateSession();
    offInspectorGone: () => void = null;

    constructor({ blockId, nodeModel, tabModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.annotate.webviewOf = (tabId) => this.webviews.get(tabId);
        if (takeAddressFocus(blockId)) {
            this.addressHold.start();
        }
        this.nodeModel = nodeModel;
        this.tabId = tabModel?.tabId ?? null;
        this.tabBlockIdsAtom = atom((get) =>
            tabModel != null ? ((get(tabModel.tabAtom) as Tab)?.blockids ?? []) : []
        );
        this.layoutNode = nodeModel as Partial<NodeModel>;
        this.blockAtom = makeBlockAtom(blockId);
        this.stateAtom = atom(this.initialState()) as PrimitiveAtom<BrowserState>;
        this.connectionViewAtom = atom((get) => {
            const state = get(this.stateAtom);
            const tab = state.tabs.find((t) => t.id === state.activeId);
            if (tab == null || tab.engine) {
                return null;
            }
            return connectionView({
                address: tab.url,
                state: get(this.connection.statesAtom)[tab.id] ?? null,
                held: get(this.lookalike.holdsAtom)[tab.id] ?? null,
                failed: get(this.errors.errorsAtom)[tab.id]?.error != null,
            });
        });
        startLookalikeKnownSync();
        this.agents = new BrowserAgentModel(blockId);
        this.agents.onShown = (shownTabIds) => showAgentPage(this.agentShowTarget(), shownTabIds);
        this.agents.onAsk = () => showAgentAsk(blockId);
        this.agents.start();
        this.lifecycle = new BrowserLifecycleModel(blockId);
        this.lifecycle.start((tabId, webContentsId, scroll) => this.discardTab(tabId, webContentsId, scroll));
        // A page whose process ended or that closed took its docked tools with it.
        this.offInspectorGone = onInspectorGone((pageId) => {
            const tabId = this.inspector.tabOfPage(pageId);
            if (tabId != null) {
                this.inspector.close(tabId);
            }
        });
        this.takeInitialNotice();
        this.takeInitialAsk();
        this.splitOutSavedTabs();
        fireAndForget(() => this.engines.ensureLoaded());
    }

    // A panel saved with several tabs before panels showed one page (#1187): each other tab becomes a panel to its
    // right, in order, so no page is lost.
    splitOutSavedTabs(): void {
        const split = splitOutTabs(this.state());
        if (split == null) {
            return;
        }
        globalStore.set(this.stateAtom, split.kept);
        this.persistNow();
        fireAndForget(async () => {
            let after = this.blockId;
            for (const tab of split.moved) {
                after = (await this.createBeside(besideBlockDef(tab), after, false)) ?? after;
            }
        });
    }

    // A new browser panel to the right of `after` (this panel by default), in this panel's tab. Returns its block id.
    async createBeside(blockdef: BlockDef, after = this.blockId, focused = true): Promise<string> {
        const tabid = this.tabId ?? globalStore.get(atoms.staticTabId);
        try {
            const oref = await RpcApi.CreateBlockCommand(TabRpcClient, {
                tabid,
                blockdef,
                targetblockid: after,
                targetaction: "splitright",
                focused,
            });
            const created = blockIdOfORef(oref);
            if (focused) {
                focusWhenPlaced(created);
            }
            return created;
        } catch (e) {
            console.log("molten browser: no panel beside", e);
            return null;
        }
    }

    // What opened a tab before #1187 (FR-SHELL-083): a page beside this panel, or here when this panel only shows an
    // empty page nobody drives.
    openBeside(url: string, opts?: BesideOpts & { focus?: boolean }): void {
        const shown = this.findTab(this.state().activeId);
        // A local page never replaces a shown page: it opens in a panel of its own, which asks (FR-BRW-014, #1978).
        if (
            shown != null &&
            !shown.engine &&
            isBlankPage(shown.url) &&
            !this.isAgentDriven(shown.id) &&
            this.state().tabs.length === 1 &&
            !isLocalPage(url)
        ) {
            this.navigate(url);
            if (opts?.ask) {
                const site = siteOf(url);
                if (site != null) {
                    this.choices.ask(shown.id, url, site, opts.keepFocus);
                }
            }
            this.showNotice(opts?.notice);
            if (opts?.focus !== false) {
                this.focusPanel();
            }
            return;
        }
        fireAndForget(() =>
            this.createBeside(
                besideBlockDef({ url, downloadOpener: opts?.downloadOpener }, opts),
                this.blockId,
                opts?.focus !== false
            )
        );
    }

    // The shown page goes to url (the top field's Enter, FR-SHELL-083); a handed-off entry reopens there. An address
    // is typed or clicked by the user: a local page it names is allowed, and replaces a question the tab was holding.
    navigate(url: string): void {
        const active = this.findTab(this.state().activeId);
        if (active == null || !url) {
            return;
        }
        if (active.engine) {
            this.reopenInBrowser(active.id, url);
            return;
        }
        this.activeWebview()
            ?.loadURL(url)
            .catch(() => {
                // A failure arrives as did-fail-load and shows the error page.
            });
        this.setState(
            updateTab(this.state(), active.id, {
                url,
                title: undefined,
                ...(isLocalPage(url) ? { allowed: true } : {}),
            })
        );
    }

    // "Open" of the question a local or inline page asks (FR-BRW-014, #1978): the tab shows it and keeps the answer
    // with its saved state.
    allowLocalPage(id: string): void {
        if (this.findTab(id) == null) {
            return;
        }
        this.setState(updateTab(this.state(), id, { allowed: true }));
        this.persistNow();
        this.focusPanel();
    }

    // "Always open this file": the file is remembered in browser:localpages, written by this window alone (a terminal's
    // setconfig of it is refused), and opens now.
    rememberLocalPage(id: string): void {
        const page = localPageOf(this.findTab(id)?.url);
        if (!canRememberLocalPage(page)) {
            return;
        }
        const next = withRememberedLocalPage(globalStore.get(getSettingsKeyAtom(LocalPagesKey)), page);
        this.allowLocalPage(id);
        fireAndForget(async () => {
            try {
                await RpcApi.SetConfigCommand(TabRpcClient, { [LocalPagesKey]: next } as SettingsType);
            } catch (e) {
                this.showNotice(t("browser.local.notSaved", { error: errorText(e) }));
            }
        });
    }

    // "Don't open": the page never loaded; the panel opened for it closes.
    declineLocalPage(id: string): void {
        if (this.findTab(id) == null) {
            return;
        }
        if (this.state().tabs.length <= 1) {
            uxCloseBlock(this.blockId);
            return;
        }
        this.closeTab(id);
    }

    shownUrl(): string {
        return this.findTab(this.state().activeId)?.url ?? "";
    }

    // A panel created for a page that could not go to the installed browser carries the reason once.
    takeInitialNotice(): void {
        const notice = globalStore.get(this.blockAtom)?.meta?.[BrowserNoticeMetaKey];
        if (typeof notice !== "string" || notice === "") {
            return;
        }
        globalStore.set(this.noticeAtom, notice);
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: { [BrowserNoticeMetaKey]: null } as MetaType,
            })
        );
    }

    // A panel created for an interface link to a site without an engine asks on its first tab, once.
    takeInitialAsk(): void {
        const meta = globalStore.get(this.blockAtom)?.meta;
        if (meta?.[BrowserAskMetaKey] !== true) {
            return;
        }
        const tab = this.findTab(this.state().activeId);
        const site = siteOf(tab?.url);
        if (site != null) {
            this.choices.ask(tab.id, tab.url, site, meta[BrowserKeepFocusMetaKey] === true);
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: { [BrowserAskMetaKey]: null, [BrowserKeepFocusMetaKey]: null } as MetaType,
            })
        );
    }

    showNotice(text: string): void {
        if (text) {
            globalStore.set(this.noticeAtom, text);
        }
    }

    dismissNotice(): void {
        globalStore.set(this.noticeAtom, null);
    }

    // The first search made with the default engine tells which engine it is, once and calmly (#2312): users who never
    // chose one now get Brave Search where Google was. Remembered in a hidden setting as soon as it shows, so a restart
    // or another panel never shows it again.
    noteSearch(url: string): void {
        if (globalStore.get(this.searchNoteAtom) != null) {
            return;
        }
        const template = webSearchTemplate();
        const shown = globalStore.get(getSettingsKeyAtom(SearchEngineNoteKey));
        if (!searchNoteDue(template, shown) || !isSearchPage(url, template)) {
            return;
        }
        globalStore.set(this.searchNoteAtom, searchEngineInfo(template).name);
        fireAndForget(() => RpcApi.SetConfigCommand(TabRpcClient, { [SearchEngineNoteKey]: true } as SettingsType));
    }

    dismissSearchNote(): void {
        globalStore.set(this.searchNoteAtom, null);
    }

    findTab(id: string): BrowserTab {
        return this.state().tabs.find((t) => t.id === id);
    }

    // A browser call that failed outright (wavesrv unreachable) reads like a fallback.
    async askBrowser(call: () => Promise<BrowserRoute>): Promise<BrowserRoute> {
        try {
            return await call();
        } catch (e) {
            return { engine: EngineApp, fallback: t("browser.notice.unreachable", { error: String(e) }) };
        }
    }

    // "Open in <browser>": the tab becomes a handed-off entry; on a fallback it stays here and the panel says why.
    // url replaces the tab's page when another one must be handed off (a sign-in refusal continues from the page
    // before the provider's).
    async handOffTab(id: string, engine = EngineInstalled, url?: string): Promise<void> {
        const tab = this.findTab(id);
        if (tab == null || tab.engine) {
            return;
        }
        const page = url || tab.url;
        const route = await this.askBrowser(() => browserOpen(page, engine));
        if (route.engine === EngineApp) {
            this.showNotice(fallbackNotice(route));
            return;
        }
        this.webviews.delete(id);
        this.lifecycle.forget(id);
        this.signIn.forget(id);
        this.sitePermissions.forgetTab(id);
        this.clientCertificates.forgetTab(id);
        this.connection.forgetTab(id);
        this.lookalike.clear(id);
        this.loads.forget(id);
        this.errors.forget(id);
        this.choices.forget(id);
        const next = page === tab.url ? this.state() : updateTab(this.state(), id, { url: page, title: undefined });
        this.setState(setTabEngine(next, id, route.engine));
    }

    // "Open with MoltenTerm" of the engine choice: the page stays, and the site keeps MoltenTerm when remembered.
    stayWithChoice(id: string, choice: EngineChoice): void {
        this.choices.forget(id);
        this.giveFocus();
        if (!choice.remember) {
            return;
        }
        fireAndForget(() => this.saveSiteChoice(choice.site, EngineApp));
    }

    // "Open in <browser>" of the engine choice: the page is handed off (DS-BRW-002), the site remembered first so the
    // next link goes there without asking.
    async handOffWithChoice(id: string, choice: EngineChoice, browser: InstalledBrowser): Promise<void> {
        const engine = choiceEngineId(browser);
        this.choices.forget(id);
        if (choice.remember) {
            await this.saveSiteChoice(choice.site, engine);
        }
        await this.handOffTab(id, engine);
    }

    // Close or Escape: MoltenTerm keeps the page and nothing is stored, so the next link to the site asks again.
    dismissChoice(id: string): void {
        this.choices.forget(id);
        this.giveFocus();
    }

    async saveSiteChoice(site: string, engine: string): Promise<void> {
        try {
            await browserSetSite(site, engine);
        } catch (e) {
            this.showNotice(t("browser.notice.siteChoiceNotSaved", { error: String(e) }));
        }
    }

    // "Continue in <browser>" of the sign-in refusal bar (FR-BRW-003).
    continueSignIn(id: string, bar: SignInBar): void {
        fireAndForget(() => this.handOffTab(id, EngineInstalled, bar.returnUrl));
    }

    async handOffActiveTab(): Promise<void> {
        await this.handOffTab(this.state().activeId);
    }

    // A link sent to the installed browser from the page's menu opens there; on a fallback it opens beside this panel.
    // No entry stays behind since panels show one page (#1187): the page is in that browser.
    async handOffLink(url: string): Promise<void> {
        const route = await this.askBrowser(() => browserOpen(url, EngineInstalled));
        if (route.engine === EngineApp) {
            this.openBeside(url, { notice: fallbackNotice(route) });
        }
    }

    // A page's new window (window.open, target=_blank): a panel beside this one (#1187), unless its site is set to the
    // installed browser. Only a web page or an empty page opens; mail goes to the system, anything else is dropped
    // (#663).
    openLink(url: string, sourceTabId: string): void {
        const downloadOpener = this.findTab(sourceTabId)
            ? { blockId: this.blockId, browserTabId: sourceTabId }
            : undefined;
        const target = pageOpenTarget(url);
        if (target === WindowOpenSystem) {
            fireAndForget(() => openInterfaceLink(url));
            return;
        }
        if (target !== WindowOpenTab) {
            console.log("molten browser: a page's link to a non-web page dropped");
            return;
        }
        if (!this.engines.needsRouting(url)) {
            this.newTab(url, downloadOpener);
            return;
        }
        fireAndForget(async () => {
            const route = await this.askBrowser(() => browserOpen(url));
            if (route.engine !== EngineApp) {
                return;
            }
            this.openBeside(url, { notice: fallbackNotice(route), downloadOpener });
        });
    }

    // Clicking a handed-off entry brings its browser to the front (on Linux, opens the page there again).
    bringForward(id: string): void {
        const tab = this.findTab(id);
        if (!tab?.engine) {
            return;
        }
        fireAndForget(async () => {
            const route = await this.askBrowser(() => browserActivate(tab.engine, tab.url));
            if (route.engine === EngineApp) {
                this.showNotice(fallbackReason(route));
            }
        });
    }

    reopenInBrowser(id: string, url?: string): void {
        const tab = this.findTab(id);
        if (!tab?.engine) {
            return;
        }
        const page = url || tab.url;
        fireAndForget(async () => {
            const route = await this.askBrowser(() => browserOpen(page, tab.engine));
            if (route.engine === EngineApp) {
                this.openHere(id, page);
                this.showNotice(fallbackNotice(route));
                return;
            }
            this.setState(updateTab(this.state(), id, { url: page }));
        });
    }

    openHere(id: string, url?: string): void {
        let next = setTabEngine(this.state(), id, EngineApp);
        if (url) {
            next = updateTab(next, id, { url });
        }
        this.setState(activateTab(next, id));
    }

    // The per-site choice for the page (FR-BRW-002): "always in <browser>" records the page's site; turning it off
    // removes the entry that matched, which may be a parent domain.
    toggleSiteChoice(url: string): void {
        const sites = globalStore.get(getSettingsKeyAtom("browser:sites"));
        const current = siteEngine(sites, url);
        const chosen = this.engines.chosen();
        fireAndForget(async () => {
            try {
                if (current.engine !== "" && current.engine !== EngineApp) {
                    await browserSetSite(current.site, "");
                    return;
                }
                const site = siteOf(url);
                if (site == null || chosen == null) {
                    return;
                }
                await browserSetSite(site, chosen.id === "custom" ? EngineInstalled : chosen.id);
            } catch (e) {
                this.showNotice(t("browser.notice.siteChoiceNotSaved", { error: String(e) }));
            }
        });
    }

    showEngineMenu(e: React.MouseEvent, tab: BrowserTab): void {
        const menu = this.engineMenuItems(tab);
        if (menu.length === 0) {
            return;
        }
        ContextMenuModel.getInstance().showContextMenu(menu, e);
    }

    engineMenuItems(tab: BrowserTab): ContextMenuItem[] {
        const list = globalStore.get(this.engines.listAtom);
        const chosen = list?.chosen;
        if (tab == null || chosen == null) {
            return [];
        }
        const name = tab.engine ? engineName(tab.engine, list) : chosen.name;
        const sites = globalStore.get(getSettingsKeyAtom("browser:sites"));
        const routed = siteEngine(sites, tab.url);
        const site = routed.site || siteOf(tab.url);
        const menu: ContextMenuItem[] = tab.engine
            ? [
                  {
                      label: t("browser.menu.bringForward", { browser: name }),
                      icon: "eye",
                      click: () => this.bringForward(tab.id),
                  },
                  {
                      label: t("browser.menu.reopenIn", { browser: name }),
                      icon: "rotate-right",
                      click: () => this.reopenInBrowser(tab.id),
                  },
                  { label: t("browser.menu.openHere"), icon: "window-maximize", click: () => this.openHere(tab.id) },
              ]
            : [
                  {
                      label: t("browser.choice.openIn", { browser: name }),
                      icon: "arrow-up-right-from-square",
                      click: () => fireAndForget(() => this.handOffTab(tab.id)),
                  },
              ];
        // The site's choices under its name (FR-SHELL-054): the heading says which site they are about.
        if (site != null) {
            const always = routed.engine !== "" && routed.engine !== EngineApp;
            menu.push({
                label: t("browser.menu.alwaysOpenIn", {
                    browser: always ? engineName(routed.engine, list) : chosen.name,
                }),
                type: "checkbox",
                checked: always,
                icon: "thumbtack",
                section: site,
                click: () => {
                    this.toggleSiteChoice(tab.url);
                    if (!always && !tab.engine) {
                        fireAndForget(() => this.handOffTab(tab.id));
                    }
                },
            });
        }
        menu.push(...this.agentSiteMenu(tab));
        return menu;
    }

    // The header's "⋯" (#1439, #2489): what a narrow panel folds out of its row, in the order the row folds it
    // (browser.css, browser-row-folds.ts). The widths are those of the folds, read when the menu opens.
    showOverflowMenu(e: React.MouseEvent, tab: BrowserTab, rowWidth: number): void {
        e.preventDefault();
        const moreButton = e.currentTarget as Element;
        const opener = anchoredMenuEvent(e, buttonMenuAnchor(moreButton));
        fireAndForget(async () => {
            const menu: ContextMenuItem[] = [];
            const parts = menuPartsAt(rowWidth);
            const webview = this.activeWebview();
            if (parts.includes("forward")) {
                menu.push({
                    label: t("browser.nav.forward"),
                    icon: "arrow-right",
                    enabled: tab != null && !tab.engine,
                    click: () => webview?.canGoForward() && webview.goForward(),
                });
            }
            if (parts.includes("reload")) {
                menu.push({
                    label: t("browser.nav.reload"),
                    icon: "rotate-right",
                    enabled: tab != null && !tab.engine,
                    click: () => this.reloadActive(false),
                });
            }
            const magnified = globalStore.get(this.nodeModel.isMagnified);
            if (parts.includes("maximize") && !magnified && (globalStore.get(this.layoutNode.numLeafs) ?? 1) > 1) {
                menu.push({ label: t("wave.block.magnify"), icon: "expand", click: () => this.toggleMagnify() });
            }
            if (menu.length > 0) {
                menu.push({ type: "separator" });
            }
            if (tab != null && addressOfPage(tab.url)) {
                menu.push({
                    label: t("browser.tabMenu.copyLink"),
                    icon: "link",
                    click: () => this.copyTabLink(tab.id),
                });
            }
            if (tab != null && parts.includes("bookmarkPage") && bookmarkablePage(tab.url) !== "") {
                menu.push({
                    label: t("browser.bookmarks.add.add"),
                    icon: "bookmark",
                    click: () => this.startBookmark(moreButton, tab),
                });
            }
            if (tab != null && parts.includes("bookmarks")) {
                menu.push({
                    label: t("browser.bookmarks.button"),
                    icon: "book-bookmark",
                    type: "checkbox",
                    checked: globalStore.get(this.bookmarkPanelAtom),
                    click: () => this.toggleBookmarkPanel(),
                });
            }
            menu.push(...(await this.shareItems(tab)));
            const engine = this.engineMenuItems(tab);
            if (engine.length > 0) {
                menu.push({ type: "separator" }, ...engine);
            }
            ContextMenuModel.getInstance().showContextMenu(menu, opener);
        });
    }

    // The agents' decision for the page's site (FR-BRW-009 AC3), with Forget: the next agent action there asks again.
    // The decision is the row's sublabel, under the site's heading: a menu has no inert rows (FR-SHELL-054).
    agentSiteMenu(tab: BrowserTab): ContextMenuItem[] {
        const decided = agentSiteDecision(globalStore.get(getSettingsKeyAtom("browser:agentsites")), tab?.url);
        if (decided == null) {
            return [];
        }

        return [
            {
                label: t("browser.menu.forgetDecision"),
                sublabel: t(decided.decision === "block" ? "browser.menu.agentsBlocked" : "browser.menu.agentsAllowed"),
                icon: "robot",
                section: decided.site,
                click: () =>
                    fireAndForget(async () => {
                        try {
                            await setAgentSite(decided.site, "");
                        } catch (err) {
                            this.showNotice(t("browser.notice.decisionNotForgotten", { error: String(err) }));
                        }
                    }),
            },
        ];
    }

    showAgentSiteMenu(e: React.MouseEvent, tab: BrowserTab): void {
        const menu = this.agentSiteMenu(tab);
        if (menu.length === 0) {
            return;
        }
        ContextMenuModel.getInstance().showContextMenu(menu, e);
    }

    // A right-click on a page's link; at names the page and the point, for Inspect (FR-BRW-022).
    showLinkMenu(url: string, event?: React.MouseEvent, at?: { tabId: string; point: InspectorPoint }): void {
        const chosen = this.engines.chosen();
        const menu: ContextMenuItem[] = [];
        // A page's link to a file or a data: page never becomes a tab (#663); Copy link address still works.
        if (pageOpenTarget(url) === WindowOpenTab) {
            menu.push({ label: t("browser.menu.openLinkNewTab"), icon: "plus", click: () => this.newTab(url) });
        }
        if (chosen != null && siteOf(url) != null) {
            menu.push({
                label: t("browser.menu.openLinkIn", { browser: chosen.name }),
                icon: "arrow-up-right-from-square",
                click: () => fireAndForget(() => this.handOffLink(url)),
            });
        }
        menu.push({
            label: t("browser.menu.copyLinkAddress"),
            icon: "link",
            click: () => fireAndForget(() => navigator.clipboard.writeText(url)),
        });
        menu.push(...splitMenuItems(this.blockId));
        if (at != null) {
            menu.push({ type: "separator" }, ...this.developerMenuItems(at.tabId, at.point));
        }
        // The webview's event carries no React event: the menu opens at the pointer anyway.
        ContextMenuModel.getInstance().showContextMenu(
            menu,
            event ?? ({ stopPropagation: () => {} } as React.MouseEvent)
        );
    }

    showPageMenu(): void {
        ContextMenuModel.getInstance().showContextMenu(
            [...splitMenuItems(this.blockId), ...panelViewMenuItems(this.blockId)],
            { stopPropagation: () => {} } as React.MouseEvent
        );
    }

    initialState(): BrowserState {
        const blockAtom = makeBlockAtom(this.blockId);
        const meta = globalStore.get(blockAtom)?.meta ?? {};
        const defaultUrl = globalStore.get(getSettingsKeyAtom("web:defaulturl")) || FallbackUrl;
        return readBrowserState(meta, defaultUrl);
    }

    get viewComponent(): ViewComponent {
        return BrowserView;
    }

    state(): BrowserState {
        return globalStore.get(this.stateAtom);
    }

    setState(next: BrowserState): void {
        if (next === this.state()) {
            return;
        }
        globalStore.set(this.stateAtom, next);
        if (this.persistTimer != null) {
            clearTimeout(this.persistTimer);
        }
        this.persistTimer = setTimeout(() => this.persistNow(), PersistDelayMs);
    }

    persistNow(): void {
        if (this.persistTimer != null) {
            clearTimeout(this.persistTimer);
        }
        this.persistTimer = null;
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: browserMeta(this.state()),
            })
        );
    }

    toggleMagnify(): void {
        this.nodeModel.toggleMagnify();
        setTimeout(() => refocusNode(this.blockId), 50);
    }

    // The browser draws its own header: a right-click on its empty part opens the command panel at the pointer, as a
    // block header does (FR-SHELL-047), with the Browser sections of FR-SHELL-051 (command-panel/providers/browser.ts).
    showPanelMenu(e: React.MouseEvent): void {
        openHeaderCommandPanel(e, this.blockId);
    }

    activeWebview(): WebviewTag {
        return this.webviews.get(this.state().activeId);
    }

    // The Reload button and Cmd+R act on the shown tab: Stop while it loads, else reload (ignoring the cache with
    // Shift+click or Cmd+Shift+R).
    reloadActive(ignoreCache: boolean): void {
        const id = this.state().activeId;
        if (this.errors.error(id) != null && !this.loads.isLoading(id)) {
            this.retryTab(id);
            return;
        }
        runReload(this.webviews.get(id), reloadAction(this.loads.isLoading(id), ignoreCache));
    }

    // "New page beside" of the command panel and "Open link in new tab": a page beside this panel (#1187).
    newTab(url?: string, downloadOpener?: BrowserDownloadOpener): void {
        const defaultUrl = globalStore.get(getSettingsKeyAtom("web:defaulturl")) || FallbackUrl;
        this.openBeside(url || defaultUrl, { downloadOpener });
    }

    // A link opened elsewhere in the app (#140): a page beside this panel, which takes the focus. askSite: the page
    // asks which engine the site uses (FR-BRW-006); it loads meanwhile.
    openUrlInNewTab(url: string, askSite?: string, notice?: string): void {
        this.openBeside(url, { ask: !!askSite, notice });
    }

    // A launch that replaced the version this tab shows (#1005): the tab loads the new one, is shown and focused.
    // A tab that never mounted its page loads tab.url when shown, so the state carries the URL too.
    showUrlInTab(id: string, url: string): void {
        if (this.findTab(id) == null || isLocalPage(url)) {
            return;
        }
        const webview = this.webviews.get(id);
        if (webview != null) {
            if (this.errors.error(id) != null) {
                this.errors.noteRetry(id);
            }
            webview.loadURL(url).catch(() => {
                // A failure arrives as did-fail-load and shows the error page.
            });
        }
        this.setState(activateTab(updateTab(this.state(), id, { url, title: undefined }), id));
        this.focusPanel();
    }

    focusPanel(): void {
        this.nodeModel.focusNode();
        // The new tab's webview mounts after this render; focus it once it exists.
        setTimeout(() => refocusNode(this.blockId), 50);
    }

    // Pages wsh queues for this panel (BrowserOpenKeyPrefix), opened as tabs in queue order. Only the entries read
    // here leave the queue, so a page wsh adds meanwhile is kept; ids already opened are skipped until their removal
    // comes back. A page from BROWSER (FR-BRW-007) may ask for its site's engine and leaves the focus where it is.
    handleOpenRequests(meta: Record<string, any>): void {
        const requests = readOpenRequests(meta);
        if (requests.length === 0) {
            return;
        }
        const fresh = requests.filter((r) => !this.handledOpenIds.has(r.id));
        for (const request of fresh) {
            this.handledOpenIds.add(request.id);
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: consumeOpenRequestsMeta(requests) as MetaType,
            })
        );
        // Each page becomes a panel beside this one (#1187), in queue order; a handed-off page is in its browser
        // already. An agent's tab keeps its id and leaves the focus where the user is (the agent's terminal).
        const pages = fresh.filter((r) => !r.engine);
        const focusLast = pages.some((r) => !r.keepFocus && !r.agent);
        // Under a 360 × N a page lands in a zone next to this panel, or next to the focused one when this panel is stored
        // out of view, and the zones keep their number (FR-SHELL-123-AC17).
        fireAndForget(async () => {
            let after = this.blockId;
            for (const [i, request] of pages.entries()) {
                const focused = focusLast && i === pages.length - 1;
                const def = request.agent
                    ? besideBlockDef({ id: request.tabId, url: request.url })
                    : besideBlockDef(
                          { url: request.url },
                          { ask: request.ask && siteOf(request.url) != null, keepFocus: request.keepFocus }
                      );
                after = (await this.createBeside(def, after, focused)) ?? after;
            }
        });
    }

    agentShowTarget(): AgentShowTarget {
        return {
            blockId: this.blockId,
            activeTabId: () => this.state().activeId,
            hasTab: (id) => this.findTab(id) != null,
            selectTab: (id) => this.showTab(id),
        };
    }

    // A page `molten open` found already open here (#2333): its tab is the one shown and the panel comes into view, as for
    // a page an agent shows. Nothing is loaded again and the focus stays where it is.
    handleShowRequests(meta: Record<string, any>): void {
        const requests = readShowRequests(meta);
        if (requests.length === 0) {
            return;
        }
        const fresh = requests.filter((r) => !this.handledShowIds.has(r.id));
        for (const request of fresh) {
            this.handledShowIds.add(request.id);
            if (this.findTab(request.tabId) != null) {
                showAgentPage(this.agentShowTarget(), [request.tabId]);
            }
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: consumeShowRequestsMeta(requests) as MetaType,
            })
        );
    }

    // Tabs an agent closes (tabs_close); the panel closes with its last tab, as Cmd+W does.
    handleCloseRequests(meta: Record<string, any>): void {
        const requests = readCloseRequests(meta);
        if (requests.length === 0) {
            return;
        }
        for (const request of requests.filter((r) => !this.handledCloseIds.has(r.id))) {
            this.handledCloseIds.add(request.id);
            // Only an agent's tab closes this way: any terminal can write block meta.
            if (!isAgentTabId(request.tabId) || this.findTab(request.tabId) == null) {
                continue;
            }
            if (this.state().tabs.length <= 1) {
                uxCloseBlock(this.blockId);
                return;
            }
            this.closeTab(request.tabId);
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: consumeCloseRequestsMeta(requests) as MetaType,
            })
        );
    }

    closeTab(id: string): void {
        this.webviews.delete(id);
        this.lifecycle.forget(id);
        this.signIn.forget(id);
        this.sitePermissions.forgetTab(id);
        this.clientCertificates.forgetTab(id);
        this.connection.forgetTab(id);
        this.lookalike.clear(id);
        this.loads.forget(id);
        this.errors.forget(id);
        this.choices.forget(id);
        this.inspector.close(id);
        this.setState(closeTab(this.state(), id));
    }

    closeOtherTabs(id: string): void {
        if (this.findTab(id) == null) {
            return;
        }
        for (const tab of this.state().tabs.filter((t) => t.id !== id)) {
            this.closeTab(tab.id);
        }
        this.setState(activateTab(this.state(), id));
    }

    // The copy opens in a panel to the right (#1187).
    duplicateTab(id: string): void {
        const tab = this.findTab(id);
        if (tab == null) {
            return;
        }
        fireAndForget(() =>
            this.createBeside(
                besideBlockDef({ id: makeTabId(), url: tab.url, engine: tab.engine, allowed: tab.allowed }),
                this.blockId,
                true
            )
        );
    }

    copyTabLink(id: string): void {
        const url = this.findTab(id)?.url;
        if (!addressOfPage(url)) {
            return;
        }
        fireAndForget(async () => {
            if (!(await this.linkCopy.copy(url))) {
                this.showNotice(t("browser.notice.linkNotCopied"));
            }
        });
    }

    reloadTab(id: string): void {
        if (this.errors.error(id) != null) {
            this.retryTab(id);
            return;
        }
        runReload(this.webviews.get(id), reloadAction(false, false));
    }

    // Retry loads the failed URL again: after a failure the webview holds Chromium's error document, whose reload
    // would not go back to the page.
    retryTab(id: string): void {
        const error = this.errors.error(id);
        const webview = this.webviews.get(id);
        if (error == null || webview == null) {
            return;
        }
        this.errors.noteRetry(id);
        webview.loadURL(error.url).catch(() => {
            // The failure itself arrives as did-fail-load and redraws the error page.
        });
    }

    // "Start the dev server…" of a local page's error: a panel opens below this one on the picker, where Terminal
    // starts a shell in the workspace folder.
    startDevServer(): void {
        fireAndForget(() => splitPanel(this.blockId, "down"));
    }

    showTabMenu(e: React.MouseEvent, tab: BrowserTab): void {
        e.preventDefault();
        fireAndForget(async () => {
            const share = await this.shareItems(tab);
            const menu = browserTabMenu(
                this.state(),
                tab,
                {
                    reloadTab: (id) => this.reloadTab(id),
                    duplicateTab: (id) => this.duplicateTab(id),
                    copyTabLink: (id) => this.copyTabLink(id),
                    closeTab: (id) => this.closeTab(id),
                    closeOtherTabs: (id) => this.closeOtherTabs(id),
                },
                share
            );
            ContextMenuModel.getInstance().showContextMenu(menu, e);
        });
    }

    // A click on the add button, or on its entry in the "⋯" (FR-BRW-019, #2531): the page is bookmarked at once and the
    // popover opens on where, or it asks what to do with a page already bookmarked elsewhere. A second click closes it.
    startBookmark(anchor: Element, tab: BrowserTab): void {
        if (tab == null || anchor == null) {
            return;
        }
        if (globalStore.get(this.bookmarkPopoverAtom) != null) {
            globalStore.set(this.bookmarkPopoverAtom, null);
            return;
        }
        const clientAtom = ClientModel.getInstance().clientAtom;
        const store = readStore(clientAtom != null ? globalStore.get(clientAtom)?.meta : null);
        const here = hereOf(globalStore.get(atoms.workspace), getContexts(), this.tabId);
        this.captureTabFavicon(tab);
        fireAndForget(async () => {
            const request = await addFlow({
                store,
                here,
                url: tab.url,
                title: browserTabTitle(tab),
                add: addBookmarkAt,
            });
            if (request != null) {
                globalStore.set(this.bookmarkPopoverAtom, { anchor, request });
            }
        });
    }

    closeBookmarkPopover(): void {
        globalStore.set(this.bookmarkPopoverAtom, null);
    }

    toggleBookmarkPanel(): void {
        globalStore.set(this.bookmarkPanelAtom, !globalStore.get(this.bookmarkPanelAtom));
    }

    // A bookmark added from a page that has an icon keeps that icon with its site's (#1962): Electron main reads the icon
    // the page declared if it has not yet, through the page's own session.
    captureTabFavicon(tab: BrowserTab): void {
        try {
            const webview = tab != null && !tab.engine ? this.webviews.get(tab.id) : null;
            if (webview != null) {
                captureFavicon(webview.getWebContentsId());
            }
        } catch (e) {
            console.log("favicons: no page to read an icon from", e);
        }
    }

    // The toolbar's Share with agent button opens the same entries as the tab menu (FR-BRW-011 AC1).
    showShareMenu(e: React.MouseEvent, tab: BrowserTab): void {
        e.preventDefault();
        fireAndForget(async () => {
            const menu = await this.shareItems(tab);
            ContextMenuModel.getInstance().showContextMenu(menu, e);
        });
    }

    // The agents of this panel's tab (the agent states the companion and the command panel read) joined with the agents
    // connected to MoltenTerm's browser, read when a menu opens.
    async loadShareAgents(): Promise<ShareAgent[]> {
        let sessions: AgentSession[] = [];
        let listFailure: ListFailure;
        try {
            sessions = await this.agents.listSessions();
        } catch (e) {
            console.log("browser share: no agent sessions", e);
            listFailure = listFailureOf(e);
        }
        const tabBlockIds = globalStore.get(this.tabBlockIdsAtom);
        sessions = ofTab(sessions, tabBlockIds);
        const workspaceId = globalStore.get(atoms.workspace)?.oid;
        const states = ofTab(
            agentStatesOfWorkspace(globalStore.get(AgentStates.getInstance().dataAtom), workspaceId),
            tabBlockIds
        );
        const blockIds = [...new Set([...states.map((s) => s.blockid), ...sessions.map((s) => s.blockid)])];
        const metas = new Map<string, MetaType>();
        await Promise.all(
            blockIds.map(async (id) => {
                try {
                    metas.set(id, (await WOS.loadAndPinWaveObject<Block>(makeORef("block", id)))?.meta);
                } catch {
                    // A pane that just closed has no title.
                }
            })
        );
        let runs: AgentIntegrationRun[] = [];
        const unlinked = states.filter((s) => !sessions.some((x) => x.blockid === s.blockid)).map((s) => s.blockid);
        if (unlinked.length > 0) {
            try {
                runs = await loadIntegrationRuns();
            } catch (e) {
                console.log("browser share: no integration runs", e);
            }
            // The registry's last event may predate the server's death: read its links now, which the card shows too.
            await Promise.all(
                unlinked.map((id) =>
                    AgentLinks.getInstance()
                        .refresh(id)
                        .catch((e) => console.log("browser share: no agent links", e))
                )
            );
        }
        const settings = globalStore.get(atoms.settingsAtom) as Record<string, unknown>;
        const links = browserLinkStates(globalStore.get(AgentLinks.getInstance().dataAtom));
        return shareAgents(states, sessions, (id) => panelTitle(metas.get(id) as PanelMeta), {
            runs,
            settings,
            links,
            listFailure,
        });
    }

    async shareItems(tab: BrowserTab): Promise<ContextMenuItem[]> {
        if (tab == null) {
            return [];
        }
        const agents = tab.engine ? [] : await this.loadShareAgents();
        const engineLabel = tab.engine ? engineName(tab.engine, globalStore.get(this.engines.listAtom)) : "";
        return shareMenuItems(tab, this.agents.tabs()[tab.id] ?? null, agents, engineLabel, {
            share: (agent, tell) => this.shareTab(tab.id, agent, tell, false),
            stopSharing: () => this.controlAgent(tab.id, "stop"),
            openAgentSettings: () => fireAndForget(() => openSettingsSection("agents")),
        });
    }

    // Sharing a tab another agent holds asks first (AC5); Share and tell then types the line wavesrv builds (AC6).
    shareTab(id: string, agent: ShareAgent, tell: boolean, move: boolean): void {
        fireAndForget(async () => {
            let res: ShareResult;
            try {
                res = await this.agents.share(id, agent.sessionId, move);
            } catch (e) {
                this.showNotice(t("browser.notice.shareFailed", { error: errorText(e) }));
                return;
            }
            if (res?.result === "move") {
                const holder = res.holder || t("browser.share.anotherAgent");
                const question = moveQuestion(holder, agent.agentName);
                showToast({
                    id: `molten-share-move-${this.blockId}-${id}`,
                    kind: "info",
                    title: question.title,
                    message: question.message,
                    stays: true,
                    actions: [
                        { id: "move", label: t("browser.share.move"), run: () => this.shareTab(id, agent, tell, true) },
                        { id: "keep", label: t("browser.share.keepWith", { holder }), run: () => {} },
                    ],
                });
                return;
            }
            if (tell) {
                await this.tellAgent(id, agent);
            }
        });
    }

    async tellAgent(id: string, agent: ShareAgent): Promise<void> {
        try {
            const res = await this.agents.shareTell(id);
            showToast({
                kind: res?.sent ? "info" : "warning",
                title: t(res?.sent ? "browser.share.shared" : "browser.share.sharedNothingTyped", {
                    name: agent.agentName,
                }),
                message: serverText(res?.messagetext, res?.message ?? ""),
            });
        } catch (e) {
            this.showNotice(t("browser.notice.tellFailed", { error: errorText(e) }));
        }
    }

    showTab(id: string): void {
        this.setState(activateTab(this.state(), id));
    }

    // A <webview> throws before its first dom-ready: the page has no zoom to show yet.
    zoomPercent(): number {
        try {
            const factor = this.activeWebview()?.getZoomFactor();
            return typeof factor === "number" && factor > 0 ? Math.round(factor * 100) : null;
        } catch {
            return null;
        }
    }

    setZoom(percent: number): void {
        try {
            this.activeWebview()?.setZoomFactor(Math.max(0.3, Math.min(3, percent / 100)));
        } catch (e) {
            console.log("browser zoom failed", e);
        }
    }

    // "Open externally" hands the page off to the installed browser (it becomes a handed-off entry). Without one the
    // panel offers nothing: links reach the OS browser only through openLink (link-choice.ts, DS-BRW-006).
    openExternally(id: string): void {
        fireAndForget(() => this.handOffTab(id));
    }

    setEngine(id: string, engine: string): void {
        const tab = this.findTab(id);
        if (tab == null || (tab.engine || EngineApp) === engine) {
            return;
        }
        if (tab.engine) {
            this.openHere(id);
        }
        if (engine !== EngineApp) {
            fireAndForget(() => this.handOffTab(id, engine));
        }
    }

    forgetAgentSite(site: string): void {
        fireAndForget(async () => {
            try {
                await setAgentSite(site, "");
            } catch (err) {
                this.showNotice(t("browser.notice.decisionNotForgotten", { error: String(err) }));
            }
        });
    }

    controlAgent(browserTabId: string, action: AgentControlAction): void {
        this.agents.control(browserTabId, action);
    }

    // The webContents of a tab's page, once its webview had its first dom-ready.
    pageIdOf(tabId: string): number {
        try {
            const id = this.webviews.get(tabId)?.getWebContentsId();
            return typeof id === "number" ? id : null;
        } catch {
            return null;
        }
    }

    // A page MoltenTerm draws (not handed off to another browser) can be inspected.
    canInspect(tabId: string): boolean {
        const tab = this.findTab(tabId);
        return tab != null && !tab.engine && this.webviews.has(tabId);
    }

    // Inspect (FR-BRW-022): the tab's developer tools docked below the page, on the element at point when the
    // right-click gave one.
    inspect(tabId: string, point?: InspectorPoint): void {
        if (!this.canInspect(tabId)) {
            return;
        }
        if (tabId !== this.state().activeId) {
            this.showTab(tabId);
        }
        this.inspector.open(tabId, point);
    }

    closeInspector(tabId: string): void {
        this.inspector.close(tabId);
    }

    // ⌥⌘I, Ctrl+Shift+I elsewhere, and the command panel's entry: the shown page's inspector opens or closes.
    toggleInspector(tabId = this.state().activeId): boolean {
        if (this.inspector.isOpen(tabId)) {
            this.closeInspector(tabId);
            return true;
        }
        if (!this.canInspect(tabId)) {
            return false;
        }
        this.inspect(tabId);
        return true;
    }

    canAnnotate(tabId = this.state().activeId): boolean {
        const tab = this.findTab(tabId);
        return tab != null && !tab.engine && annotatablePage(tab.url);
    }

    // The header's Comment button, the version card's and ⌘⇧A (Ctrl+Shift+A elsewhere): the shown page stays live and the
    // developer marks and comments it. The key never starts it on a page that cannot be commented on.
    startAnnotate(tabId = this.state().activeId): boolean {
        if (!this.canAnnotate(tabId)) {
            return false;
        }
        return this.annotate.start(tabId, this.findTab(tabId).url);
    }

    inspectorFailed(tabId: string): void {
        this.inspector.close(tabId);
        this.showNotice(t("browser.inspector.failed"));
    }

    // Open in a separate window: the docked tools close, then the page's tools open in their own window, as before
    // FR-BRW-022.
    openPageDevTools(tabId = this.state().activeId): void {
        const pageId = this.pageIdOf(tabId);
        const api = inspectorApi();
        this.inspector.close(tabId);
        if (pageId == null) {
            return;
        }
        if (api?.moltentermInspectorWindow == null) {
            try {
                this.webviews.get(tabId)?.openDevTools();
            } catch (e) {
                console.log("browser devtools failed", e);
            }
            return;
        }
        api.moltentermInspectorWindow(pageId).then(
            (ok) => {
                if (!ok) {
                    this.showNotice(t("browser.inspector.failed"));
                }
            },
            () => this.showNotice(t("browser.inspector.failed"))
        );
    }

    // The page's origin when it has site data to clear: an http or https page MoltenTerm draws.
    clearableOrigin(tabId: string): ReturnType<typeof siteOriginOf> {
        const tab = this.findTab(tabId);
        if (tab == null || tab.engine || !this.webviews.has(tabId)) {
            return null;
        }
        return siteOriginOf(tab.url);
    }

    askClearSiteData(tabId = this.state().activeId): void {
        const site = this.clearableOrigin(tabId);
        if (site == null) {
            return;
        }
        globalStore.set(this.clearDataAtom, { kind: ClearSiteKind, tabId, origin: site.origin, host: site.host });
    }

    // A load failed with ERR_BLOCKED_BY_CLIENT: Electron main holds navigations to a lookalike domain this way
    // (#2482, FR-BRW-024), and tells which one when asked. True when the failure was such a hold, which the tab then draws
    // as its warning instead of the error page.
    async noteBlockedNavigation(tabId: string): Promise<boolean> {
        const webContentsId = this.webContentsIdOf(tabId);
        if (webContentsId == null) {
            return false;
        }
        let hold: unknown;
        try {
            hold = await (getApi() as PageSecurityApi).moltentermLookalikeHeld?.(webContentsId);
        } catch {
            return false;
        }
        if (!isLookalikeHold(hold)) {
            return false;
        }
        this.lookalike.hold(tabId, hold);
        return true;
    }

    // The tab's webview id, null before its first dom-ready (a webview throws until then).
    webContentsIdOf(tabId: string): number {
        try {
            return this.webviews.get(tabId)?.getWebContentsId() ?? null;
        } catch {
            return null;
        }
    }

    // Back to safety: the page the tab still shows (a cancelled navigation never replaced it), else the one before it,
    // else a blank page. Nothing of the lookalike was requested.
    lookalikeBack(tabId: string): void {
        const webview = this.webviews.get(tabId);
        if (this.lookalike.holdOf(tabId) == null || webview == null) {
            return;
        }
        this.lookalike.clear(tabId);
        this.errors.forget(tabId);
        let shown = "";
        try {
            shown = webview.getURL();
        } catch {
            // not attached yet
        }
        if (/^https?:/i.test(shown)) {
            this.setState(updateTab(this.state(), tabId, { url: shown, title: undefined }));
            return;
        }
        if (webview.canGoBack()) {
            webview.goBack();
            return;
        }
        this.setState(updateTab(this.state(), tabId, { url: "about:blank", title: undefined }));
        webview.loadURL("about:blank").catch(() => {});
    }

    // Continue to the domain: main remembers it, then the page loads. Only the developer's click gets here.
    lookalikeContinue(tabId: string): void {
        const hold = this.lookalike.holdOf(tabId);
        const webview = this.webviews.get(tabId);
        const webContentsId = this.webContentsIdOf(tabId);
        if (hold == null || webview == null || webContentsId == null) {
            return;
        }
        (getApi() as PageSecurityApi).moltentermLookalikeContinue?.(webContentsId);
        this.lookalike.clear(tabId);
        this.errors.forget(tabId);
        webview.loadURL(hold.url).catch(() => {
            // A failure arrives as did-fail-load and shows the error page.
        });
    }

    // The developer's own request to clear the shown page's cookies and data, from the site information popover.
    clearSiteDataOf(tabId: string): (() => void) | undefined {
        return this.clearableOrigin(tabId) != null ? () => this.askClearSiteData(tabId) : undefined;
    }

    askClearCache(tabId = this.state().activeId): void {
        if (!this.canInspect(tabId)) {
            return;
        }
        globalStore.set(this.clearDataAtom, { kind: ClearCacheKind, tabId });
    }

    // The confirmed request: emain clears and reloads the page; the panel says what happened.
    clearData(request: ClearDataRequest): void {
        globalStore.set(this.clearDataAtom, null);
        const pageId = this.pageIdOf(request.tabId);
        const api = inspectorApi();
        if (pageId == null || api?.moltentermBrowserClearData == null) {
            this.showNotice(t("browser.siteData.failed", { error: t("browser.inspector.failed") }));
            return;
        }
        const origin = request.kind === ClearSiteKind ? request.origin : undefined;
        fireAndForget(async () => {
            let res: ClearDataResult;
            try {
                res = await api.moltentermBrowserClearData(pageId, request.kind, origin);
            } catch (e) {
                this.showNotice(t("browser.siteData.failed", { error: errorText(e) }));
                return;
            }
            if (res?.ok) {
                showToast({
                    kind: "info",
                    title:
                        request.kind === ClearSiteKind
                            ? t("browser.siteData.siteDone", { origin })
                            : t("browser.siteData.cacheDone"),
                });
                return;
            }
            this.showNotice(
                res?.reason === "moved"
                    ? t("browser.siteData.moved")
                    : t("browser.siteData.failed", { error: res?.error ?? "" })
            );
        });
    }

    // The developer's entries of a page's right-click (FR-BRW-022).
    developerMenuItems(tabId: string, point?: InspectorPoint): ContextMenuItem[] {
        if (!this.canInspect(tabId)) {
            return [];
        }
        return inspectorMenuItems({
            open: this.inspector.isOpen(tabId),
            clearable: this.clearableOrigin(tabId) != null,
            inspect: () => this.inspect(tabId, point),
            close: () => this.closeInspector(tabId),
            clearSite: () => this.askClearSiteData(tabId),
            clearCache: () => this.askClearCache(tabId),
        });
    }

    // What the command panel's Browser sections read (command-panel/providers/browser.ts).
    commandState(): BrowserCommandState {
        const state = this.state();
        const tab = this.findTab(state.activeId);
        if (tab == null) {
            return null;
        }
        const agentTabs = this.agents.tabs();
        const shownAgent = controlBarView(agentTabs[tab.id]) != null ? agentTabs[tab.id] : null;
        const agentTab =
            shownAgent ?? state.tabs.map((t) => agentTabs[t.id]).find((a) => controlBarView(a) != null) ?? null;
        const sites = globalStore.get(getSettingsKeyAtom("browser:sites"));
        const routed = siteEngine(sites, tab.url);
        return {
            tab,
            tabCount: state.tabs.length,
            zoom: tab.engine ? null : this.zoomPercent(),
            list: globalStore.get(this.engines.listAtom),
            site: siteOf(tab.url),
            routed: { site: routed.site || siteOf(tab.url), engine: routed.engine },
            agentDecision: agentSiteDecision(globalStore.get(getSettingsKeyAtom("browser:agentsites")), tab.url),
            agentTab,
            agentView: agentTab ? controlBarView(agentTab) : null,
            agentTabShown: agentTab != null && agentTab === shownAgent,
            canInspect: this.canInspect(tab.id),
            inspectorOpen: this.inspector.isOpen(tab.id),
            clearableOrigin: this.clearableOrigin(tab.id)?.origin ?? null,
        };
    }

    // The panel was opened from a chooser's Web page (#1742): the address field, not the page, takes the focus the block
    // gives the panel, until the hold lets go.
    wantAddressFocus(): void {
        this.addressHold.start();
        refocusNode(this.blockId);
    }

    // The block asks for the focus when the panel takes the layout's, and again a frame later when the first answer was
    // no: handing the page the focus then would take it back from the address field.
    giveFocus(): boolean {
        if (this.addressHold.holds && this.focusAddress()) {
            return true;
        }
        if (this.annotate.holdFocus(this.state().activeId)) {
            return true;
        }
        // The engine choice's primary button holds the focus while the bar is up (DS-BRW-007).
        const primary = this.choices.primaryRef.current;
        if (primary != null && this.choices.visible(this.state().activeId, globalStore.get(this.engines.listAtom))) {
            primary.focus();
            return true;
        }
        const webview = this.activeWebview();
        if (webview == null) {
            return false;
        }
        webview.focus();
        return true;
    }

    // Cmd+W closes the active tab; with one tab left, Cmd+W goes to Wave, which closes the panel. Cmd+T is the window's
    // new panel (#1742): a page panel keeps no key for a tab of its own.
    keyDownHandler(e: WaveKeyboardEvent): boolean {
        if (checkKeyPressed(e, "Cmd:w") && this.state().tabs.length > 1) {
            this.closeTab(this.state().activeId);
            return true;
        }
        // With the focus on the panel's own controls, ⌘← ⌘→ and Escape stay the address field's editing keys; ⌘[ ⌘] and
        // Alt+← Alt+→ reach historyKeyHandler through the window's key map (#1744).
        const action = browserKeyAction(e, isMacOS());
        if (action == null || action === BrowserKeyBack || action === BrowserKeyForward || action === BrowserKeyStop) {
            return false;
        }
        return this.runKeyAction(action);
    }

    // A key held back from the page (#1722): the browser's shortcuts win over the window's while the page has the focus.
    pageKeyDownHandler(e: WaveKeyboardEvent): boolean {
        if (globalStore.get(atoms.modalOpen)) {
            return false;
        }
        const action = browserKeyAction(e, isMacOS());
        if (action == null) {
            return false;
        }
        return this.runKeyAction(action);
    }

    // The window's ⌘[ and ⌘] (Alt+← and Alt+→ off macOS) while the focus is in this panel, its page or its own controls
    // (#1744, FR-SHELL-139). The panel keeps the key even with no history to go to: a browser does nothing there, and the
    // keys never switch views from a page. ⌘⇧[ and ⌘⇧] still do.
    historyKeyHandler(direction: 1 | -1): boolean {
        if (globalStore.get(atoms.modalOpen)) {
            return false;
        }
        this.goInHistory(this.webviews.get(this.state().activeId), direction);
        return true;
    }

    // With the sidebar on, the panel shows no input: its address is the sidebar's top field, as a click on the address
    // opens it (FR-SHELL-083). False when neither can take the focus yet (the panel's view is not drawn).
    focusAddress(): boolean {
        if (this.urlInputRef.current == null) {
            this.nodeModel.focusNode();
            return openTopField(this.blockId);
        }
        this.urlInputRef.current.focus();
        this.urlInputRef.current.select();
        return true;
    }

    // The shortcut always loads the page again, as browsers do; the Reload button stops a page that is loading.
    runKeyAction(action: string): boolean {
        const id = this.state().activeId;
        const webview = this.webviews.get(id);
        switch (action) {
            case BrowserKeyReload:
            case BrowserKeyHardReload:
                if (this.errors.error(id) != null && !this.loads.isLoading(id)) {
                    this.retryTab(id);
                    return true;
                }
                runReload(webview, action === BrowserKeyHardReload ? ReloadIgnoringCache : ReloadNormal);
                return true;
            case BrowserKeyBack:
            case BrowserKeyForward:
                this.goInHistory(webview, action === BrowserKeyBack ? -1 : 1);
                return true;
            case BrowserKeyFind:
                return this.openFind();
            case BrowserKeyZoomIn:
            case BrowserKeyZoomOut: {
                const current = this.zoomPercent();
                if (current != null) {
                    this.setZoom(nextZoomStep(current, action === BrowserKeyZoomIn ? 1 : -1));
                }
                return true;
            }
            case BrowserKeyZoomReset:
                this.setZoom(100);
                return true;
            case BrowserKeyInspect:
                return this.toggleInspector(id);
            case BrowserKeyAnnotate:
                return this.annotate.isOpen(id) || this.startAnnotate(id);
            case BrowserKeyAddress:
                return this.focusAddress();
            case BrowserKeyStop:
                if (this.searchAtoms != null && globalStore.get(this.searchAtoms.isOpen)) {
                    globalStore.set(this.searchAtoms.isOpen, false);
                    return true;
                }
                if (!this.loads.isLoading(id)) {
                    return false;
                }
                runReload(webview, ReloadStop);
                return true;
        }
        return false;
    }

    // A <webview> throws before its first dom-ready.
    goInHistory(webview: WebviewTag, direction: 1 | -1): void {
        try {
            if (direction < 0 && webview?.canGoBack()) webview.goBack();
            if (direction > 0 && webview?.canGoForward()) webview.goForward();
        } catch (e) {
            console.log("browser history failed", e);
        }
    }

    openFind(): boolean {
        if (this.searchAtoms == null || this.findTab(this.state().activeId)?.engine) {
            return false;
        }
        if (globalStore.get(this.searchAtoms.isOpen)) {
            globalStore.set(this.searchAtoms.focusInput, (globalStore.get(this.searchAtoms.focusInput) as number) + 1);
        } else {
            globalStore.set(this.searchAtoms.isOpen, true);
        }
        return true;
    }

    findInActivePage(text: string, opts: { findNext: boolean; forward?: boolean }): void {
        const webview = this.activeWebview();
        if (webview == null) {
            return;
        }
        try {
            if (text) {
                webview.findInPage(text, opts);
            } else {
                webview.stopFindInPage("clearSelection");
            }
        } catch (e) {
            console.log("browser find failed", e);
        }
    }

    noteFoundInPage(tabId: string, result: { matches?: number; activeMatchOrdinal?: number }): void {
        if (this.searchAtoms == null || tabId !== this.state().activeId || result == null) {
            return;
        }
        globalStore.set(this.searchAtoms.resultsCount, result.matches ?? 0);
        globalStore.set(this.searchAtoms.resultsIndex, Math.max(0, (result.activeMatchOrdinal ?? 1) - 1));
    }

    // Whether a tab's page is on screen: the panel's active tab, in a tab view that shows.
    isTabShown(id: string): boolean {
        return this.state().activeId === id && isShowing(TabActivity.getInstance().state());
    }

    // A tab shared with an agent stays loaded before the agent acts on it, so the agent finds its page.
    isAgentDriven(id: string): boolean {
        return this.agents.tabs()[id] != null;
    }

    // The main process asks to drop a hidden page (#459); the panel checks again that the page is the same one and
    // still hidden, and that no agent took it meanwhile.
    discardTab(id: string, webContentsId: number, scroll: PageScroll): void {
        const webview = this.webviews.get(id);
        let current: number = null;
        try {
            current = webview?.getWebContentsId();
        } catch {
            return;
        }
        // A panel off-screen on the carpet is never unloaded (#618).
        if (current !== webContentsId || this.isTabShown(id) || this.isAgentDriven(id) || isOffCarpet(this.blockId)) {
            return;
        }
        // A dropped page closes its docked tools; emain keeps a page with its tools open, so this is only a safeguard.
        this.inspector.close(id);
        this.lifecycle.discard(id, scroll);
    }

    dispose(): void {
        if (this.persistTimer != null) {
            clearTimeout(this.persistTimer);
        }
        this.lifecycle.dispose();
        this.agents.dispose();
        this.linkCopy.dispose();
        this.addressHold.stop();
        this.offInspectorGone?.();
    }
}

function errorText(e: unknown): string {
    return serverErrorText(e);
}

function makeBlockAtom(blockId: string): Atom<Block> {
    return WOS.getWaveObjectAtom<Block>(makeORef("block", blockId));
}

function TabWebview({
    model,
    tab,
    active,
    shown,
    offCarpet,
}: {
    model: BrowserViewModel;
    tab: BrowserTab;
    active: boolean;
    shown: boolean;
    offCarpet: boolean;
}) {
    const ref = useRef<WebviewTag>(null);
    // The page's first load ended (loaded, failed, or its process gone): until then a workspace switch's frame keeps
    // its domino over the panel (panel-ready.ts, #2438).
    const [firstLoadEnded, setFirstLoadEnded] = useState(false);
    // A page that never stops loading waits for nobody after this.
    useEffect(() => {
        const timer = setTimeout(() => setFirstLoadEnded(true), PanelWaitingMaxMs);
        return () => clearTimeout(timer);
    }, []);
    const shownRef = useRef(shown);
    shownRef.current = shown;
    const offCarpetRef = useRef(offCarpet);
    offCarpetRef.current = offCarpet;
    // The main process freezes and discards hidden pages (#459), and never discards one off-screen on the carpet
    // (#618); a webview throws before its first dom-ready, which reports it then.
    useEffect(() => {
        try {
            reportWebviewShown(model.blockId, tab.id, ref.current?.getWebContentsId(), shown, offCarpet);
        } catch {
            // not attached yet: dom-ready reports it
        }
    }, [model, tab.id, shown, offCarpet]);
    // In 360 view, the page hands its horizontal scroll to the carpet (#676).
    useEffect(() => {
        const webview = ref.current;
        if (webview == null) {
            return;
        }
        return attachCarpetWheel(webview, model.blockId);
    }, [model, tab.id]);
    // The src is set once: later navigation happens inside the page, and re-rendering with a new src would reload it.
    const [initialUrl] = useState(tab.url);
    // MOLTENTERM-PATCH (#371): hidden mounted tabs are never valid edit/image targets.
    useEffect(() => {
        try {
            const guestId = ref.current?.getWebContentsId();
            getApi().setContextMenuGuest?.(guestId, active);
            const session = ContextMenuModel.getInstance().session;
            if (!active && (session?.event as any)?.contextMenuGuestId === guestId) session?.cancel();
        } catch {}
    }, [active]);
    useEffect(() => {
        const webview = ref.current;
        if (webview == null) {
            return;
        }
        model.webviews.set(tab.id, webview);
        const onNavigate = (e: any) => {
            // Chromium's own error document must not replace the failed URL in the address bar (FR-SHELL-051).
            if (e.isMainFrame === false || /^chrome-error:/i.test(e.url ?? "")) {
                return;
            }
            model.setState(
                updateTab(model.state(), tab.id, { url: e.url, ...allowedWhenNavigated(model.findTab(tab.id), e.url) })
            );
            model.signIn.noteNavigation(tab.id, e.url);
            // In-page navigations (anchors, history.pushState on load) do not count as moving on.
            if (e.type === "did-navigate") {
                model.choices.noteNavigation(tab.id);
                model.lookalike.clear(tab.id);
                // A page without a favicon would keep the previous site's.
                model.loads.update(tab.id, { favicon: undefined });
            }
        };
        // A popup this tab opened was refused by its sign-in provider (emain/moltenterm-popups.ts closed it).
        const onSignInRefused = (e: any) => model.signIn.notePopupRefused(tab.id, e.detail, webview.getURL());
        // A page asks for the camera, the microphone, the location or notifications (emain/moltenterm-site-permissions.ts,
        // #663); handling the event tells the preload the panel shows the question.
        const onSitePermission = (e: any) => {
            if (!isSiteAsk(e.detail)) return;
            e.preventDefault();
            model.sitePermissions.add(tab.id, e.detail);
        };
        const onSitePermissionDone = (e: any) => model.sitePermissions.remove(e.detail?.requestid);
        // A site asks for a client certificate (emain/moltenterm-client-certificates.ts, #1979).
        const onClientCertificate = (e: any) => {
            if (!isCertificateAsk(e.detail)) return;
            e.preventDefault();
            model.clientCertificates.add(tab.id, e.detail);
        };
        const onClientCertificateDone = (e: any) => model.clientCertificates.remove(e.detail?.requestid);
        const onTitle = (e: any) => model.setState(updateTab(model.state(), tab.id, { title: e.title }));
        // emain turns window.open and target=_blank into this event (emain/preload.ts dispatches it to this webview).
        const onNewWindow = (e: any) => {
            e.preventDefault?.();
            const url = e.detail?.url;
            if (url) {
                model.openLink(url, tab.id);
            }
        };
        // MOLTENTERM-PATCH (#371): one guest request, filtered against the active inner browser tab.
        const removeContextMenu = getApi().onGuestContextMenu?.((params) => {
            if (params.guestId !== webview.getWebContentsId() || model.state().activeId !== tab.id) return;
            const event = guestMenuEvent(params, webview);
            // Inspect selects the clicked element (FR-BRW-022): Chromium hit-tests a page in the window's coordinates,
            // so the point is where the menu opens, in the window's CSS pixels.
            const point = { x: event.clientX, y: event.clientY };
            if (params.linkURL && !params.imageToken && !params.editable && !params.selectionText) {
                model.showLinkMenu(params.linkURL, event, { tabId: tab.id, point });
                return;
            }
            const menu = guestEditMenu(params, (token) => getApi().saveContextMenuImage(token));
            if (menu.length) menu.push({ type: "separator" });
            menu.push(...splitMenuItems(model.blockId), ...panelViewMenuItems(model.blockId));
            const developer = model.developerMenuItems(tab.id, point);
            if (developer.length) menu.push({ type: "separator" }, ...developer);
            ContextMenuModel.getInstance().showContextMenu(menu, event);
        });
        // A new panel focuses its page before the page's first dom-ready, when getWebContentsId still throws: the focus
        // is reported at dom-ready instead (#1722), or emain never holds back the page's keys (⌘R did nothing).
        const onFocus = (e: FocusEvent) => {
            let webContentsId: number = null;
            try {
                webContentsId = webview.getWebContentsId();
            } catch {}
            if (webContentsId != null) {
                if (keepUserFocus(webContentsId, webview, e.relatedTarget as HTMLElement)) {
                    return;
                }
                getApi().setWebviewFocus(webContentsId);
            }
            model.nodeModel.focusNode();
        };
        const onBlur = () => getApi().setWebviewFocus(null);
        // How this page is served, from main (emain/moltenterm-connection.ts, #1980).
        const onConnection = (e: any) => {
            if (isConnectionState(e.detail)) {
                model.connection.setState(tab.id, e.detail);
            }
        };
        // A password field took the focus in the page (emain/moltenterm-insecure-password-guest.ts): the message carries
        // nothing, the address checked is the one the webview committed.
        const onIpcMessage = (e: any) => {
            if (e.channel === InsecurePasswordChannel) {
                model.connection.notePasswordField(tab.id, webview.getURL());
            }
        };
        // Main says a navigation of this page was held as a lookalike domain (emain/moltenterm-lookalike.ts); the warning
        // goes when the tab starts another navigation, never for the one that was held.
        const onLookalikeHeld = (e: any) => {
            if (isLookalikeHold(e.detail)) {
                model.lookalike.hold(tab.id, e.detail);
                setFirstLoadEnded(true);
            }
        };
        const onStartNavigation = (e: any) => {
            if (e.isMainFrame === true && model.lookalike.holdOf(tab.id)?.url !== e.url) {
                model.lookalike.clear(tab.id);
            }
        };
        const onStartLoading = () => {
            model.loads.noteStart(tab.id);
            noteSiteLoading(model.blockId, true);
            model.errors.noteStart(tab.id);
        };
        const onStopLoading = () => {
            setFirstLoadEnded(true);
            model.loads.noteStop(tab.id);
            noteSiteLoading(model.blockId, false);
            model.errors.noteStop(tab.id);
            model.addressHold.noteLoadStopped(model.findTab(tab.id)?.url);
        };
        const showFailure = (e: any) => {
            setFirstLoadEnded(true);
            model.lifecycle.finishRestoring(tab.id);
            const url = e.validatedURL || webview.getURL();
            model.errors.noteFailure(tab.id, { url, code: e.errorCode, description: e.errorDescription });
            if (url && !/^chrome-error:/i.test(url)) {
                // The previous page's title would name the tab otherwise: the host stands in for it.
                model.setState(
                    updateTab(model.state(), tab.id, {
                        url,
                        title: undefined,
                        ...allowedWhenNavigated(model.findTab(tab.id), url),
                    })
                );
            }
        };
        // A navigation main held as a lookalike domain fails with ERR_BLOCKED_BY_CLIENT (#2482): main tells which, and the
        // tab draws the warning instead of the error page. A first navigation fails before the webview's first dom-ready,
        // when its id is not known yet: it waits for it, then shows the usual error if no hold is found. One that main
        // cancels at once can even fail before this effect listens, so main is asked once the webview is ready, and once
        // more shortly after the tab mounts, when the webview still shows no web page.
        let pendingBlock: any = null;
        const showsWebPage = () => {
            try {
                return /^https?:/i.test(webview.getURL());
            } catch {
                return false;
            }
        };
        const checkHeldNavigation = () => {
            if (showsWebPage() || !/^https?:/i.test(model.findTab(tab.id)?.url ?? "")) {
                return;
            }
            fireAndForget(async () => {
                if (await model.noteBlockedNavigation(tab.id)) {
                    setFirstLoadEnded(true);
                }
            });
        };
        const heldCheckTimer = setTimeout(checkHeldNavigation, FirstHeldCheckMs);
        const settleBlocked = async (e: any) => {
            if (await model.noteBlockedNavigation(tab.id)) {
                setFirstLoadEnded(true);
                model.lifecycle.finishRestoring(tab.id);
                return;
            }
            showFailure(e);
        };
        const onFailLoad = (e: any) => {
            if (!isPageFailure(e)) {
                return;
            }
            if (e.errorCode !== ErrBlockedByClient) {
                showFailure(e);
                return;
            }
            if (model.webContentsIdOf(tab.id) != null) {
                fireAndForget(() => settleBlocked(e));
                return;
            }
            pendingBlock = e;
            setTimeout(() => {
                if (pendingBlock === e) {
                    pendingBlock = null;
                    showFailure(e);
                }
            }, BlockedSettleMs);
        };
        const onFavicon = (e: any) => {
            const site = model.loads.noteFavicons(tab.id, e.favicons, webview.getURL());
            if (site != null) requestFavicons([site]);
        };
        // The 360 carpet keeps the page's previous thumbnail while its process is gone (#1814).
        const onProcessGone = (e: any) => {
            setFirstLoadEnded(true);
            if ((e.details?.reason ?? e.reason) !== "clean-exit") {
                model.loads.noteCrash(tab.id);
            }
        };
        // emain/preload.ts routes a page's new window by this attribute; the preload cannot call the element's methods.
        let offHeld: () => void = null;
        const onDomReady = () => {
            webview.dataset.webcontentsid = String(webview.getWebContentsId());
            offHeld?.();
            offHeld = onInputHeld(webview.getWebContentsId(), () => model.agents.noteHeldInput(tab.id));
            registerWebview(
                model.blockId,
                tab.id,
                webview.getWebContentsId(),
                model.tabId,
                model.findTab(tab.id)?.downloadOpener
            );
            fireAndForget(async () => {
                const state = await (getApi() as PageSecurityApi).moltentermConnectionGet?.(webview.getWebContentsId());
                if (isConnectionState(state)) {
                    model.connection.setState(tab.id, state);
                }
            });
            if (pendingBlock != null) {
                const blocked = pendingBlock;
                pendingBlock = null;
                fireAndForget(() => settleBlocked(blocked));
            } else {
                checkHeldNavigation();
            }
            if (document.activeElement === webview) {
                getApi().setWebviewFocus(webview.getWebContentsId());
            }
            getApi().setContextMenuGuest?.(webview.getWebContentsId(), model.state().activeId === tab.id);
            reportWebviewShown(
                model.blockId,
                tab.id,
                webview.getWebContentsId(),
                shownRef.current,
                offCarpetRef.current
            );
        };
        // A page reloaded after a discard gets its scroll position back once loaded.
        const onFinishLoad = () => {
            const scroll = model.lifecycle.finishRestoring(tab.id);
            if (scroll != null && (scroll.x > 0 || scroll.y > 0)) {
                webview.executeJavaScript(scrollScript(scroll)).catch(() => {});
            }
        };
        const onVisibility = () => {
            try {
                getApi().setContextMenuGuest?.(webview.getWebContentsId(), model.state().activeId === tab.id);
            } catch {}
        };
        document.addEventListener("visibilitychange", onVisibility);
        webview.addEventListener("did-navigate", onNavigate);
        webview.addEventListener("did-navigate-in-page", onNavigate);
        webview.addEventListener("page-title-updated", onTitle);
        webview.addEventListener("new-window", onNewWindow);
        webview.addEventListener("moltenterm-signin-refused", onSignInRefused);
        webview.addEventListener("moltenterm-site-permission", onSitePermission);
        window.addEventListener("moltenterm-site-permission-done", onSitePermissionDone);
        webview.addEventListener("moltenterm-client-certificate", onClientCertificate);
        window.addEventListener("moltenterm-client-certificate-done", onClientCertificateDone);
        webview.addEventListener("moltenterm-connection", onConnection);
        webview.addEventListener("moltenterm-lookalike-held", onLookalikeHeld);
        webview.addEventListener("did-start-navigation", onStartNavigation);
        webview.addEventListener("ipc-message", onIpcMessage);
        webview.addEventListener("focus", onFocus);
        webview.addEventListener("blur", onBlur);
        webview.addEventListener("dom-ready", onDomReady);
        webview.addEventListener("did-finish-load", onFinishLoad);

        webview.addEventListener("did-start-loading", onStartLoading);
        webview.addEventListener("did-stop-loading", onStopLoading);
        webview.addEventListener("did-fail-load", onFailLoad);
        webview.addEventListener("page-favicon-updated", onFavicon);
        webview.addEventListener("render-process-gone", onProcessGone);
        const onFoundInPage = (e: any) => model.noteFoundInPage(tab.id, e.result);
        webview.addEventListener("found-in-page", onFoundInPage);
        return () => {
            clearTimeout(heldCheckTimer);
            offHeld?.();
            webview.removeEventListener("did-start-loading", onStartLoading);
            webview.removeEventListener("did-stop-loading", onStopLoading);
            webview.removeEventListener("did-fail-load", onFailLoad);
            webview.removeEventListener("page-favicon-updated", onFavicon);
            webview.removeEventListener("render-process-gone", onProcessGone);
            webview.removeEventListener("found-in-page", onFoundInPage);
            document.removeEventListener("visibilitychange", onVisibility);
            removeContextMenu?.();
            const session = ContextMenuModel.getInstance().session;
            if (session?.event.target === webview) session.cancel();
            try {
                getApi().setContextMenuGuest?.(webview.getWebContentsId(), false);
            } catch {}
            webview.removeEventListener("did-navigate", onNavigate);
            webview.removeEventListener("did-navigate-in-page", onNavigate);
            webview.removeEventListener("page-title-updated", onTitle);
            webview.removeEventListener("new-window", onNewWindow);
            webview.removeEventListener("moltenterm-signin-refused", onSignInRefused);
            webview.removeEventListener("moltenterm-site-permission", onSitePermission);
            window.removeEventListener("moltenterm-site-permission-done", onSitePermissionDone);
            webview.removeEventListener("moltenterm-client-certificate", onClientCertificate);
            window.removeEventListener("moltenterm-client-certificate-done", onClientCertificateDone);
            webview.removeEventListener("moltenterm-connection", onConnection);
            webview.removeEventListener("moltenterm-lookalike-held", onLookalikeHeld);
            webview.removeEventListener("did-start-navigation", onStartNavigation);
            webview.removeEventListener("ipc-message", onIpcMessage);
            webview.removeEventListener("focus", onFocus);
            webview.removeEventListener("blur", onBlur);
            webview.removeEventListener("dom-ready", onDomReady);
            webview.removeEventListener("did-finish-load", onFinishLoad);
            if (model.webviews.get(tab.id) === webview) {
                model.webviews.delete(tab.id);
                model.loads.noteStop(tab.id);
                noteSiteLoading(model.blockId, false);
            }
        };
    }, [model, tab.id]);
    return (
        <webview
            ref={ref as any}
            src={initialUrl}
            data-blockid={model.blockId}
            data-browsertab={tab.id}
            data-df-waiting={active && !firstLoadEnded ? "" : undefined}
            preload={webviewPreloadUrl()}
            // @ts-expect-error React types allowpopups as a boolean, Chromium's webview tag expects a string.
            allowpopups="true"
            className={cn(
                "molten-browser-page absolute inset-0 h-full w-full",
                !active && "invisible pointer-events-none"
            )}
        />
    );
}

// A page an agent controls carries its mark in the panel's row.
function AgentTabMarker({ model, agentTabs, tabId }: { model: BrowserViewModel; agentTabs: AgentTabs; tabId: string }) {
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
                title={asking.title}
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
                title={asking.title}
                className="fa fa-solid fa-circle-question shrink-0 text-11 text-[var(--mt-state-waiting)]"
            />
        );
    }
    return (
        <i
            role="img"
            aria-label={view.title}
            title={view.title}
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
    const name = agentName(agentTab);
    const asking = permissionBarView(agentTab);
    return (
        <>
            {asking != null ? (
                <i
                    role="img"
                    aria-label={asking.title}
                    title={asking.title}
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

// A tab's favicon, or the falling dominoes in the working colour while its page loads; a page that failed shows a warning.
function TabIcon({ load, failed }: { load: TabLoad; failed: boolean }) {
    const t = useT();
    const [broken, setBroken] = useState<string>(null);
    const icons = useAtomValue(faviconsAtom);
    const favicon = tabFaviconSrc(load, icons);
    if (load?.loading) {
        return (
            <span
                role="progressbar"
                aria-label={t("browser.tabs.loading")}
                className="molten-browser-tab-icon flex items-center justify-center"
            >
                <DominoLoader className="mt-dominos-icon text-[var(--mt-state-working)]" />
            </span>
        );
    }
    if (failed) {
        return (
            <i
                aria-label={t("browser.tabs.failed")}
                className="fa fa-solid fa-triangle-exclamation molten-browser-tab-icon"
            />
        );
    }
    if (favicon == null || broken === favicon) {
        return <i className="fa fa-solid fa-globe molten-browser-tab-icon" />;
    }
    return (
        <img
            src={favicon}
            alt=""
            draggable={false}
            onError={() => setBroken(favicon)}
            className="molten-browser-tab-icon object-contain"
        />
    );
}

// The header's end buttons (DS-SHELL-092, #2489): Bookmarks, the 360 view button, the command panel trigger, magnify
// and close, in this order, all shown at rest and at full opacity (browser.css), whether or not the panel has the focus.
function BrowserPanelButtons({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const node = model.layoutNode;
    const magnified = useAtomValue(model.nodeModel.isMagnified);
    const panelOpen = useAtomValue(model.bookmarkPanelAtom);
    const ephemeral = useAtomValueSafe(node.isEphemeral);
    const numLeafs = useAtomValueSafe(node.numLeafs) ?? 1;
    const addToLayout: IconButtonDecl = {
        elemtype: "iconbutton",
        icon: "circle-plus",
        title: t("browser.panel.addToLayout"),
        click: () => node.addEphemeralNodeToLayout?.(),
    };
    const commands: IconButtonDecl = {
        elemtype: "iconbutton",
        icon: "sliders",
        title: t("browser.panel.commands", { shortcut: formatShortcutById("command-panel") }),
        click: (e) => openCommandPanelFromTrigger(model.blockId, (e.target as Element)?.closest?.("button")),
    };
    // The row's tools no longer fade in a panel without focus (FR-BRW-025; FR-SHELL-086 fades the other panels' end
    // buttons). Close, the carpet button and the command panel trigger never fold; Magnify folds in step 3 and
    // Bookmarks in step 4, into the "⋯" (browser-row-folds.ts).
    return (
        <div className="molten-browser-panel-buttons flex h-full shrink-0 items-center gap-0.5 px-1.5">
            {tab != null ? (
                <BookmarksPanelButton
                    open={panelOpen}
                    onClick={() => model.toggleBookmarkPanel()}
                    className="molten-fold-4"
                />
            ) : null}
            <CarpetHeaderButton blockId={model.blockId} />
            <span data-role="command-panel-trigger" className="flex">
                <IconButton decl={commands} />
            </span>
            {ephemeral ? (
                <IconButton decl={addToLayout} />
            ) : (
                <span className={cn("flex", !magnified && "molten-fold-3")}>
                    <OptMagnifyButton
                        magnified={magnified}
                        toggleMagnify={() => model.toggleMagnify()}
                        disabled={numLeafs <= 1}
                    />
                </span>
            )}
            <HeaderCloseButton
                magnified={magnified}
                onClose={() => uxCloseBlock(model.blockId)}
                className="molten-browser-close"
            />
        </div>
    );
}

// The page's site in the panel's row (FR-SHELL-083, #1187): its full address shows in the sidebar's top field while
// the panel has the focus, where it is edited (a click or ⌘L). The right click keeps the old tab's menu. It keeps
// room for the start of the host in a narrow panel (FR-SHELL-109): "g…" told nothing.
function PageAddress({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const loads = useAtomValue(model.loads.loadsAtom);
    const errors = useAtomValue(model.errors.errorsAtom);
    const list = useAtomValue(model.engines.listAtom);
    const copied = useAtomValue(model.linkCopy.copiedAtom);
    const connection = useAtomValue(model.connectionViewAtom);
    if (tab == null) {
        return null;
    }
    // A host that mixes scripts shows in its xn-- form (FR-BRW-024 AC6); the button beside it replaces the tab's icon
    // while it shows, but a page still loading keeps its loader.
    const hold = model.lookalike.holdOf(tab.id);
    const host = isStartPage(tab.url)
        ? t("browser.start.address")
        : shownHost(browserTabTitle({ id: tab.id, url: tab.url }) || tab.url, hold != null) || tab.url;
    const shownUrl = shownAddressHost(addressOfPage(tab.url), hold != null);
    const iconHidden = connection != null && !loads[tab.id]?.loading;
    const keys = formatShortcutById("top-field");
    const copyable = addressOfPage(tab.url) !== "";
    return (
        <PageAddressFrame
            copy={
                copyable
                    ? {
                          copied,
                          copyLabel: t("browser.address.copy"),
                          copiedLabel: t("browser.address.copied"),
                          onCopy: () => model.copyTabLink(tab.id),
                      }
                    : null
            }
        >
            <button
                type="button"
                className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-6 px-1.5 text-secondary hover:bg-hover hover:text-primary"
                title={`${shownUrl || host}\n${t("browser.address.title", { keys })}`}
                aria-label={t("browser.address.label", { address: shownUrl || host })}
                data-testid="browser-address"
                onClick={() => {
                    model.nodeModel.focusNode();
                    openTopField(model.blockId);
                }}
                onContextMenu={(e) => {
                    e.stopPropagation();
                    model.showTabMenu(e, tab);
                }}
            >
                {tab.engine ? (
                    <i
                        aria-label={t("browser.tabs.openedIn", { browser: engineName(tab.engine, list) })}
                        className={cn(browserIconClass(tab.engine), "molten-browser-tab-icon text-accent")}
                    />
                ) : iconHidden ? null : (
                    <TabIcon load={loads[tab.id]} failed={errors[tab.id]?.error != null} />
                )}
                <span className="min-w-0 truncate font-mono text-11">{host}</span>
            </button>
        </PageAddressFrame>
    );
}

// The connection button just before the host (#1980, FR-BRW-023): a lock, or a warning with its word, for the shown tab.
function ConnectionControl({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const view = useAtomValue(model.connectionViewAtom);
    const states = useAtomValue(model.connection.statesAtom);
    const holds = useAtomValue(model.lookalike.holdsAtom);
    if (tab == null || view == null) {
        return null;
    }
    return (
        <ConnectionButton
            view={view}
            address={tab.url}
            state={states[tab.id] ?? null}
            hold={holds[tab.id] ?? null}
            onClearData={model.clearSiteDataOf(tab.id)}
        />
    );
}

function BrowserNavBar({ model, state }: { model: BrowserViewModel; state: BrowserState }) {
    const t = useT();
    const active = state.tabs.find((t) => t.id === state.activeId);
    const [draft, setDraft] = useState(addressOfPage(active?.url));
    const [editing, setEditing] = useState(false);
    const loads = useAtomValue(model.loads.loadsAtom);
    const agentTabs = useAtomValue(model.agents.tabsAtom);
    const topField = useAtomValue(SidebarModel.getInstance().enabledAtom);
    const loading = !active?.engine && !!loads[state.activeId]?.loading;
    useEffect(() => {
        if (!editing) {
            setDraft(addressOfPage(active?.url));
        }
    }, [active?.url, active?.id, editing]);
    const navButton = (
        icon: string,
        label: string,
        run: (e: React.MouseEvent) => void,
        title = label,
        className: string = null
    ) => (
        <button
            type="button"
            aria-label={label}
            title={title}
            onClick={run}
            disabled={!!active?.engine}
            className={cn(
                "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-6 text-secondary hover:bg-hover hover:text-primary disabled:pointer-events-none disabled:opacity-40",
                className
            )}
        >
            <i className={`fa fa-solid fa-${icon} text-12`} />
        </button>
    );
    const rowRef = useRef<HTMLDivElement>(null);
    return (
        <div
            ref={rowRef}
            className="molten-browser-row relative flex h-8 shrink-0 items-center gap-1 border-b border-border px-1 overflow-hidden"
        >
            {navButton(
                "arrow-left",
                t("browser.nav.back"),
                () => model.activeWebview()?.canGoBack() && model.activeWebview().goBack()
            )}
            {navButton(
                "arrow-right",
                t("browser.nav.forward"),
                () => model.activeWebview()?.canGoForward() && model.activeWebview().goForward(),
                t("browser.nav.forward"),
                "molten-fold-3"
            )}
            {/* The Comment button (#2422) is in no focus-only or folding group: it is always shown. */}
            <CommentButton session={model.annotate} tab={active} onStart={() => model.startAnnotate(active.id)} />
            {/* Reload (Stop while the page loads) is always shown since #2489; it folds last, with Bookmarks. */}
            {loading
                ? navButton(
                      "xmark",
                      t("browser.nav.stop"),
                      () => model.reloadActive(false),
                      t("browser.nav.stopTitle"),
                      "molten-fold-4"
                  )
                : navButton(
                      "rotate-right",
                      t("browser.nav.reload"),
                      (e) => model.reloadActive(e.shiftKey),
                      t("browser.nav.reloadTitle", {
                          shortcut: formatShortcutById(isMacOS() ? "browser-reload" : "browser-reload-other"),
                          hardShortcut: formatShortcutById(
                              isMacOS() ? "browser-hard-reload" : "browser-hard-reload-other"
                          ),
                      }),
                      "molten-fold-4"
                  )}
            {/* The add-bookmark button (#2531) sits directly after Reload and folds with it. */}
            {active != null ? (
                <BookmarkAddButton
                    tabId={model.tabId}
                    pageUrl={active.url}
                    className="molten-fold-4"
                    onClick={(e) => model.startBookmark(e.currentTarget, active)}
                />
            ) : null}
            <span className="mt-focus-only molten-fold-2 flex shrink-0 items-center">
                <TestContextChip
                    url={active?.url ?? ""}
                    onSwitch={(url) => model.navigate(url)}
                    onAnnotate={model.canAnnotate(active?.id) ? () => model.startAnnotate(active.id) : undefined}
                />
            </span>
            <ConnectionControl model={model} tab={active} />
            {topField ? (
                <PageAddress model={model} tab={active} />
            ) : (
                // FR-SHELL-086: at rest the address reads centred after a link icon; editing it shows the input as is
                <div className="relative flex h-6 min-w-0 flex-1">
                    <input
                        ref={model.urlInputRef}
                        value={draft}
                        spellCheck={false}
                        onFocus={() => setEditing(true)}
                        onBlur={() => setEditing(false)}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Escape") {
                                setDraft(addressOfPage(active?.url));
                                e.currentTarget.blur();
                                return;
                            }
                            if (e.key !== "Enter") {
                                return;
                            }
                            const url = toBrowserUrl(draft);
                            if (url != null) {
                                model.navigate(url);
                            }
                            e.currentTarget.blur();
                        }}
                        className={cn(
                            "h-6 w-full min-w-0 cursor-text rounded-4 border border-transparent bg-transparent px-2 text-12 text-primary outline-none hover:border-border focus:border-accent",
                            !editing && draft && "text-transparent"
                        )}
                    />
                    {!editing && draft ? (
                        <span
                            aria-hidden
                            data-testid="browser-address-shown"
                            className="pointer-events-none absolute inset-0 flex min-w-0 items-center justify-center gap-1.5 px-2 text-12 text-primary"
                        >
                            <i className="fa fa-solid fa-link shrink-0 text-11 text-muted" />
                            <span className="truncate">{shownAddress(shownAddressHost(draft))}</span>
                        </span>
                    ) : null}
                </div>
            )}
            {active != null ? <AgentTabMarker model={model} agentTabs={agentTabs} tabId={active.id} /> : null}
            {/* The pill of a download that started in this panel (#1992): outside the focus-only buttons, so it shows. */}
            <DownloadPill blockId={model.blockId} />
            <div
                ref={model.layoutNode.dragHandleRef}
                onContextMenu={(e) => model.showPanelMenu(e)}
                onDoubleClick={() => model.toggleMagnify()}
                className={cn("molten-browser-drag h-full min-w-6", topField && "flex-1")}
            />
            {/* Share and Open in: the only tools the row keeps for the focus, the pointer over it and the keyboard focus
                (FR-BRW-025 AC3). They sit left of the end icons and keep their room while hidden, so nothing moves. */}
            <span
                className="mt-focus-only molten-fold-2 flex min-w-0 shrink items-center gap-1"
                data-testid="browser-focus-tools"
            >
                <ShareButton model={model} tab={active} />
                <EngineButton model={model} tab={active} />
            </span>
            <button
                type="button"
                aria-label={t("browser.nav.more")}
                title={t("browser.nav.more")}
                data-testid="browser-more"
                onClick={(e) => model.showOverflowMenu(e, active, contentBoxWidth(rowRef.current))}
                className="molten-fold-more h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-6 text-secondary hover:bg-hover hover:text-primary"
            >
                <i className="fa fa-solid fa-ellipsis text-12" />
            </button>
            <BrowserPanelButtons model={model} tab={active} />
            {loading ? (
                <div
                    role="progressbar"
                    aria-label={t("browser.nav.loadingPage")}
                    className="molten-browser-progress pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden"
                >
                    <div className="molten-browser-progress-bar h-full w-1/3 bg-[var(--mt-state-working)]" />
                </div>
            ) : null}
        </div>
    );
}

// The annotate layers over the panel's pages: nothing loads until the mode starts. A tab's layer stays mounted, hidden,
// while another tab is shown, so its zones are there when the tab is back; the session of a tab that is closed ends.
function AnnotateMount({
    session,
    activeTabId,
    tabIds,
}: {
    session: AnnotateSession;
    activeTabId: string;
    tabIds: string[];
}) {
    const opens = useAtomValue(session.openAtom);
    const tabKey = tabIds.join("\n");
    useEffect(() => {
        for (const tabId of closedTabs(opens, tabKey ? tabKey.split("\n") : [])) {
            session.close(tabId);
        }
    }, [session, opens, tabKey]);
    const layers = annotateLayers(opens, activeTabId, tabIds);
    if (layers.length === 0) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            {layers.map((layer) => (
                <AnnotateHost key={layer.open.nonce} session={session} open={layer.open} shown={layer.shown} />
            ))}
        </Suspense>
    );
}

// Share with agent in the toolbar (FR-BRW-011 AC1): disabled with its reason when no agent runs in the panel's tab
// (#594) or the page is not in MoltenTerm's engine (AC2, AC8).
function ShareButton({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    useLocale();
    const agentData = useAtomValue(AgentStates.getInstance().dataAtom);
    const workspace = useAtomValue(atoms.workspace);
    const list = useAtomValue(model.engines.listAtom);
    const sessions = useAtomValue(model.agents.sessionsAtom);
    const tabBlockIds = useAtomValue(model.tabBlockIdsAtom);
    const agentTabs = useAtomValue(model.agents.tabsAtom);
    useEffect(() => {
        model.agents.refreshSessions();
    }, [model, agentData, tabBlockIds]);
    if (tab == null) {
        return null;
    }
    const state = shareStateText(agentTabs[tab.id] ?? null);
    const running = ofTab(agentStatesOfWorkspace(agentData, workspace?.oid), tabBlockIds).filter(
        (s) => s.agent || s.agentname
    );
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
            title={t("browser.share.buttonTitle", { action: reason || label, state })}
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
            <i className="fa fa-solid fa-share-nodes text-12" />
            {named ? <span className="molten-fold-1 truncate">{label}</span> : null}
        </button>
    );
}

// "Open in <browser>" (FR-BRW-002): one click hands the page off; the caret holds the per-site choice. Hidden when no
// Chromium browser is installed, and on a handed-off entry, whose page offers the way back.
function EngineButton({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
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
                title={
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
                title={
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
        <button
            type="button"
            aria-label={t("browser.engine.agentSitePermission")}
            title={t("browser.engine.agentSitePermission")}
            onClick={(e) => model.showAgentSiteMenu(e, tab)}
            className="molten-browser-engine flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-6 border border-border px-1.5 text-12 text-secondary hover:bg-hover hover:text-primary"
        >
            <i className="fa fa-solid fa-robot text-11" />
            <i className="fa fa-solid fa-chevron-down text-11" />
        </button>
    );
}

function BrowserNotice({ model }: { model: BrowserViewModel }) {
    const t = useT();
    const notice = useAtomValue(model.noticeAtom);
    if (!notice) {
        return null;
    }
    return (
        <div
            role="status"
            className="molten-browser-notice flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-12 text-secondary"
        >
            <i className="fa fa-solid fa-circle-info shrink-0 text-[var(--mt-state-info)]" />
            <span className="min-w-0 flex-1">{notice}</span>
            <button
                type="button"
                aria-label={t("common.dismiss")}
                onClick={() => model.dismissNotice()}
                className="shrink-0 cursor-pointer rounded-6 px-1 text-secondary hover:bg-hover hover:text-primary"
            >
                <i className="fa fa-solid fa-xmark text-11" />
            </button>
        </div>
    );
}

// "Searches use Brave Search · Change" (#2312): calm, one line, with the way to Settings › Browser; never a modal.
function SearchNote({ model }: { model: BrowserViewModel }) {
    const t = useT();
    const engine = useAtomValue(model.searchNoteAtom);
    if (engine == null) {
        return null;
    }
    return (
        <div
            role="status"
            data-testid="browser-search-note"
            className="molten-browser-notice flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-12 text-secondary"
        >
            <i className="fa fa-solid fa-magnifying-glass shrink-0 text-[var(--mt-state-info)]" />
            <span className="min-w-0 flex-1">
                {t("browser.searchNote.text", { engine })}
                {" · "}
                <button
                    type="button"
                    onClick={() => fireAndForget(() => openSettingsKey("browser", DefaultSearchSettingKey))}
                    className="cursor-pointer text-accent hover:underline"
                >
                    {t("browser.searchNote.change")}
                </button>
            </span>
            <button
                type="button"
                aria-label={t("common.dismiss")}
                onClick={() => model.dismissSearchNote()}
                className="shrink-0 cursor-pointer rounded-6 px-1 text-secondary hover:bg-hover hover:text-primary"
            >
                <i className="fa fa-solid fa-xmark text-11" />
            </button>
        </div>
    );
}

// What a handed-off entry shows: the page lives in the installed browser, with the ways back.
function HandoffPage({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const list = useAtomValue(model.engines.listAtom);
    const sites = useAtomValue(getSettingsKeyAtom("browser:sites"));
    const name = engineName(tab.engine, list);
    const routed = siteEngine(sites, tab.url);
    const always = routed.engine !== "" && routed.engine !== EngineApp;
    return (
        <div className="molten-browser-handoff absolute inset-0 flex items-center justify-center overflow-auto p-6">
            <div className="flex max-w-[460px] flex-col items-center gap-3 text-center">
                <i className={cn(browserIconClass(tab.engine), "text-icon-20 text-accent")} />
                <div className="text-13 leading-5 text-primary">{t("browser.tabs.openedIn", { browser: name })}</div>
                {tab.title ? <div className="max-w-full truncate text-12 text-primary">{tab.title}</div> : null}
                <div className="max-w-full truncate text-12 text-secondary" title={tab.url}>
                    {tab.url}
                </div>
                <div className="text-12 text-muted">
                    {t("browser.handoff.keeps", { browser: name })}
                    {always ? " " + t("browser.handoff.alwaysThere", { site: routed.site }) : ""}
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                    <Button className="!h-7 !px-3 !text-12" onClick={() => model.bringForward(tab.id)}>
                        {t("browser.menu.bringForward", { browser: name })}
                    </Button>
                    <Button className="outlined grey !h-7 !px-3 !text-12" onClick={() => model.reopenInBrowser(tab.id)}>
                        {t("browser.handoff.reopen")}
                    </Button>
                    <Button className="ghost grey !h-7 !px-3 !text-12" onClick={() => model.openHere(tab.id)}>
                        {t("browser.menu.openHere")}
                    </Button>
                </div>
            </div>
        </div>
    );
}

// A discarded page coming back (#459): its tab's favicon and title over the reloading webview, until it has loaded.
function ReloadingPlaceholder({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const loads = useAtomValue(model.loads.loadsAtom);
    const icons = useAtomValue(faviconsAtom);
    if (tab == null || tab.engine) {
        return null;
    }
    const favicon = tabFaviconSrc(loads[tab.id], icons);
    return (
        <div
            role="status"
            className="molten-browser-reloading pointer-events-none absolute inset-0 flex items-center justify-center bg-background"
        >
            <div className="flex max-w-[360px] flex-col items-center gap-2 text-center">
                {favicon ? (
                    <img src={favicon} alt="" draggable={false} className="h-5 w-5 object-contain" />
                ) : (
                    <i className="fa fa-solid fa-globe text-icon-20 text-secondary" />
                )}
                {tab.title ? <div className="max-w-full truncate text-12 text-primary">{tab.title}</div> : null}
                <div className="text-12 text-muted">
                    <DominoLoader className="mr-1.5" />
                    {t("browser.reloading")}
                </div>
            </div>
        </div>
    );
}

// MoltenTerm's start page, drawn over the shown tab's empty page while it stays on it (FR-SHELL-111).
function ActiveStartPage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const state = useAtomValue(model.stateAtom);
    const tab = state.tabs.find((t) => t.id === tabId);
    if (tab == null || tab.engine || !isStartPage(tab.url)) {
        return null;
    }
    return <BrowserStartPage />;
}

// The shown tab's failed page, drawn over its webview (DS-SHELL-092); the failed URL stays in the address bar.
function ActiveErrorPage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const errors = useAtomValue(model.errors.errorsAtom);
    const entry = errors[tabId];
    if (entry?.error == null || model.findTab(tabId)?.engine) {
        return null;
    }
    return (
        <BrowserErrorPage
            error={entry.error}
            retrying={!!entry.retrying}
            onRetry={() => model.retryTab(tabId)}
            onStartDevServer={() => model.startDevServer()}
        />
    );
}

// The warning of a navigation held as a lookalike domain, drawn over the shown tab's page (#2482, FR-BRW-024).
function ActiveLookalikePage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const holds = useAtomValue(model.lookalike.holdsAtom);
    const hold = holds[tabId];
    if (hold == null) {
        return null;
    }
    return (
        <LookalikePage
            hold={hold}
            onBack={() => model.lookalikeBack(tabId)}
            onContinue={() => model.lookalikeContinue(tabId)}
        />
    );
}

function BrowserView({ model }: ViewComponentProps<BrowserViewModel>) {
    const state = useAtomValue(model.stateAtom);
    const block = useAtomValue(model.blockAtom);
    const isFocused = useAtomValue(model.nodeModel.isFocused);
    const installedSetting = useAtomValue(getSettingsKeyAtom("browser:installed"));
    const defaultSetting = useAtomValue(getSettingsKeyAtom("browser:default"));
    const sitesSetting = useAtomValue(getSettingsKeyAtom("browser:sites"));
    const localPages = useAtomValue(getSettingsKeyAtom(LocalPagesKey));
    const engineList = useAtomValue(model.engines.listAtom);
    const activity = useAtomValue(TabActivity.getInstance().stateAtom);
    const discarded = useAtomValue(model.lifecycle.discardedAtom);
    const restoring = useAtomValue(model.lifecycle.restoringAtom);
    const agentTabs = useAtomValue(model.agents.tabsAtom);
    const offCarpet = useAtomValue(offCarpetAtom(model.blockId));
    const inspectors = useAtomValue(model.inspector.entriesAtom);
    const panelOpen = useAtomValue(model.bookmarkPanelAtom);
    const viewShown = isShowing(activity);
    const activeTab = state.tabs.find((tab) => tab.id === state.activeId);
    const bookmarksHost = useMemo(
        () => ({
            tabId: model.tabId,
            openPage: (url: string) => model.navigate(url),
            captureFavicon: () => model.captureTabFavicon(model.findTab(model.state().activeId)),
            close: () => globalStore.set(model.bookmarkPanelAtom, false),
        }),
        [model]
    );
    const inspecting = inspectors[state.activeId] != null && activeTab != null && !activeTab.engine;
    const blockMeta = block?.meta;
    // Find in page (#1722): Wave's find bar over the page, searching the shown page.
    const pagesRef = useRef<HTMLDivElement>(null);
    const searchProps = useSearch({ anchorRef: pagesRef, viewModel: model });
    const searchValue = useAtomValue(searchProps.searchValue) as string;
    searchProps.onSearch = (text: string) => model.findInActivePage(text, { findNext: true });
    searchProps.onNext = () => model.findInActivePage(searchValue, { findNext: false, forward: true });
    searchProps.onPrev = () => model.findInActivePage(searchValue, { findNext: false, forward: false });
    useEffect(() => {
        for (const id of Object.keys(discarded)) {
            if (shouldRestore(id === state.activeId, viewShown && !offCarpet, agentTabs[id] != null)) {
                model.lifecycle.restore(id);
            }
        }
    }, [model, discarded, state.activeId, viewShown, offCarpet, agentTabs]);
    // A page an agent drives keeps running off-screen on the carpet (#618).
    const agentDriven = Object.keys(agentTabs).length > 0;
    useEffect(() => {
        setKeepLive(model.blockId, agentDriven);
        return () => setKeepLive(model.blockId, false);
    }, [model, agentDriven]);
    useEffect(() => {
        fireAndForget(() => model.engines.ensureLoaded());
    }, [model, installedSetting, defaultSetting, sitesSetting]);
    useEffect(() => {
        model.handleOpenRequests(blockMeta);
        model.handleCloseRequests(blockMeta);
        model.handleShowRequests(blockMeta);
    }, [model, blockMeta]);
    // A search shown on screen tells which engine made it, once (#2312).
    const shownUrl = viewShown && !offCarpet ? activeTab?.url : null;
    useEffect(() => {
        if (shownUrl != null) {
            model.noteSearch(shownUrl);
        }
    }, [model, shownUrl]);
    useEffect(() => {
        if (isFocused) {
            noteBrowserPanelFocus(model.blockId);
        }
    }, [model, isFocused]);
    // A page panel opened from a chooser asked for its address field (#1742): when the block's own focus came before the
    // field could take it, it takes it now.
    useEffect(() => {
        if (model.addressHold.holds && isFocused) {
            model.giveFocus();
        }
    }, [model, isFocused]);
    return (
        <div className="molten-browser relative flex h-full w-full flex-col">
            <BrowserNavBar model={model} state={state} />
            <BrowserNotice model={model} />
            <SearchNote model={model} />
            <SignInRefusalBar
                signIn={model.signIn}
                tabId={state.activeId}
                browserName={engineList?.chosen?.name ?? null}
                onContinue={(bar) => model.continueSignIn(state.activeId, bar)}
            />
            <EngineChoiceBar
                choices={model.choices}
                tabId={state.activeId}
                list={engineList}
                onStay={(choice) => model.stayWithChoice(state.activeId, choice)}
                onHandOff={(choice, browser) =>
                    fireAndForget(() => model.handOffWithChoice(state.activeId, choice, browser))
                }
                onDismiss={() => model.dismissChoice(state.activeId)}
            />
            <InsecurePasswordBar connection={model.connection} tabId={state.activeId} address={activeTab?.url ?? ""} />
            <SitePermissionHost permissions={model.sitePermissions} tabId={state.activeId} />
            <ClientCertificateHost certificates={model.clientCertificates} tabId={state.activeId} />
            <AgentPermissionBar agents={model.agents} tabId={state.activeId} />
            <AgentControlBar agents={model.agents} tabId={state.activeId} />
            {/* The bookmarks manager is a drawer over this row (#2612), never a place in it: the page keeps its size. */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-row" data-testid="browser-page-row">
                <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", inspecting && "molten-browser-inspecting")}>
                    <div ref={pagesRef} className="molten-browser-pages relative min-h-0 flex-1">
                        {state.tabs.map((tab) =>
                            tab.engine ? (
                                tab.id === state.activeId ? (
                                    <HandoffPage key={tab.id} model={model} tab={tab} />
                                ) : null
                            ) : discarded[tab.id] != null ? null : (
                                <GatedPage
                                    key={tab.id}
                                    model={model}
                                    tab={tab}
                                    active={tab.id === state.activeId}
                                    remembered={localPages}
                                >
                                    <TabWebview
                                        model={model}
                                        tab={tab}
                                        active={tab.id === state.activeId}
                                        shown={viewShown && tab.id === state.activeId}
                                        offCarpet={offCarpet}
                                    />
                                </GatedPage>
                            )
                        )}
                        {discarded[state.activeId] != null || restoring[state.activeId] != null ? (
                            <ReloadingPlaceholder model={model} tab={model.findTab(state.activeId)} />
                        ) : null}
                        <ActiveStartPage model={model} tabId={state.activeId} />
                        <ActiveErrorPage model={model} tabId={state.activeId} />
                        <ActiveLookalikePage model={model} tabId={state.activeId} />
                        <AgentActionCueOverlay agents={model.agents} tabId={state.activeId} />
                        <AnnotateMount
                            session={model.annotate}
                            activeTabId={state.activeId}
                            tabIds={state.tabs.map((tab) => tab.id)}
                        />
                    </div>
                    {state.tabs.map((tab) =>
                        inspectors[tab.id] != null && !tab.engine && discarded[tab.id] == null ? (
                            <InspectorPane
                                key={tab.id}
                                host={model}
                                tabId={tab.id}
                                entry={inspectors[tab.id]}
                                active={tab.id === state.activeId}
                                shown={viewShown}
                            />
                        ) : null
                    )}
                </div>
                {panelOpen ? (
                    <Suspense fallback={null}>
                        <BookmarksDrawer
                            host={bookmarksHost}
                            page={{
                                url: activeTab?.url ?? "",
                                title: activeTab != null ? browserTabTitle(activeTab) : "",
                            }}
                        />
                    </Suspense>
                ) : null}
            </div>
            <Search {...searchProps} />
            <BookmarkPopoverHost
                atom={model.bookmarkPopoverAtom}
                tabId={model.tabId}
                onClose={() => model.closeBookmarkPopover()}
                setRequest={(request) =>
                    globalStore.set(model.bookmarkPopoverAtom, {
                        anchor: globalStore.get(model.bookmarkPopoverAtom)?.anchor,
                        request,
                    })
                }
            />
            <ClearDataDialogHost model={model} />
            <CommentEntry session={model.annotate} activeTabId={state.activeId} />
        </div>
    );
}

// The confirmation of Clear this site's data… or Clear the browser cache… (FR-BRW-022).
function ClearDataDialogHost({ model }: { model: BrowserViewModel }) {
    const request = useAtomValue(model.clearDataAtom);
    if (request == null) {
        return null;
    }
    return (
        <ClearDataDialog
            request={request}
            onCancel={() => globalStore.set(model.clearDataAtom, null)}
            onConfirm={() => model.clearData(request)}
        />
    );
}
