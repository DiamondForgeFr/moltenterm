// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { RpcApi } from "@/app/store/wshclientapi";
import { adaptFromElectronKeyEvent, checkKeyPressed } from "@/util/keyutil";
import { CHORD_TIMEOUT } from "@/util/sharedconst";
import { Rectangle, WebContentsView } from "electron";
import { createNewWaveWindow, getWaveWindowById } from "emain/emain-window";
import path from "path";
import { getTrustedAppSession, registerTrustedAppContents } from "./authkey";
import { setWasActive } from "./emain-activity";
import { getElectronAppBasePath, isDevVite, unamePlatform } from "./emain-platform";
import {
    decreaseZoomLevel,
    handleCtrlShiftFocus,
    handleCtrlShiftState,
    increaseZoomLevel,
    resetZoomLevel,
    shFrameNavHandler,
    shNavHandler,
} from "./emain-util";
import { ElectronWshClient } from "./emain-wsh";
import { AppDocumentUrl, appRendererPreferences } from "./moltenterm-app-scheme"; // MOLTENTERM-PATCH (#2847)
import { openLinkInApp } from "./moltenterm-external-links"; // MOLTENTERM-PATCH (#663, #2176)
import { watchGuestFavicons } from "./moltenterm-favicons"; // MOLTENTERM-PATCH (#1962)
import { attachWebviewWindowOpen } from "./moltenterm-popups"; // MOLTENTERM-PATCH (#207)
import { observeConnectionGuest } from "./moltenterm-connection"; // MOLTENTERM-PATCH (#1980)
import { observeLookalikeGuest } from "./moltenterm-lookalike"; // MOLTENTERM-PATCH (#2482)
import { NewWindowWaveKey } from "./moltenterm-new-window-keys"; // MOLTENTERM-PATCH (#2727)
import { acquireViewForTab, noteTabViewDestroyed, noteTabViewDestroying } from "./moltenterm-tabview-host"; // MOLTENTERM-PATCH (#461)
import { closeEndedTabView, TabViewEndingCommand, TabViewsRoute, TellTimeoutMs } from "./moltenterm-tabview-end"; // MOLTENTERM-PATCH (#2900)
import { opaqueBackground } from "./moltenterm-theme"; // MOLTENTERM-PATCH (#1341)

function handleWindowsMenuAccelerators(
    waveEvent: WaveKeyboardEvent,
    tabView: WaveTabView,
    fullConfig: FullConfigType
): boolean {
    const waveWindow = getWaveWindowById(tabView.waveWindowId);

    // MOLTENTERM-PATCH (#2727): New Window moved from Ctrl+Shift+N, which opens a private page, to Ctrl+Shift+Alt+N (a Ctrl and Alt
    // chord is AltGr+N on keyboards that have an AltGr key)
    if (checkKeyPressed(waveEvent, NewWindowWaveKey)) {
        createNewWaveWindow();
        return true;
    }

    if (checkKeyPressed(waveEvent, "Ctrl:Shift:r")) {
        tabView.webContents.reloadIgnoringCache();
        return true;
    }

    if (checkKeyPressed(waveEvent, "Ctrl:v")) {
        const ctrlVPaste = fullConfig?.settings?.["app:ctrlvpaste"];
        const shouldPaste = ctrlVPaste ?? true;
        if (!shouldPaste) {
            return false;
        }
        tabView.webContents.paste();
        return true;
    }

    if (checkKeyPressed(waveEvent, "Ctrl:0")) {
        resetZoomLevel(tabView.webContents);
        return true;
    }

    if (checkKeyPressed(waveEvent, "Ctrl:=") || checkKeyPressed(waveEvent, "Ctrl:Shift:=")) {
        increaseZoomLevel(tabView.webContents);
        return true;
    }

    if (checkKeyPressed(waveEvent, "Ctrl:-") || checkKeyPressed(waveEvent, "Ctrl:Shift:-")) {
        decreaseZoomLevel(tabView.webContents);
        return true;
    }

    if (checkKeyPressed(waveEvent, "F11")) {
        if (waveWindow) {
            waveWindow.setFullScreen(!waveWindow.isFullScreen());
        }
        return true;
    }

    for (let i = 1; i <= 9; i++) {
        if (checkKeyPressed(waveEvent, `Alt:Ctrl:${i}`)) {
            const workspaceNum = i - 1;
            RpcApi.WorkspaceListCommand(ElectronWshClient).then((workspaceList) => {
                if (workspaceList && workspaceNum < workspaceList.length) {
                    const workspace = workspaceList[workspaceNum];
                    if (waveWindow) {
                        waveWindow.switchWorkspace(workspace.workspacedata.oid);
                    }
                }
            });
            return true;
        }
    }

    if (checkKeyPressed(waveEvent, "Alt:Shift:i")) {
        tabView.webContents.toggleDevTools();
        return true;
    }

    return false;
}

