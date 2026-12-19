// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({ openLinkInApp: vi.fn(async (..._args: any[]) => true) }));

vi.mock("electron", () => ({ app: { isPackaged: true } }));
vi.mock("../frontend/util/endpoints", () => ({ getWebServerEndpoint: () => "http://127.0.0.1:12345" }));
vi.mock("./moltenterm-external-links", () => ({ openLinkInApp: Mocks.openLinkInApp, openExternalLink: vi.fn() }));

import { shFrameNavHandler, shNavHandler } from "./emain-util";
import { AppBlobPrefix, AppDocumentUrl, AppSchemeOrigin } from "./moltenterm-app-scheme";

const Host = { id: 1 } as any;

beforeEach(() => {
    Mocks.openLinkInApp.mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function navigation(url: string) {
    const event: any = { preventDefault: vi.fn() };
    shNavHandler(event, url, Host);
    return event;
}

function frameNavigation(url: string, frame: { name: string; parent?: unknown }) {
    const event: any = { preventDefault: vi.fn(), url, frame: { parent: {}, ...frame } };
    shFrameNavHandler(event, Host);
    return event;
}

describe("the app's own page and the navigation guards (#2847)", () => {
    it("keeps the main frame on its page: a navigation to the app scheme is cancelled and never handed out", () => {
        for (const url of [AppDocumentUrl, `${AppSchemeOrigin}/assets/entry.js`, "molten-app://evil/index.html"]) {
            const event = navigation(url);
            expect(event.preventDefault, url).toHaveBeenCalledOnce();
            expect(Mocks.openLinkInApp).not.toHaveBeenCalled();
        }
    });

    it("still hands a web address to the browser panel and a file to its folder, as before", () => {
        expect(navigation("https://example.test/").preventDefault).toHaveBeenCalledOnce();
        expect(navigation("file:///Users/me/a.html").preventDefault).toHaveBeenCalledOnce();
        expect(Mocks.openLinkInApp.mock.calls.map((call) => call[0])).toEqual([
            "https://example.test/",
            "file:///Users/me/a.html",
        ]);
    });

    it("lets the PDF viewer's frame use a blob of the page's own origin, and no other blob", () => {
        const pdf = { name: "pdfview" };
        expect(
            frameNavigation(`${AppBlobPrefix}3b6c1d6e-0000-4000-8000-000000000000`, pdf).preventDefault
        ).not.toHaveBeenCalled();
        expect(
            frameNavigation("http://127.0.0.1:12345/wave/stream-file?path=a.pdf", pdf).preventDefault
        ).not.toHaveBeenCalled();
        for (const url of [
            "blob:file:///3b6c1d6e-0000-4000-8000-000000000000",
            "blob:https://example.test/3b6c1d6e",
            "blob:molten-app://evil/3b6c1d6e",
            AppDocumentUrl,
            "https://example.test/x.pdf",
        ]) {
            expect(frameNavigation(url, pdf).preventDefault, url).toHaveBeenCalledOnce();
        }
    });

    it("lets the frame of a material's page load its capability resource and nothing else (#3004)", () => {
        const resource = `http://127.0.0.1:12345/wave/preview-resource/${"a".repeat(64)}`;
        expect(frameNavigation(resource, { name: "materialpage" }).preventDefault).not.toHaveBeenCalled();
        expect(frameNavigation(resource, { name: "pdfview" }).preventDefault).not.toHaveBeenCalled();
        expect(frameNavigation(resource, { name: "somewhere" }).preventDefault).toHaveBeenCalledOnce();
        expect(frameNavigation(resource, { name: "" }).preventDefault).toHaveBeenCalledOnce();
        for (const url of [
            "https://example.test/",
            "http://127.0.0.1:12345/wave/stream-local-file?path=/a.html",
            "http://127.0.0.1:12345/wave/stream-file?path=a.pdf",
            "http://127.0.0.1:12345/wave/service",
            `${resource}?path=wsh://local/other`,
            `${AppBlobPrefix}3b6c1d6e-0000-4000-8000-000000000000`,
            AppDocumentUrl,
            "file:///Users/me/a.html",
            "data:text/html,<p>x</p>",
        ]) {
            expect(frameNavigation(url, { name: "materialpage" }).preventDefault, url).toHaveBeenCalledOnce();
        }
        expect(Mocks.openLinkInApp).not.toHaveBeenCalled();
    });

    it("lets no other frame navigate to the app's page, nor to a blob of it", () => {
        for (const url of [AppDocumentUrl, `${AppBlobPrefix}3b6c1d6e`]) {
            expect(frameNavigation(url, { name: "somewhere" }).preventDefault, url).toHaveBeenCalledOnce();
        }
        expect(Mocks.openLinkInApp).not.toHaveBeenCalled();
    });

    it("sends a frame called webview to the browser panel, as before", () => {
        const event = frameNavigation("https://example.test/", { name: "webview" });
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(Mocks.openLinkInApp).toHaveBeenCalledWith("https://example.test/", Host);
    });
});
