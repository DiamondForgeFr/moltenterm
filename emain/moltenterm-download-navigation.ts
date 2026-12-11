// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A navigation that ends in a download commits no page, so a panel tab would keep the download's address and load it,
// and download the file again, every time its webview is created again: a workspace coming back, a discarded page shown
// again, a window restored (#2945). The window that holds the page hears which addresses the download went through
// (emain/preload.ts dispatches it on the webview); the tab decides whether its own address is one of them
// (frontend/moltenterm-shell/browser/download-navigation.ts).

// main -> the window that hosts the page: (guest web contents id, { urls }) a page of that guest started a download
export const DownloadNavigationEventChannel = "moltenterm-download-navigation-event";

export type PageContentsLike = {
    id: number;
    isDestroyed(): boolean;
    getType(): string;
    hostWebContents?: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void } | null;
};

export function tellPageOfDownload(wc: PageContentsLike, chain: string[]): void {
    if (wc == null || wc.isDestroyed() || wc.getType() !== "webview") {
        return;
    }
    const host = wc.hostWebContents;
    if (host == null || host.isDestroyed()) {
        return;
    }
    host.send(DownloadNavigationEventChannel, wc.id, { urls: [...(chain ?? [])] });
}
