// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { ClientService, ObjectService, WindowService, WorkspaceService } from "@/app/store/services";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { RpcApi } from "@/app/store/wshclientapi";
import { fireAndForget } from "@/util/util";
import { BaseWindow, BaseWindowConstructorOptions, dialog, globalShortcut, screen } from "electron";
import { globalEvents } from "emain/emain-events";
import path from "path";
import { debounce } from "throttle-debounce";
import {
    getGlobalIsQuitting,
    getGlobalIsRelaunching,
    setGlobalIsRelaunching,
    setWasActive,
    setWasInFg,
} from "./emain-activity";
import { log } from "./emain-log";
import { getElectronAppBasePath, isDev, unamePlatform } from "./emain-platform";
import { getWaveTabViewByWebContentsId, WaveTabView } from "./emain-tabview"; // MOLTENTERM-PATCH (#461)
import { delay, ensureBoundsAreVisible, waveKeyToElectronKey } from "./emain-util";
import { ElectronWshClient } from "./emain-wsh";
import { readinessDeadlineMs, WindowActionQueue } from "./moltenterm-action-queue"; // MOLTENTERM-PATCH (#449)
import { handleAppIpc, onAppIpc } from "./moltenterm-privileged-ipc"; // MOLTENTERM-PATCH (#806)
import { opaqueBackground, titleBarSymbolColor } from "./moltenterm-theme"; // MOLTENTERM-PATCH (#1341)
import { noteWindowCreatedLook } from "./moltenterm-window-look"; // MOLTENTERM-PATCH (#1281)
import { viewsNeedPlacing } from "./moltenterm-window-sight"; // MOLTENTERM-PATCH (#2849)
// MOLTENTERM-PATCH (#461): the tab view host owns every view and shows it (emain/moltenterm-tabview-host.ts); the
// window's actions run in emain/moltenterm-window-actions.ts
import { askSwitchStops, askWindowCloseStops } from "./moltenterm-busy-close-actions"; // MOLTENTERM-PATCH (#490)
import { placeInContextOf } from "./moltenterm-contexts"; // MOLTENTERM-PATCH (#2476)
import { BusyOutcomeCancel, BusyOutcomeClose } from "./moltenterm-busy-close-policy"; // MOLTENTERM-PATCH (#490)
import { mt } from "./moltenterm-i18n"; // MOLTENTERM-PATCH (#623): dialogs in the interface language
import { answerSidebarSwitch, beginSwitchPicture } from "./moltenterm-switch-picture-live"; // MOLTENTERM-PATCH (#2375, #2407)
import {
    activeWindowTabView,
    closeWindowTabViews,
    positionWindowTabViews,
    removeWindowTabView,
    sweepDeletedTabViews,
    windowShowsItsActiveView, // MOLTENTERM-PATCH (#1250)
    windowTabViews,
} from "./moltenterm-tabview-host";
import { isTabGone, isWindowOnWorkspace, runWindowAction, WindowAction } from "./moltenterm-window-actions"; // MOLTENTERM-PATCH (#1778): isTabGone
import { askEditNewWorkspace } from "./moltenterm-workspace-menu"; // MOLTENTERM-PATCH (#743)
import { updater } from "./updater";

export type WindowOpts = {
    unamePlatform: NodeJS.Platform;
    isPrimaryStartupWindow?: boolean;
    foregroundWindow?: boolean;
};

export const MinWindowWidth = 800;
export const MinWindowHeight = 500;

export function calculateWindowBounds(
    winSize?: { width?: number; height?: number },
    pos?: { x?: number; y?: number },
    settings?: any
): { x: number; y: number; width: number; height: number } {
    let winWidth = winSize?.width;
    let winHeight = winSize?.height;
    const winPosX = pos?.x ?? 100;
    const winPosY = pos?.y ?? 100;

    if (
        (winWidth == null || winWidth === 0 || winHeight == null || winHeight === 0) &&
        settings?.["window:dimensions"]
    ) {
        const dimensions = settings["window:dimensions"];
        const match = dimensions.match(/^(\d+)[xX](\d+)$/);

        if (match) {
            const [, dimensionWidth, dimensionHeight] = match;
            const parsedWidth = parseInt(dimensionWidth, 10);
            const parsedHeight = parseInt(dimensionHeight, 10);

            if ((!winWidth || winWidth === 0) && Number.isFinite(parsedWidth) && parsedWidth > 0) {
                winWidth = parsedWidth;
            }
            if ((!winHeight || winHeight === 0) && Number.isFinite(parsedHeight) && parsedHeight > 0) {
                winHeight = parsedHeight;
            }
        } else {
            console.warn('Invalid window:dimensions format. Expected "widthxheight".');
        }
    }

    if (winWidth == null || winWidth == 0) {
        const primaryDisplay = screen.getPrimaryDisplay();
        const { width } = primaryDisplay.workAreaSize;
        winWidth = width - winPosX - 100;
        if (winWidth > 2000) {
            winWidth = 2000;
        }
    }
    if (winHeight == null || winHeight == 0) {
        const primaryDisplay = screen.getPrimaryDisplay();
        const { height } = primaryDisplay.workAreaSize;
        winHeight = height - winPosY - 100;
        if (winHeight > 1200) {
            winHeight = 1200;
        }
    }

    winWidth = Math.max(winWidth, MinWindowWidth);
    winHeight = Math.max(winHeight, MinWindowHeight);

    const winBounds = {
        x: winPosX,
        y: winPosY,
        width: winWidth,
        height: winHeight,
    };
    return ensureBoundsAreVisible(winBounds);
}

