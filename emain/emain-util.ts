// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as electron from "electron";
import { getWebServerEndpoint } from "../frontend/util/endpoints";
import { isPDFPreviewDestination, isPreviewFrameName } from "./moltenterm-app-auth-policy"; // MOLTENTERM-PATCH (#805, #3004)
import { AppBlobPrefix } from "./moltenterm-app-scheme"; // MOLTENTERM-PATCH (#2847)
import { openLinkInApp } from "./moltenterm-external-links"; // MOLTENTERM-PATCH (#663, #2176)

export const WaveAppPathVarName = "WAVETERM_APP_PATH";
export const WaveAppResourcesPathVarName = "WAVETERM_RESOURCES_PATH";
export const WaveAppElectronExecPath = "WAVETERM_ELECTRONEXECPATH";
const PDFViewerExtensionPrefix = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"; // MOLTENTERM-PATCH (#3004)

const MinZoomLevel = 0.4;
const MaxZoomLevel = 2.6;
const ZoomDelta = 0.2;

// Note: Chromium automatically syncs zoom factor across all WebContents
// sharing the same origin/session, so we only need to notify renderers
// to update their CSS/state — not call setZoomFactor on each one.
// We broadcast to all WebContents (including devtools, webviews, etc.) but
// that is safe because "zoom-factor-change" is a custom app-defined event
// that only our renderers listen to; unrecognized IPC messages are ignored.
function broadcastZoomFactorChanged(newZoomFactor: number): void {
    for (const wc of electron.webContents.getAllWebContents()) {
        if (wc.isDestroyed()) {
            continue;
        }
        wc.send("zoom-factor-change", newZoomFactor);
    }
}

export function increaseZoomLevel(webContents: electron.WebContents): void {
    const newZoom = Math.min(MaxZoomLevel, webContents.getZoomFactor() + ZoomDelta);
    webContents.setZoomFactor(newZoom);
    broadcastZoomFactorChanged(newZoom);
}

export function decreaseZoomLevel(webContents: electron.WebContents): void {
    const newZoom = Math.max(MinZoomLevel, webContents.getZoomFactor() - ZoomDelta);
    webContents.setZoomFactor(newZoom);
    broadcastZoomFactorChanged(newZoom);
}

export function resetZoomLevel(webContents: electron.WebContents): void {
    webContents.setZoomFactor(1);
    broadcastZoomFactorChanged(1);
}

export function getElectronExecPath(): string {
    return process.execPath;
}

// not necessarily exact, but we use this to help get us unstuck in certain cases
let lastCtrlShiftSate: boolean = false;

export function delay(ms): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function setCtrlShift(wc: Electron.WebContents, state: boolean) {
    lastCtrlShiftSate = state;
    wc.send("control-shift-state-update", state);
}

export function handleCtrlShiftFocus(sender: Electron.WebContents, focused: boolean) {
    if (!focused) {
        setCtrlShift(sender, false);
    }
}

export function handleCtrlShiftState(sender: Electron.WebContents, waveEvent: WaveKeyboardEvent) {
    if (waveEvent.type == "keyup") {
        if (waveEvent.key === "Control" || waveEvent.key === "Shift") {
            setCtrlShift(sender, false);
        }
        if (waveEvent.key == "Meta") {
            if (waveEvent.control && waveEvent.shift) {
                setCtrlShift(sender, true);
            }
        }
        if (lastCtrlShiftSate) {
            if (!waveEvent.control || !waveEvent.shift) {
                setCtrlShift(sender, false);
            }
        }
        return;
    }
    if (waveEvent.type == "keydown") {
        if (waveEvent.key === "Control" || waveEvent.key === "Shift" || waveEvent.key === "Meta") {
            if (waveEvent.control && waveEvent.shift && !waveEvent.meta) {
                // Set the control and shift without the Meta key
                setCtrlShift(sender, true);
            } else {
                // Unset if Meta is pressed
                setCtrlShift(sender, false);
            }
        }
        return;
    }
}