function computeBgColor(fullConfig: FullConfigType): string {
    const settings = fullConfig?.settings;
    const isTransparent = settings?.["window:transparent"] ?? false;
    // MOLTENTERM-PATCH (#1629): window:blur (on by default) no longer clears a new view: it starts opaque and the
    // workspace look clears it when it asks for see-through (moltenterm-window-look.ts), so nothing shows through first
    if (isTransparent) {
        return "#00000000";
    } else {
        return opaqueBackground(); // MOLTENTERM-PATCH (#1341): the theme's window colour, no dark flash in light
    }
}

const wcIdToWaveTabMap = new Map<number, WaveTabView>();

// MOLTENTERM-PATCH (#2900)
function tellViewEnding(tabId: string): Promise<unknown> {
    return ElectronWshClient.wshRpcCall(
        TabViewEndingCommand,
        { tabid: tabId },
        { route: TabViewsRoute, timeout: TellTimeoutMs }
    );
}

export function getWaveTabViewByWebContentsId(webContentsId: number): WaveTabView {
    if (webContentsId == null) {
        return null;
    }
    return wcIdToWaveTabMap.get(webContentsId);
}

export class WaveTabView extends WebContentsView {
    waveWindowId: string; // this will be set for any tabviews that are initialized. (unset for the hot spare)
    isActiveTab: boolean;
    isWaveAIOpen: boolean;
    private _waveTabId: string; // always set, WaveTabViews are unique per tab
    lastUsedTs: number; // ts milliseconds
    createdTs: number; // ts milliseconds
    initPromise: Promise<void>;
    initResolve: () => void;
    savedInitOpts: WaveInitOpts;
    waveReadyPromise: Promise<void>;
    waveReadyResolve: () => void;
    isInitialized: boolean = false;
    isWaveReady: boolean = false;
    isDestroyed: boolean = false;
    keyboardChordMode: boolean = false;
    resetChordModeTimeout: NodeJS.Timeout = null;

    constructor(fullConfig: FullConfigType) {
        console.log("createBareTabView");
        super({
            webPreferences: {
                session: getTrustedAppSession(),
                preload: path.join(getElectronAppBasePath(), "preload", "index.cjs"),
                webviewTag: true,
                ...appRendererPreferences(!!isDevVite), // MOLTENTERM-PATCH (#2847): the first load of the page writes its V8 code cache
            },
        });
        this.createdTs = Date.now();
        this.isWaveAIOpen = false;
        this.savedInitOpts = null;
        this.initPromise = new Promise((resolve, _) => {
            this.initResolve = resolve;
        });
        this.initPromise.then(() => {
            this.isInitialized = true;
            console.log("tabview init", Date.now() - this.createdTs + "ms");
        });
        this.waveReadyPromise = new Promise((resolve, _) => {
            this.waveReadyResolve = resolve;
        });
        this.waveReadyPromise.then(() => {
            this.isWaveReady = true;
        });
        const wcId = this.webContents.id;
        wcIdToWaveTabMap.set(wcId, this);
        registerTrustedAppContents(this.webContents);
        if (isDevVite) {
            this.webContents.loadURL(`${process.env.ELECTRON_RENDERER_URL}/index.html`);
        } else {
            this.webContents.loadURL(AppDocumentUrl); // MOLTENTERM-PATCH (#2847): served by the app scheme, not loaded from a file
        }
        this.webContents.on("destroyed", () => {
            wcIdToWaveTabMap.delete(wcId);
            noteTabViewDestroyed(this); // MOLTENTERM-PATCH (#448, #461): the tab view host forgets it
            this.isDestroyed = true;
        });
        this.setBackgroundColor(computeBgColor(fullConfig));
    }

    get waveTabId(): string {
        return this._waveTabId;
    }

    set waveTabId(waveTabId: string) {
        this._waveTabId = waveTabId;
    }

    setKeyboardChordMode(mode: boolean) {
        this.keyboardChordMode = mode;
        if (mode) {
            if (this.resetChordModeTimeout) {
                clearTimeout(this.resetChordModeTimeout);
            }
            this.resetChordModeTimeout = setTimeout(() => {
                this.keyboardChordMode = false;
            }, CHORD_TIMEOUT);
        } else {
            if (this.resetChordModeTimeout) {
                clearTimeout(this.resetChordModeTimeout);
                this.resetChordModeTimeout = null;
            }
        }
    }