export const waveWindowMap = new Map<string, WaveBrowserWindow>(); // waveWindowId -> WaveBrowserWindow

// on blur we do not set this to null (but on destroy we do), so this tracks the *last* focused window
// e.g. it persists when the app itself is not focused
export let focusedWaveWindow: WaveBrowserWindow = null;

// quake window for toggle hotkey (show/hide behavior)
let quakeWindow: WaveBrowserWindow | null = null;

export function getQuakeWindow(): WaveBrowserWindow | null {
    return quakeWindow;
}

let hasCompletedFirstRelaunch = false;

type WindowActionQueueEntry = WindowAction; // MOLTENTERM-PATCH (#222, #449, #461)

function isNonEmptyUnsavedWorkspace(workspace: Workspace): boolean {
    return !workspace.name && !workspace.icon && workspace.tabids?.length > 1;
}

export class WaveBrowserWindow extends BaseWindow {
    waveWindowId: string;
    readonly hasTitleBarOverlay: boolean;
    workspaceId: string;
    private canClose: boolean;
    private deleteAllowed: boolean;
    // MOLTENTERM-PATCH (#449, #461): workspaceId is the workspace on screen; the window's views and its active view are
    // the tab view host's
    readonly actionQueue: WindowActionQueue<WindowActionQueueEntry>;

    get allLoadedTabViews(): Map<string, WaveTabView> {
        return windowTabViews(this.waveWindowId);
    }

    get activeTabView(): WaveTabView {
        return activeWindowTabView(this.waveWindowId);
    }

