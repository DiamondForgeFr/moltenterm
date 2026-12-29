// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as electron from "electron";
// MOLTENTERM-PATCH (#806): authorize application frames before every privileged IPC handler.
import { handleAppIpc, onAppIpc, onGuestIpc } from "./moltenterm-privileged-ipc";
import { readRendererEnvironment } from "./moltenterm-renderer-env";
import { FastAverageColor } from "fast-average-color";
import fs from "fs";
import * as child_process from "node:child_process";
import * as path from "path";
import { PNG } from "pngjs";
import { Readable } from "stream";
import { RpcApi } from "../frontend/app/store/wshclientapi";
import { getWebServerEndpoint } from "../frontend/util/endpoints";
import * as keyutil from "../frontend/util/keyutil";
import { fireAndForget, parseDataUrl } from "../frontend/util/util";
import {
    incrementTermCommandsDurable,
    incrementTermCommandsRemote,
    incrementTermCommandsRun,
    incrementTermCommandsWsl,
    setWasActive,
} from "./emain-activity";
import { createBuilderWindow, getAllBuilderWindows, getBuilderWindowByWebContentsId } from "./emain-builder";
import { unamePlatform } from "./emain-platform";
import { getWaveTabViewByWebContentsId } from "./emain-tabview";
import { handleCtrlShiftState } from "./emain-util";
import { getWaveVersion } from "./emain-wavesrv";
import { createNewWaveWindow, getWaveWindowByWebContentsId } from "./emain-window";
import { ElectronWshClient } from "./emain-wsh";
import { initMoltentermBrowserAgent, isAgentInput } from "./moltenterm-browseragent"; // MOLTENTERM-PATCH (#300, #302)
import { initMoltentermBrowserInspector } from "./moltenterm-browser-inspector"; // MOLTENTERM-PATCH (#2310)
import { makeOrderProbe } from "./moltenterm-bitmap-order"; // MOLTENTERM-PATCH (#2843)
import { isFlatFrame } from "./moltenterm-carpet-thumb-store"; // MOLTENTERM-PATCH (#1814)
import { initMoltentermContextMenu } from "./moltenterm-contextmenu";
import { initMoltentermDialogs } from "./moltenterm-dialogs"; // MOLTENTERM-PATCH (#30)
import { expectFileDownload } from "./moltenterm-downloads"; // MOLTENTERM-PATCH (#2163)
import { openExternalLink, openLinkInApp } from "./moltenterm-external-links"; // MOLTENTERM-PATCH (#663, #2310)
import { initContextsIpc } from "./moltenterm-contexts-ipc"; // MOLTENTERM-PATCH (#2476)
import { initFileClipboardIpc } from "./moltenterm-file-clipboard"; // MOLTENTERM-PATCH (#2115)
import { initFileTrashIpc } from "./moltenterm-file-trash"; // MOLTENTERM-PATCH (#2899)
import { initNativePathIpc } from "./moltenterm-native-path"; // MOLTENTERM-PATCH (#1575)
import { mt } from "./moltenterm-i18n"; // MOLTENTERM-PATCH (#623)
import { initMoltentermUpdate } from "./moltenterm-update"; // MOLTENTERM-PATCH (#64)
import { initMoltentermReleaseInstall } from "./moltenterm-release-install"; // MOLTENTERM-PATCH (#1860)
import { initMoltentermAccessibility } from "./moltenterm-accessibility"; // MOLTENTERM-PATCH (#808)
import { initMoltentermWindowButtons } from "./moltenterm-window-buttons"; // MOLTENTERM-PATCH (#1216)
import { liveWebContentsFromId } from "./moltenterm-webcontents-id"; // MOLTENTERM-PATCH (#928)
import { initSwitchPicture } from "./moltenterm-switch-picture-live"; // MOLTENTERM-PATCH (#2375)
import { captureSidebarBitmap } from "./moltenterm-sidebar-bitmap"; // MOLTENTERM-PATCH (#2843)
import { initMoltentermWindowLook } from "./moltenterm-window-look"; // MOLTENTERM-PATCH (#1281)
import { sendKeyNotice } from "./moltenterm-key-notice"; // MOLTENTERM-PATCH (#1242)
import { clearFaviconCache } from "./moltenterm-favicons"; // MOLTENTERM-PATCH (#1962)

