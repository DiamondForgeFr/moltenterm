// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    isLocalPage,
    LocalData,
    LocalFile,
    localPageOf,
    needsLocalAsk,
    panelAddress,
    SchemelessBase,
} from "./local-page";

// The packaged app page is served by the app scheme (#2847): a webview tag reads a scheme-less src against it. The panel
// reads such an address against the root of the files instead, in the question and in the webview alike.
const AppPage = "molten-app://app/index.html";

afterEach(() => vi.unstubAllGlobals());

const Schemeless = [
    "/etc/hosts",
    "/Users/dev/proj/coverage/index.html",
    "report.html",
    "./report.html",
    "../../../../../etc/hosts",
    "~/page.html",
    "//host/share/x.html",
    "?x=1",
    "#top",
    "  /etc/hosts  ",
];

describe("an address without a scheme, with the app page on its own scheme (#2847)", () => {
    it("is a file, whatever the address of the app page is", () => {
        for (const page of [undefined, { baseURI: AppPage }, { baseURI: "http://localhost:5173/index.html" }]) {
            vi.stubGlobal("document", page);
            expect(localPageOf("/etc/hosts")).toEqual({ kind: LocalFile, path: "/etc/hosts" });
            expect(localPageOf("report.html")).toEqual({ kind: LocalFile, path: "/report.html" });
            expect(localPageOf("../../../../../etc/hosts")).toEqual({ kind: LocalFile, path: "/etc/hosts" });
            expect(localPageOf("//host/share/x.html")).toEqual({ kind: LocalFile, path: "//host/share/x.html" });
            for (const url of Schemeless) {
                expect(localPageOf(url)?.kind, url).toBe(LocalFile);
            }
        }
        expect(SchemelessBase).toBe("file:///");
    });

    it("asks like any file: a tab that holds it does not load until the user says so, and a remembered file does not ask", () => {
        for (const url of Schemeless) {
            expect(needsLocalAsk({ url }, {}), url).toBe(true);
            expect(needsLocalAsk({ url, allowed: true }, {}), url).toBe(false);
        }
        expect(needsLocalAsk({ url: "/etc/hosts" }, { "/etc/hosts": "allow" })).toBe(false);
        expect(needsLocalAsk({ url: "/etc/hosts" }, { "/etc/passwd": "allow" })).toBe(true);
        // A page of an agent's tab (an engine) is never held, as before.
        expect(needsLocalAsk({ url: "/etc/hosts", engine: "agent" }, {})).toBe(false);
    });

    it("is handed to the webview as the file it asked about, never read against the app page", () => {
        expect(panelAddress("/etc/hosts")).toBe("file:///etc/hosts");
        expect(panelAddress("report.html")).toBe("file:///report.html");
        expect(panelAddress("../../x")).toBe("file:///x");
        expect(panelAddress("//host/share/x.html")).toBe("file://host/share/x.html");
        expect(panelAddress("  /etc/hosts  ")).toBe("file:///etc/hosts");
        for (const url of Schemeless) {
            const given = new URL(panelAddress(url));
            expect(given.protocol, url).toBe("file:");
            expect(given.href, url).not.toContain("molten-app");
        }
    });

    it("is the page the question shows: the tab's address and the webview's address are one page", () => {
        for (const url of [
            ...Schemeless,
            "file:///tmp/a.html",
            "FILE:///tmp/a.html",
            "data:text/html,<b>x</b>",
            "da\nta:text/html,hi",
            "https://example.com/a.html",
            "http://localhost:3000/",
            "localhost:3000/x",
            "about:blank",
            "about:blank#moltenterm-start",
            AppPage,
            "",
            "   ",
        ]) {
            expect(localPageOf(panelAddress(url)), JSON.stringify(url)).toEqual(localPageOf(url));
        }
    });

    it("leaves every address that has a scheme exactly as it is, an address of the app's own scheme included", () => {
        for (const url of [
            "https://example.com/a.html",
            "http://localhost:3000/",
            "file:///tmp/a.html",
            "data:text/html,x",
            "da\nta:text/html,x",
            "about:blank",
            "localhost:3000/x",
            AppPage,
            "molten-app://evil/x",
            "",
            "   ",
        ]) {
            expect(panelAddress(url), JSON.stringify(url)).toBe(url);
        }
        expect(panelAddress(null)).toBeNull();
        expect(panelAddress(undefined)).toBeUndefined();
    });

    it("never turns the app's own scheme into a local page, nor takes it for a web page the panel may load unasked", () => {
        for (const url of [AppPage, "molten-app://app/assets/x.js", "MOLTEN-APP://app/index.html"]) {
            expect(localPageOf(url), url).toBeNull();
            expect(isLocalPage(url), url).toBe(false);
            // The attach policy of Electron main refuses a webview that starts on it (moltenterm-webview-attach-policy).
            expect(new URL(panelAddress(url)).protocol, url).toBe("molten-app:");
        }
    });

    it("keeps an inline page inline, and the question it asks the same", () => {
        expect(localPageOf("data:text/html,hi")?.kind).toBe(LocalData);
        expect(needsLocalAsk({ url: "data:text/html,hi" }, {})).toBe(true);
    });
});