    constructor(waveWindow: WaveWindow, fullConfig: FullConfigType, opts: WindowOpts) {
        const settings = fullConfig?.settings;

        console.log("create win", waveWindow.oid);
        const winBounds = calculateWindowBounds(waveWindow.winsize, waveWindow.pos, settings);
        const winOpts: BaseWindowConstructorOptions = {
            x: winBounds.x,
            y: winBounds.y,
            width: winBounds.width,
            height: winBounds.height,
            minWidth: MinWindowWidth,
            minHeight: MinWindowHeight,
            show: false,
        };

        const isTransparent = settings?.["window:transparent"] ?? false;

        if (opts.unamePlatform === "darwin") {
            winOpts.titleBarStyle = "hiddenInset";
            winOpts.titleBarOverlay = false;
            winOpts.autoHideMenuBar = !settings?.["window:showmenubar"];
            winOpts.acceptFirstMouse = true;
            // MOLTENTERM-PATCH (#1281): created transparent once so a workspace's look can turn see-through without a
            // restart; the tab views keep their opaque background until a look asks otherwise (moltenterm-window-look.ts)
            winOpts.transparent = true;
            // MOLTENTERM-PATCH (#1629): no creation-time vibrancy for window:blur (on by default): the look's hud
            // vibrancy comes with the first view that asks for it, so a saved opaque workspace never opens blurred
        } else if (opts.unamePlatform === "linux") {
            winOpts.titleBarStyle = settings["window:nativetitlebar"] ? "default" : "hidden";
            winOpts.titleBarOverlay = {
                symbolColor: titleBarSymbolColor("white"), // MOLTENTERM-PATCH (#1341): readable in the light theme
                color: "#00000000",
            };
            winOpts.icon = path.join(getElectronAppBasePath(), "public/logos/moltenterm-logo.png"); // MOLTENTERM-PATCH (#4)
            winOpts.autoHideMenuBar = !settings?.["window:showmenubar"];
            if (isTransparent) {
                winOpts.transparent = true;
            } else {
                winOpts.backgroundColor = opaqueBackground(); // MOLTENTERM-PATCH (#1341)
            }
        } else if (opts.unamePlatform === "win32") {
            winOpts.titleBarStyle = "hidden";
            // MOLTENTERM-PATCH (#1341): the overlay and the background follow the interface theme
            winOpts.titleBarOverlay = {
                color: opaqueBackground(),
                symbolColor: titleBarSymbolColor("#c3c8c2"),
                height: 32,
            };
            // MOLTENTERM-PATCH (#1629): no acrylic for window:blur (on by default): the workspace look draws opaque on a
            // window not created transparent, which would only show the material while resizing
            if (isTransparent) {
                winOpts.transparent = true;
            } else {
                winOpts.backgroundColor = opaqueBackground();
            }
        }

        super(winOpts);
        this.hasTitleBarOverlay = opts.unamePlatform !== "darwin" && winOpts.titleBarStyle !== "default";
        // MOLTENTERM-PATCH (#1281): what this window can become without a restart
        noteWindowCreatedLook(this, winOpts.transparent === true, winOpts.vibrancy != null, opts.unamePlatform);

        if (opts.unamePlatform === "win32") {
            this.setMenu(null);
        }

        const fullscreenOnLaunch = fullConfig?.settings["window:fullscreenonlaunch"];
        if (fullscreenOnLaunch && opts.foregroundWindow) {
            this.once("show", () => {
                // MOLTENTERM-PATCH (#734): a window listener may run after "closed", when every call throws
                if (this.isDestroyed()) {
                    return;
                }
                this.setFullScreen(true);
            });
        }
        // MOLTENTERM-PATCH (#449, #461): what Wave's processActionQueue did runs in runWindowAction, one action at a time
        this.actionQueue = new WindowActionQueue<WindowActionQueueEntry>(
            (entry, run) => runWindowAction(this, entry, run),
            () => this.isDestroyed(),
            () => readinessDeadlineMs(isDev),
            (msg, ...args) => console.log(msg, ...args)
        );
        this.waveWindowId = waveWindow.oid;
        this.workspaceId = waveWindow.workspaceid;
        let shownOnce = false; // MOLTENTERM-PATCH (#2849)
        this.once("show", () => {
            shownOnce = true;
        });
        const winBoundsPoller = setInterval(() => {
            if (this.isDestroyed()) {
                clearInterval(winBoundsPoller);
                return;
            }
            if (this.actionQueue.length > 0) {
                return;
            }
            // MOLTENTERM-PATCH (#2849): nobody sees the views of a minimised or hidden window; the first tick after it shows
            // again places them
            if (!viewsNeedPlacing(this, shownOnce)) {
                return;
            }
            this.finalizePositioning();
        }, 1000);
        this.on(
            // @ts-expect-error -- "resize" event with debounce handler not in Electron type definitions
            "resize",
            debounce(400, (e) => this.mainResizeHandler(e))
        );
        this.on("resize", () => {
            if (this.isDestroyed()) {
                return;
            }
            this.activeTabView?.positionTabOnScreen(this.getContentBounds());
        });
        this.on(
            // @ts-expect-error -- "move" event with debounce handler not in Electron type definitions
            "move",
            debounce(400, (e) => this.mainResizeHandler(e))
        );
        this.on("enter-full-screen", async () => {
            if (this.isDestroyed()) {
                return;
            }
            console.log("enter-full-screen event", this.getContentBounds());
            const tabView = this.activeTabView;
            if (tabView) {
                tabView.webContents.send("fullscreen-change", true);
            }
            this.activeTabView?.positionTabOnScreen(this.getContentBounds());
        });
        this.on("leave-full-screen", async () => {
            if (this.isDestroyed()) {
                return;
            }
            const tabView = this.activeTabView;
            if (tabView) {
                tabView.webContents.send("fullscreen-change", false);
            }
            this.activeTabView?.positionTabOnScreen(this.getContentBounds());
        });
        this.on("focus", () => {
            if (this.isDestroyed()) {
                return;
            }
            if (getGlobalIsRelaunching()) {
                return;
            }
            focusedWaveWindow = this; // eslint-disable-line @typescript-eslint/no-this-alias
            console.log("focus win", this.waveWindowId);
            fireAndForget(() => ClientService.FocusWindow(this.waveWindowId));
            setWasInFg(true);
            setWasActive(true);
            setTimeout(() => globalEvents.emit("windows-updated"), 50);
        });
        this.on("blur", () => {
            setTimeout(() => globalEvents.emit("windows-updated"), 50);
        });
        this.on("close", (e) => {
            if (this.canClose) {
                return;
            }
            if (this.isDestroyed()) {
                return;
            }
            console.log("win 'close' handler fired", this.waveWindowId);
            if (getGlobalIsQuitting() || updater?.status == "installing" || getGlobalIsRelaunching()) {
                return;
            }
            e.preventDefault();
            fireAndForget(async () => {
                const numWindows = waveWindowMap.size;
                const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
                // MOLTENTERM-PATCH (#490): when the close stops what runs, MoltenTerm's dialog replaces window:confirmclose
                const busy = await askWindowCloseStops(
                    this,
                    numWindows,
                    !!fullConfig.settings["window:savelastwindow"]
                );
                if (busy === BusyOutcomeCancel || this.isDestroyed()) {
                    return;
                }
                if (numWindows > 1 || !fullConfig.settings["window:savelastwindow"]) {
                    if (busy !== BusyOutcomeClose && fullConfig.settings["window:confirmclose"]) {
                        const workspace = await WorkspaceService.GetWorkspace(this.workspaceId);
                        if (isNonEmptyUnsavedWorkspace(workspace)) {
                            const choice = dialog.showMessageBoxSync(this, {
                                type: "question",
                                buttons: [mt("common.cancel"), mt("dialog.closeWindow.button")], // MOLTENTERM-PATCH (#623)
                                title: mt("common.confirm"),
                                message: mt("dialog.closeWindow.message"),
                            });
                            if (choice === 0) {
                                return;
                            }
                        }
                    }
                    this.deleteAllowed = true;
                }
                this.canClose = true;
                this.close();
            });
        });
        this.on("closed", () => {
            console.log("win 'closed' handler fired", this.waveWindowId);
            if (getGlobalIsQuitting() || updater?.status == "installing") {
                console.log("win quitting or updating", this.waveWindowId);
                return;
            }
            setTimeout(() => globalEvents.emit("windows-updated"), 50);
            waveWindowMap.delete(this.waveWindowId);
            if (focusedWaveWindow == this) {
                focusedWaveWindow = null;
            }
            if (quakeWindow == this) {
                quakeWindow = null;
            }
            this.removeAllChildViews();
            if (getGlobalIsRelaunching()) {
                console.log("win relaunching", this.waveWindowId);
                this.destroy();
                return;
            }
            if (this.deleteAllowed) {
                console.log("win removing window from backend DB", this.waveWindowId);
                fireAndForget(() => WindowService.CloseWindow(this.waveWindowId, true));
            }
        });
        waveWindowMap.set(waveWindow.oid, this);
        setTimeout(() => globalEvents.emit("windows-updated"), 50);
    }

    private removeAllChildViews() {
        closeWindowTabViews(this); // MOLTENTERM-PATCH (#450, #461)
    }

