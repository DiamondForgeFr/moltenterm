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

function frameNavigation(url: string, frame: { name: string; url?: string; parent?: unknown }) {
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

    it("decides by the document a frame holds, not by the name its page gave it (#3004)", () => {
        const resource = `http://127.0.0.1:12345/wave/preview-resource/${"b".repeat(64)}`;
        const elsewhere = [
            "https://attacker.test/?d=secret",
            "http://localhost:3000/some/path",
            "http://127.0.0.1:12345/wave/stream-local-file?path=/Users/me/secret.txt",
            "http://127.0.0.1:12345/wave/stream-file?path=a.pdf",
            `${AppBlobPrefix}3b6c1d6e-0000-4000-8000-000000000000`,
            "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html",
            "file:///Users/me/a.html",
            "about:blank",
        ];
        for (const name of ["webview", "tsunami:3000:x", "pdfview", "materialpage", "somewhere", ""]) {
            for (const url of elsewhere) {
                const event = frameNavigation(url, { name, url: resource });
                expect(event.preventDefault, `${name} -> ${url}`).toHaveBeenCalledOnce();
            }
        }
        expect(Mocks.openLinkInApp).not.toHaveBeenCalled();
    });

    it("still lets the frame that holds a capability document load a capability, whatever it is called", () => {
        const held = `http://127.0.0.1:12345/wave/preview-resource/${"b".repeat(64)}`;
        const next = `http://127.0.0.1:12345/wave/preview-resource/${"c".repeat(64)}`;
        expect(frameNavigation(next, { name: "materialpage", url: held }).preventDefault).not.toHaveBeenCalled();
        expect(frameNavigation(next, { name: "pdfview", url: held }).preventDefault).not.toHaveBeenCalled();
        expect(frameNavigation(next, { name: "webview", url: held }).preventDefault).toHaveBeenCalledOnce();
    });

    it("leaves the PDF viewer's own frames, which sit inside the one that holds the document, as they were", () => {
        const held = `http://127.0.0.1:12345/wave/preview-resource/${"b".repeat(64)}`;
        const outer = { name: "pdfview", url: held, parent: {} };
        const embed = { name: "", url: held, parent: outer };
        const viewer = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";
        expect(frameNavigation(viewer, embed).preventDefault).not.toHaveBeenCalled();
        expect(frameNavigation(viewer, { name: "", parent: outer }).preventDefault).not.toHaveBeenCalled();
        expect(frameNavigation("https://example.test/", embed).preventDefault).toHaveBeenCalledOnce();
        expect(Mocks.openLinkInApp).not.toHaveBeenCalled();
    });

    it("cancels whatever a page managed to put in its frame, whatever that frame is called (#3004)", () => {
        const held = `http://127.0.0.1:12345/wave/preview-resource/${"b".repeat(64)}`;
        const page = { name: "materialpage", url: held, parent: {} };
        const elsewhere = [
            "https://attacker.test/?d=secret",
            "http://localhost:3000/some/path",
            "http://127.0.0.1:12345/wave/stream-local-file?path=/Users/me/secret.txt",
            "http://127.0.0.1:12345/wave/stream-file?path=a.pdf",
            "http://127.0.0.1:12345/wave/stream-file/a.pdf",
            "file:///Users/me/a.html",
            "data:text/html,<p>x</p>",
            AppDocumentUrl,
        ];
        for (const childUrl of ["about:srcdoc", "about:blank", ""]) {
            for (const name of ["webview", "tsunami:3000:x", "pdfview", "materialpage", "somewhere", ""]) {
                for (const url of elsewhere) {
                    const event = frameNavigation(url, { name, url: childUrl, parent: page });
                    expect(
                        event.preventDefault,
                        `${childUrl || "no document"} ${name} -> ${url}`
                    ).toHaveBeenCalledOnce();
                }
            }
        }
        const deeper = { name: "webview", url: "about:srcdoc", parent: page };
        expect(
            frameNavigation("https://attacker.test/", { name: "webview", parent: deeper }).preventDefault
        ).toHaveBeenCalledOnce();
        expect(Mocks.openLinkInApp).not.toHaveBeenCalled();
    });

    it("lets the PDF viewer's own frames go to its extension, its blob and a capability, and nowhere else", () => {
        const held = `http://127.0.0.1:12345/wave/preview-resource/${"b".repeat(64)}`;
        const next = `http://127.0.0.1:12345/wave/preview-resource/${"c".repeat(64)}`;
        const outer = { name: "pdfview", url: held, parent: {} };
        const viewer = [
            "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html",
            `${AppBlobPrefix}3b6c1d6e-0000-4000-8000-000000000000`,
            next,
        ];
        for (const frame of [
            { name: "", parent: outer },
            { name: "", url: held, parent: outer },
            { name: "", url: "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html", parent: outer },
        ]) {
            for (const url of viewer) {
                expect(
                    frameNavigation(url, frame).preventDefault,
                    `${frame.url ?? "no document"} -> ${url}`
                ).not.toHaveBeenCalled();
            }
            for (const url of [
                "https://example.test/",
                "blob:https://example.test/3b6c1d6e",
                "blob:file:///3b6c1d6e",
            ]) {
                expect(frameNavigation(url, frame).preventDefault, url).toHaveBeenCalledOnce();
            }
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
