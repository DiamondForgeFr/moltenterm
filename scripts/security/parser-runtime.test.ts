// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import Papa from "papaparse";
import rehypeRaw from "rehype-raw";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);

// Characters read by the indexOf calls of one parse: a count of the work, the same on any machine.
function scannedByParse(csv: string): number {
    const indexOf = String.prototype.indexOf;
    let scanned = 0;
    const spy = vi.spyOn(String.prototype, "indexOf").mockImplementation(function (this: string, search, from = 0) {
        const at = indexOf.call(this, search, from);
        scanned += (at === -1 ? this.length : at) - from;
        return at;
    });
    try {
        Papa.parse(csv, { header: true });
    } finally {
        spy.mockRestore();
    }
    return scanned;
}

describe("parsers of untrusted text shipped in the renderer (#3058)", () => {
    it("GHSA-2m3w-6mh6-8j3w: a quoted CSV without a delimiter is not scanned to its end for each row", () => {
        const rows = (count: number) => '"a"\n'.repeat(count);
        const small = scannedByParse(rows(500));
        const large = scannedByParse(rows(5000));
        expect(small).toBeGreaterThan(0);
        expect(large / small).toBeLessThan(20);
    });

    it("reads quoted fields, escaped quotes and line breaks as before", () => {
        const { data } = Papa.parse('name,note\n"Doe, J","said ""hi""\nthen left"\nplain,1', { header: true });
        expect(data).toEqual([
            { name: "Doe, J", note: 'said "hi"\nthen left' },
            { name: "plain", note: "1" },
        ]);
    });

    it("GHSA-wp8c-jm64-5g84: two low surrogates in a Markdown's raw HTML do not throw", async () => {
        const processor = unified().use(remarkParse).use(remarkRehype, { allowDangerousHtml: true }).use(rehypeRaw);
        await expect(processor.run(processor.parse("<b>\udc00\udc00</b>"))).resolves.toBeDefined();
    });

    it("resolves both shipped consumers of parse5 to a fixed version", () => {
        for (const consumer of ["hast-util-raw", "hast-util-from-html"]) {
            const from = createRequire(require.resolve(consumer));
            const manifest = path.join(path.dirname(from.resolve("parse5")), "../package.json");
            const [major, minor, patch] = JSON.parse(readFileSync(manifest, "utf8")).version.split(".").map(Number);
            expect(major * 1e6 + minor * 1e3 + patch, consumer).toBeGreaterThanOrEqual(8_001_001);
        }
    });
});