    // MOLTENTERM-PATCH (#490): false when the user kept the workspace left (FR-SHELL-062)
    // MOLTENTERM-PATCH (#1250): askingWebContentsId is the renderer that asked, when one did
    async switchWorkspace(workspaceId: string, askingWebContentsId?: number): Promise<boolean> {
        console.log("switchWorkspace", workspaceId, this.waveWindowId);
        // MOLTENTERM-PATCH (#449): coming back to the workspace on screen while a switch is under way cancels that switch
        if (workspaceId == this.workspaceId && !this.actionQueue.hasWorkspaceChange()) {
            // MOLTENTERM-PATCH (#1250): a renderer asking for the workspace emain shows believes another one is on
            // screen; the window shows its active tab again instead of doing nothing
            if (!windowShowsItsActiveView(this, askingWebContentsId) || !(await this.showsTabOfItsWorkspace())) {
                console.log(
                    "switchWorkspace already on this workspace, but not on screen: resyncing",
                    this.waveWindowId
                );
                await this.queueShowActiveTab("switch to the workspace emain shows");
                return true;
            }
            console.log("switchWorkspace already on this workspace", this.waveWindowId);
            return true;
        }

        // If the workspace is already owned by a window, then we can just call SwitchWorkspace without first prompting the user, since it'll just focus to the other window.
        const workspaceList = await WorkspaceService.ListWorkspaces();
        const ownedByAWindow = !!workspaceList?.find((wse) => wse.workspaceid === workspaceId)?.windowid;
        if (!ownedByAWindow) {
            const curWorkspace = await WorkspaceService.GetWorkspace(this.workspaceId);

            if (curWorkspace && isNonEmptyUnsavedWorkspace(curWorkspace)) {
                console.log(
                    `existing unsaved workspace ${this.workspaceId} has content, opening workspace ${workspaceId} in new window`
                );
                await createWindowForWorkspace(workspaceId);
                return true;
            }
            // MOLTENTERM-PATCH (#490): the switch deletes the unsaved workspace left; it asks when its terminals run something
            if (!(await askSwitchStops(this, curWorkspace, false))) {
                console.log("switchWorkspace cancelled: the workspace left runs something", this.waveWindowId);
                return false;
            }
            beginSwitchPicture(this, { workspaceId }); // MOLTENTERM-PATCH (#2375): the target's last picture shows at once
        }
        await this._queueActionInternal({ op: "switchworkspace", workspaceId });
        return true;
    }

    async setActiveTab(tabId: string, setInBackend: boolean, primaryStartupTab = false) {
        console.log(
            "setActiveTab",
            tabId,
            this.waveWindowId,
            this.workspaceId,
            setInBackend,
            primaryStartupTab ? "(primary startup)" : ""
        );
        if (!primaryStartupTab && this.activeTabView != null && this.activeTabView.waveTabId !== tabId) {
            beginSwitchPicture(this, { tabId }); // MOLTENTERM-PATCH (#2375): the target view's last picture shows at once
        }
        await this._queueActionInternal({ op: "switchtab", tabId, setInBackend, primaryStartupTab });
    }

    // MOLTENTERM-PATCH (#461): Wave's initializeTab and setTabViewIntoWindow, with #68, #223, #283, #449, #450 and #454 on
    // them, are the tab view host's (showTabViewInWindow)
    private finalizePositioning() {
        positionWindowTabViews(this);
    }

    // MOLTENTERM-PATCH (#1232): a new view may start with a given block (the chooser or a type opened directly)
    async queueCreateTab(blockDef?: BlockDef) {
        await this._queueActionInternal({ op: "createtab", blockDef });
    }

    async queueCloseTab(tabId: string) {
        await this._queueActionInternal({ op: "closetab", tabId });
    }

    // MOLTENTERM-PATCH (#222)
    async queueResetWorkspace() {
        await this._queueActionInternal({ op: "resetworkspace" });
    }

    // MOLTENTERM-PATCH (#449): a delete goes through the queue, so it cannot race a switch to the same workspace
    async queueDeleteWorkspace(workspaceId: string) {
        await this._queueActionInternal({ op: "deleteworkspace", workspaceId });
    }

    // MOLTENTERM-PATCH (#1324)
    async queueUndoWorkspace(undoId: string) {
        await this._queueActionInternal({ op: "undoworkspace", undoId });
    }

    // MOLTENTERM-PATCH (#1250): the active view is a tab of the workspace emain says is shown
    private async showsTabOfItsWorkspace(): Promise<boolean> {
        const tabId = this.activeTabView?.waveTabId;
        const ws = await WorkspaceService.GetWorkspace(this.workspaceId).catch((): Workspace => null);
        return tabId != null && ws?.tabids?.includes(tabId) == true;
    }

    // MOLTENTERM-PATCH (#1250): shows the window's active tab again (its view recreated if needed) once the view on
    // screen is gone or no longer matches; one is enough while it waits
    async queueShowActiveTab(reason: string) {
        if (this.isDestroyed() || this.actionQueue.entries.slice(1).some((e) => e.op === "showactivetab")) {
            return;
        }
        console.log("[#1250] showing the window's active tab again:", reason, this.waveWindowId);
        await this._queueActionInternal({ op: "showactivetab" });
    }

    // MOLTENTERM-PATCH (#449): the window shows the workspace, is switching to it, or its backend window is on it
    isOnWorkspace(workspaceId: string): boolean {
        return isWindowOnWorkspace(this, workspaceId);
    }

