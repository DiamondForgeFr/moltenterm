// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { contextBridge, ipcRenderer, Rectangle, webUtils, WebviewTag } from "electron";
// MOLTENTERM-PATCH (#2221): the channels of Brokk's kind colleague
import {
    ColleagueFactsChannel,
    ColleagueInputChannel,
    ColleagueMomentsChannel,
    ColleagueSeenChannel,
    ColleagueShownChannel,
    ColleagueStartChannel,
    ColleagueStopChannel,
} from "./moltenterm-colleague-ipc";
// MOLTENTERM-PATCH (#849, #973): every sendSync is timed, and the page answers Electron main's heartbeat
import {
    HangCopyChannel,
    HangDiagnosticsChannel,
    HangPingChannel,
    HangPongChannel,
    ShowLogChannel,
    timedSendSync,
    WindowHangChannel,
    WindowReloadedChannel,
} from "./moltenterm-hang-ipc";
import { untaggedWebviewsAt } from "./moltenterm-download-navigation"; // MOLTENTERM-PATCH (#2945)
import { SlowSyncIpcMs } from "./moltenterm-hang-model";
// MOLTENTERM-PATCH (#2335): the log files' size and clear, and the note past the high mark
import { LogsClearChannel, LogsHighChannel, LogsInfoChannel, LogsListenChannel } from "./moltenterm-logs-ipc";
import { PictureChannel } from "./moltenterm-switch-picture"; // MOLTENTERM-PATCH (#2375)
import { receivePicture } from "./moltenterm-switch-picture-receive"; // MOLTENTERM-PATCH (#2375)
import { webBlockWebviewSelector } from "./moltenterm-webselector-policy"; // MOLTENTERM-PATCH (#1961)

function sendSync(channel: string, ...args: any[]): any {
    return timedSendSync(ipcRenderer, SlowSyncIpcMs, () => performance.now(), channel, ...args);
}

// Answered on the page's own thread: a page stuck in a long task answers late, which is what Electron main measures.
ipcRenderer.on(HangPingChannel, (_event, seq: number) => ipcRenderer.send(HangPongChannel, seq));

// MOLTENTERM-PATCH (#2375): the picture of a switch arrives as bytes, becomes a blob URL on the page's root, and the
// scripts main runs read it (emain/moltenterm-switch-picture-receive.ts)
ipcRenderer.on(PictureChannel, (_event, mime: unknown, bytes: unknown) =>
    receivePicture(document.documentElement, mime, bytes)
);