// MOLTENTERM-PATCH (#1545, #1814, #2843): a width asks for a JPEG thumbnail, bitmap for the raw pixels of the sidebar snapshot
type CaptureOpts = { width?: number; flatSkipTop?: number; bitmap?: boolean };

let webviewFocusId: number = null;
let webviewKeys: string[] = [];

export function openBuilderWindow(appId?: string) {
    const normalizedAppId = appId || "";
    const existingBuilderWindows = getAllBuilderWindows();
    const existingWindow = existingBuilderWindows.find((win) => win.builderAppId === normalizedAppId);
    if (existingWindow) {
        existingWindow.focus();
        return;
    }
    fireAndForget(() => createBuilderWindow(normalizedAppId));
}

type UrlInSessionResult = {
    stream: Readable;
    mimeType: string;
    fileName: string;
};

function getSingleHeaderVal(headers: Record<string, string | string[]>, key: string): string {
    const val = headers[key];
    if (val == null) {
        return null;
    }
    if (Array.isArray(val)) {
        return val[0];
    }
    return val;
}

function cleanMimeType(mimeType: string): string {
    if (mimeType == null) {
        return null;
    }
    const parts = mimeType.split(";");
    return parts[0].trim();
}

function getFileNameFromUrl(url: string): string {
    try {
        const pathname = new URL(url).pathname;
        const filename = pathname.substring(pathname.lastIndexOf("/") + 1);
        return filename;
    } catch (e) {
        return null;
    }
}

function getUrlInSession(session: Electron.Session, url: string): Promise<UrlInSessionResult> {
    return new Promise((resolve, reject) => {
        if (url.startsWith("data:")) {
            try {
                const parsed = parseDataUrl(url);
                const buffer = Buffer.from(parsed.buffer);
                const readable = Readable.from(buffer);
                resolve({ stream: readable, mimeType: parsed.mimeType, fileName: "image" });
            } catch (err) {
                return reject(err);
            }
            return;
        }
        const request = electron.net.request({
            url,
            method: "GET",
            session,
        });
        const readable = new Readable({
            read() {},
        });
        request.on("response", (response) => {
            const statusCode = response.statusCode;
            if (statusCode < 200 || statusCode >= 300) {
                readable.destroy();
                request.abort();
                reject(new Error(`HTTP request failed with status ${statusCode}: ${response.statusMessage || ""}`));
                return;
            }

            const mimeType = cleanMimeType(getSingleHeaderVal(response.headers, "content-type"));
            const fileName = getFileNameFromUrl(url) || "image";
            response.on("data", (chunk) => {
                readable.push(chunk);
            });
            response.on("end", () => {
                readable.push(null);
                resolve({ stream: readable, mimeType, fileName });
            });
            response.on("error", (err) => {
                readable.destroy(err);
                reject(err);
            });
        });
        request.on("error", (err) => {
            readable.destroy(err);
            reject(err);
        });
        request.end();
    });
}

function saveImageFileWithNativeDialog(
    sender: electron.WebContents,
    defaultFileName: string,
    mimeType: string,
    readStream: Readable
) {
    if (defaultFileName == null || defaultFileName == "") {
        defaultFileName = "image";
    }
    // MOLTENTERM-PATCH (#371): Wave uses BaseWindow and an owned tab WebContentsView.
    const ww = getWaveWindowByWebContentsId(sender.id) ?? electron.BrowserWindow.fromWebContents(sender);
    if (ww == null) {
        readStream.destroy();
        return;
    }
    const mimeToExtension: { [key: string]: string } = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/gif": "gif",
        "image/webp": "webp",
        "image/bmp": "bmp",
        "image/tiff": "tiff",
        "image/heic": "heic",
        "image/svg+xml": "svg",
    };
    function addExtensionIfNeeded(fileName: string, mimeType: string): string {
        const extension = mimeToExtension[mimeType];
        if (!path.extname(fileName) && extension) {
            return `${fileName}.${extension}`;
        }
        return fileName;
    }
    defaultFileName = addExtensionIfNeeded(defaultFileName, mimeType);
    electron.dialog
        .showSaveDialog(ww, {
            title: "Save Image",
            defaultPath: defaultFileName,
            filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic"] }],
        })
        .then((file) => {
            if (file.canceled) {
                readStream.destroy();
                return;
            }
            const writeStream = fs.createWriteStream(file.filePath);
            readStream.pipe(writeStream);
            writeStream.on("finish", () => {
                console.log("saved file", file.filePath);
            });
            writeStream.on("error", (err) => {
                console.log("error saving file (writeStream)", err);
                readStream.destroy();
            });
            readStream.on("error", (err) => {
                console.error("error saving file (readStream)", err);
                writeStream.destroy();
            });
        })
        .catch((err) => {
            console.log("error trying to save file", err);
        });
}