    // MOLTENTERM-PATCH (#283, #449): coalescing, superseding and the drain live in emain/moltenterm-action-queue.ts
    private async _queueActionInternal(entry: WindowActionQueueEntry) {
        await this.actionQueue.enqueue(entry);
    }

    private async mainResizeHandler(_: any) {
        if (this == null || this.isDestroyed() || this.fullScreen) {
            return;
        }
        const bounds = this.getBounds();
        try {
            await WindowService.SetWindowPosAndSize(
                this.waveWindowId,
                { x: bounds.x, y: bounds.y },
                { width: bounds.width, height: bounds.height }
            );
        } catch (e) {
            console.log("error sending new window bounds to backend", e);
        }
    }

    removeTabView(tabId: string, force: boolean) {
        removeWindowTabView(this, tabId, force); // MOLTENTERM-PATCH (#461)
    }

    destroy() {
        console.log("destroy win", this.waveWindowId);
        this.deleteAllowed = true;
        super.destroy();
    }
}

export function getWaveWindowByTabId(tabId: string): WaveBrowserWindow {
    for (const ww of waveWindowMap.values()) {
        if (ww.allLoadedTabViews.has(tabId)) {
            return ww;
        }
    }
}

export function getWaveWindowByWebContentsId(webContentsId: number): WaveBrowserWindow {
    if (webContentsId == null) {
        return null;
    }
    const tabView = getWaveTabViewByWebContentsId(webContentsId);
    if (tabView == null) {
        return null;
    }
    return getWaveWindowByTabId(tabView.waveTabId);
}

export function getWaveWindowById(windowId: string): WaveBrowserWindow {
    return waveWindowMap.get(windowId);
}

export function getWaveWindowByWorkspaceId(workspaceId: string): WaveBrowserWindow {
    for (const waveWindow of waveWindowMap.values()) {
        if (waveWindow.workspaceId === workspaceId) {
            return waveWindow;
        }
    }
}

export function getAllWaveWindows(): WaveBrowserWindow[] {
    return Array.from(waveWindowMap.values());
}

export async function createWindowForWorkspace(workspaceId: string) {
    const newWin = await WindowService.CreateWindow(null, workspaceId);
    if (!newWin) {
        console.log("error creating new window", this.waveWindowId);
    }
    const newBwin = await createBrowserWindow(newWin, await RpcApi.GetFullConfigCommand(ElectronWshClient), {
        unamePlatform,
        isPrimaryStartupWindow: false,
    });
    newBwin.show();
}

// note, this does not *show* the window.
// to show, await win.readyPromise and then win.show()
export async function createBrowserWindow(
    waveWindow: WaveWindow,
    fullConfig: FullConfigType,
    opts: WindowOpts
): Promise<WaveBrowserWindow> {
    if (!waveWindow) {
        console.log("createBrowserWindow: no waveWindow");
        waveWindow = await WindowService.CreateWindow(null, "");
    }
    let workspace = await WorkspaceService.GetWorkspace(waveWindow.workspaceid);
    if (!workspace) {
        console.log("createBrowserWindow: no workspace, creating new window");
        await WindowService.CloseWindow(waveWindow.oid, true);
        waveWindow = await WindowService.CreateWindow(null, "");
        workspace = await WorkspaceService.GetWorkspace(waveWindow.workspaceid);
    }
    // MOLTENTERM-PATCH (#501): ids only, never the whole workspace object (its name and tabs) in the log
    console.log("createBrowserWindow", waveWindow.oid, workspace.oid);
    const bwin = new WaveBrowserWindow(waveWindow, fullConfig, opts);

    if (workspace.activetabid) {
        await bwin.setActiveTab(workspace.activetabid, false, opts.isPrimaryStartupWindow ?? false);
    }
    return bwin;
}

onAppIpc("set-active-tab", async (event, tabId) => {
    const ww = getWaveWindowByWebContentsId(event.sender.id);
    console.log("set-active-tab", tabId, ww?.waveWindowId);
    await ww?.setActiveTab(tabId, true);
});

onAppIpc("create-tab", async (event, opts) => {
    const senderWc = event.sender;
    const ww = getWaveWindowByWebContentsId(senderWc.id);
    if (ww != null) {
        // MOLTENTERM-PATCH (#1232): only a block definition with a meta object is passed on
        const blockDef =
            opts?.blockdef?.meta != null && typeof opts.blockdef.meta === "object" ? opts.blockdef : undefined;
        await ww.queueCreateTab(blockDef);
    }
    event.returnValue = true;
    return null;
});

onAppIpc("set-waveai-open", (event, isOpen: boolean) => {
    const tabView = getWaveTabViewByWebContentsId(event.sender.id);
    if (tabView) {
        tabView.isWaveAIOpen = isOpen;
    }
});

handleAppIpc("close-tab", async (event, workspaceId: string, tabId: string, confirmClose: boolean) => {
    const ww = getWaveWindowByWorkspaceId(workspaceId);
    if (ww == null) {
        console.log(`close-tab: no window found for workspace ws=${workspaceId} tab=${tabId}`);
        return false;
    }
    if (confirmClose) {
        const choice = dialog.showMessageBoxSync(ww, {
            type: "question",
            defaultId: 1, // Enter activates "Close Tab"
            cancelId: 0, // Esc activates "Cancel"
            buttons: [mt("common.cancel"), mt("dialog.closeTab.button")], // MOLTENTERM-PATCH (#623)
            title: mt("common.confirm"),
            message: mt("dialog.closeTab.message"),
        });
        if (choice === 0) {
            return false;
        }
    }
    await ww.queueCloseTab(tabId);
    // MOLTENTERM-PATCH (#1778): the close has run once the queue answers; true only when the tab is gone
    return await isTabGone(workspaceId, tabId);
});

