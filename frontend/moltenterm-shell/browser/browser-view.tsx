// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel (FR-SHELL-007, DS-SHELL-007): one page per panel since #1187 (FR-SHELL-083), with no tab strip;
// what opened a tab opens a panel to the right. The tab list of the block meta stays, holding that one page, so the
// agents' tab ids, sharing and the handed-off entries keep their model. Every web page Moltenterm opens lands here
// (#132): Wave's web view is no longer created, and saved ones are migrated at startup.
//
// The panel has no Wave block header (FR-SHELL-012, DS-SHELL-012): its navigation row carries the header's roles
// (moving the panel, magnify, close, the header menu).
//
// This file lays the panel out. Its view model is browser-view-model.ts; its parts are beside it: the navigation row
// (browser-nav-bar.tsx, browser-nav-buttons.tsx), the bars under it (browser-info-bars.tsx), the webview of a tab
// (browser-webview.tsx) and the pages drawn over or instead of it (browser-pages.tsx).

import { Search, useSearch } from "@/app/element/search";
import { getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { TabActivity } from "../tab-activity";
import { isShowing } from "../tab-activity-model";
import { offCarpetAtom, setKeepLive } from "../view360/offcarpet-model";
import { AgentActionCueOverlay, AgentControlBar } from "./agent-control-bar";
import { AgentPermissionBar } from "./agent-permission-bar";
import { CommentEntry } from "./annotate-entry";
import { annotateLayers, AnnotateSession, closedTabs } from "./annotate-session";
import {
    ClientCertificateHost,
    HttpAuthHost,
    PrivateAskHost,
    PrivateConvertHost,
    SitePermissionHost,
} from "./ask-bar-hosts";
import { BookmarkPopoverHost } from "./bookmark-buttons";
import { BrowserNotice, PrivateRestartNote, SearchNote } from "./browser-info-bars";
import { shouldRestore } from "./browser-lifecycle";
import { browserTabTitle, MoltentermBrowserView } from "./browser-model";
import { BrowserNavBar } from "./browser-nav-bar";
import {
    ActiveErrorPage,
    ActiveLookalikePage,
    ActivePrivateStartPage,
    ActiveStartPage,
    HandoffPage,
    ReloadingPlaceholder,
} from "./browser-pages";
import { noteBrowserPanelFocus } from "./browser-routing";
import type { BrowserViewModel } from "./browser-view-model";
import { TabWebview } from "./browser-webview";
import "./browser.css";
import { ClearDataDialog } from "./clear-data-dialog";
import { EngineChoiceBar } from "./engine-choice-bar";
import { InsecurePasswordBar } from "./insecure-password-bar";
import { InspectorPane } from "./inspector-pane";
import { LocalPagesKey, needsLocalAsk } from "./local-page";
import { GatedPage } from "./local-page-ask";
import { isSignInSheetPane } from "./private-page";
import { SignInRefusalBar } from "./signin-bar";
import { SignInSheetBar } from "./signin-sheet-bar";

export { MoltentermBrowserView };

// The annotate mode's layer, its model and its painting load the first time the mode starts, never with the window
// (NFR-PERF-003, build/on-demand-imports.test.ts).
const AnnotateHost = lazy(() => import("./annotate-layer").then((m) => ({ default: m.AnnotateHost })));

// The bookmarks panel loads the first time the book button opens it, so it stays out of the code every panel loads (NFR-PERF-003).
const BookmarksDrawer = lazy(() => import("./bookmarks-drawer").then((m) => ({ default: m.BookmarksDrawer })));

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

export function BrowserView({ model }: ViewComponentProps<BrowserViewModel>) {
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
    const partition = useAtomValue(model.partitionAtom);
    const panelOpen = useAtomValue(model.bookmarkPanelAtom);
    const viewShown = isShowing(activity);
    const activeTab = state.tabs.find((tab) => tab.id === state.activeId);
    const asking = needsLocalAsk(activeTab, localPages);
    const bookmarksHost = useMemo(
        () => ({
            tabId: model.tabId,
            openPage: (url: string) => model.openBookmarked(url),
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
            {/* The pane of a sign-in sheet has no header to move or close: its address row replaces the navigation row (#2904). */}
            {isSignInSheetPane(blockMeta) ? (
                <SignInSheetBar url={activeTab?.url ?? ""} />
            ) : (
                <BrowserNavBar model={model} state={state} remembered={localPages} />
            )}
            <BrowserNotice model={model} />
            <PrivateRestartNote model={model} />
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
            <AgentControlBar agents={model.agents} tabId={state.activeId} signIns={model.httpAuth} />
            {/* The bookmarks manager is a drawer over this row (#2612), never a place in it: the page keeps its size. */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-row" data-testid="browser-page-row">
                <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", inspecting && "molten-browser-inspecting")}>
                    <div ref={pagesRef} className="molten-browser-pages relative min-h-0 flex-1">
                        {state.tabs.map((tab) =>
                            tab.engine ? (
                                tab.id === state.activeId ? (
                                    <HandoffPage key={tab.id} model={model} tab={tab} />
                                ) : null
                            ) : discarded[tab.id] != null || partition == null ? null : (
                                <GatedPage
                                    key={tab.id}
                                    model={model}
                                    tab={tab}
                                    active={tab.id === state.activeId}
                                    remembered={localPages}
                                >
                                    <TabWebview
                                        key={`${tab.id}|${partition}`}
                                        model={model}
                                        tab={tab}
                                        active={tab.id === state.activeId}
                                        shown={viewShown && tab.id === state.activeId}
                                        offCarpet={offCarpet}
                                        partition={partition}
                                    />
                                </GatedPage>
                            )
                        )}
                        {discarded[state.activeId] != null || restoring[state.activeId] != null ? (
                            <ReloadingPlaceholder model={model} tab={model.findTab(state.activeId)} />
                        ) : null}
                        <ActiveStartPage model={model} tabId={state.activeId} />
                        <ActivePrivateStartPage model={model} tabId={state.activeId} />
                        <ActiveErrorPage model={model} tabId={state.activeId} />
                        <ActiveLookalikePage model={model} tabId={state.activeId} />
                        <HttpAuthHost
                            httpAuth={model.httpAuth}
                            agents={model.agents}
                            tabId={state.activeId}
                            focused={isFocused}
                        />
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
                                url: asking ? "" : (activeTab?.url ?? ""),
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
            <PrivateAskHost atom={model.privateAskAtom} />
            <PrivateConvertHost atom={model.convertAskAtom} />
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
