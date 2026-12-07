// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Electron main holds no interface dictionary in its entry chunk (#2854). The dictionaries were 1.69 MB of
// dist/main/index.js (en.json and fr.json), parsed and kept at every start for one language at a time; main now imports
// the one it resolves, as a chunk of its own (i18n-locales-main.ts). The entry chunk is made of the modules that
// emain/emain.ts reaches through static imports, so this walks that graph and fails when a dictionary, or the provider
// that imports them all up front, comes back into it.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const Root = fileURLToPath(new URL("../../..", import.meta.url));
const Entry = "emain/emain.ts";
const OnDemandProvider = "frontend/moltenterm-shell/i18n/i18n-locales-main.ts";
const EagerProvider = "frontend/moltenterm-shell/i18n/i18n-locales-eager.ts";
const DictionaryFile = /^frontend\/moltenterm-shell\/i18n\/locales\/[^/]+\.json$/;
const Extensions = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

// `import x from "y"`, `import { a } from "y"`, `export * from "y"` and `import "y"`; a type-only import leaves no trace
// in the build, and `import("y")` is the dynamic form, which is the point.
const FromImport = /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*["']([^"']+)["']/gm;
const BareImport = /^\s*import\s*["']([^"']+)["']/gm;

function resolveImport(from: string, specifier: string): string {
    let base: string;
    if (specifier.startsWith("@/")) {
        base = path.join("frontend", specifier.slice(2));
    } else if (specifier.startsWith(".")) {
        base = path.join(path.dirname(from), specifier);
    } else {
        return null;
    }
    base = base.replace(/\?.*$/, "");
    for (const ext of Extensions) {
        const candidate = base + ext;
        const full = path.join(Root, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return candidate.split(path.sep).join("/");
    }
    return null;
}

function staticImportsOf(file: string, source: string): string[] {
    const out: string[] = [];
    for (const pattern of [FromImport, BareImport]) {
        for (const match of source.matchAll(pattern)) {
            const resolved = resolveImport(file, match[1]);
            if (resolved != null) out.push(resolved);
        }
    }
    return out;
}

// The files the entry reaches through static imports of the repository's own modules, packages left out. Scanned while
// the file is collected, not in a test: collection has no timeout, and a loaded machine stretches a whole-tree scan past
// a test's 5 s (#2274).
const Reached = new Map<string, string>();
const Queue = [Entry];
while (Queue.length > 0) {
    const file = Queue.shift();
    if (Reached.has(file)) continue;
    const source = file.endsWith(".json") ? "" : fs.readFileSync(path.join(Root, file), "utf8");
    Reached.set(file, source);
    for (const next of staticImportsOf(file, source)) Queue.push(next);
}

describe("Electron main's entry chunk (#2854)", () => {
    it("reaches the on-demand provider, so the walk sees the interface language code", () => {
        expect(Reached.has(OnDemandProvider)).toBe(true);
        expect(Reached.has("emain/moltenterm-i18n.ts")).toBe(true);
        expect(Reached.has("frontend/moltenterm-shell/i18n/i18n-core.ts")).toBe(true);
    });

    it("imports no dictionary statically", () => {
        expect([...Reached.keys()].filter((file) => DictionaryFile.test(file))).toEqual([]);
    });

    it("does not import the provider that loads every dictionary up front", () => {
        expect(Reached.has(EagerProvider)).toBe(false);
    });

    it("globs no dictionary eagerly", () => {
        const eager = [...Reached.entries()]
            .filter(([, source]) => /import\.meta\.glob/.test(source) && /\beager:\s*true/.test(source))
            .filter(([, source]) => /locales\//.test(source))
            .map(([file]) => file);
        expect(eager).toEqual([]);
    });
});