onAppIpc("switch-workspace", (event, workspaceId) => {
    fireAndForget(async () => {
        const ww = getWaveWindowByWebContentsId(event.sender.id);
        console.log("switch-workspace", workspaceId, ww?.waveWindowId);
        try {
            await ww?.switchWorkspace(workspaceId, event.sender.id); // MOLTENTERM-PATCH (#1250)
        } finally {
            answerSidebarSwitch(ww, workspaceId, event.sender.id); // MOLTENTERM-PATCH (#2407): a switch not made gives the view its content back
        }
    });
});

export async function createWorkspace(window: WaveBrowserWindow) {
    const newWsId = await WorkspaceService.CreateWorkspace("", "", "", true);
    if (newWsId) {
        await placeInContextOf(newWsId, window?.workspaceId); // MOLTENTERM-PATCH (#2476): the window's context
        if (window) {
            // MOLTENTERM-PATCH (#490): a switch the user cancelled leaves no empty workspace behind
            if (!(await window.switchWorkspace(newWsId))) {
                await WorkspaceService.DeleteWorkspace(newWsId);
            } else {
                // MOLTENTERM-PATCH (#743): name it at once, in the window that shows it (a new one when the unsaved
                // workspace left had content)
                const shown = getWaveWindowByWorkspaceId(newWsId) ?? window;
                await askEditNewWorkspace(shown.activeTabView, newWsId);
            }
        } else {
            await createWindowForWorkspace(newWsId);
        }
    }
}

onAppIpc("create-workspace", (event) => {
    fireAndForget(async () => {
        const ww = getWaveWindowByWebContentsId(event.sender.id);
        console.log("create-workspace", ww?.waveWindowId);
        await createWorkspace(ww);
    });
});

onAppIpc("delete-workspace", (event, workspaceId) => {
    fireAndForget(async () => {
        const ww = getWaveWindowByWebContentsId(event.sender.id);
        console.log("delete-workspace", workspaceId, ww?.waveWindowId);

        const workspaceList = await WorkspaceService.ListWorkspaces();

        const _workspaceHasWindow = !!workspaceList.find((wse) => wse.workspaceid === workspaceId)?.windowid;

        // MOLTENTERM-PATCH (#222, #1250): the rail resets the last workspace of a window instead; a delete of it that
        // still comes (a stale rail) makes a new workspace for the window to land on, never an empty window
        const isLast = !(await WorkspaceService.CanCloseWorkspace(workspaceId));

        // MOLTENTERM-PATCH (#1324): the renderer has already confirmed in its own dialog, which lists what runs
        // (workspace-reset.tsx, FR-SHELL-095); Wave's native box and the busy ask of #490 are gone
        // MOLTENTERM-PATCH (#1250)
        if (isLast) {
            const newWsId = await WorkspaceService.CreateWorkspace("", "", "", true);
            if (!newWsId) {
                console.log("delete-workspace: last workspace of its window, no new one made", workspaceId);
                return;
            }
            await placeInContextOf(newWsId, workspaceId); // MOLTENTERM-PATCH (#2476): the window stays in its context
            console.log("delete-workspace: last workspace of its window, new one to land on", workspaceId, newWsId);
        }

        // MOLTENTERM-PATCH (#449): applied by the action queue of the window that shows the workspace or is switching to
        // it (runDeleteWorkspace), so it cannot race that switch
        const owner = getAllWaveWindows().find((w) => w.isOnWorkspace(workspaceId)) ?? ww;
        await captureWorkspaceUndo(workspaceId, "delete", ww, ww != null && ww.isOnWorkspace(workspaceId)); // MOLTENTERM-PATCH (#1324)
        if (owner == null) {
            await WorkspaceService.DeleteWorkspace(workspaceId);
            console.log("delete-workspace done", workspaceId);
            sweepDeletedTabViews("workspace deleted"); // MOLTENTERM-PATCH (#448)
            return;
        }
        await owner.queueDeleteWorkspace(workspaceId);
    });
});

// MOLTENTERM-PATCH (#222): the renderer has already confirmed (its own dialog); the window that shows the workspace
// resets it through its action queue
onAppIpc("reset-workspace", (event, workspaceId: string) => {
    fireAndForget(async () => {
        const ww = getWaveWindowByWorkspaceId(workspaceId) ?? getWaveWindowByWebContentsId(event.sender.id);
        console.log("reset-workspace", workspaceId, ww?.waveWindowId);
        // MOLTENTERM-PATCH (#1324): the undo is offered in the window that asked
        await captureWorkspaceUndo(workspaceId, "reset", getWaveWindowByWebContentsId(event.sender.id) ?? ww, false);
        if (ww == null || ww.workspaceId != workspaceId) {
            // Not on screen: the views a window kept for it (#68) belong to tabs that no longer exist.
            const oldWs = await WorkspaceService.GetWorkspace(workspaceId);
            await WorkspaceService.ResetWorkspace(workspaceId);
            for (const tabId of oldWs?.tabids ?? []) {
                getWaveWindowByTabId(tabId)?.removeTabView(tabId, false);
            }
            return;
        }
        await ww.queueResetWorkspace();
    });
});

// MOLTENTERM-PATCH (#1324): undo after a reset or a delete (FR-SHELL-095). wavesrv keeps the snapshot and the offer;
// emain remembers which deletes took a workspace off the asking window's screen, so their undo shows it there again,
// while an undo of what was not on screen only brings it back in the sidebar.
const undoReshows = new Map<string, boolean>();

