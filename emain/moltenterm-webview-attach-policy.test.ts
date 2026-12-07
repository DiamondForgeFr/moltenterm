// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { hardenWebviewAttach, refusedWebviewSrc, webviewPreloadFile } from "./moltenterm-webview-attach-policy";

const PagePreload = webviewPreloadFile("/app");

describe("webview attach policy (#1961)", () => {
    it("forces no Node, isolation, sandbox and web security whatever the tag asked", () => {
        const preferences: Record<string, unknown> = {
            nodeIntegration: true,
            nodeIntegrationInSubFrames: true,
            nodeIntegrationInWorker: true,
            contextIsolation: false,
            sandbox: false,
            webSecurity: false,
            allowRunningInsecureContent: true,
            experimentalFeatures: true,
            webviewTag: true,
            enableBlinkFeatures: "Something",
        };
        expect(hardenWebviewAttach(preferences, { src: "https://example.test/" }, PagePreload)).toBe(true);
        expect(preferences).toEqual({
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            nodeIntegrationInWorker: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            webviewTag: false,
        });
    });

    it("keeps MoltenTerm's page preload, as a path or a file URL, and strips any other", () => {
        for (const own of [PagePreload, "file://" + PagePreload, "/app/preload/../preload/preload-webview.cjs"]) {
            const preferences: Record<string, unknown> = { preload: own };
            hardenWebviewAttach(preferences, {}, PagePreload);
            expect(preferences.preload).toBe(own);
        }
        for (const other of [
            "/tmp/evil.cjs",
            "file:///Users/me/Downloads/preload.js",
            "/app/preload/index.cjs",
            "https://example.test/preload.js",
            "",
        ]) {
            const preferences: Record<string, unknown> = { preload: other, preloadURL: "file:///tmp/x.js" };
            hardenWebviewAttach(preferences, {}, PagePreload);
            expect(preferences.preload).toBeUndefined();
            expect(preferences.preloadURL).toBeUndefined();
        }
    });

    it("refuses script and engine URLs as a guest's first page, and keeps the rest", () => {
        for (const src of [
            "javascript:alert(1)",
            " JavaScript:alert(1)",
            "vbscript:x",
            "chrome://settings",
            "devtools://devtools/bundled/inspector.html",
            "chrome-devtools://x",
            "view-source:https://example.test",
            "molten-app://app/index.html",
            " MOLTEN-APP://app/assets/entry.js",
        ]) {
            expect(refusedWebviewSrc(src)).toBe(true);
            expect(hardenWebviewAttach({}, { src }, PagePreload)).toBe(false);
        }
        for (const src of [
            "https://example.test",
            "http://localhost:3000",
            "about:blank#moltenterm-start",
            "",
            undefined,
        ]) {
            expect(refusedWebviewSrc(src)).toBe(false);
        }
    });

    it("refuses an address without a scheme: the tag would read it against the app page, which the app scheme serves (#2847)", () => {
        for (const src of [
            "report.html",
            "/etc/hosts",
            "../../x",
            "//host/share/x.html",
            "?x=1",
            "#top",
            " ./a.html",
        ]) {
            expect(refusedWebviewSrc(src), src).toBe(true);
            expect(hardenWebviewAttach({}, { src }, PagePreload), src).toBe(false);
        }
    });

    it("reads a src as the URL parser does: tabs, line breaks and leading controls hide no scheme (#2847)", () => {
        for (const src of [
            "java\tscript:alert(1)",
            "java\nscript:x",
            "\u0001 javascript:x",
            "chrome\t://settings",
            "mol\nten-app://app/index.html",
            "\tmolten-app://app/",
            "MOLTEN-APP://app/index.html",
        ]) {
            expect(refusedWebviewSrc(src), JSON.stringify(src)).toBe(true);
            expect(hardenWebviewAttach({}, { src }, PagePreload), JSON.stringify(src)).toBe(false);
        }
    });

    it("lets an absolute address through, a file or inline page included, and a src that names nothing", () => {
        for (const src of [
            "file:///Users/dev/report.html",
            "data:text/html,x",
            "localhost:3000",
            "http://localhost:3000",
            "",
            "  ",
            undefined,
        ]) {
            expect(refusedWebviewSrc(src), String(src)).toBe(false);
            expect(hardenWebviewAttach({}, { src }, PagePreload), String(src)).toBe(true);
        }
    });
});