// MOLTENTERM-PATCH (#1238): a hot reload of the dev server's index.html, at the address electron-vite gave the renderer.
export function isDevServerReload(url: string, rendererUrl: string): boolean {
    if (!rendererUrl) {
        return false;
    }
    try {
        const dev = new URL(rendererUrl);
        const target = new URL(url);
        return target.origin === dev.origin && target.pathname === "/index.html";
    } catch {
        return false;
    }
}

// MOLTENTERM-PATCH (#2176): host is the tab view whose interface navigated; a web page goes to its browser panel.
export function shNavHandler(
    event: Electron.Event<Electron.WebContentsWillNavigateEventParams>,
    url: string,
    host?: Electron.WebContents
) {
    if (isPDFPreviewDestination(url, getWebServerEndpoint())) {
        event.preventDefault();
        return; // Resource capabilities stay in their PDF frame; never log or hand them to an external browser.
    }
    const isDev = !electron.app.isPackaged;
    if (
        isDev &&
        (url.startsWith("http://127.0.0.1:5173/index.html") ||
            url.startsWith("http://localhost:5173/index.html") ||
            url.startsWith("http://127.0.0.1:5174/index.html") ||
            url.startsWith("http://localhost:5174/index.html") ||
            // MOLTENTERM-PATCH (#1238): the dev server's own address, whatever port it took; on any other port the
            // reload went to the developer's browser, a tab per reload.
            isDevServerReload(url, process.env.ELECTRON_RENDERER_URL))
    ) {
        // this is a dev-mode hot-reload, ignore it
        console.log("allowing hot-reload of index.html");
        return;
    }
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("http://") || url.startsWith("file://")) {
        console.log("open external, shNav", url);
        // MOLTENTERM-PATCH (#663): the shared scheme rule (a file: link is shown in its folder, never opened)
        void openLinkInApp(url, host); // MOLTENTERM-PATCH (#2176)
    } else {
        console.log("navigation canceled", url);
    }
}

function frameOrAncestorHasName(frame: Electron.WebFrameMain, name: string): boolean {
    let cur: Electron.WebFrameMain = frame;
    while (cur != null) {
        if (cur.name === name) {
            return true;
        }
        cur = cur.parent;
    }
    return false;
}

// MOLTENTERM-PATCH (#3004): a material's page frame loads its capability resource like the PDF viewer's frame does.
function frameOrAncestorIsPreview(frame: Electron.WebFrameMain): boolean {
    let cur: Electron.WebFrameMain = frame;
    while (cur != null) {
        if (isPreviewFrameName(cur.name)) {
            return true;
        }
        cur = cur.parent;
    }
    return false;
}

function frameHoldsPreviewDocument(frame: Electron.WebFrameMain): boolean {
    return typeof frame.url === "string" && isPDFPreviewDestination(frame.url, getWebServerEndpoint());
}

// MOLTENTERM-PATCH (#3004): a frame inside one that holds a capability document: the PDF viewer's own frames, and whatever
// a page managed to put in its frame (the policy of a page closes `frame-src`, this does not rely on it). A page's script
// may change its frame's name (`window.name`), never the document the frame holds, so these decide, not the name.
function hasPreviewAncestor(frame: Electron.WebFrameMain): boolean {
    let cur: Electron.WebFrameMain = frame.parent;
    while (cur != null) {
        if (frameHoldsPreviewDocument(cur)) {
            return true;
        }
        cur = cur.parent;
    }
    return false;
}

// What the PDF viewer's own frames may go to besides a capability address: its extension, and a blob of the page's own
// origin.
function isPDFViewerDestination(url: string): boolean {
    return url.startsWith(AppBlobPrefix) || url.startsWith(PDFViewerExtensionPrefix);
}

