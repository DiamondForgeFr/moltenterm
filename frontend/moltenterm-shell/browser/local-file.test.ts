// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The files of this computer a comment or a bookmark may name (FR-BRW-027, #2932). Every refusal is a way to make the
// panel reach what the developer did not open: another computer, a path other than the one shown, text that hides what
// it says. The cases are in pkg/molten/materials/testdata/localfile-cases.json, which pkg/molten/materials/localfile_test.go
// reads too: wavesrv applies the same rule to what it is given, so an address is accepted by both or by neither.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPageFile, localFileOf, readableAddress } from "./local-page";

type Pad = { text: string; times: number };
type Row = { why: string; address: string; path?: string; url?: string; tsurl?: string; pad?: Pad };

// Read while the file is collected: collection has no timeout.
const Cases: { accepted: Row[]; refused: Row[] } = JSON.parse(
    readFileSync(new URL("../../../pkg/molten/materials/testdata/localfile-cases.json", import.meta.url), "utf8")
);

const padded = (row: Row, text: string) => (row.pad == null ? text : text + row.pad.text.repeat(row.pad.times));

describe("the file of this computer an address names (FR-BRW-027)", () => {
    it("reads the shared cases that are files, with their path and address", () => {
        expect(Cases.accepted.length).toBeGreaterThanOrEqual(15);
        for (const row of Cases.accepted) {
            const address = padded(row, row.address);
            const file = localFileOf(address);
            expect(file, `${row.why}: ${JSON.stringify(address)}`).not.toBeNull();
            expect(file.path, row.why).toBe(padded(row, row.path));
            expect(file.url, row.why).toBe(padded(row, row.tsurl ?? row.url));
        }
    });

    it("refuses the shared cases that are not, whatever the spelling", () => {
        expect(Cases.refused.length).toBeGreaterThanOrEqual(50);
        for (const row of Cases.refused) {
            const address = padded(row, row.address);
            expect(localFileOf(address), `${row.why}: ${JSON.stringify(address.slice(0, 80))}`).toBeNull();
        }
    });

    it("refuses what is not an address at all", () => {
        expect(localFileOf(undefined)).toBeNull();
        expect(localFileOf(null)).toBeNull();
    });

    it("names the file by its last name, a folder by its own and the root by its path", () => {
        expect(localFileOf("file:///home/dev/project/page.html")?.name).toBe("page.html");
        expect(localFileOf("file:///home/dev/My%20Report/caf%C3%A9%23.html?x=1#top")?.name).toBe("café#.html");
        expect(localFileOf("file:///C:/Users/dev/page.html")?.name).toBe("page.html");
        expect(localFileOf("file:///home/dev/docs/")?.name).toBe("docs");
        expect(localFileOf("file:///")?.name).toBe("/");
    });

    it("counts the limit in bytes, as wavesrv does, not in UTF-16 units", () => {
        expect(localFileOf("file:///" + "a".repeat(2040))).not.toBeNull();
        expect(localFileOf("file:///" + "a".repeat(2041))).toBeNull();
        expect(localFileOf("file:///" + "\u00e9".repeat(1100))).toBeNull();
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
