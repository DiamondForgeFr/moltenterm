// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Electron main tells the window that holds a page which addresses a download of that page went through (#2945), so the
// panel tab never keeps a download's address as the page it loads again.

import { describe, expect, it, vi } from "vitest";
import { DownloadNavigationEventChannel, tellPageOfDownload } from "./moltenterm-download-navigation";

function host(destroyed = false) {
    return { isDestroyed: () => destroyed, send: vi.fn() };
}

function contents(type: string, hostWebContents: ReturnType<typeof host>, destroyed = false) {
    return { id: 7, isDestroyed: () => destroyed, getType: () => type, hostWebContents };
}

describe("telling a panel page that its navigation ended in a download (#2945)", () => {
    it("sends the download's addresses to the window that hosts the page", () => {
        const h = host();
        tellPageOfDownload(contents("webview", h), ["https://a.example/x", "https://b.example/y.docx"]);
        expect(h.send).toHaveBeenCalledWith(DownloadNavigationEventChannel, 7, {
            urls: ["https://a.example/x", "https://b.example/y.docx"],
        });
    });

    it("says nothing for a download that is not a panel page's", () => {
        const h = host();
        tellPageOfDownload(contents("window", h), ["https://a.example/x"]);
        tellPageOfDownload(contents("webview", h, true), ["https://a.example/x"]);
        tellPageOfDownload(null, ["https://a.example/x"]);
        expect(h.send).not.toHaveBeenCalled();
    });

    it("says nothing when the window that hosted the page is gone", () => {
        const h = host(true);
        tellPageOfDownload(contents("webview", h), ["https://a.example/x"]);
        expect(h.send).not.toHaveBeenCalled();
        expect(() => tellPageOfDownload(contents("webview", null), ["https://a.example/x"])).not.toThrow();
    });
});