// update type in custom.d.ts (ElectronApi type)
contextBridge.exposeInMainWorld("api", {
    getAuthKey: () => sendSync("get-auth-key"),
    // MOLTENTERM-PATCH (#808): revisioned read-only accessibility state.
    getAccessibilitySupport: () => sendSync("moltenterm:get-accessibility-support"),
    onAccessibilitySupportChange: (callback) => {
        const listener = (_event, snapshot) => callback(snapshot);
        ipcRenderer.on("moltenterm:accessibility-support-changed", listener);
        return () => ipcRenderer.removeListener("moltenterm:accessibility-support-changed", listener);
    },
    getIsDev: () => sendSync("get-is-dev"),
    getPlatform: () => sendSync("get-platform"),
    getCursorPoint: () => sendSync("get-cursor-point"),
    getUserName: () => sendSync("get-user-name"),
    getHostName: () => sendSync("get-host-name"),
    getDataDir: () => sendSync("get-data-dir"),
    getConfigDir: () => sendSync("get-config-dir"),
    getHomeDir: () => sendSync("get-home-dir"),
    getAboutModalDetails: () => sendSync("get-about-modal-details"),
    getWebviewPreload: () => sendSync("get-webview-preload"),
    getZoomFactor: () => sendSync("get-zoom-factor"),
    openNewWindow: () => ipcRenderer.send("open-new-window"),
    showWorkspaceAppMenu: (workspaceId) => ipcRenderer.send("workspace-appmenu-show", workspaceId),
    showBuilderAppMenu: (builderId) => ipcRenderer.send("builder-appmenu-show", builderId),
    // MOLTENTERM-PATCH (#371): correlate native dismissal and capture owned edit targets before focus moves.
    showContextMenu: (workspaceId, menu, token, target) =>
        ipcRenderer.send("contextmenu-show", workspaceId, menu, token, target),
    revokeContextMenuTarget: (token) => ipcRenderer.send("moltenterm-contextmenu-revoke", token),
    captureContextMenuTarget: (guestId) => sendSync("moltenterm-contextmenu-capture", guestId),
    executeContextMenuRole: (token, role) => ipcRenderer.send("moltenterm-contextmenu-role", token, role),
    saveContextMenuImage: (token) => ipcRenderer.send("moltenterm-contextmenu-save-image", token),
    setContextMenuGuest: (guestId, active) => ipcRenderer.send("moltenterm-contextmenu-guest", guestId, active),
    onGuestContextMenu: (callback) => {
        const listener = (_event, menu) => callback(menu);
        ipcRenderer.on("moltenterm-contextmenu-guest-show", listener);
        return () => ipcRenderer.removeListener("moltenterm-contextmenu-guest-show", listener);
    },
    onContextMenuClick: (callback: (id: string | null, token?: string) => void) =>
        ipcRenderer.on("contextmenu-click", (_event, id: string | null, token?: string) => callback(id, token)),
    downloadFile: (filePath) => ipcRenderer.send("download", { filePath }),
    openExternal: (url) => {
        if (url && typeof url === "string") {
            ipcRenderer.send("open-external", url);
        } else {
            console.error("Invalid URL passed to openExternal:", url);
        }
    },
    getEnv: (varName) => sendSync("get-env", varName),
    onFullScreenChange: (callback) =>
        ipcRenderer.on("fullscreen-change", (_event, isFullScreen) => callback(isFullScreen)),
    onZoomFactorChange: (callback) =>
        ipcRenderer.on("zoom-factor-change", (_event, zoomFactor) => callback(zoomFactor)),
    onUpdaterStatusChange: (callback) => ipcRenderer.on("app-update-status", (_event, status) => callback(status)),
    getUpdaterStatus: () => sendSync("get-app-update-status"),
    getUpdaterChannel: () => sendSync("get-updater-channel"),
    installAppUpdate: () => ipcRenderer.send("install-app-update"),
    onMenuItemAbout: (callback) => ipcRenderer.on("menu-item-about", callback),
    updateWindowControlsOverlay: (rect) => ipcRenderer.send("update-window-controls-overlay", rect),
    // MOLTENTERM-PATCH (#1722): a key sent back from a page carries the page's webContents id
    onReinjectKey: (callback) =>
        ipcRenderer.on("reinject-key", (_event, waveEvent, guestId) => callback(waveEvent, guestId)),
    setWebviewFocus: (focused: number) => ipcRenderer.send("webview-focus", focused),
    registerGlobalWebviewKeys: (keys) => ipcRenderer.send("register-global-webview-keys", keys),
    onControlShiftStateUpdate: (callback) =>
        ipcRenderer.on("control-shift-state-update", (_event, state) => callback(state)),
    // MOLTENTERM-PATCH (#1242): a focused web page's modifier keys, chords and Escape, for the shortcut overlay
    onMoltentermKeyNotice: (callback: (waveEvent: WaveKeyboardEvent) => void) =>
        ipcRenderer.on("moltenterm-key-notice", (_event, waveEvent) => callback(waveEvent)),
    createWorkspace: () => ipcRenderer.send("create-workspace"),
    switchWorkspace: (workspaceId) => ipcRenderer.send("switch-workspace", workspaceId),
    deleteWorkspace: (workspaceId) => ipcRenderer.send("delete-workspace", workspaceId),
    resetWorkspace: (workspaceId) => ipcRenderer.send("reset-workspace", workspaceId), // MOLTENTERM-PATCH (#222)
    undoWorkspace: (undoId, workspaceId) => ipcRenderer.send("undo-workspace", undoId, workspaceId), // MOLTENTERM-PATCH (#1324)
    setActiveTab: (tabId) => ipcRenderer.send("set-active-tab", tabId),
    createTab: (blockDef?: BlockDef) => ipcRenderer.send("create-tab", blockDef ? { blockdef: blockDef } : undefined), // MOLTENTERM-PATCH (#1232): a new view may start with a given block
    closeTab: (workspaceId, tabId, confirmClose) => ipcRenderer.invoke("close-tab", workspaceId, tabId, confirmClose),
    setWindowInitStatus: (status) => ipcRenderer.send("set-window-init-status", status),
    onWaveInit: (callback) => ipcRenderer.on("wave-init", (_event, initOpts) => callback(initOpts)),
    onBuilderInit: (callback) => ipcRenderer.on("builder-init", (_event, initOpts) => callback(initOpts)),
    sendLog: (log) => ipcRenderer.send("fe-log", log),
    onQuicklook: (filePath: string) => ipcRenderer.send("quicklook", filePath),
    openNativePath: (filePath: string) => ipcRenderer.send("open-native-path", filePath),
    revealNativePath: (filePath: string) => ipcRenderer.send("reveal-native-path", filePath), // MOLTENTERM-PATCH (#1575)
    copyFileToClipboard: (filePath: string) => ipcRenderer.invoke("moltenterm-copy-file", filePath), // MOLTENTERM-PATCH (#2115): emain/moltenterm-file-clipboard.ts
    trashItem: (filePath: string) => ipcRenderer.invoke("moltenterm-trash-item", filePath), // MOLTENTERM-PATCH (#2899): emain/moltenterm-file-trash.ts
    copyFilesToClipboard: (filePaths: string[]) => ipcRenderer.invoke("moltenterm-copy-files", filePaths), // MOLTENTERM-PATCH (#2899): emain/moltenterm-file-clipboard.ts
    readClipboardFiles: () => ipcRenderer.invoke("moltenterm-read-clipboard-files"), // MOLTENTERM-PATCH (#2899): emain/moltenterm-file-clipboard.ts
    openThirdPartyNotices: () => ipcRenderer.invoke("moltenterm-open-third-party-notices"), // MOLTENTERM-PATCH (#2126)
    openWorkspaceWindow: (workspaceId: string) => ipcRenderer.invoke("moltenterm-open-workspace-window", workspaceId), // MOLTENTERM-PATCH (#2476): emain/moltenterm-contexts-ipc.ts
    captureScreenshot: (rect: Rectangle, opts?: { width?: number; flatSkipTop?: number }) =>
        ipcRenderer.invoke("capture-screenshot", rect, opts), // MOLTENTERM-PATCH (#1545, #1814): optional thumbnail width, flat-frame check
    captureBitmap: (rect: Rectangle) => ipcRenderer.invoke("capture-screenshot", rect, { bitmap: true }), // MOLTENTERM-PATCH (#2843): the raw pixels of the sidebar snapshot, of a hidden view too
    setKeyboardChordMode: () => ipcRenderer.send("set-keyboard-chord-mode"),
    clearWebviewStorage: (webContentsId: number) => ipcRenderer.invoke("clear-webview-storage", webContentsId),
    setWaveAIOpen: (isOpen: boolean) => ipcRenderer.send("set-waveai-open", isOpen),
    // MOLTENTERM-PATCH (#1216, #1279, #1293): the window buttons show with the sidebar, on the window row's centre line or inside the floating panel (DS-SHELL-127)
    setWindowButtons: (state: { visible: boolean; zoom: number; peekGap?: number } | null) =>
        ipcRenderer.send("moltenterm-window-buttons", state),
    // MOLTENTERM-PATCH (#1281): the workspace's look, see-through and blur (emain/moltenterm-window-look.ts)
    setWindowLook: (look: { translucent: boolean; blur: boolean; reducedMotion?: boolean }) =>
        ipcRenderer.send("moltenterm-window-look", look), // MOLTENTERM-PATCH (#2390): with the page's reduced-motion rule
    getWindowLookSupport: () => ipcRenderer.invoke("moltenterm-window-look-support"),
    closeBuilderWindow: () => ipcRenderer.send("close-builder-window"),
    incrementTermCommands: (opts?: { isRemote?: boolean; isWsl?: boolean; isDurable?: boolean }) =>
        ipcRenderer.send("increment-term-commands", opts),
    nativePaste: () => ipcRenderer.send("native-paste"),
    openBuilder: (appId?: string) => ipcRenderer.send("open-builder", appId),
    setBuilderWindowAppId: (appId: string) => ipcRenderer.send("set-builder-window-appid", appId),
    doRefresh: () => ipcRenderer.send("do-refresh"),
    getPathForFile: (file: File): string => webUtils.getPathForFile(file),
    saveTextFile: (fileName: string, content: string) => ipcRenderer.invoke("save-text-file", fileName, content),
    setIsActive: () => ipcRenderer.invoke("set-is-active"),
    // MOLTENTERM-PATCH (#30): native pickers of the Moltenterm shell (emain/moltenterm-dialogs.ts)
    moltentermChoosePath: (opts: any) => ipcRenderer.invoke("moltenterm-choose-path", opts),
    // MOLTENTERM-PATCH (#64): gold updates (emain/moltenterm-update.ts)
    moltentermUpdateCheck: (ownBuildId: number) => ipcRenderer.invoke("moltenterm-update-check", ownBuildId),
    moltentermUpdateApply: (buildId: number, when: string) =>
        ipcRenderer.invoke("moltenterm-update-apply", buildId, when),
    moltentermUpdateLast: () => ipcRenderer.invoke("moltenterm-update-last"),
    // MOLTENTERM-PATCH (#188, #1806): newer releases on GitHub (emain/moltenterm-release-feed.ts); the mode is due, now or read
    moltentermReleaseCheck: (mode?: string) => ipcRenderer.invoke("moltenterm-release-check", mode),
    // MOLTENTERM-PATCH (#1860): the in-app update of a release (emain/moltenterm-release-install.ts)
    moltentermReleaseInstallState: () => ipcRenderer.invoke("moltenterm-release-install-state"),
    moltentermReleaseInstallStart: (tag: string) => ipcRenderer.invoke("moltenterm-release-install-start", tag),
    moltentermReleaseInstallApply: (when: string) => ipcRenderer.invoke("moltenterm-release-install-apply", when),
    moltentermReleaseInstallReveal: () => ipcRenderer.invoke("moltenterm-release-install-reveal"),
    moltentermReleaseInstallLast: () => ipcRenderer.invoke("moltenterm-release-install-last"),
    // MOLTENTERM-PATCH (#2163): Cancel of the update's download, from Settings › About or Brokk's Downloads
    moltentermReleaseInstallCancel: () => ipcRenderer.invoke("moltenterm-release-install-cancel"),
    onMoltentermReleaseInstall: (callback: (state: any) => void) => {
        const listener = (_event, state: any) => callback(state);
        ipcRenderer.on("moltenterm-release-install-event", listener);
        return () => ipcRenderer.removeListener("moltenterm-release-install-event", listener);
    },
    // MOLTENTERM-PATCH (#300): a browser panel tab's webview, for the agents' DevTools controller (emain/moltenterm-browseragent.ts)
    moltentermRegisterWebview: (
        blockId: string,
        browserTabId: string,
        webContentsId: number,
        tabId?: string,
        workspaceId?: string,
        downloadOpener?: { blockId: string; browserTabId: string }
    ) =>
        ipcRenderer.send(
            "moltenterm-webview-registered",
            blockId,
            browserTabId,
            webContentsId,
            tabId,
            workspaceId,
            downloadOpener
        ),
    // MOLTENTERM-PATCH (#2310): a web page panel's docked developer tools and site data (emain/moltenterm-browser-inspector.ts)
    moltentermInspectorOpen: (pageId: number, place: unknown, point: unknown) =>
        ipcRenderer.invoke("moltenterm-inspector-open", pageId, place, point),
    moltentermInspectorPlace: (pageId: number, place: unknown) =>
        ipcRenderer.send("moltenterm-inspector-place", pageId, place),
    moltentermInspectorClose: (pageId: number) => ipcRenderer.invoke("moltenterm-inspector-close", pageId),
    moltentermInspectorWindow: (pageId: number) => ipcRenderer.invoke("moltenterm-inspector-window", pageId),
    onMoltentermInspectorGone: (callback: (pageId: number) => void) => {
        const listener = (_event, pageId: number) => callback(pageId);
        ipcRenderer.on("moltenterm-inspector-gone", listener);
        return () => ipcRenderer.removeListener("moltenterm-inspector-gone", listener);
    },
    moltentermBrowserClearData: (pageId: number, kind: string, origin?: string) =>
        ipcRenderer.invoke("moltenterm-browser-clear-data", pageId, kind, origin),
    // MOLTENTERM-PATCH (#971): an agent's click is about to reach a webview, which must not take the window's focus
    onMoltentermAgentPress: (callback: (webContentsId: number, pressing: boolean) => void) => {
        const listener = (_event, webContentsId: number, pressing: boolean) => callback(webContentsId, pressing);
        ipcRenderer.on("moltenterm-agent-press", listener);
        return () => ipcRenderer.removeListener("moltenterm-agent-press", listener);
    },
    // MOLTENTERM-PATCH (#971): the user's click or key in a page an agent drives was held back
    onMoltentermAgentInputHeld: (callback: (webContentsId: number) => void) => {
        const listener = (_event, webContentsId: number) => callback(webContentsId);
        ipcRenderer.on("moltenterm-agent-input-held", listener);
        return () => ipcRenderer.removeListener("moltenterm-agent-input-held", listener);
    },
    // MOLTENTERM-PATCH (#663): the user's answer to a page's permission question (emain/moltenterm-site-permissions.ts)
    moltentermSitePermissionAnswer: (requestId: string, decision: string) =>
        ipcRenderer.send("moltenterm-site-permission-answer", requestId, decision),
    // MOLTENTERM-PATCH (#1979): the user's pick of a client certificate for a site (emain/moltenterm-client-certificates.ts)
    moltentermClientCertificateAnswer: (requestId: string, decision: string, fingerprint?: string) =>
        ipcRenderer.send("moltenterm-client-certificate-answer", requestId, decision, fingerprint),
    // MOLTENTERM-PATCH (#2726): the developer's sign-in to a page behind HTTP authentication (emain/moltenterm-http-auth.ts)
    moltentermHttpAuthAnswer: (requestId: string, decision: string, username?: string, password?: string) =>
        ipcRenderer.send("moltenterm-http-auth-answer", requestId, decision, username, password),
    // MOLTENTERM-PATCH (#2727): the in-memory session of a private page's panel (emain/moltenterm-private-sessions.ts)
    moltentermPrivateSession: (blockId: string, request: unknown) =>
        ipcRenderer.invoke("moltenterm-private-session", blockId, request),
    // a page that turns private or discreet, or back to normal, and what it asks to erase of its traces
    moltentermPrivateConvert: (blockId: string, request: unknown) =>
        ipcRenderer.invoke("moltenterm-private-convert", blockId, request),
    moltentermPrivateErase: (blockId: string, request: unknown) =>
        ipcRenderer.invoke("moltenterm-private-erase", blockId, request),
    // MOLTENTERM-PATCH (#1980): the connection state main keeps for a page (emain/moltenterm-connection.ts)
    moltentermConnectionGet: (webContentsId: number) => ipcRenderer.invoke("moltenterm-connection-get", webContentsId),
    // MOLTENTERM-PATCH (#2482): the lookalike warning (emain/moltenterm-lookalike.ts): the addresses the window knows, the
    // navigation held for a page, and the user's Continue
    moltentermLookalikeKnown: (bookmarks: string[], pinned: string[]) =>
        ipcRenderer.send("moltenterm-lookalike-known", bookmarks, pinned),
    moltentermLookalikeHeld: (webContentsId: number) => ipcRenderer.invoke("moltenterm-lookalike-held", webContentsId),
    moltentermLookalikeContinue: (webContentsId: number) =>
        ipcRenderer.send("moltenterm-lookalike-continue", webContentsId),
    // MOLTENTERM-PATCH (#161): the app menu's Getting Started (emain/moltenterm-onboarding.ts)
    onMoltentermGettingStarted: (callback: () => void) =>
        ipcRenderer.on("moltenterm-getting-started", () => callback()),
    // MOLTENTERM-PATCH (#1350): the app menu's View and Help items (emain/moltenterm-view-menu.ts)
    onMoltentermAppMenuCommand: (callback: (command: string) => void) =>
        ipcRenderer.on("moltenterm-app-menu-command", (_event, command) => callback(command)),
    // MOLTENTERM-PATCH (#2176): a web page this tab's interface opened by itself (emain/moltenterm-external-links.ts)
    onMoltentermOpenLink: (callback: (url: string) => void) =>
        ipcRenderer.on("moltenterm-open-link", (_event, url) => callback(url)),
    // MOLTENTERM-PATCH (#1325): the app menu's Settings… (emain/moltenterm-app-menu.ts)
    onMoltentermOpenSettings: (callback: () => void) => ipcRenderer.on("moltenterm-open-settings", () => callback()),
    // MOLTENTERM-PATCH (#294, #743): the app menu's Edit Workspace…, or a workspace just created (emain/moltenterm-workspace-menu.ts)
    onMoltentermEditWorkspace: (callback: (workspaceId?: string) => void) =>
        ipcRenderer.on("moltenterm-edit-workspace", (_event, workspaceId) => callback(workspaceId)),
    // MOLTENTERM-PATCH (#490): Electron main asks what a window close, a quit or a workspace delete would stop
    // (emain/moltenterm-busy-close.ts, frontend/moltenterm-shell/busy-close-main.ts)
    onMoltentermBusyAsk: (callback: (request: any) => void) =>
        ipcRenderer.on("moltenterm-busy-ask", (_event, request) => callback(request)),
    moltentermBusyReply: (reply: any) => ipcRenderer.send("moltenterm-busy-reply", reply),
    // MOLTENTERM-PATCH (#450): the window's pending state, drawn by the view on screen (emain/moltenterm-view-pending.ts)
    onMoltentermViewPending: (callback: (state: any) => void) =>
        ipcRenderer.on("moltenterm-view-pending", (_event, state) => callback(state)),
    moltentermViewPendingAction: (action: string) => ipcRenderer.send("moltenterm-view-pending-action", action),
    // MOLTENTERM-PATCH (#2375): a hover, a focus or a press on a workspace's dot prepares its switch picture
    moltentermSwitchIntent: (target: { workspaceId?: string; tabId?: string }) =>
        ipcRenderer.send("moltenterm-switch-intent", target),
    // MOLTENTERM-PATCH (#455): the window's focus, minimised and shown state for the tab activity model
    // (emain/moltenterm-tab-activity.ts)
    moltentermGetWindowActivity: () => sendSync("moltenterm-window-activity-get"),
    onMoltentermWindowActivity: (callback) =>
        ipcRenderer.on("moltenterm-window-activity", (_event, activity) => callback(activity)),
    // MOLTENTERM-PATCH (#1083): the screen the window is on, for the 360 view's threshold (emain/moltenterm-screen.ts)
    moltentermGetScreen: () => sendSync("moltenterm-screen-get"),
    onMoltentermScreen: (callback) => ipcRenderer.on("moltenterm-screen", (_event, info) => callback(info)),
    // MOLTENTERM-PATCH (#1958): this computer's idle time, so Brokk sleeps while you are away (emain/moltenterm-system-idle.ts)
    moltentermGetSystemIdleSec: () => ipcRenderer.invoke("moltenterm-system-idle-get"),
    // MOLTENTERM-PATCH (#2221): Brokk's kind colleague runs once for every tab and window, in Electron main
    // (emain/moltenterm-colleague.ts); the page tells it what the developer does and shows the moments it raises
    moltentermBrokkStart: (facts: any) => ipcRenderer.invoke(ColleagueStartChannel, facts),
    moltentermBrokkStop: () => ipcRenderer.send(ColleagueStopChannel),
    moltentermBrokkFacts: (facts: any) => ipcRenderer.send(ColleagueFactsChannel, facts),
    moltentermBrokkInput: (facts: any) => ipcRenderer.send(ColleagueInputChannel, facts),
    moltentermBrokkShown: (id: string) => sendSync(ColleagueShownChannel, id),
    moltentermBrokkSeen: (id: string) => ipcRenderer.send(ColleagueSeenChannel, id),
    onMoltentermBrokkMoments: (callback: (update: any) => void) => {
        const listener = (_event, update) => callback(update);
        ipcRenderer.on(ColleagueMomentsChannel, listener);
        return () => ipcRenderer.removeListener(ColleagueMomentsChannel, listener);
    },
    // MOLTENTERM-PATCH (#459, #618): hidden browser pages frozen and discarded (emain/moltenterm-webview-lifecycle.ts)
    moltentermWebviewShown: (
        blockId: string,
        browserTabId: string,
        webContentsId: number,
        shown: boolean,
        offCarpet?: boolean
    ) => ipcRenderer.send("moltenterm-webview-shown", blockId, browserTabId, webContentsId, shown, offCarpet === true),
    onMoltentermWebviewDiscard: (
        callback: (blockId: string, browserTabId: string, webContentsId: number, scroll: any) => void
    ) => {
        const listener = (_event, blockId, browserTabId, webContentsId, scroll) =>
            callback(blockId, browserTabId, webContentsId, scroll);
        ipcRenderer.on("moltenterm-webview-discard", listener);
        return () => ipcRenderer.removeListener("moltenterm-webview-discard", listener);
    },
    // MOLTENTERM-PATCH (#623): the OS preferred languages (app.getPreferredSystemLanguages) and the renderer's resolved
    // interface language, for the app menu and dialogs (emain/moltenterm-i18n.ts)
    moltentermSystemLanguages: () => sendSync("moltenterm-system-languages"),
    moltentermSetLocale: (locale: string) => ipcRenderer.send("moltenterm-set-locale", locale),
    // MOLTENTERM-PATCH (#624): the language packs' dictionaries, so the app menu and dialogs speak a pack's language
    moltentermSetLanguagePacks: (packs: any[]) => ipcRenderer.send("moltenterm-set-language-packs", packs),
    // MOLTENTERM-PATCH (#605): a system notification while no window is in front (emain/moltenterm-system-notify.ts)
    moltentermSystemNotify: (req: any) => ipcRenderer.invoke("moltenterm-system-notify", req),
    moltentermSystemNotifyClose: (id: string) => ipcRenderer.send("moltenterm-system-notify-close", id),
    // MOLTENTERM-PATCH (#2246): the brainstorm mode holds the system notifications while it is on (FR-BOSS-010 AC3)
    moltentermSystemNotifyHold: (held: boolean) => ipcRenderer.send("moltenterm-system-notify-hold", held === true),
    onMoltentermSystemNotifyClick: (callback: (id: string) => void) => {
        const listener = (_event, id) => callback(id);
        ipcRenderer.on("moltenterm-system-notify-click", listener);
        return () => ipcRenderer.removeListener("moltenterm-system-notify-click", listener);
    },
    // MOLTENTERM-PATCH (#1814): the 360 carpet's thumbnails kept on disk (emain/moltenterm-carpet-thumbs.ts)
    moltentermCarpetThumbPut: (req: any) => ipcRenderer.invoke("moltenterm-carpet-thumb-put", req),
    moltentermCarpetThumbRead: (items: any[]) => ipcRenderer.invoke("moltenterm-carpet-thumb-read", items),
    moltentermCarpetThumbRemove: (keys: string[]) => ipcRenderer.invoke("moltenterm-carpet-thumb-remove", keys),
    // MOLTENTERM-PATCH (#1962): the sites' icons kept per origin on disk (emain/moltenterm-favicons.ts)
    moltentermFaviconRead: (origins: string[]) => ipcRenderer.invoke("moltenterm-favicon-read", origins),
    moltentermFaviconMeasured: (origin: string, dark: boolean) =>
        ipcRenderer.invoke("moltenterm-favicon-measured", origin, dark),
    moltentermFaviconCapture: (webContentsId: number) =>
        ipcRenderer.invoke("moltenterm-favicon-capture", webContentsId),
    onMoltentermFaviconChanged: (callback: (change: any) => void) => {
        const listener = (_event, change) => callback(change);
        ipcRenderer.on("moltenterm-favicon-changed", listener);
        return () => ipcRenderer.removeListener("moltenterm-favicon-changed", listener);
    },
    onMoltentermFaviconsCleared: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("moltenterm-favicons-cleared", listener);
        return () => ipcRenderer.removeListener("moltenterm-favicons-cleared", listener);
    },
    // MOLTENTERM-PATCH (#1992): the downloads of the web pages, tracked by Electron main (emain/moltenterm-downloads.ts)
    moltentermDownloadsList: () => ipcRenderer.invoke("moltenterm-downloads-list"),
    moltentermDownloadsAct: (request: any) => ipcRenderer.invoke("moltenterm-downloads-act", request),
    moltentermDownloadsClear: () => ipcRenderer.invoke("moltenterm-downloads-clear"),
    moltentermDownloadsCheck: () => ipcRenderer.invoke("moltenterm-downloads-check"),
    onMoltentermDownloadsChanged: (callback: (snapshot: any) => void) => {
        const listener = (_event, snapshot) => callback(snapshot);
        ipcRenderer.on("moltenterm-downloads-changed", listener);
        return () => ipcRenderer.removeListener("moltenterm-downloads-changed", listener);
    },
    onMoltentermDownloadsNotify: (callback: (notice: any) => void) => {
        const listener = (_event, notice) => callback(notice);
        ipcRenderer.on("moltenterm-downloads-notify", listener);
        return () => ipcRenderer.removeListener("moltenterm-downloads-notify", listener);
    },
    // MOLTENTERM-PATCH (#849): the window did not answer for a while, and what Electron main recorded about it
    // (emain/moltenterm-hang-watch.ts)
    onMoltentermWindowHang: (callback: (hang: any) => void) => {
        const listener = (_event, hang) => callback(hang);
        ipcRenderer.on(WindowHangChannel, listener);
        return () => ipcRenderer.removeListener(WindowHangChannel, listener);
    },
    moltentermHangDiagnostics: () => ipcRenderer.invoke(HangDiagnosticsChannel),
    moltentermHangCopy: (text: string) => ipcRenderer.invoke(HangCopyChannel, text),
    // MOLTENTERM-PATCH (#973): the window was reloaded after its renderer was lost, and the log that says why
    // (emain/moltenterm-renderer-gone.ts)
    onMoltentermWindowReloaded: (callback: (notice: any) => void) => {
        const listener = (_event, notice) => callback(notice);
        ipcRenderer.on(WindowReloadedChannel, listener);
        return () => ipcRenderer.removeListener(WindowReloadedChannel, listener);
    },
    moltentermShowLog: () => ipcRenderer.invoke(ShowLogChannel),
    // MOLTENTERM-PATCH (#2335): the log files weigh this much, clear them, and tell me when they pass the high mark
    // (emain/moltenterm-logs.ts)
    moltentermLogsInfo: () => ipcRenderer.invoke(LogsInfoChannel),
    moltentermLogsClear: () => ipcRenderer.invoke(LogsClearChannel),
    moltentermLogsListen: () => ipcRenderer.invoke(LogsListenChannel),
    onMoltentermLogsHigh: (callback: (edge: any) => void) => {
        const listener = (_event, edge) => callback(edge);
        ipcRenderer.on(LogsHighChannel, listener);
        return () => ipcRenderer.removeListener(LogsHighChannel, listener);
    },
});

