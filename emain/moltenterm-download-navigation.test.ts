// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Electron main tells the window that holds a page which addresses a download of that page went through, the page the
// webview shows from its history and whether the download waits for the user there (#2945), so the panel tab never
// keeps a download's address as the page it loads again, and never closes a page it showed.

import { describe, expect, it, vi } from "vitest";
import {
    DownloadNavigationEventChannel,
    shownPageOf,
    tellPageOfDownload,
    untaggedWebviewsAt,
    waitsForUser,
} from "./moltenterm-download-navigation";

describe("a download that waits for the user in its page (#2945)", () => {
    const saved = { getSavePath: () => "/Downloads/x.docx" };

    it("waits when the agents' listener held it for the user's Allow, or prevented it", () => {
        expect(waitsForUser({ defaultPrevented: false }, saved, () => true)).toBe(true);
        expect(waitsForUser({ defaultPrevented: true }, saved, () => false)).toBe(true);
    });

    it("waits for the save dialog when it has no save path yet", () => {
        expect(waitsForUser({ defaultPrevented: false }, { getSavePath: () => "" }, () => false)).toBe(true);
    });

    it("does not wait once it is saved straight to the folder and nobody holds it", () => {
        expect(waitsForUser({ defaultPrevented: false }, saved, () => false)).toBe(false);
    });
});

function host(destroyed = false) {
    return { isDestroyed: () => destroyed, send: vi.fn() };
}

function history(entries: string[], active = entries.length - 1) {
    return {
        length: () => entries.length,
        getActiveIndex: () => active,
        getEntryAtIndex: (i: number) => ({ url: entries[i] }),
    };
}

function contents(type: string, hostWebContents: ReturnType<typeof host>, entries: string[] = [], destroyed = false) {
    return {
        id: 7,
        isDestroyed: () => destroyed,
        getType: () => type,
        hostWebContents,
        navigationHistory: history(entries),
    };
}

function webview(src: string, tagged = false) {
    return { getAttribute: (name: string) => (name === "src" ? src : null), dataset: tagged ? { webcontentsid: "3" } : {} };
}

describe("telling a panel page that its navigation ended in a download (#2945)", () => {
    it("sends the download's addresses, the page shown and whether it waits for the user", () => {
        const h = host();
        tellPageOfDownload(
            contents("webview", h, ["https://a.example/page"]),
            ["https://a.example/x", "https://b.example/y.docx"],
            false
        );
        expect(h.send).toHaveBeenCalledWith(DownloadNavigationEventChannel, 7, {
            urls: ["https://a.example/x", "https://b.example/y.docx"],
            page: "https://a.example/page",
            held: false,
        });
    });

    it("says a held download is held", () => {
        const h = host();
        tellPageOfDownload(contents("webview", h), ["https://a.example/x"], true);
        expect(h.send.mock.calls[0][2]).toEqual({ urls: ["https://a.example/x"], page: "", held: true });
    });

    it("says nothing for a download that is not a panel page's", () => {
        const h = host();
        tellPageOfDownload(contents("window", h), ["https://a.example/x"], false);
        tellPageOfDownload(contents("webview", h, [], true), ["https://a.example/x"], false);
        tellPageOfDownload(null, ["https://a.example/x"], false);
        expect(h.send).not.toHaveBeenCalled();
    });

    it("says nothing when the window that hosted the page is gone", () => {
        const h = host(true);
        tellPageOfDownload(contents("webview", h), ["https://a.example/x"], false);
        expect(h.send).not.toHaveBeenCalled();
        expect(() => tellPageOfDownload(contents("webview", null), ["https://a.example/x"], false)).not.toThrow();
    });
});

describe("the page a webview shows, from its history (#2945)", () => {
    it("is none for a webview that never showed a page: no entry, or only the engine's initial empty one", () => {
        expect(shownPageOf(contents("webview", host(), []))).toBe("");
        expect(shownPageOf(contents("webview", host(), ["about:blank"]))).toBe("");
        expect(shownPageOf(contents("webview", host(), [""]))).toBe("");
    });

    it("is the active entry, the start page included", () => {
        expect(shownPageOf(contents("webview", host(), ["https://a.example/", "https://a.example/b"]))).toBe(
            "https://a.example/b"
        );
        expect(shownPageOf(contents("webview", host(), ["about:blank#moltenterm-start"]))).toBe(
            "about:blank#moltenterm-start"
        );
    });

    it("is none when the history cannot be read", () => {
        const wc = { ...contents("webview", host()), navigationHistory: undefined };
        expect(shownPageOf(wc)).toBe("");
        const broken = {
            ...contents("webview", host()),
            navigationHistory: {
                length: () => {
                    throw new Error("gone");
                },
                getActiveIndex: () => 0,
                getEntryAtIndex: () => ({ url: "x" }),
            },
        };
        expect(shownPageOf(broken)).toBe("");
    });
});

describe("the webviews a download's event goes to when none carries the guest's id (#2945)", () => {
    it("matches the src against the engine's normalised addresses", () => {
        const a = webview("https://Files.Example.org");
        const b = webview("https://files.example.org/a b.docx");
        expect(untaggedWebviewsAt([a], ["https://files.example.org/"])).toEqual([a]);
        expect(untaggedWebviewsAt([b], ["https://files.example.org/a%20b.docx"])).toEqual([b]);
    });

    it("never reaches a webview already tagged with its id: another page showing the same address", () => {
        const tagged = webview("https://files.example.org/x.docx", true);
        const fresh = webview("https://files.example.org/x.docx");
        expect(untaggedWebviewsAt([tagged, fresh], ["https://files.example.org/x.docx"])).toEqual([fresh]);
    });

    it("reaches nothing for another address or a malformed list", () => {
        const w = webview("https://a.example/");
        expect(untaggedWebviewsAt([w], ["https://b.example/"])).toEqual([]);
        expect(untaggedWebviewsAt([w], "https://a.example/")).toEqual([]);
        expect(untaggedWebviewsAt([webview(null)], [""])).toEqual([]);
    });
});
