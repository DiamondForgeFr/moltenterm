// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A navigation that ends in a download commits no page, so a panel tab would keep the download's address and load it,
// and download the file again, every time its webview is created again: a workspace coming back, a discarded page shown
// again, a window restored (#2945). The window that holds the page hears which addresses the download went through,
// the page the webview shows in its history (none when it never showed one) and whether another listener held the
// download back for the user's answer (emain/preload.ts dispatches it on the webview); the tab decides what to keep
// (frontend/moltenterm-shell/browser/download-navigation.ts).

// main -> the window that hosts the page: (guest web contents id, DownloadNavigation) a page of that guest started a download
export const DownloadNavigationEventChannel = "moltenterm-download-navigation-event";

type HistoryEntryLike = { url?: string };

export type PageContentsLike = {
    id: number;
    isDestroyed(): boolean;
    getType(): string;
    hostWebContents?: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void } | null;
    navigationHistory?: {
        length(): number;
        getActiveIndex(): number;
        getEntryAtIndex(index: number): HistoryEntryLike;
    };
};

// The address of the page the guest shows from its history, or "" when it never showed one: a new webview's history
// holds only the engine's initial empty entry until a page commits.
export function shownPageOf(wc: PageContentsLike): string {
    try {
        const history = wc.navigationHistory;
        if (history == null || history.length() <= 0) {
            return "";
        }
        const index = history.getActiveIndex();
        if (index < 0 || index >= history.length()) {
            return "";
        }
        const url = (history.getEntryAtIndex(index)?.url ?? "").trim();
        return url === "about:blank" ? "" : url;
    } catch {
        return "";
    }
}

// Read once every will-download listener ran: the agents' listener held the download for the user's Allow (it restarts
// in this same page after Allow, #1985), or it has no save path yet and waits for the save dialog of "always ask where
// to save", which belongs to that page too.
export function waitsForUser(
    event: { defaultPrevented?: boolean },
    item: { getSavePath(): string },
    held: (item: object) => boolean
): boolean {
    return event?.defaultPrevented === true || held(item) || item.getSavePath() === "";
}

function normalAddress(url: unknown): string {
    if (typeof url !== "string" || url === "") {
        return "";
    }
    try {
        return new URL(url).href;
    } catch {
        return url;
    }
}

type WebviewElementLike = { getAttribute(name: string): string | null; dataset?: { webcontentsid?: string } };

// The webviews a download's event goes to when none is tagged with the guest's id yet: a page whose first navigation is
// the download never reaches dom-ready, which tags it. Only an untagged webview, whose src is one of the download's
// addresses as the engine normalised them (trailing slash, host case, percent-encoding), can be that page: a tagged one
// is another page, which may show the same address.
export function untaggedWebviewsAt<T extends WebviewElementLike>(webviews: T[], urls: unknown): T[] {
    if (!Array.isArray(urls)) {
        return [];
    }
    const wanted = new Set(urls.map(normalAddress).filter((u) => u !== ""));
    return webviews.filter((el) => {
        if (el.dataset?.webcontentsid) {
            return false;
        }
        const src = normalAddress(el.getAttribute("src"));
        return src !== "" && wanted.has(src);
    });
}

export function tellPageOfDownload(wc: PageContentsLike, chain: string[], held: boolean): void {
    if (wc == null || wc.isDestroyed() || wc.getType() !== "webview") {
        return;
    }
    const host = wc.hostWebContents;
    if (host == null || host.isDestroyed()) {
        return;
    }
    host.send(DownloadNavigationEventChannel, wc.id, {
        urls: [...(chain ?? [])],
        page: shownPageOf(wc),
        held: held === true,
    });
}