    positionTabOnScreen(winBounds: Rectangle) {
        const curBounds = this.getBounds();
        if (
            curBounds.width == winBounds.width &&
            curBounds.height == winBounds.height &&
            curBounds.x == 0 &&
            curBounds.y == 0
        ) {
            return;
        }
        this.setBounds({ x: 0, y: 0, width: winBounds.width, height: winBounds.height });
    }

    positionTabOffScreen(winBounds: Rectangle) {
        this.setBounds({
            x: -15000,
            y: -15000,
            width: winBounds.width,
            height: winBounds.height,
        });
    }

    isOnScreen() {
        const bounds = this.getBounds();
        return bounds.x == 0 && bounds.y == 0;
    }

    destroy() {
        console.log("destroy tab", this.waveTabId);
        noteTabViewDestroying(this); // MOLTENTERM-PATCH (#448, #461): it leaves the cache, its window and its window's screen
        if (!this.isDestroyed) {
            // MOLTENTERM-PATCH (#2900): wavesrv hears that main ends the view before its renderer drops the socket
            const wc = this.webContents;
            void closeEndedTabView(
                this.waveTabId,
                () => {
                    if (wc != null && !wc.isDestroyed()) {
                        wc.close();
                    }
                },
                tellViewEnding
            );
        }
        this.isDestroyed = true;
    }
}

// MOLTENTERM-PATCH (#461): the tab view cache, its evictions and the hot spare are the tab view host's, with every
// view's state (emain/moltenterm-tabview-host.ts)
export {
    clearTabCache,
    discardHotSpareTab,
    ensureHotSpareTab,
    getSpareTab,
    getWaveTabView,
    setMaxTabCacheSize,
} from "./moltenterm-tabview-host";

// returns [tabview, initialized]
// MOLTENTERM-PATCH (#449, #461): the host hands out the tab's view, or a spare it gives to the tab, by the action's
// readiness deadline; null when `cancelled` resolves first (the action was superseded)
export async function getOrCreateWebViewForTab(
    waveWindowId: string,
    tabId: string,
    deadline: number,
    cancelled: Promise<void> = null
): Promise<[WaveTabView, boolean]> {
    const acquired = await acquireViewForTab(waveWindowId, tabId, deadline, cancelled);
    if (acquired == null) {
        return null;
    }
    if (acquired.initialized) {
        return [acquired.view, true];
    }
    const tabView = acquired.view;
    const fullConfig = acquired.fullConfig;
    // MOLTENTERM-PATCH (#2176): the tab view itself takes the web pages its interface opens (its browser panel)
    tabView.webContents.on("will-navigate", (event, url) => shNavHandler(event, url, tabView.webContents));
    tabView.webContents.on("will-frame-navigate", (event) => shFrameNavHandler(event, tabView.webContents));
    // MOLTENTERM-PATCH (#207): sign-in popups open as real child windows; other new windows still become panel tabs
    // (Wave's deny-and-forward moved to emain/moltenterm-popups.ts).
    tabView.webContents.on("did-attach-webview", (event, wc) => {
        attachWebviewWindowOpen(tabView, wc);
        watchGuestFavicons(wc); // MOLTENTERM-PATCH (#1962): a page's declared icon is kept per origin
        observeConnectionGuest(wc); // MOLTENTERM-PATCH (#1980): the page's address, certificate and insecure content
        observeLookalikeGuest(wc); // MOLTENTERM-PATCH (#2482): the domains the developer opens often
    });
    tabView.webContents.on("before-input-event", (e, input) => {
        const waveEvent = adaptFromElectronKeyEvent(input);
        // console.log("WIN bie", tabView.waveTabId.substring(0, 8), waveEvent.type, waveEvent.code);
        handleCtrlShiftState(tabView.webContents, waveEvent);
        setWasActive(true);
        if (input.type == "keyDown" && tabView.keyboardChordMode) {
            e.preventDefault();
            tabView.setKeyboardChordMode(false);
            tabView.webContents.send("reinject-key", waveEvent);
            return;
        }

        if (unamePlatform === "win32" && input.type == "keyDown") {
            if (handleWindowsMenuAccelerators(waveEvent, tabView, fullConfig)) {
                e.preventDefault();
                return;
            }
        }
    });
    tabView.webContents.setWindowOpenHandler(({ url, frameName }) => {
        if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("file://")) {
            console.log("openExternal fallback", url);
            void openLinkInApp(url, tabView.webContents); // MOLTENTERM-PATCH (#663, #2176): the shared scheme rule
        }
        console.log("window-open denied", url);
        return { action: "deny" };
    });
    tabView.webContents.on("blur", () => {
        handleCtrlShiftFocus(tabView.webContents, false);
    });
    return [tabView, false];
}
