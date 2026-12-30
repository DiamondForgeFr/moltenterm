// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel's view model (FR-SHELL-007): the page of the panel and the tabs behind it, what the user and the
// agents do with them, the panel's menus and its keys. The panel's component is in browser-view.tsx.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { ClientModel } from "@/app/store/client-model";
import { ContextMenuModel } from "@/app/store/contextmenu";
import {
    atoms,
    getApi,
    getBlockComponentModel,
    getSettingsKeyAtom,
    openLink as openInterfaceLink,
    refocusNode,
} from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { uxCloseBlock } from "@/app/store/keymodel";
import * as WOS from "@/app/store/wos";
import { makeORef } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { type NodeModel } from "@/layout/index";
import { checkKeyPressed } from "@/util/keyutil";
import { isMacOS } from "@/util/platformutil";
import { fireAndForget } from "@/util/util";
import type { WebviewTag } from "electron";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { currentFeatureMatrix } from "../agent-info/agent-features-model";
import { loadIntegrationRuns, type AgentIntegrationRun } from "../agent-integration-runs";
import { AgentLinks } from "../agent-links/agent-links-store";
import { agentCallName, agentStatesOfWorkspace } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { openHeaderCommandPanel } from "../command-panel/block-menus";
import type { BrowserCommandState } from "../command-panel/providers/browser";
import { getContexts } from "../contexts/context-store";
import { captureFavicon } from "../favicon/favicon-store";
import { I18nModel, t } from "../i18n/i18n";
import { translate } from "../i18n/i18n-core";
import { lazyViewComponent } from "../lazy/view-lazy";
import { serverErrorText, serverText } from "../i18n/server-text";
import { anchoredMenuEvent, buttonMenuAnchor } from "../menu/menu-anchor";
import { openSettingsSection } from "../settings/settings-open";
import { panelViewMenuItems } from "../sidebar/panel-view-menu";
import { openTopField } from "../sidebar/top-field-store";
import { splitPanel } from "../split/split";
import { splitMenuItems } from "../split/split-menu";
import { TabActivity } from "../tab-activity";
import { isShowing } from "../tab-activity-model";
import { PanelMeta, panelTitle } from "../tab-identity";
import { dismissToast, showToast } from "../toast-store";
import { isOffCarpet } from "../view360/offcarpet-model";
import { AddressHold, AddressTarget, requestAddressFocus, takeAddressFocus } from "./address-focus";
import { showAgentAsk, showAgentPage, type AgentShowTarget } from "./agent-show";
import { annotateState, AnnotateSession } from "./annotate-session";
import { addFlow, type PopoverRequest } from "./bookmark-popover-model";
import { bookmarkablePage, hereOf, readStore } from "./bookmarks";
import { addBookmarkAt } from "./bookmarks-store";
import {
    AgentControlAction,
    AgentSession,
    agentSiteDecision,
    BrowserAgentModel,
    controlBarView,
    setAgentSite,
    ShareResult,
} from "./browser-agent";
import {
    browserActivate,
    BrowserEngineModel,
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
import { BrowserErrorModel } from "./browser-error";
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
import { BrowserLifecycleModel, PageScroll } from "./browser-lifecycle";
import { LinkCopy } from "./browser-link-copy";
import {
    BrowserLoadModel,
    reloadAction,
    ReloadIgnoringCache,
    ReloadNormal,
    ReloadStop,
    runReload,
} from "./browser-loading";
import {
    activateTab,
    addressOfPage,
    besideBlockDef,
    BesideOpts,
    BrowserAskMetaKey,
    BrowserDownloadOpener,
    BrowserKeepFocusMetaKey,
    browserMeta,
    BrowserNoticeMetaKey,
    BrowserState,
    BrowserTab,
    BrowserTabsMetaKey,
    browserTabTitle,
    closeRequestEffect,
    closeTab,
    consumeCloseRequestsMeta,
    consumeOpenRequestsMeta,
    consumeShowRequestsMeta,
    isBlankPage,
    makeTabId,
    MoltentermBrowserView,
    readBrowserState,
    readCloseRequests,
    readOpenRequests,
    readPrivateBrowserState,
    readShowRequests,
    sameSavedTabs,
    setTabEngine,
    splitOutTabs,
    StartPageUrl,
    updateTab,
} from "./browser-model";
import { pageOpenTarget, WindowOpenSystem, WindowOpenTab, type SignInBar } from "./browser-popup";
import { shareTargetKey } from "./browser-reconnect-store";
import { browserReconnects, reconnectActionsFor } from "./browser-reconnect-wire";
import { menuPartsAt } from "./browser-row-folds";
import {
    browserLinkInfos,
    browserLinkStates,
    isSharedTab,
    ListFailure,
    listFailureOf,
    moveQuestion,
    ofTab,
    ShareAgent,
    shareAgents,
    shareMenuItems,
} from "./browser-share";
import { browserTabMenu } from "./browser-tab-menu";
import type { PageSecurityApi } from "./browser-webview";
import { type ClearDataRequest } from "./clear-data-dialog";
import { ClientCertificateModel } from "./client-certificate-store";
import { HttpAuthModel } from "./http-auth-store";
import { ConnectionModel, connectionView, ConnectionView, LookalikeModel } from "./connection-store";
import { BrowserChoiceModel } from "./engine-choice-bar";
import { afterDownload, type DownloadNavigation } from "./download-navigation";
import { blockIdOfORef, focusWhenPlaced } from "./focus-placed";
import { inspectorMenuItems } from "./inspector-menu";
import { choiceEngineId, EngineChoice } from "./link-choice";
import {
    canRememberLocalPage,
    isLocalPage,
    isRememberedLocalPage,
    localFileOf,
    localPageOf,
    LocalPagesKey,
    needsLocalAsk,
    withRememberedLocalPage,
    type LocalPages,
} from "./local-page";
import { isLookalikeHold } from "./lookalike";
import { startLookalikeKnownSync } from "./lookalike-known";
import {
    BrowserHandoffMetaKey,
    BrowserJoinMetaKey,
    BrowserModeMetaKey,
    browserModeOf,
    isSignInSheetPage,
    isSignInSheetPane,
    ModeDiscreet,
    ModePrivate,
    privateBlockDef,
    privateHostOf,
    PrivateMode,
    PrivateSessionAnswer,
    privateSessionApi,
    PrivateStartUrl,
    PrivateTransientKeys,
    recallSheetPane,
    rememberSheetPane,
    takePrivateUrl,
    type PrivateConvertAnswer,
} from "./private-page";
import type { PrivateConvertAsk } from "./private-convert-dialog";
import type { PrivateAsk, PrivateAskKind, PrivateGrant } from "./private-page-dialog";
import { isSearchPage, searchEngineInfo, SearchEngineNoteKey, searchNoteDue, webSearchTemplate } from "./search-engine";
import { BrowserSignInModel } from "./signin-bar";
import { ClearCacheKind, ClearSiteKind, siteOriginOf } from "./site-data";
import { SitePermissionModel } from "./site-permission-store";

const PersistDelayMs = 400;

// The panel's component, its toolbar, tabs and pages, loads when the first browser panel mounts, not with the entry (#2846).
const LazyBrowserView = lazyViewComponent(() => import("./browser-view").then((m) => m.BrowserView));

// The origins a normal page showed that a conversion remembers, at most (#2727).
const MaxShownOrigins = 32;

// Without a home page set (web:defaulturl), a new browser opens MoltenTerm's start page, never a site (FR-SHELL-110).
const FallbackUrl = StartPageUrl;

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
    // The mode the panel's block declares (#2727): null for a normal page. A conversion sets it at once, before the block's
    // meta comes back from wavesrv, so nothing is saved in the old mode meanwhile.
    modeAtom: Atom<PrivateMode>;
    modeOverrideAtom = atom(null) as PrimitiveAtom<{ mode: PrivateMode }>;
    // The question before an open page moves to a private or discreet session (#2727).
    convertAskAtom = atom(null) as PrimitiveAtom<PrivateConvertAsk>;
    // Bumped each time the page changes session: a yes given to share it before (a grant) is no longer one (#2727).
    privateEpoch = 0;
    // The origins this panel showed since it opened or last changed session: what "erase this tab's traces" drops the icons
    // of. Memory only.
    shownOrigins = new Set<string>();
    // The session of a private or discreet panel: "" for a normal panel, null while Electron main makes it. The webview
    // mounts once the name is known, since a partition cannot change after the webview attached.
    partitionAtom: PrimitiveAtom<string>;
    // MoltenTerm restarted since this private panel last ran: its session was erased, and the panel says so (#2727).
    restartedAtom = atom(false) as PrimitiveAtom<boolean>;
    // The confirmation before a private page is handed to an agent, to read or to comment on (#2727): one question at a
    // time, answered by the developer in the dialog and never by anything else.
    privateAskAtom = atom(null) as PrimitiveAtom<PrivateAsk>;
    linkCopy = new LinkCopy();
    engines = BrowserEngineModel.getInstance();
    // Sign-in refusals per tab (FR-BRW-003).
    signIn = new BrowserSignInModel();
    sitePermissions = new SitePermissionModel();
    // The client certificate a site asks for, per tab (#1979).
    clientCertificates = new ClientCertificateModel();
    // The user name and password a page behind HTTP authentication asks for, per tab (#2726).
    httpAuth: HttpAuthModel;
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
        this.httpAuth = new HttpAuthModel(blockId);
        this.annotate.webviewOf = (tabId) => this.webviews.get(tabId);
        this.annotate.isPrivate = () => this.mode() != null;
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
        this.modeAtom = atom((get) => {
            const override = get(this.modeOverrideAtom);
            return override != null ? override.mode : browserModeOf(get(this.blockAtom)?.meta);
        });
        this.stateAtom = atom(this.initialState()) as PrimitiveAtom<BrowserState>;
        this.partitionAtom = atom(this.mode() == null ? "" : null) as PrimitiveAtom<string>;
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
        this.startPrivateSession();
        fireAndForget(() => this.engines.ensureLoaded());
    }

    // "private", "discreet", or null for a normal page, as the block says now.
    mode(): PrivateMode {
        return globalStore.get(this.modeAtom);
    }

    // The session of a private or discreet panel (#2727): Electron main makes it, or finds the one this panel holds, and
    // the webview waits for its name. The panel a link was opened from, when there is one, shares its session. A block
    // that saved a page before this run, with no session left to find, tells the developer MoltenTerm restarted.
    startPrivateSession(): void {
        const meta = globalStore.get(this.blockAtom)?.meta ?? {};
        const mode = browserModeOf(meta);
        if (mode == null) {
            return;
        }
        const join = typeof meta[BrowserJoinMetaKey] === "string" ? (meta[BrowserJoinMetaKey] as string) : undefined;
        const hadPage = Array.isArray(meta[BrowserTabsMetaKey]);
        const transient: Record<string, null> = {};
        for (const key of PrivateTransientKeys) {
            if (meta[key] != null) {
                transient[key] = null;
            }
        }
        fireAndForget(async () => {
            let answer: PrivateSessionAnswer = null;
            try {
                answer = await privateSessionApi(getApi()).moltentermPrivateSession?.(this.blockId, { mode, join });
            } catch {
                console.log("molten browser: the private session was not made");
            }
            if (answer == null || typeof answer.partition !== "string" || answer.partition === "") {
                this.showNotice(t("browser.private.sessionFailed"));
                return;
            }
            const update: Record<string, any> = { ...transient };
            if (answer.mode !== mode) {
                update[BrowserModeMetaKey] = answer.mode;
            }
            if (Object.keys(update).length > 0) {
                try {
                    await RpcApi.SetMetaCommand(TabRpcClient, {
                        oref: makeORef("block", this.blockId),
                        meta: update as MetaType,
                    });
                } catch {
                    console.log("molten browser: the private panel's meta was not updated");
                }
            }
            if (answer.fresh && hadPage) {
                globalStore.set(this.restartedAtom, true);
            }
            globalStore.set(this.partitionAtom, answer.partition);
        });
    }

    dismissRestarted(): void {
        globalStore.set(this.restartedAtom, false);
    }

    // ---- an open page turns private or discreet, and back (#2727) -------------------------------------------------------

    // "Go private…" and "Go discreet…": the question first, naming what is lost and what is erased. The discreet mode is
    // offered to a normal page only (a private session has no sign-in to copy).
    askConvert(to: PrivateMode, tabId = this.state().activeId): void {
        const tab = this.findTab(tabId);
        const from = this.mode();
        if (tab == null || tab.engine || from === to || (to === ModeDiscreet && from != null)) {
            return;
        }
        if (siteOriginOf(tab.url) == null) {
            return;
        }
        const hold = this.agentHoldOf(tabId);
        globalStore.get(this.convertAskAtom)?.answer({ confirmed: false, eraseTraces: false });
        globalStore.set(this.convertAskAtom, {
            to,
            host: privateHostOf(tab.url),
            sharedWith: hold?.shared ? hold.name : "",
            openedBy: hold != null && !hold.shared ? hold.name : "",
            answer: (result) => {
                globalStore.set(this.convertAskAtom, null);
                if (result.confirmed) {
                    fireAndForget(() => this.convertMode(tabId, to, { eraseTraces: result.eraseTraces }));
                }
            },
        });
    }

    // "Back to normal" asks nothing: the page loads again in the usual session, and the one it leaves is cleared.
    revertToNormal(): void {
        fireAndForget(() => this.convertMode(this.state().activeId, "normal", { eraseTraces: false }));
    }

    // The agent that holds the page, whether the developer shared it or the agent opened it, null when none does.
    agentHoldOf(tabId: string): { name: string; shared: boolean } {
        const holder = this.agents.tabs()[tabId];
        if (holder == null) {
            return null;
        }
        return { name: agentCallName(holder, t("browser.agent.anAgent")), shared: isSharedTab(holder) };
    }

    // The page moves to another session (#2727). main makes it (copying the site's sign-in for the discreet mode, from the
    // webview of the page) and the webview is mounted again on it, at the address the page shows. Nothing an agent held in
    // the old session follows: whatever agent holds the page (shared, or opened by the agent) is stopped first and the
    // conversion goes on only when wavesrv did it, the confirmations given for the page and the shares and reconnects
    // waiting on it end, and the question about it is withdrawn. The panel saves only the start page from then on (or its
    // real pages again for a normal one), and what MoltenTerm kept of the page is erased when asked. A conversion that fails
    // leaves the page where it was.
    async convertMode(tabId: string, to: PrivateMode | "normal", opts: { eraseTraces: boolean }): Promise<boolean> {
        const tab = this.findTab(tabId);
        const from = this.mode();
        const next: PrivateMode = to === "normal" ? null : to;
        const api = privateSessionApi(getApi());
        if (tab == null || tab.engine || from === next || (next === ModeDiscreet && from != null)) {
            return false;
        }
        if (api.moltentermPrivateConvert == null) {
            this.showNotice(t("browser.private.convertFailed"));
            return false;
        }
        this.endShareStateOf(tabId);
        const hold = this.agentHoldOf(tabId);
        if (hold != null && !(await this.agents.stop(tabId))) {
            this.showNotice(t("browser.private.stopFailed"));
            return false;
        }
        let answer: PrivateConvertAnswer = null;
        try {
            answer = await api.moltentermPrivateConvert(this.blockId, {
                to,
                webContentsId: this.webContentsIdOf(tabId) ?? undefined,
            });
        } catch {
            console.log("molten browser: the page could not change session");
        }
        if (answer?.ok !== true || typeof answer.partition !== "string") {
            this.showNotice(t("browser.private.convertFailed"));
            return false;
        }
        const origins = Array.from(this.shownOrigins);
        globalStore.set(this.modeOverrideAtom, { mode: next });
        // The block's own address key held the page the panel opened on: a private panel keeps the start page there.
        const modeMeta: Record<string, any> =
            next == null ? { [BrowserModeMetaKey]: null } : { [BrowserModeMetaKey]: next, url: PrivateStartUrl };
        try {
            await RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: modeMeta as MetaType,
            });
        } catch {
            console.log("molten browser: the panel's mode was not saved");
        }
        this.persistNow();
        this.shownOrigins.clear();
        globalStore.set(this.partitionAtom, answer.partition);
        const erase = next != null && opts.eraseTraces;
        if (erase) {
            try {
                await api.moltentermPrivateErase?.(this.blockId, { origins });
            } catch {
                console.log("molten browser: the traces of the page were not erased");
            }
        }
        this.showNotice(this.convertedNotice(next, erase, hold));
        return true;
    }

    // What waits on the page's old session ends: the confirmations given for it, the reconnects that were to share it, the
    // Move question of a share, and the question about it still open (#2727).
    endShareStateOf(tabId: string): void {
        this.privateEpoch++;
        browserReconnects().dropTarget(shareTargetKey(this.blockId, tabId));
        dismissToast(this.moveToastId(tabId));
        globalStore.get(this.privateAskAtom)?.answer(false);
    }

    moveToastId(tabId: string): string {
        return `molten-share-move-${this.blockId}-${tabId}`;
    }

    convertedNotice(mode: PrivateMode, erased: boolean, hold: { name: string; shared: boolean } = null): string {
        if (mode == null) {
            return t("browser.private.revertedNormal");
        }
        const word = t(mode === ModeDiscreet ? "browser.private.modeWordDiscreet" : "browser.private.modeWordPrivate");
        const text = t(erased ? "browser.private.converted" : "browser.private.convertedKept", { mode: word });
        if (hold == null) {
            return text;
        }
        return `${text} ${t(hold.shared ? "browser.private.sharingEnded" : "browser.private.agentEnded", { name: hold.name })}`;
    }

    // The panel's "Privacy" entries, in the "⋯" menu: what the page can become, and the way back. A page with no web address
    // cannot become private (there is no session to move); a private one can always go back.
    privacyMenuItems(tab: BrowserTab): ContextMenuItem[] {
        const mode = this.mode();
        if (tab == null || tab.engine) {
            return [];
        }
        const site = privateHostOf(tab.url) || t("browser.private.shareThisPage");
        const web = siteOriginOf(tab.url) != null;
        const section = t(
            mode == null
                ? "browser.private.section"
                : mode === ModeDiscreet
                  ? "browser.private.sectionDiscreet"
                  : "browser.private.sectionPrivate"
        );
        const items: ContextMenuItem[] = [];
        if (mode != null) {
            items.push({
                label: t("browser.private.toNormal"),
                sublabel: t("browser.private.toNormalHint"),
                icon: "rotate-left",
                section,
                click: () => this.revertToNormal(),
            });
        }
        if (mode == null && web) {
            items.push({
                label: t("browser.private.toDiscreet"),
                sublabel: t("browser.private.toDiscreetHint", { site }),
                icon: "eye-slash",
                section,
                click: () => this.askConvert(ModeDiscreet, tab.id),
            });
        }
        if (mode !== ModePrivate && (web || mode === ModeDiscreet)) {
            items.push({
                label: t("browser.private.toPrivate"),
                sublabel: t("browser.private.toPrivateHint"),
                icon: "user-secret",
                section,
                click: () => this.askConvert(ModePrivate, tab.id),
            });
        }
        return items;
    }

    // Asks the developer whether an agent may have this private page, naming what it will see. True at once for a normal
    // page. A second question while one is open answers the first with no.
    confirmPrivate(kind: PrivateAskKind, agentName: string, tabId = this.state().activeId): Promise<boolean> {
        if (this.mode() == null) {
            return Promise.resolve(true);
        }
        return this.askPrivate(kind, agentName, tabId).then((grant) => grant != null);
    }

    // The dialog itself: the developer's yes comes back as a grant, null for a no, for a question withdrawn and for a
    // page that changed session while it was open. Nothing else makes one, so a share carries a confirmation only when
    // the developer gave it for this page as it is now (#2727).
    askPrivate(kind: PrivateAskKind, agentName: string, tabId = this.state().activeId): Promise<PrivateGrant> {
        const epoch = this.privateEpoch;
        const url = this.findTab(tabId)?.url ?? "";
        return new Promise<PrivateGrant>((resolve) => {
            globalStore.get(this.privateAskAtom)?.answer(false);
            globalStore.set(this.privateAskAtom, {
                kind,
                name: agentName,
                host: privateHostOf(url),
                answer: (confirmed: boolean) => {
                    globalStore.set(this.privateAskAtom, null);
                    resolve(confirmed && epoch === this.privateEpoch ? { epoch } : null);
                },
            });
        });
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

    // The pane of an account's sign-in sheet (#2904) has no place in any layout and no business in a workspace: a page that
    // would open beside it (a queued page, a link in a new tab, a pop-up) loads in it instead.
    isSignInSheetPane(): boolean {
        return isSignInSheetPane(globalStore.get(this.blockAtom)?.meta);
    }

    // A new browser panel to the right of `after` (this panel by default), in this panel's tab. Returns its block id.
    async createBeside(blockdef: BlockDef, after = this.blockId, focused = true): Promise<string> {
        if (this.isSignInSheetPane()) {
            const url = (blockdef?.meta as Record<string, any>)?.url;
            if (isSignInSheetPage(url)) {
                this.navigate(url);
            }
            return null;
        }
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
        const mode = this.mode();
        fireAndForget(() =>
            this.createBeside(
                mode != null
                    ? privateBlockDef(mode, { url, joinBlockId: this.blockId })
                    : besideBlockDef({ url, downloadOpener: opts?.downloadOpener }, opts),
                this.blockId,
                opts?.focus !== false
            )
        );
    }

    // A private page's links stay in its session (#2727): the new panel joins it, and holds the address in the window's
    // memory, never in the block meta.
    openPrivateBeside(url?: string, focus = true): void {
        const mode = this.mode();
        if (mode == null) {
            return;
        }
        fireAndForget(() =>
            this.createBeside(privateBlockDef(mode, { url, joinBlockId: this.blockId }), this.blockId, focus)
        );
    }

    // "New private page to the right" and a link's "Open in a private page": a session of its own, never this panel's.
    // Without an address, the new page's address field takes the focus (#2936).
    openNewPrivatePage(url?: string, focus = true): void {
        fireAndForget(async () => {
            const created = await this.createBeside(privateBlockDef("private", { url }), this.blockId, focus);
            if (created == null || url || !focus) {
                return;
            }
            requestAddressFocus(created, getBlockComponentModel(created)?.viewModel as unknown as AddressTarget);
        });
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

    rememberedLocalPages(): LocalPages {
        return globalStore.get(getSettingsKeyAtom(LocalPagesKey));
    }

    // Whether the tab holds back its page and asks (FR-BRW-014): nothing of it is commented or bookmarked until the user
    // answered.
    asksLocalPage(tab: BrowserTab): boolean {
        return needsLocalAsk(tab, this.rememberedLocalPages());
    }

    // A bookmark opened from the drawer (FR-BRW-027). A bookmark is data any program can write (molten:bookmarks), so a
    // file it names is not an address the user typed: it asks like a file a terminal queued, unless it is remembered or
    // the tab already shows that very file with the user's answer. Any other address opens as typed. A handed-off tab
    // cannot show a file: it comes back into the panel, and asks like any other.
    openBookmarked(url: string): void {
        const target = localPageOf(url);
        const active = this.findTab(this.state().activeId);
        if (target == null || active == null || !url) {
            this.navigate(url);
            return;
        }
        const shown = localPageOf(active.url);
        if (!active.engine && active.allowed === true && shown?.kind === target.kind && shown.path === target.path) {
            this.navigate(url);
            return;
        }
        if (!active.engine && isRememberedLocalPage(target, this.rememberedLocalPages())) {
            this.activeWebview()
                ?.loadURL(url)
                .catch(() => {
                    // A failure arrives as did-fail-load and shows the error page.
                });
        }
        const inPanel = active.engine ? setTabEngine(this.state(), active.id, EngineApp) : this.state();
        this.setState(activateTab(updateTab(inPanel, active.id, { url, title: undefined, allowed: false }), active.id));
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
        // The note is remembered in a setting: a private page leaves no mark there (#2727).
        if (globalStore.get(this.searchNoteAtom) != null || this.mode() != null) {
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
        this.httpAuth.forgetTab(id);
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
        // A private page's link never goes to the installed browser on its own: no site rule applies (#2727).
        if (this.mode() != null || !this.engines.needsRouting(url)) {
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
        // The site's choices under its name (FR-SHELL-054): the heading says which site they are about. A private page
        // offers none: "always open this site in" is a rule saved in the settings (#2727).
        if (site != null && this.mode() == null) {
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
            if (
                tab != null &&
                parts.includes("bookmarkPage") &&
                bookmarkablePage(tab.url) !== "" &&
                !this.asksLocalPage(tab)
            ) {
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
            const privacy = this.privacyMenuItems(tab);
            if (privacy.length > 0) {
                menu.push({ type: "separator" }, ...privacy);
            }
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
            if (this.mode() == null) {
                menu.push({
                    label: t("browser.private.openLink"),
                    icon: "user-secret",
                    click: () => this.openNewPrivatePage(url),
                });
            }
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
        if (browserModeOf(meta) != null) {
            return readPrivateBrowserState(meta, takePrivateUrl(meta[BrowserHandoffMetaKey]) ?? undefined);
        }
        // A sheet's pane drawn again goes on from the whole addresses the window remembers: its block saves none of them.
        const remembered = isSignInSheetPane(meta) ? recallSheetPane(this.blockId) : null;
        if (remembered != null) {
            return remembered;
        }
        const defaultUrl = globalStore.get(getSettingsKeyAtom("web:defaulturl")) || FallbackUrl;
        return readBrowserState(meta, defaultUrl);
    }

    get viewComponent(): ViewComponent {
        return LazyBrowserView;
    }

    state(): BrowserState {
        return globalStore.get(this.stateAtom);
    }

    setState(next: BrowserState): void {
        if (next === this.state()) {
            return;
        }
        this.noteShownOrigin(next);
        globalStore.set(this.stateAtom, next);
        if (this.isSignInSheetPane()) {
            rememberSheetPane(this.blockId, next);
        }
        if (this.persistTimer != null) {
            clearTimeout(this.persistTimer);
        }
        this.persistTimer = setTimeout(() => this.persistNow(), PersistDelayMs);
    }

    // The origins a normal page showed, kept in memory so that turning it private can drop their cached icons.
    noteShownOrigin(state: BrowserState): void {
        if (this.mode() != null || this.shownOrigins.size >= MaxShownOrigins) {
            return;
        }
        const origin = siteOriginOf(state.tabs.find((tab) => tab.id === state.activeId)?.url)?.origin;
        if (origin) {
            this.shownOrigins.add(origin);
        }
    }

    persistNow(): void {
        if (this.persistTimer != null) {
            clearTimeout(this.persistTimer);
        }
        this.persistTimer = null;
        const mode = this.mode();
        const meta = browserMeta(this.state(), mode, this.isSignInSheetPane());
        // A private panel saves one page, the start page, whatever it shows: the same save is not sent again (#2727).
        if (mode != null && sameSavedTabs(globalStore.get(this.blockAtom)?.meta, meta)) {
            return;
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta,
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
        if (this.mode() != null && !url) {
            this.openPrivateBeside();
            return;
        }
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
            const effect = closeRequestEffect(this.state(), request.tabId);
            if (effect === "none") {
                continue;
            }
            if (effect === "panel") {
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
        this.httpAuth.forgetTab(id);
        this.connection.forgetTab(id);
        this.lookalike.clear(id);
        this.loads.forget(id);
        this.errors.forget(id);
        this.choices.forget(id);
        this.inspector.close(id);
        this.setState(closeTab(this.state(), id));
    }

    // A page of this tab started a download (#2945): the tab never keeps the download's address, or every webview
    // created for it again (a workspace coming back, a discarded page shown again) would download the file once more.
    noteDownloadNavigation(id: string, nav: DownloadNavigation): void {
        const tab = this.findTab(id);
        const next = afterDownload(tab, nav);
        if (next.kind === "keep") {
            return;
        }
        if (next.kind === "page") {
            this.setState(updateTab(this.state(), id, { url: next.url }));
            return;
        }
        if (this.isAgentDriven(id)) {
            this.setState(updateTab(this.state(), id, { url: "about:blank", title: undefined }));
            return;
        }
        if (this.state().tabs.length <= 1) {
            uxCloseBlock(this.blockId);
            return;
        }
        this.closeTab(id);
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
        if (this.mode() != null) {
            this.openPrivateBeside(isBlankPage(tab.url) ? undefined : tab.url);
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
        if (tab == null || anchor == null || this.asksLocalPage(tab)) {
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
    // the page declared if it has not yet, through the page's own session. A file of this computer has no site to ask an
    // icon of: nothing is requested for it (FR-BRW-027).
    captureTabFavicon(tab: BrowserTab): void {
        if (tab != null && localFileOf(tab.url) != null) {
            return;
        }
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
        const linkData = globalStore.get(AgentLinks.getInstance().dataAtom);
        return shareAgents(states, sessions, (id) => panelTitle(metas.get(id) as PanelMeta), {
            runs,
            settings,
            links: browserLinkStates(linkData),
            linkInfos: browserLinkInfos(linkData),
            matrix: currentFeatureMatrix(),
            listFailure,
        });
    }

    async shareItems(tab: BrowserTab): Promise<ContextMenuItem[]> {
        if (tab == null) {
            return [];
        }
        const agents = tab.engine ? [] : await this.loadShareAgents();
        const engineLabel = tab.engine ? engineName(tab.engine, globalStore.get(this.engines.listAtom)) : "";
        const mode = this.mode();
        let reconnectGrant: PrivateGrant = null;
        const reconnect = reconnectActionsFor({
            panelBlockId: this.blockId,
            tabId: tab.id,
            sessions: () => this.agents.listSessions(),
            share: (agent, sessionId, tell) =>
                this.shareTab(tab.id, { ...agent, sessionId }, tell, false, reconnectGrant ?? undefined),
        });
        return shareMenuItems(tab, this.agents.tabs()[tab.id] ?? null, agents, engineLabel, {
            share: (agent, tell) => this.shareTab(tab.id, agent, tell, false),
            stopSharing: () => this.controlAgent(tab.id, "stop"),
            openAgentSettings: () => fireAndForget(() => openSettingsSection("agents")),
            holder: atom((get) => get(this.agents.tabsAtom)[tab.id] ?? null),
            privateMode: mode ?? undefined,
            // A reconnect that shares on its own asks before it starts, so the agent is not restarted for a page the
            // developer will not share (#2727). The yes it gets is the grant its share carries, and only while the page
            // keeps its session; a page that is normal when it starts asks nothing and, if it turned private by the time the
            // agent is back, asks then.
            reconnect:
                mode == null
                    ? reconnect
                    : {
                          ...reconnect,
                          start: (agent, plan) =>
                              fireAndForget(async () => {
                                  const answered = await this.askPrivate("share", agent.agentName, tab.id);
                                  if (answered != null) {
                                      reconnectGrant = answered;
                                      reconnect.start(agent, plan);
                                  }
                              }),
                      },
        });
    }

    // Sharing a tab another agent holds asks first (AC5); Share and tell then types the line wavesrv builds (AC6). A
    // private or discreet page asks the developer first too, and wavesrv refuses it without that confirmation (#2727): the
    // confirmation wavesrv is sent is the answer of the dialog, given now or by a grant that is still good (the reconnect
    // asked before it started, the Move question follows the share that asked), never a flag a path passes on.
    shareTab(id: string, agent: ShareAgent, tell: boolean, move: boolean, grant?: PrivateGrant): void {
        fireAndForget(async () => {
            const isPrivate = this.mode() != null;
            let held: PrivateGrant = grant != null && grant.epoch === this.privateEpoch ? grant : null;
            if (isPrivate && held == null) {
                held = await this.askPrivate("share", agent.agentName, id);
                if (held == null) {
                    return;
                }
            }
            let res: ShareResult;
            try {
                res = await this.agents.share(id, agent.sessionId, move, isPrivate && held != null);
            } catch (e) {
                this.showNotice(t("browser.notice.shareFailed", { error: errorText(e) }));
                return;
            }
            if (res?.result === "move") {
                const holder = res.holder || t("browser.share.anotherAgent");
                const question = moveQuestion(holder, agent.agentName);
                showToast({
                    id: this.moveToastId(id),
                    kind: "info",
                    title: question.title,
                    message: question.message,
                    stays: true,
                    actions: [
                        {
                            id: "move",
                            label: t("browser.share.move"),
                            run: () => this.shareTab(id, agent, tell, true, isPrivate ? (held ?? undefined) : undefined),
                        },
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
            // A private page's saved tab holds no address: the window, which the developer just confirmed the share in,
            // names the page for the line (wavesrv reads it for a private panel only).
            const page = this.mode() != null ? this.findTab(id) : null;
            const res = await this.agents.shareTell(id, page == null ? undefined : { url: page.url, title: page.title });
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
        return annotateState(this.findTab(tabId), this.rememberedLocalPages()) === "ready";
    }

    // The header's Comment button, the version card's and ⌘⇧A (Ctrl+Shift+A elsewhere): the shown page stays live and the
    // developer marks and comments it. The key never starts it on a page that cannot be commented on.
    startAnnotate(tabId = this.state().activeId): boolean {
        if (!this.canAnnotate(tabId)) {
            return false;
        }
        // Comments are handed to an agent with the page they are about: a private page asks first, as sharing it does
        // (#2727). The key is taken whatever the answer.
        if (this.mode() != null && !this.annotate.isOpen(tabId)) {
            fireAndForget(async () => {
                if (await this.confirmPrivate("comment", "", tabId)) {
                    this.annotate.start(tabId, this.findTab(tabId)?.url ?? "");
                }
            });
            return true;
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
            mode: this.mode(),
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
        this.httpAuth.dispose();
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
