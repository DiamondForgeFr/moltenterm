// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The files of this computer a comment or a bookmark may name (FR-BRW-027, #2932). Every refusal is a way to make the
// panel reach what the developer did not open: another computer, a path other than the one shown, text that hides what
// it says. The same cases are in pkg/molten/materials/localfile_test.go, which wavesrv applies to what it is given.

import { describe, expect, it } from "vitest";
import { isPageFile, localFileOf, readableAddress } from "./local-page";

describe("the file of this computer an address names (FR-BRW-027)", () => {
    it("reads file:/// and an absolute path, with its name", () => {
        expect(localFileOf("file:///home/dev/project/page.html")).toEqual({
            url: "file:///home/dev/project/page.html",
            path: "/home/dev/project/page.html",
            name: "page.html",
        });
        expect(localFileOf("  FILE:///home/dev/page.html  ")?.path).toBe("/home/dev/page.html");
    });

    it("reads localhost as this computer", () => {
        expect(localFileOf("file://localhost/home/dev/page.html")?.path).toBe("/home/dev/page.html");
        expect(localFileOf("file://LOCALHOST/home/dev/page.html")?.url).toBe("file:///home/dev/page.html");
    });

    it("decodes the path and keeps the address written out", () => {
        const file = localFileOf("file:///home/dev/My%20Report/caf%C3%A9%23.html?x=1#top");
        expect(file?.path).toBe("/home/dev/My Report/café#.html");
        expect(file?.name).toBe("café#.html");
        expect(file?.url).toBe("file:///home/dev/My%20Report/caf%C3%A9%23.html?x=1#top");
    });

    it("shows a drive path without the slash in front of the drive", () => {
        const file = localFileOf("file:///C:/Users/dev/page.html");
        expect(file?.path).toBe("C:/Users/dev/page.html");
        expect(file?.name).toBe("page.html");
    });

    it("names a folder by its last name and the root by its path", () => {
        expect(localFileOf("file:///home/dev/docs/")?.name).toBe("docs");
        expect(localFileOf("file:///")?.name).toBe("/");
        expect(localFileOf("file://localhost")?.url).toBe("file:///");
    });

    it("refuses a file of another computer", () => {
        for (const address of [
            "file://server/share/page.html",
            "file://server.example.test/page.html",
            "file://127.0.0.1/home/dev/page.html",
            "file://localhost.example.test/home/dev/page.html",
            "file:////server/share/page.html",
            "file://localhost//server/share/page.html",
            "file://server",
        ]) {
            expect(localFileOf(address), address).toBeNull();
        }
    });

    it("refuses an address that is not written file:/// and a path", () => {
        for (const address of [
            "",
            "   ",
            "/etc/passwd",
            "docs/page.html",
            "C:\\Users\\dev\\page.html",
            "file:/home/dev/page.html",
            "https://example.test/page.html",
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "view-source:file:///home/dev/page.html",
        ]) {
            expect(localFileOf(address), address).toBeNull();
        }
        expect(localFileOf(undefined)).toBeNull();
        expect(localFileOf(null)).toBeNull();
    });

    it("refuses a user name, a password and a port", () => {
        for (const address of [
            "file://user@localhost/home/dev/page.html",
            "file://user:secret@localhost/home/dev/page.html",
            "file://localhost:8080/home/dev/page.html",
        ]) {
            expect(localFileOf(address), address).toBeNull();
        }
    });

    it("refuses a path that climbs or stays, however it is spelled", () => {
        for (const address of [
            "file:///home/dev/../secret/page.html",
            "file:///home/dev/./page.html",
            "file:///home/dev/..",
            "file:///home/dev/%2e%2e/secret",
            "file:///home/dev/%2E%2E/secret",
            "file:///home/dev/.%2e/secret",
            "file:///home/dev/%2e/page.html",
            "file:///home/dev/../secret?x=1",
        ]) {
            expect(localFileOf(address), address).toBeNull();
        }
    });

    it("refuses a backslash and an encoded separator: the path shown would not be the path opened", () => {
        for (const address of [
            "file:///home/dev\\page.html",
            "file:///home/dev/%5Cserver%5Cshare",
            "file:///home/dev/%5cserver",
            "file:///home/dev%2F..%2Fsecret/page.html",
            "file:///home/dev%2fsecret/page.html",
        ]) {
            expect(localFileOf(address), address).toBeNull();
        }
    });

    it("refuses a control, a direction mark or any hidden character, written or encoded", () => {
        for (const address of [
            "file:///home/dev/pa\u0007ge.html",
            "file:///home/dev/page.html\nfile:///etc/passwd",
            "file:///home/dev/pa%07ge.html",
            "file:///home/dev/page%0Aevil.html",
            "file:///home/dev/\u202eml.egap",
            "file:///home/dev/%E2%80%AEml.egap",
            "file:///home/dev/pa\u200bge.html",
            "file:///home/dev/pa%E2%80%8Bge.html",
            "file:///home/dev/pa\u2028ge.html",
            "file:///home/dev/pa%00ge.html",
        ]) {
            expect(localFileOf(address), JSON.stringify(address)).toBeNull();
        }
    });

    it("refuses text that is not valid when decoded, and an address that is too long", () => {
        expect(localFileOf("file:///home/dev/%FF%FEpage.html")).toBeNull();
        expect(localFileOf("file:///home/dev/%zzpage.html")).toBeNull();
        expect(localFileOf("file:///" + "a".repeat(2048))).toBeNull();
        expect(localFileOf("file:///" + "a".repeat(2000))).not.toBeNull();
    });
});

describe("what a person reads of an address (FR-BRW-027)", () => {
    it("is the path of a file of this computer, and the address of anything else", () => {
        expect(readableAddress("file:///home/dev/My%20Report/page.html?x=1")).toBe("/home/dev/My Report/page.html");
        expect(readableAddress("https://example.test/a?b=1")).toBe("https://example.test/a?b=1");
        expect(readableAddress("file://server/share/x.html")).toBe("file://server/share/x.html");
        expect(readableAddress(undefined)).toBe("");
    });

    it("leaves an address that hides a character as it was written, never decoded into the hidden character", () => {
        const written = "file:///home/dev/pa%E2%80%AEge.html";
        expect(readableAddress(written)).toBe(written);
    });
});

describe("the icon of a file (FR-BRW-027)", () => {
    it("is a page's for HTML and SVG, whatever the case, and a plain file's for the rest", () => {
        for (const name of ["a.html", "a.HTM", "logo.svg", "Index.HTML"]) {
            expect(isPageFile({ url: "", path: "", name }), name).toBe(true);
        }
        for (const name of ["a.pdf", "notes.md", "a.html.txt", "html", "svg", ""]) {
            expect(isPageFile({ url: "", path: "", name }), name).toBe(false);
        }
        expect(isPageFile(null)).toBe(false);
    });
});