// Custom event for "new-window"
ipcRenderer.on("webview-new-window", (e, webContentsId, details) => {
    const event = new CustomEvent("new-window", { detail: details });
    // MOLTENTERM-PATCH (#50): the webview the window comes from, not the page's first one (browser tabs, two web panels)
    const source = document.querySelector(`webview[data-webcontentsid="${webContentsId}"]`) as HTMLElement;
    const target = source ?? document.getElementById("webview");
    target?.dispatchEvent(event);
});

// MOLTENTERM-PATCH (#207): a sign-in popup hit a provider refusal (emain/moltenterm-popups.ts); the webview that opened
// it shows the refusal bar.
ipcRenderer.on("moltenterm-signin-refused", (e, webContentsId, refusal) => {
    const source = document.querySelector(`webview[data-webcontentsid="${webContentsId}"]`) as HTMLElement;
    source?.dispatchEvent(new CustomEvent("moltenterm-signin-refused", { detail: refusal }));
});

// MOLTENTERM-PATCH (#663): a page of the browser panel asks for the camera, the microphone, the location or
// notifications (emain/moltenterm-site-permissions.ts). The panel tab's webview shows the question; a webview no panel
// handles (a Wave web block) refuses at once.
function webviewByContentsId(webContentsId: number): HTMLElement {
    const tagged = document.querySelector(`webview[data-webcontentsid="${webContentsId}"]`) as HTMLElement;
    if (tagged != null) {
        return tagged;
    }
    for (const el of Array.from(document.querySelectorAll("webview"))) {
        try {
            if ((el as WebviewTag).getWebContentsId() === webContentsId) {
                return el as HTMLElement;
            }
        } catch {
            // not attached yet
        }
    }
    return null;
}
ipcRenderer.on("moltenterm-site-permission-ask", (e, requestId, webContentsId, site, kinds) => {
    const source = webviewByContentsId(webContentsId);
    const event = new CustomEvent("moltenterm-site-permission", {
        detail: { requestid: requestId, site, kinds },
        cancelable: true,
    });
    const handled = source != null && !source.dispatchEvent(event);
    if (!handled) {
        ipcRenderer.send("moltenterm-site-permission-answer", requestId, "dismiss");
    }
});
ipcRenderer.on("moltenterm-site-permission-done", (e, requestId) => {
    window.dispatchEvent(new CustomEvent("moltenterm-site-permission-done", { detail: { requestid: requestId } }));
});