// MOLTENTERM-PATCH (#371): owned, captured context-menu actions.
export function initIpcHandlers() {
    initMoltentermAccessibility(); // MOLTENTERM-PATCH (#808): read-only OS accessibility state.
    initMoltentermWindowButtons(); // MOLTENTERM-PATCH (#1216): the window buttons follow the hidden sidebar.
    initMoltentermWindowLook(); // MOLTENTERM-PATCH (#1281): the workspace's opacity and blur.
    initSwitchPicture(); // MOLTENTERM-PATCH (#2375): the intent that prepares a switch's picture.
    initMoltentermContextMenu(async (host, guest, source, valid) => {
        const result = await getUrlInSession(guest.session, source);
        if (!valid()) {
            result.stream.destroy();
            return;
        }
        saveImageFileWithNativeDialog(host, result.fileName, result.mimeType, result.stream);
    });
    initMoltentermDialogs(); // MOLTENTERM-PATCH (#30): folder and image pickers of the Moltenterm shell
    initMoltentermUpdate(); // MOLTENTERM-PATCH (#64): gold updates
    initMoltentermReleaseInstall(); // MOLTENTERM-PATCH (#1860): the in-app update of a release
    // MOLTENTERM-PATCH (#300, #302, #971): a download the agent's tab starts waits for the user's Allow (route
    // molten:browseragent); taking a tab over is the user's explicit act in the panel, never a click in the page
    initMoltentermBrowserAgent(async (blockId, browserTabId, host) => {
        try {
            const answer = await ElectronWshClient.wshRpcCall(
                "moltenbrowseragentdownload",
                { blockid: blockId, browsertabid: browserTabId, host },
                { route: "molten:browseragent", timeout: 130000 }
            );
            return { allow: answer?.allow === true, agentname: answer?.agentname };
        } catch (e) {
            console.log("molten browser agent: download answer failed", e);
            return false;
        }
    });
    // MOLTENTERM-PATCH (#2310): a web page panel's developer tools, docked in the tab view, and its site data
    initMoltentermBrowserInspector({
        parentOf: (host) => getWaveTabViewByWebContentsId(host.id),
        openLink: (url, host) => fireAndForget(() => openLinkInApp(url, host)),
        mac: unamePlatform === "darwin",
    });
    // MOLTENTERM-PATCH (#663): one scheme rule for every link handed to the system (emain/moltenterm-external-links.ts)
    onAppIpc("open-external", (event, url) => {
        fireAndForget(() => openExternalLink(url, event.sender));
    });

    onGuestIpc("webview-mouse-navigate", (event: electron.IpcMainEvent, direction: string) => {
        if (direction === "back") {
            event.sender.navigationHistory.goBack();
        } else if (direction === "forward") {
            event.sender.navigationHistory.goForward();
        }
    });

    onAppIpc("download", (event, payload) => {
        const baseName = encodeURIComponent(path.basename(payload.filePath));
        const streamingUrl =
            getWebServerEndpoint() + "/wave/stream-file/" + baseName + "?path=" + encodeURIComponent(payload.filePath);
        // MOLTENTERM-PATCH (#2163): the Files panel's Download shows in Brokk's Downloads like a page's download.
        expectFileDownload(streamingUrl, payload.filePath);
        event.sender.downloadURL(streamingUrl);
    });

    onAppIpc("get-cursor-point", (event) => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (tabView == null) {
            event.returnValue = null;
            return;
        }
        const screenPoint = electron.screen.getCursorScreenPoint();
        const windowRect = tabView.getBounds();
        const retVal: Electron.Point = {
            x: screenPoint.x - windowRect.x,
            y: screenPoint.y - windowRect.y,
        };
        event.returnValue = retVal;
    });

    const sidebarBitmapOrder = makeOrderProbe((pixel) =>
        electron.nativeImage.createFromBitmap(pixel, { width: 1, height: 1 }).toPNG()
    ); // MOLTENTERM-PATCH (#2843)

    handleAppIpc("capture-screenshot", async (event, rect, opts?: CaptureOpts) => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (!tabView) {
            throw new Error("No tab view found for the given webContents id");
        }
        // MOLTENTERM-PATCH (#2843): the sidebar snapshot's capture is the raw pixels of the view, never an encoded
        // image: a PNG encoded here blocks every window's input for 15 to 40 ms (moltenterm-sidebar-bitmap.ts).
        if (opts?.bitmap === true) {
            return await captureSidebarBitmap(tabView, rect, sidebarBitmapOrder);
        }
        // MOLTENTERM-PATCH (#2438): a view the hidden-view budget hid captures its own sidebar too, painted for the capture
        // without being shown to its page (which would run its visibility handlers, a switch's among them).
        // MOLTENTERM-PATCH (#2843): the sidebar snapshot no longer takes this path (a hidden view's is the same
        // `stayHidden` capture, in moltenterm-sidebar-bitmap.ts).
        let image = await tabView.webContents.capturePage(rect, { stayHidden: !tabView.getVisible() });
        // MOLTENTERM-PATCH (#1545): a thumbnail for the 360 view's peeks and tab previews, resized here and sent as a
        // JPEG, so the renderer never holds full-size captures of every carpet panel.
        const thumbWidth = Number(opts?.width);
        if (Number.isFinite(thumbWidth) && thumbWidth > 0) {
            const width = Math.min(Math.round(thumbWidth), 1024);
            if (image.getSize().width > width) {
                image = image.resize({ width, quality: "good" });
            }
            // MOLTENTERM-PATCH (#1814): a frame of one flat colour identifies nothing; the empty answer keeps the
            // panel's previous thumbnail.
            if (isFlatFrame(image.toBitmap(), image.getSize(), opts?.flatSkipTop)) {
                return "";
            }
            return `data:image/jpeg;base64,${image.toJPEG(72).toString("base64")}`;
        }
        const base64String = image.toPNG().toString("base64");
        return `data:image/png;base64,${base64String}`;
    });

    onAppIpc("get-env", (event, varName) => {
        event.returnValue = readRendererEnvironment(varName);
    });

    onAppIpc("get-about-modal-details", (event) => {
        event.returnValue = getWaveVersion() as AboutModalDetails;
    });

    onAppIpc("get-zoom-factor", (event) => {
        event.returnValue = event.sender.getZoomFactor();
    });

    const hasBeforeInputRegisteredMap = new Map<number, boolean>();

    onAppIpc("webview-focus", (event: Electron.IpcMainEvent, focusedId: number) => {
        webviewFocusId = focusedId;
        console.log("webview-focus", focusedId);
        if (focusedId == null) {
            return;
        }
        const webviewWc = liveWebContentsFromId(focusedId); // MOLTENTERM-PATCH (#928)
        if (webviewWc == null) {
            webviewFocusId = null;
            return;
        }
        registerWebviewKeys(webviewWc, event.sender);
    });

    // MOLTENTERM-PATCH (#1722): every page gets the handler when it is created, and a page that has the keyboard focus
    // counts as focused even when the window never reported it (a page focused before its first dom-ready, or focused
    // again by a click while it was still the window's active element): ⌘R and the other browser keys did nothing.
    electron.app.on("web-contents-created", (_event, wc) => {
        if (wc.getType() !== "webview") {
            return;
        }
        registerWebviewKeys(wc, null);
    });

    function registerWebviewKeys(webviewWc: Electron.WebContents, reportedParent: Electron.WebContents) {
        const focusedId = webviewWc.id;
        if (!hasBeforeInputRegisteredMap.get(focusedId)) {
            hasBeforeInputRegisteredMap.set(focusedId, true);
            webviewWc.on("before-input-event", (e, input) => {
                // MOLTENTERM-PATCH (#302): keys an agent sends to its page (cmd+w, cmd+t…) stay in the page: they never
                // reach MoltenTerm's shortcuts.
                if (isAgentInput(webviewWc.id, input)) {
                    return;
                }
                const parentWc = reportedParent ?? webviewWc.hostWebContents;
                if (parentWc == null || parentWc.isDestroyed()) {
                    return;
                }
                let waveEvent = keyutil.adaptFromElectronKeyEvent(input);
                handleCtrlShiftState(parentWc, waveEvent);
                if (webviewFocusId != focusedId && !webviewWc.isFocused()) {
                    return;
                }
                sendKeyNotice(parentWc, waveEvent); // MOLTENTERM-PATCH (#1242): the shortcut overlay's hold and close
                if (input.type != "keyDown") {
                    return;
                }
                for (let keyDesc of webviewKeys) {
                    if (keyutil.checkKeyPressed(waveEvent, keyDesc)) {
                        e.preventDefault();
                        // MOLTENTERM-PATCH (#1722): the page's id lets the window hand the key to the panel holding it
                        parentWc.send("reinject-key", waveEvent, webviewWc.id);
                        console.log("webview reinject-key", keyDesc);
                        return;
                    }
                }
            });
            webviewWc.on("destroyed", () => {
                hasBeforeInputRegisteredMap.delete(focusedId);
            });
        }
    }

    onAppIpc("register-global-webview-keys", (event, keys: string[]) => {
        webviewKeys = keys ?? [];
    });

    onAppIpc("set-keyboard-chord-mode", (event) => {
        event.returnValue = null;
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        tabView?.setKeyboardChordMode(true);
    });

    handleAppIpc("set-is-active", () => {
        setWasActive(true);
    });

    const fac = new FastAverageColor();
    onAppIpc("update-window-controls-overlay", async (event, rect: Dimensions) => {
        if (unamePlatform === "darwin") return;
        try {
            const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
            if (fullConfig?.settings?.["window:nativetitlebar"] && unamePlatform !== "win32") return;

            const zoomFactor = event.sender.getZoomFactor();
            const electronRect: Electron.Rectangle = {
                x: rect.left * zoomFactor,
                y: rect.top * zoomFactor,
                height: rect.height * zoomFactor,
                width: rect.width * zoomFactor,
            };
            const overlay = await event.sender.capturePage(electronRect);
            const overlayBuffer = overlay.toPNG();
            const png = PNG.sync.read(overlayBuffer);
            const color = fac.prepareResult(fac.getColorFromArray4(png.data));
            const ww = getWaveWindowByWebContentsId(event.sender.id);
            if (ww == null) return;
            ww.setTitleBarOverlay({
                color: unamePlatform === "linux" ? color.rgba : "#00000000",
                symbolColor: color.isDark ? "white" : "black",
            });
        } catch (e) {
            console.error("Error updating window controls overlay:", e);
        }
    });

    onAppIpc("quicklook", (event, filePath: string) => {
        if (unamePlatform !== "darwin") return;
        child_process.execFile("/usr/bin/qlmanage", ["-p", filePath], (error, stdout, stderr) => {
            if (error) {
                console.error(`Error opening Quick Look: ${error}`);
            }
        });
    });

    handleAppIpc("clear-webview-storage", async (event, webContentsId: number) => {
        try {
            const wc = electron.webContents.fromId(webContentsId);
            if (wc && wc.session) {
                await wc.session.clearStorageData();
                await clearFaviconCache(); // MOLTENTERM-PATCH (#1962): the sites' icons go with the cookies and storage
                console.log("Cleared cookies and storage for webContentsId:", webContentsId);
            }
        } catch (e) {
            console.error("Failed to clear cookies and storage:", e);
            throw e;
        }
    });

    initNativePathIpc(); // MOLTENTERM-PATCH (#1575): native open and reveal are separate guarded actions
    initFileClipboardIpc(); // MOLTENTERM-PATCH (#2115): the file panel's Copy file puts a file on the clipboard
    initFileTrashIpc(); // MOLTENTERM-PATCH (#2899): the file panel's Move to trash, for the application window only
    initContextsIpc(); // MOLTENTERM-PATCH (#2476): "Open a context in a new window" opens a window on a workspace

    onAppIpc("set-window-init-status", (event, status: "ready" | "wave-ready") => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (tabView != null && tabView.initResolve != null) {
            if (status === "ready") {
                tabView.initResolve();
                if (tabView.savedInitOpts) {
                    console.log("savedInitOpts calling wave-init", tabView.waveTabId);
                    tabView.webContents.send("wave-init", tabView.savedInitOpts);
                }
            } else if (status === "wave-ready") {
                tabView.waveReadyResolve();
            }
            return;
        }

        const builderWindow = getBuilderWindowByWebContentsId(event.sender.id);
        if (builderWindow != null) {
            if (status === "ready") {
                if (builderWindow.savedInitOpts) {
                    console.log("savedInitOpts calling builder-init", builderWindow.savedInitOpts.builderId);
                    builderWindow.webContents.send("builder-init", builderWindow.savedInitOpts);
                }
            }
            return;
        }

        console.log("set-window-init-status: no window found for webContentsId", event.sender.id);
    });

    onAppIpc("fe-log", (event, logStr: string) => {
        console.log("fe-log", logStr);
    });

    onAppIpc(
        "increment-term-commands",
        (event, opts?: { isRemote?: boolean; isWsl?: boolean; isDurable?: boolean }) => {
            incrementTermCommandsRun();
            if (opts?.isRemote) {
                incrementTermCommandsRemote();
            }
            if (opts?.isWsl) {
                incrementTermCommandsWsl();
            }
            if (opts?.isDurable) {
                incrementTermCommandsDurable();
            }
        }
    );

    onAppIpc("native-paste", (event) => {
        event.sender.paste();
    });

    onAppIpc("open-builder", (event, appId?: string) => {
        openBuilderWindow(appId);
    });

    onAppIpc("set-builder-window-appid", (event, appId: string) => {
        const bw = getBuilderWindowByWebContentsId(event.sender.id);
        if (bw == null) {
            return;
        }
        bw.builderAppId = appId;
        console.log("set-builder-window-appid", bw.builderId, appId);
    });

    onAppIpc("open-new-window", () => fireAndForget(createNewWaveWindow));

    onAppIpc("close-builder-window", async (event) => {
        const bw = getBuilderWindowByWebContentsId(event.sender.id);
        if (bw == null) {
            return;
        }
        const builderId = bw.builderId;
        if (builderId) {
            try {
                await RpcApi.SetRTInfoCommand(ElectronWshClient, {
                    oref: `builder:${builderId}`,
                    data: {} as ObjRTInfo,
                    delete: true,
                });
            } catch (e) {
                console.error("Error deleting builder rtinfo:", e);
            }
        }
        bw.destroy();
    });

    onAppIpc("do-refresh", (event) => {
        event.sender.reloadIgnoringCache();
    });

    handleAppIpc("save-text-file", async (event, fileName: string, content: string) => {
        const ww = electron.BrowserWindow.fromWebContents(event.sender);
        if (ww == null) {
            return false;
        }
        const result = await electron.dialog.showSaveDialog(ww, {
            title: mt("dialog.saveScrollback.title"), // MOLTENTERM-PATCH (#623)
            defaultPath: fileName || "session.log",
            filters: [{ name: mt("dialog.saveScrollback.filter"), extensions: ["txt", "log"] }],
        });
        if (result.canceled || !result.filePath) {
            return false;
        }
        try {
            await fs.promises.writeFile(result.filePath, content, "utf-8");
            console.log("saved scrollback to", result.filePath);
            return true;
        } catch (err) {
            console.error("error saving scrollback file", err);
            return false;
        }
    });
}
