// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a <webview> may attach with (#1961, FR-BRW-014). The tag's attributes come from the app renderer, so a renderer
// bug (an injected `nodeintegration`, `webpreferences="contextIsolation=no"` or a `preload` pointing elsewhere) would
// hand a web page Node or an unreviewed preload. Main fixes the guest's preferences whatever the tag asked for: no Node,
// isolated and sandboxed, web security on, no nested webviews, and only MoltenTerm's own page preload.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppScheme } from "./moltenterm-app-scheme";

// Schemes a guest never starts on: script URLs, the engine's own pages and the app's own page scheme (#2847).
const RefusedSrcSchemes = [
    ...["javascript:", "vbscript:", "chrome:", "devtools:", "chrome-devtools:", "view-source:"],
    `${AppScheme}:`,
];

type Preferences = Record<string, unknown>;

// The one preload a guest may run (emain/preload-webview.ts, built by electron.vite.config.ts).
export function webviewPreloadFile(appBasePath: string): string {
    return path.join(appBasePath, "preload", "preload-webview.cjs");
}

function samePath(a: string, b: string): boolean {
    return path.resolve(a) === path.resolve(b);
}

function preloadPath(value: unknown): string {
    if (typeof value !== "string" || value === "") {
        return null;
    }
    if (!value.startsWith("file:")) {
        return value;
    }
    try {
        return fileURLToPath(value);
    } catch {
        return null;
    }
}

// A src as the URL parser reads it: the control characters and spaces before it go, and the tabs and line breaks inside
// it (`java\tscript:` is `javascript:`), as the webview tag does.
function readSrc(src: string): string {
    // eslint-disable-next-line no-control-regex
    return src.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
}

// A guest never starts on a script URL, an engine page or the app's own scheme, and never on an address without a
// scheme: the tag would read it against the app page, which the app scheme serves (#2847). The panel gives a webview an
// absolute address (panelAddress, frontend/moltenterm-shell/browser/local-page.ts), so a relative one is a mistake or an
// attack, and what it would load is not what any question showed.
export function refusedWebviewSrc(src: unknown): boolean {
    if (typeof src !== "string") {
        return false;
    }
    const text = readSrc(src);
    if (text === "") {
        return false;
    }
    const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(text)?.[1]?.toLowerCase();
    return scheme == null || RefusedSrcSchemes.includes(scheme);
}

// Rewrites preferences in place; returns false when the webview must not attach at all.
export function hardenWebviewAttach(
    preferences: Preferences,
    params: Record<string, unknown>,
    pagePreload: string
): boolean {
    if (refusedWebviewSrc(params?.src)) {
        return false;
    }
    preferences.nodeIntegration = false;
    preferences.nodeIntegrationInSubFrames = false;
    preferences.nodeIntegrationInWorker = false;
    preferences.contextIsolation = true;
    preferences.sandbox = true;
    preferences.webSecurity = true;
    preferences.allowRunningInsecureContent = false;
    preferences.experimentalFeatures = false;
    preferences.webviewTag = false;
    delete preferences.enableBlinkFeatures;
    delete preferences.preloadURL;
    const preload = preloadPath(preferences.preload);
    if (preload == null || pagePreload == null || !samePath(preload, pagePreload)) {
        delete preferences.preload;
    }
    return true;
}