// MOLTENTERM-PATCH (#1979): a site asks for a client certificate (emain/moltenterm-client-certificates.ts). Same path as
// the permission question: the panel tab's webview shows it, a webview no panel handles goes without a certificate.
ipcRenderer.on("moltenterm-client-certificate-ask", (e, requestId, webContentsId, site, certificates) => {
    const source = webviewByContentsId(webContentsId);
    const event = new CustomEvent("moltenterm-client-certificate", {
        detail: { requestid: requestId, site, certificates },
        cancelable: true,
    });
    const handled = source != null && !source.dispatchEvent(event);
    if (!handled) {
        ipcRenderer.send("moltenterm-client-certificate-answer", requestId, "dismiss");
    }
});
ipcRenderer.on("moltenterm-client-certificate-done", (e, requestId) => {
    window.dispatchEvent(
        new CustomEvent("moltenterm-client-certificate-done", { detail: { requestid: requestId } })
    );
});

// MOLTENTERM-PATCH (#2726): a page asks for a user name and a password (emain/moltenterm-http-auth.ts). Same path as the
// certificate question: the panel tab's webview shows the dialog, a webview no panel handles cancels the request.
ipcRenderer.on("moltenterm-http-auth-ask", (e, requestId, webContentsId, ask) => {
    const source = webviewByContentsId(webContentsId);
    const event = new CustomEvent("moltenterm-http-auth", {
        detail: ask,
        cancelable: true,
    });
    const handled = source != null && !source.dispatchEvent(event);
    if (!handled) {
        ipcRenderer.send("moltenterm-http-auth-answer", requestId, "dismiss");
    }
});
ipcRenderer.on("moltenterm-http-auth-done", (e, requestId) => {
    window.dispatchEvent(new CustomEvent("moltenterm-http-auth-done", { detail: { requestid: requestId } }));
});

