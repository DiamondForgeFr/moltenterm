// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A browser tab's webview (FR-SHELL-007): its registration with Electron main for the agents, and the loads,
// failures and navigations it reports to the panel's model.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { atoms, getApi } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget } from "@/util/util";
import type { WebviewTag } from "electron";
import { useEffect, useRef, useState } from "react";
import { noteSiteLoading, requestFavicons } from "../favicon/favicon-store";
import { guestEditMenu, guestMenuEvent } from "../menu/guest-menu";
import { panelViewMenuItems } from "../sidebar/panel-view-menu";
import { splitMenuItems } from "../split/split-menu";
import { PanelWaitingMaxMs } from "../switch-layout/panel-ready";
import { AgentPressApi, keepUserFocus, listenAgentPresses, onInputHeld } from "./agent-press-focus";
import { isPageFailure } from "./browser-error";
import { reportWebviewShown, scrollScript } from "./browser-lifecycle";
import { BrowserDownloadOpener, BrowserTab, updateTab } from "./browser-model";
import type { BrowserViewModel } from "./browser-view-model";
import { isCertificateAsk } from "./client-certificate-store";
import { DownloadNavigationEvent, isDownloadNavigation } from "./download-navigation";
import { InsecurePasswordChannel, isConnectionState } from "./connection-security";
import { isHttpAuthAsk } from "./http-auth";
import { allowedWhenNavigated, panelAddress } from "./local-page";
import { isLookalikeHold } from "./lookalike";
import { isSiteAsk } from "./site-permission-store";

// Chromium's error for a request a webRequest listener cancelled: how a navigation held as a lookalike domain fails
// (#2482). A first navigation waits this long for its webview's id before it shows the usual error page.
const ErrBlockedByClient = -20;

const BlockedSettleMs = 3000;

const FirstHeldCheckMs = 1500;

// What the preload exposes for the page's connection and the lookalike warning (emain/preload.ts, #1980, #2482).
export type PageSecurityApi = {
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

export function TabWebview({
    model,
    tab,
    active,
    shown,
    offCarpet,
    partition,
}: {
    model: BrowserViewModel;
    tab: BrowserTab;
    active: boolean;
    shown: boolean;
    offCarpet: boolean;
    // The in-memory session of a private or discreet panel (#2727), which Electron main named. A partition cannot change
    // once the webview attached, so a panel that changes session mounts a webview again (the view keys it by this name).
    partition?: string;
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
            model.setState(updateTab(model.state(), tab.id, { url: e.url, ...allowedWhenNavigated(e.url) }));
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
        // A page behind HTTP authentication asks for a user name and a password (emain/moltenterm-http-auth.ts, #2726).
        const onHttpAuth = (e: any) => {
            if (!isHttpAuthAsk(e.detail)) return;
            e.preventDefault();
            model.httpAuth.add(tab.id, e.detail);
        };
        const onHttpAuthDone = (e: any) => model.httpAuth.remove(e.detail?.requestid);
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
        // A page of this tab started a download (emain/moltenterm-downloads.ts, #2945).
        const onDownloadNavigation = (e: any) => {
            if (!isDownloadNavigation(e.detail)) return;
            let committed = "";
            try {
                committed = webview.getURL();
            } catch {}
            model.noteDownloadNavigation(tab.id, committed, e.detail.urls);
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
                        ...allowedWhenNavigated(url),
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
        webview.addEventListener("moltenterm-http-auth", onHttpAuth);
        window.addEventListener("moltenterm-http-auth-done", onHttpAuthDone);
        webview.addEventListener("moltenterm-connection", onConnection);
        webview.addEventListener("moltenterm-lookalike-held", onLookalikeHeld);
        webview.addEventListener("did-start-navigation", onStartNavigation);
        webview.addEventListener(DownloadNavigationEvent, onDownloadNavigation);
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
            webview.removeEventListener("moltenterm-http-auth", onHttpAuth);
            window.removeEventListener("moltenterm-http-auth-done", onHttpAuthDone);
            webview.removeEventListener("moltenterm-connection", onConnection);
            webview.removeEventListener("moltenterm-lookalike-held", onLookalikeHeld);
            webview.removeEventListener("did-start-navigation", onStartNavigation);
            webview.removeEventListener(DownloadNavigationEvent, onDownloadNavigation);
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
            partition={partition || undefined}
            src={panelAddress(initialUrl)}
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
