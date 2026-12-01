// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Sign-in popups in the in-app engine (FR-BRW-003, DS-BRW-003). Wave denied every window.open of a page and turned it
// into a new tab, so window.open returned null and a sign-in that posts its result to window.opener could never
// finish. A window meant as a popup (size or "popup" feature, or an empty window its opener fills) is now a real
// child window of the MoltenTerm window, with its opener; links and feature-less window.open still become panel tabs
// (#140). A provider refusal seen in a popup closes it and asks the opener's panel tab to show the refusal bar.

import type { BrowserWindow, HandlerDetails, WebContents, WindowOpenHandlerResponse } from "electron";
import {
    centerIn,
    classifyWindowOpen,
    detectSignInRefusal,
    popupBounds,
    popupTitle,
    WindowOpenDeny,
    WindowOpenPopup,
    WindowOpenSystem,
} from "../frontend/moltenterm-shell/browser/browser-popup";
import type { WaveTabView } from "./emain-tabview";
import { getWaveWindowById } from "./emain-window";
import { isBackgroundMode } from "./moltenterm-background";
import { openExternalLink } from "./moltenterm-external-links";
import { mt } from "./moltenterm-i18n"; // MOLTENTERM-PATCH (#2727)
import { familyOfContents, onPrivateFamilyCleared } from "./moltenterm-private-sessions"; // MOLTENTERM-PATCH (#2727)

// Received by emain/preload.ts, which dispatches it to the panel webview that opened the popup.
export const SignInRefusedChannel = "moltenterm-signin-refused";
const NewWindowChannel = "webview-new-window";

function alive(wc: WebContents): boolean {
    return wc != null && !wc.isDestroyed();
}

// guest is the panel tab's webview; source is the page asking (the guest, or a popup it opened).
function handleWindowOpen(
    tabView: WaveTabView,
    guest: WebContents,
    source: WebContents,
    details: HandlerDetails
): WindowOpenHandlerResponse {
    if (!alive(guest) || !alive(source) || !alive(tabView.webContents)) {
        return { action: "deny" };
    }
    const kind = classifyWindowOpen(details);
    if (kind === WindowOpenDeny) {
        console.log("molten popup: window.open of a non-web page dropped");
        return { action: "deny" };
    }
    if (kind === WindowOpenSystem) {
        void openExternalLink(details.url, source);
        return { action: "deny" };
    }
    if (kind !== WindowOpenPopup) {
        // Wave's behaviour: the panel opens the page as a tab of the webview that asked.
        tabView.webContents.send(NewWindowChannel, guest.id, details);
        return { action: "deny" };
    }
    const parent = parentWindowOf(tabView, source);
    const bounds = popupBounds(details.features);
    const placed =
        bounds.x != null ? { x: bounds.x, y: bounds.y } : parent != null ? centerIn(bounds, parent.getBounds()) : {};
    return {
        action: "allow",
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
            ...placed,
            width: bounds.width,
            height: bounds.height,
            parent: parent ?? undefined,
            // The constructor shows a window natively, past the background test mode's show (#495): there,
            // configurePopup shows it.
            show: !isBackgroundMode(),
            autoHideMenuBar: true,
            fullscreenable: false,
            webPreferences: {
                contextIsolation: true,
                sandbox: true,
                nodeIntegration: false,
                webviewTag: false,
            },
        },
    };
}

// A popup opened from a popup stacks on it; the first one on the MoltenTerm window.
function parentWindowOf(tabView: WaveTabView, source: WebContents): Electron.BaseWindow {
    const popup = popupWindows.get(source.id);
    if (popup != null && !popup.isDestroyed()) {
        return popup;
    }
    return getWaveWindowById(tabView.waveWindowId) ?? null;
}

const popupWindows = new Map<number, BrowserWindow>();
// Each popup's panel tab (its first opener's webview): a site permission a popup asks for is asked in that tab (#663).
const popupGuests = new Map<number, WebContents>();
// The immediate opener's id stays readable after that webContents is destroyed, for download-only inheritance (#1985).
const popupOpeners = new Map<number, number>();

export function popupOpenerIdOf(wcId: number): number {
    return popupOpeners.get(wcId) ?? null;
}

