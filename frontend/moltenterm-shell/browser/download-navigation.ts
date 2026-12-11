// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A navigation that ends in a download never becomes the page a tab loads again (#2945). The engine starts the download
// and commits no page, so the tab would keep the download's address as its own: every time its webview was created
// again (a workspace coming back, a discarded page shown again, a window restored) the same file was downloaded once
// more. Electron main says which addresses a page's download went through (emain/moltenterm-downloads.ts); the tab
// keeps the page it showed instead, or, opened for the download alone, closes.

import type { BrowserTab } from "./browser-model";
import { isBlankPage } from "./browser-model";

// The event the preload dispatches on the webview whose page started a download (emain/preload.ts).
export const DownloadNavigationEvent = "moltenterm-download-navigation";

export type DownloadNavigation = { urls: string[] };

const MaxChain = 50;

export function isDownloadNavigation(value: unknown): value is DownloadNavigation {
    const urls = (value as DownloadNavigation)?.urls;
    return Array.isArray(urls) && urls.length <= MaxChain && urls.every((u) => typeof u === "string");
}

function sameAddress(a: string, b: string): boolean {
    if (a === b) {
        return true;
    }
    try {
        return new URL(a).href === new URL(b).href;
    } catch {
        return false;
    }
}

function inChain(url: string, urls: string[]): boolean {
    return url != null && url !== "" && urls.some((u) => sameAddress(url, u));
}

// What the tab does once its page started a download:
// - "keep": its address is not the download's (a link with a download attribute, a script's download), nothing changes;
// - "page": it goes back to the page its webview still shows (an empty start page included), which downloads nothing;
// - "close": it was opened for the download alone (a page's new window, or nothing shown yet), so nothing is left.
export type AfterDownload = { kind: "keep" } | { kind: "page"; url: string } | { kind: "close" };

export function afterDownload(tab: BrowserTab, committedUrl: string, urls: string[]): AfterDownload {
    if (tab == null || !inChain(tab.url, urls)) {
        return { kind: "keep" };
    }
    const committed = (committedUrl ?? "").trim();
    if (committed === "" || inChain(committed, urls)) {
        return { kind: "close" };
    }
    if (isBlankPage(committed) && tab.downloadOpener != null) {
        return { kind: "close" };
    }
    return { kind: "page", url: committed };
}