async function captureWorkspaceUndo(workspaceId: string, kind: string, ww: WaveBrowserWindow, wasShown: boolean) {
    try {
        const undoId = await WorkspaceService.CaptureWorkspaceUndo(workspaceId, kind, ww?.waveWindowId ?? "");
        if (wasShown && undoId) {
            undoReshows.set(undoId, true);
            setTimeout(() => undoReshows.delete(undoId), 60_000);
        }
    } catch (e) {
        console.log("no undo for this workspace", kind, workspaceId, e);
    }
}

onAppIpc("undo-workspace", (event, undoId: string, workspaceId: string) => {
    fireAndForget(async () => {
        const sender = getWaveWindowByWebContentsId(event.sender.id);
        const reshow = undoReshows.get(undoId) == true;
        undoReshows.delete(undoId);
        const owner = getAllWaveWindows().find((w) => w.isOnWorkspace(workspaceId)) ?? (reshow ? sender : null);
        console.log("undo-workspace", undoId, workspaceId, owner?.waveWindowId);
        if (owner != null) {
            await owner.queueUndoWorkspace(undoId);
            return;
        }
        const rtn = await WorkspaceService.RestoreWorkspaceUndo(undoId);
        for (const tabId of rtn?.closedtabids ?? []) {
            getWaveWindowByTabId(tabId)?.removeTabView(tabId, false);
        }
    });
});

export async function createNewWaveWindow() {
    log("createNewWaveWindow");
    const clientData = await ClientService.GetClientData();
    const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
    let recreatedWindow = false;
    const allWindows = getAllWaveWindows();
    if (allWindows.length === 0 && clientData?.windowids?.length >= 1) {
        console.log("no windows, but clientData has windowids, recreating first window");
        // reopen the first window
        const existingWindowId = clientData.windowids[0];
        const existingWindowData = (await ObjectService.GetObject("window:" + existingWindowId)) as WaveWindow;
        if (existingWindowData != null) {
            const win = await createBrowserWindow(existingWindowData, fullConfig, {
                unamePlatform,
                isPrimaryStartupWindow: false,
            });
            if (quakeWindow == null) {
                quakeWindow = win;
            }
            win.show();
            recreatedWindow = true;
        }
    }
    if (recreatedWindow) {
        console.log("recreated window, returning");
        return;
    }
    console.log("creating new window");
    const contextSource = focusedWaveWindow?.workspaceId; // MOLTENTERM-PATCH (#2476): a new blank window starts in the context of the window that was focused
    const newBrowserWindow = await createBrowserWindow(null, fullConfig, {
        unamePlatform,
        isPrimaryStartupWindow: false,
    });
    await placeInContextOf(newBrowserWindow.workspaceId, contextSource); // MOLTENTERM-PATCH (#2476)
    if (quakeWindow == null) {
        quakeWindow = newBrowserWindow;
    }
    newBrowserWindow.show();
}

export async function relaunchBrowserWindows() {
    console.log("relaunchBrowserWindows");
    setGlobalIsRelaunching(true);
    const windows = getAllWaveWindows();
    if (windows.length > 0) {
        for (const window of windows) {
            console.log("relaunch -- closing window", window.waveWindowId);
            window.close();
        }
        await delay(1200);
    }
    setGlobalIsRelaunching(false);

    const clientData = await ClientService.GetClientData();
    const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
    const windowIds = clientData.windowids ?? [];
    const wins: WaveBrowserWindow[] = [];
    const isFirstRelaunch = !hasCompletedFirstRelaunch;
    const primaryWindowId = windowIds.length > 0 ? windowIds[0] : null;
    for (const windowId of windowIds.slice().reverse()) {
        const windowData: WaveWindow = await WindowService.GetWindow(windowId);
        if (windowData == null) {
            console.log("relaunch -- window data not found, closing window", windowId);
            await WindowService.CloseWindow(windowId, true);
            continue;
        }
        const isPrimaryStartupWindow = isFirstRelaunch && windowId === primaryWindowId;
        console.log(
            "relaunch -- creating window",
            windowId,
            windowData,
            isPrimaryStartupWindow ? "(primary startup)" : ""
        );
        const win = await createBrowserWindow(windowData, fullConfig, {
            unamePlatform,
            isPrimaryStartupWindow,
            foregroundWindow: windowId === primaryWindowId,
        });
        wins.push(win);
        if (windowId === primaryWindowId) {
            quakeWindow = win;
            console.log("designated quake window", win.waveWindowId);
        }
    }
    hasCompletedFirstRelaunch = true;
    for (const win of wins) {
        console.log("show window", win.waveWindowId);
        win.show();
    }
}

function getDisplayForQuakeToggle() {
    // We cannot reliably query the OS-wide active window in Electron.
    // Cursor position is the best cross-platform proxy for the user's active display.
    const cursorPoint = screen.getCursorScreenPoint();
    const displayAtCursor = screen
        .getAllDisplays()
        .find(
            (display) =>
                cursorPoint.x >= display.bounds.x &&
                cursorPoint.x < display.bounds.x + display.bounds.width &&
                cursorPoint.y >= display.bounds.y &&
                cursorPoint.y < display.bounds.y + display.bounds.height
        );
    return displayAtCursor ?? screen.getDisplayNearestPoint(cursorPoint);
}