export function shFrameNavHandler(
    event: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>,
    host?: Electron.WebContents // MOLTENTERM-PATCH (#2176)
) {
    if (!event.frame?.parent) {
        // only use this handler to process iframe events (non-iframe events go to shNavHandler)
        return;
    }
    const url = event.url;
    const previewResource = isPDFPreviewDestination(url, getWebServerEndpoint());
    console.log(`frame-navigation url=${previewResource ? "[PDF resource]" : url} frame=${event.frame.name}`);
    const underPreview = hasPreviewAncestor(event.frame);
    if (!previewResource && (underPreview || frameHoldsPreviewDocument(event.frame))) {
        // Before the name branches below: a page that renames its frame "webview" or "tsunami:…" must not reach the
        // browser panel or a local port, and one that calls itself "pdfview" must not reach a local file. The frame that
        // holds the document goes nowhere but to a capability; the PDF viewer's frames inside it go to their extension
        // and their blob as well.
        if (underPreview && isPDFViewerDestination(url)) {
            return;
        }
        event.preventDefault();
        console.log("frame navigation canceled, under a preview document", event.frame.name);
        return;
    }
    if (previewResource) {
        if (!frameOrAncestorIsPreview(event.frame)) event.preventDefault();
        return;
    }
    if (event.frame.name == "webview") {
        // "webview" links always open in new window
        // this will *not* effect the initial load because srcdoc does not count as an electron navigation
        console.log("open external, frameNav", url);
        event.preventDefault();
        void openLinkInApp(url, host); // MOLTENTERM-PATCH (#663, #2176)
        return;
    }
    if (
        frameOrAncestorHasName(event.frame, "pdfview") &&
        (url.startsWith(AppBlobPrefix) || // MOLTENTERM-PATCH (#2847): a blob of the page's own origin, which was blob:file:/// for a file page
            url.startsWith(PDFViewerExtensionPrefix) ||
            url.startsWith(getWebServerEndpoint() + "/wave/stream-file?") ||
            url.startsWith(getWebServerEndpoint() + "/wave/stream-file/") ||
            url.startsWith(getWebServerEndpoint() + "/wave/stream-local-file?"))
    ) {
        // allowed
        return;
    }
    if (event.frame.name != null && event.frame.name.startsWith("tsunami:")) {
        // Parse port from frame name: tsunami:[port]:[blockid]
        const nameParts = event.frame.name.split(":");
        const expectedPort = nameParts.length >= 2 ? nameParts[1] : null;

        try {
            const tsunamiUrl = new URL(url);
            if (
                tsunamiUrl.protocol === "http:" &&
                tsunamiUrl.hostname === "localhost" &&
                expectedPort &&
                tsunamiUrl.port === expectedPort
            ) {
                // allowed
                return;
            }
            // If navigation is not to expected port, open externally
            event.preventDefault();
            void openLinkInApp(url, host); // MOLTENTERM-PATCH (#663, #2176)
            return;
        } catch (e) {
            // Invalid URL, fall through to prevent navigation
        }
    }
    event.preventDefault();
    console.log("frame navigation canceled", event.frame.name, url);
}

function isWindowFullyVisible(bounds: electron.Rectangle): boolean {
    const displays = electron.screen.getAllDisplays();

    // Helper function to check if a point is inside any display
    function isPointInDisplay(x: number, y: number) {
        for (const display of displays) {
            const { x: dx, y: dy, width, height } = display.bounds;
            if (x >= dx && x < dx + width && y >= dy && y < dy + height) {
                return true;
            }
        }
        return false;
    }

    // Check all corners of the window
    const topLeft = isPointInDisplay(bounds.x, bounds.y);
    const topRight = isPointInDisplay(bounds.x + bounds.width, bounds.y);
    const bottomLeft = isPointInDisplay(bounds.x, bounds.y + bounds.height);
    const bottomRight = isPointInDisplay(bounds.x + bounds.width, bounds.y + bounds.height);

    return topLeft && topRight && bottomLeft && bottomRight;
}