// MOLTENTERM-PATCH (#2482): a navigation of a page was held as a lookalike domain (emain/moltenterm-lookalike.ts); the
// panel tab's webview shows the warning.
ipcRenderer.on("moltenterm-lookalike-held-event", (e, webContentsId, hold) => {
    webviewByContentsId(webContentsId)?.dispatchEvent(new CustomEvent("moltenterm-lookalike-held", { detail: hold }));
});

// MOLTENTERM-PATCH (#1980): how a page is served changed (emain/moltenterm-connection.ts); the panel tab's webview shows it.
ipcRenderer.on("moltenterm-connection-state", (e, webContentsId, state) => {
    webviewByContentsId(webContentsId)?.dispatchEvent(new CustomEvent("moltenterm-connection", { detail: state }));
});

// MOLTENTERM-PATCH (#2945): a page started a download (emain/moltenterm-downloads.ts); the panel tab's webview never keeps
// the download's address as its page. A page whose first navigation is the download never reaches dom-ready, which tags
// the webview with its id: an untagged webview created with one of the download's addresses as its src hears it then,
// and its tab compares the address with its own.
ipcRenderer.on("moltenterm-download-navigation-event", (e, webContentsId, navigation) => {
    const found = webviewByContentsId(webContentsId);
    const targets =
        found != null
            ? [found]
            : untaggedWebviewsAt(Array.from(document.querySelectorAll("webview")) as HTMLElement[], navigation?.urls);
    for (const el of targets) {
        el.dispatchEvent(new CustomEvent("moltenterm-download-navigation", { detail: navigation }));
    }
});

ipcRenderer.on("webcontentsid-from-blockid", (e, blockId, responseCh) => {
    // MOLTENTERM-PATCH (#1961): a Wave web block's page only, never a browser panel tab (no site approval here)
    const webviewElem: WebviewTag = document.querySelector(webBlockWebviewSelector(blockId));
    const wcId = webviewElem?.dataset?.webcontentsid;
    ipcRenderer.send(responseCh, wcId);
});