function moveWindowToDisplay(win: WaveBrowserWindow, targetDisplay: Electron.Display) {
    if (!win || !targetDisplay || win.isDestroyed()) {
        return;
    }
    const curBounds = win.getBounds();
    const sourceDisplay = screen.getDisplayMatching(curBounds);
    if (sourceDisplay.id === targetDisplay.id) {
        return;
    }

    const sourceArea = sourceDisplay.workArea;
    const targetArea = targetDisplay.workArea;
    const nextHeight = Math.min(curBounds.height, targetArea.height);
    const nextWidth = Math.min(curBounds.width, targetArea.width);
    const maxXOffset = Math.max(0, targetArea.width - nextWidth);
    const maxYOffset = Math.max(0, targetArea.height - nextHeight);
    const sourceXOffset = curBounds.x - sourceArea.x;
    const sourceYOffset = curBounds.y - sourceArea.y;
    const nextX = targetArea.x + Math.min(Math.max(sourceXOffset, 0), maxXOffset);
    const nextY = targetArea.y + Math.min(Math.max(sourceYOffset, 0), maxYOffset);

    win.setBounds({ ...curBounds, x: nextX, y: nextY, width: nextWidth, height: nextHeight });
}

const FullscreenTransitionTimeoutMs = 2000;

// handles a theoretical race condition where the user spams the hotkey before the toggle finishes
let quakeToggleInProgress = false;
let quakeRestoreFullscreenOnShow = false;

function waitForFullscreenLeave(window: WaveBrowserWindow): Promise<void> {
    if (!window.isFullScreen()) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        // eslint-disable-next-line prefer-const
        let timeout: ReturnType<typeof setTimeout>;
        const onLeave = () => {
            clearTimeout(timeout);
            resolve();
        };
        timeout = setTimeout(() => {
            window.removeListener("leave-full-screen", onLeave);
            reject(new Error("fullscreen transition timeout"));
        }, FullscreenTransitionTimeoutMs);
        window.once("leave-full-screen", onLeave);
    });
}

function waitForFullscreenEnter(window: WaveBrowserWindow): Promise<void> {
    if (window.isFullScreen()) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        // eslint-disable-next-line prefer-const
        let timeout: ReturnType<typeof setTimeout>;
        const onEnter = () => {
            clearTimeout(timeout);
            resolve();
        };
        timeout = setTimeout(() => {
            window.removeListener("enter-full-screen", onEnter);
            reject(new Error("fullscreen transition timeout"));
        }, FullscreenTransitionTimeoutMs);
        window.once("enter-full-screen", onEnter);
    });
}

async function quakeToggle() {
    if (quakeToggleInProgress) {
        return;
    }
    quakeToggleInProgress = true;
    try {
        let window = quakeWindow;
        if (window?.isDestroyed()) {
            quakeWindow = null;
            window = null;
        }
        if (window == null) {
            await createNewWaveWindow();
            return;
        }
        // Some environments don't hide or move the window if it's fullscreen (even when hidden), so leave fullscreen first
        if (window.isFullScreen()) {
            // macos has a really long fullscreen animation and can have issues restoring from fullscreen, so we skip on macos
            quakeRestoreFullscreenOnShow = process.platform !== "darwin";
            const leavePromise = waitForFullscreenLeave(window);
            window.setFullScreen(false);
            try {
                await leavePromise;
            } catch {
                // timeout — proceed anyway
            }
            if (window.isDestroyed()) {
                return;
            }
        }
        if (window.isVisible()) {
            window.hide();
        } else {
            const targetDisplay = getDisplayForQuakeToggle();
            moveWindowToDisplay(window, targetDisplay);
            window.show();
            if (quakeRestoreFullscreenOnShow) {
                const enterPromise = waitForFullscreenEnter(window);
                window.setFullScreen(true);
                try {
                    await enterPromise;
                } catch {
                    // timeout — proceed anyway
                }
            }
            quakeRestoreFullscreenOnShow = false;
            window.focus();
            if (window.activeTabView?.webContents) {
                window.activeTabView.webContents.focus();
            }
        }
    } finally {
        quakeToggleInProgress = false;
    }
}

let currentRawGlobalHotKey: string = null;
let currentGlobalHotKey: string = null;

export function registerGlobalHotkey(rawGlobalHotKey: string) {
    if (rawGlobalHotKey === currentRawGlobalHotKey) {
        return;
    }
    if (currentGlobalHotKey != null) {
        globalShortcut.unregister(currentGlobalHotKey);
        currentGlobalHotKey = null;
        currentRawGlobalHotKey = null;
    }
    if (!rawGlobalHotKey) {
        return;
    }
    try {
        const electronHotKey = waveKeyToElectronKey(rawGlobalHotKey);
        const ok = globalShortcut.register(electronHotKey, () => {
            fireAndForget(quakeToggle);
        });
        currentRawGlobalHotKey = rawGlobalHotKey;
        currentGlobalHotKey = electronHotKey;
        console.log("registered globalhotkey", rawGlobalHotKey, "=>", electronHotKey, "ok=", ok);
    } catch (e) {
        console.log("error registering global hotkey", rawGlobalHotKey, ":", e);
    }
}

export function initGlobalHotkeyEventSubscription() {
    waveEventSubscribeSingle({
        eventType: "config",
        handler: (event) => {
            try {
                const hotkey = event?.data?.fullconfig?.settings?.["app:globalhotkey"];
                registerGlobalHotkey(hotkey ?? null);
            } catch (e) {
                console.log("error handling config event for globalhotkey", e);
            }
        },
    });
}