function findDisplayWithMostArea(bounds: electron.Rectangle): electron.Display {
    const displays = electron.screen.getAllDisplays();
    let maxArea = 0;
    let bestDisplay = null;

    for (let display of displays) {
        const { x, y, width, height } = display.bounds;
        const overlapX = Math.max(0, Math.min(bounds.x + bounds.width, x + width) - Math.max(bounds.x, x));
        const overlapY = Math.max(0, Math.min(bounds.y + bounds.height, y + height) - Math.max(bounds.y, y));
        const overlapArea = overlapX * overlapY;

        if (overlapArea > maxArea) {
            maxArea = overlapArea;
            bestDisplay = display;
        }
    }

    return bestDisplay;
}

function adjustBoundsToFitDisplay(bounds: electron.Rectangle, display: electron.Display): electron.Rectangle {
    const { x: dx, y: dy, width: dWidth, height: dHeight } = display.workArea;
    let { x, y, width, height } = bounds;

    // Adjust width and height to fit within the display's work area
    width = Math.min(width, dWidth);
    height = Math.min(height, dHeight);

    // Adjust x to ensure the window fits within the display
    if (x < dx) {
        x = dx;
    } else if (x + width > dx + dWidth) {
        x = dx + dWidth - width;
    }

    // Adjust y to ensure the window fits within the display
    if (y < dy) {
        y = dy;
    } else if (y + height > dy + dHeight) {
        y = dy + dHeight - height;
    }
    return { x, y, width, height };
}

export function ensureBoundsAreVisible(bounds: electron.Rectangle): electron.Rectangle {
    if (!isWindowFullyVisible(bounds)) {
        let targetDisplay = findDisplayWithMostArea(bounds);

        if (!targetDisplay) {
            targetDisplay = electron.screen.getPrimaryDisplay();
        }

        return adjustBoundsToFitDisplay(bounds, targetDisplay);
    }
    return bounds;
}

export function waveKeyToElectronKey(waveKey: string): string {
    const waveParts = waveKey.split(":");
    const electronParts: Array<string> = waveParts.map((part: string) => {
        const digitRegexpMatch = new RegExp("^c{Digit([0-9])}$").exec(part);
        const numpadRegexpMatch = new RegExp("^c{Numpad([0-9])}$").exec(part);
        const lowercaseCharMatch = new RegExp("^([a-z])$").exec(part);
        if (part == "ArrowUp") {
            return "Up";
        }
        if (part == "ArrowDown") {
            return "Down";
        }
        if (part == "ArrowLeft") {
            return "Left";
        }
        if (part == "ArrowRight") {
            return "Right";
        }
        if (part == "Soft1") {
            return "F21";
        }
        if (part == "Soft2") {
            return "F22";
        }
        if (part == "Soft3") {
            return "F23";
        }
        if (part == "Soft4") {
            return "F24";
        }
        if (part == " ") {
            return "Space";
        }
        if (part == "CapsLock") {
            return "Capslock";
        }
        if (part == "NumLock") {
            return "Numlock";
        }
        if (part == "ScrollLock") {
            return "Scrolllock";
        }
        if (part == "AudioVolumeUp") {
            return "VolumeUp";
        }
        if (part == "AudioVolumeDown") {
            return "VolumeDown";
        }
        if (part == "AudioVolumeMute") {
            return "VolumeMute";
        }
        if (part == "MediaTrackNext") {
            return "MediaNextTrack";
        }
        if (part == "MediaTrackPrevious") {
            return "MediaPreviousTrack";
        }
        if (part == "Decimal") {
            return "numdec";
        }
        if (part == "Add") {
            return "numadd";
        }
        if (part == "Subtract") {
            return "numsub";
        }
        if (part == "Multiply") {
            return "nummult";
        }
        if (part == "Divide") {
            return "numdiv";
        }
        if (digitRegexpMatch && digitRegexpMatch.length > 1) {
            return digitRegexpMatch[1];
        }
        if (numpadRegexpMatch && numpadRegexpMatch.length > 1) {
            return `num${numpadRegexpMatch[1]}`;
        }
        if (lowercaseCharMatch && lowercaseCharMatch.length > 1) {
            return lowercaseCharMatch[1].toUpperCase();
        }

        return part;
    });
    return electronParts.join("+");
}