// The panel tab's webview a popup belongs to, or null when wcId is not a popup of the browser panel.
export function popupGuestOf(wcId: number): WebContents {
    const guest = popupGuests.get(wcId);
    return alive(guest) ? guest : null;
}

export function isPanelPopup(wcId: number): boolean {
    return popupGuests.has(wcId);
}

// A popup of a private or discreet page lives in that page's session and goes with it (#2727): when the session is
// cleared, a sign-in window still open would keep a signed-in page and its title on screen.
let closesWithSession = false;

function closePopupsOfSession(session: unknown): void {
    for (const win of Array.from(popupWindows.values())) {
        if (!win.isDestroyed() && win.webContents.session === session) {
            win.close();
        }
    }
}

// What the window is titled: the site and the page for the usual session, the mode alone for a private one, since the
// window list, the task switcher and a screen capture show a title and a private page keeps no address (#2727).
function titleOfPopup(wc: WebContents): string {
    const family = familyOfContents(wc);
    if (family == null) {
        return popupTitle(wc.getURL(), wc.getTitle());
    }
    return mt(family.mode === "discreet" ? "browser.private.titleDiscreet" : "browser.private.titlePrivate");
}

function configurePopup(tabView: WaveTabView, guest: WebContents, win: BrowserWindow, openerId: number): void {
    const wc = win.webContents;
    const wcId = wc.id;
    popupWindows.set(wcId, win);
    popupGuests.set(wcId, guest);
    popupOpeners.set(wcId, openerId);
    if (!closesWithSession) {
        closesWithSession = true;
        onPrivateFamilyCleared((family) => closePopupsOfSession(family.session));
    }
    if (isBackgroundMode()) {
        win.show();
    }
    wc.setWindowOpenHandler((details) => handleWindowOpen(tabView, guest, wc, details));
    wc.on("did-create-window", (child) => configurePopup(tabView, guest, child, wc.id));
    const updateTitle = () => {
        if (!win.isDestroyed()) {
            win.setTitle(titleOfPopup(wc));
        }
    };
    if (familyOfContents(wc) != null) {
        updateTitle();
    }
    wc.on("page-title-updated", (e) => {
        e.preventDefault();
        updateTitle();
    });
    const checkRefusal = (url: string) => {
        updateTitle();
        const refusal = detectSignInRefusal(url);
        if (refusal == null) {
            return;
        }
        console.log("molten popup: sign-in refused by", refusal.provider);
        if (alive(tabView.webContents) && alive(guest)) {
            tabView.webContents.send(SignInRefusedChannel, guest.id, refusal);
        }
        if (!win.isDestroyed()) {
            win.close();
        }
    };
    wc.on("did-navigate", (_e, url) => checkRefusal(url));
    wc.on("did-navigate-in-page", (_e, url, isMainFrame) => {
        if (isMainFrame) {
            checkRefusal(url);
        }
    });
    // The app menu has no Cmd+W accelerator (the tab view handles it), so the popup closes itself.
    wc.on("before-input-event", (e, input) => {
        if (input.type !== "keyDown" || input.key.toLowerCase() !== "w") {
            return;
        }
        const mod = process.platform === "darwin" ? input.meta : input.control;
        if (!mod || input.shift || input.alt) {
            return;
        }
        e.preventDefault();
        if (!win.isDestroyed()) {
            win.close();
        }
    });
    // Read now: a closed window is destroyed, and calling any of its methods throws.
    const parent: Electron.BaseWindow = win.getParentWindow();
    win.on("closed", () => {
        popupWindows.delete(wcId);
        popupGuests.delete(wcId);
        popupOpeners.delete(wcId);
        if (parent != null && !parent.isDestroyed()) {
            parent.focus();
        }
        // Back to the page that opened the popup, unless that was another popup still open.
        const waveWindow = getWaveWindowById(tabView.waveWindowId);
        if (alive(guest) && waveWindow != null && parent === waveWindow) {
            guest.focus();
        }
    });
}

// Called for each webview a tab view attaches (the browser panel's tabs).
export function attachWebviewWindowOpen(tabView: WaveTabView, guest: WebContents): void {
    guest.setWindowOpenHandler((details) => handleWindowOpen(tabView, guest, guest, details));
    guest.on("did-create-window", (win) => configurePopup(tabView, guest, win, guest.id));
}
