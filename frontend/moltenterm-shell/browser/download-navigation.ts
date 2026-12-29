// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A navigation that ends in a download never becomes the page a tab loads again (#2945). The engine starts the download
// and commits no page, so the tab would keep the download's address as its own: every time its webview was created
// again (a workspace coming back, a discarded page shown again, a window restored) the same file was downloaded once
// more. Electron main says which addresses a page's download went through, the page the webview shows from its history
// and whether the download waits for the user's Allow (emain/moltenterm-download-navigation.ts); the tab keeps the page
// it showed instead, or, when it never showed one, closes.

import type { BrowserTab } from "./browser-model";

// The event the preload dispatches on the webview whose page started a download (emain/preload.ts).
export const DownloadNavigationEvent = "moltenterm-download-navigation";

// page: the address of the page the webview shows from its history, "" when it never showed one. held: the download
// waits for the user in this page: the Allow of a tab an agent opened (it restarts here after Allow, #1985) or the save
// dialog of "always ask where to save".
export type DownloadNavigation = { urls: string[]; page: string; held: boolean };

const MaxChain = 50;

const BlankPage = "about:blank";

export function isDownloadNavigation(value: unknown): value is DownloadNavigation {
    const nav = value as DownloadNavigation;
    return (
        Array.isArray(nav?.urls) &&
        nav.urls.length <= MaxChain &&
        nav.urls.every((u) => typeof u === "string") &&
        typeof nav.page === "string" &&
        typeof nav.held === "boolean"
    );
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
// - "keep": its address is not the download's (a link with a download attribute), or it is the very page it shows (a
//   form or an export that posts back to the page's own address and answers with a file, a script downloading
//   location.href): the page stays;
// - "page": it goes back to the page its webview shows, which downloads nothing when loaded again;
//   when the webview never showed a page but the download waits for the user there, an empty page;
// - "close": the webview never showed a page (a page's new window, or an address, that was the download alone), and the
//   download does not wait for the user in this same page.
export type AfterDownload = { kind: "keep" } | { kind: "page"; url: string } | { kind: "close" };

export function afterDownload(tab: BrowserTab, nav: DownloadNavigation): AfterDownload {
    if (tab == null || !inChain(tab.url, nav.urls)) {
        return { kind: "keep" };
    }
    const page = (nav.page ?? "").trim();
    if (page !== "") {
        return sameAddress(page, tab.url) ? { kind: "keep" } : { kind: "page", url: page };
    }
    // A download that waits for the user in this page keeps its webview: the tab only forgets the address.
    return nav.held ? { kind: "page", url: BlankPage } : { kind: "close" };
}
