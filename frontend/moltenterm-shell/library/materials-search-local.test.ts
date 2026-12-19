// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The search of the Materials section runs on this computer only (FR-MAT-018 AC8): it reads the materials the section
// already holds, the metadata index of FR-MAT-020 included, and makes no call of its own. The sources are read while the
// file is collected (no timeout there), and a search is run with every way out of the page refusing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupMaterials, type Material } from "./materials-model";
import { EmptySearch, narrowGroups, pendingOf, searchMaterials, suggestionsFor } from "./materials-search";

const Dir = __dirname;
const Sources = ["materials-search.ts", "materials-search-parts.tsx", "materials-search-field.tsx"].map((name) => ({
    name,
    code: readFileSync(join(Dir, name), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, ""),
}));

const Forbidden: [string, RegExp][] = [
    ["fetch", /\bfetch\s*\(/],
    ["XMLHttpRequest", /\bXMLHttpRequest\b/],
    ["WebSocket", /\bWebSocket\b/],
    ["EventSource", /\bEventSource\b/],
    ["sendBeacon", /\bsendBeacon\b/],
    ["a backend call", /\b(RpcApi|TabRpcClient|wshRpcCall|callMaterials)\b/],
    ["an address", /["'`]https?:\/\//],
    ["a dynamic import", /\bimport\s*\(/],
];

function material(id: string, over: Partial<Material> = {}): Material {
    return { id, project: "p", title: id, kind: "page", source: "work", created: 1, updated: 1, ...over };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("the search of the materials stays on this computer (FR-MAT-018 AC8)", () => {
    for (const { name, code } of Sources) {
        it(`${name} calls nothing and holds no address`, () => {
            for (const [what, pattern] of Forbidden) {
                expect(pattern.test(code), `${name} uses ${what}`).toBe(false);
            }
        });
    }

    it("imports only the section's own code, the suite and the dictionaries", () => {
        const allowed = [/^\.\//, /^\.\.\/i18n\//, /^\.\.\/suite\//, /^lucide-react$/, /^react$/];
        for (const { name, code } of Sources) {
            for (const match of code.matchAll(/from\s+"([^"]+)"/g)) {
                expect(
                    allowed.some((rule) => rule.test(match[1])),
                    `${name} imports ${match[1]}`
                ).toBe(true);
            }
        }
    });

    it("searches, suggests and narrows with every way out refused", () => {
        const refuse = vi.fn(() => {
            throw new Error("the search left this computer");
        });
        vi.stubGlobal("fetch", refuse);
        vi.stubGlobal("XMLHttpRequest", refuse);
        vi.stubGlobal("WebSocket", refuse);
        const list = [
            material("a", { title: "Compte rendu", agent: "Élodie", ticket: 1, kind: "text" }),
            material("b", {
                title: "Capture",
                agent: "Basile",
                ticket: 2,
                kind: "image",
                index: { version: 1, terms: "synthèse" },
            }),
        ];
        const result = searchMaterials(list, { filters: [{ kind: "agent", value: "Élodie" }], text: "rendu" }, false);
        expect(result.matches.map((m) => m.id)).toEqual(["a"]);
        expect(suggestionsFor(pendingOf("#"), list, EmptySearch, true, (k) => k)).toHaveLength(2);
        expect(narrowGroups(groupMaterials(list, 2, "en"), result)).toHaveLength(1);
        expect(searchMaterials(list, { filters: [], text: "synthese" }, false).matches.map((m) => m.id)).toEqual(["b"]);
        expect(refuse).not.toHaveBeenCalled();
    });
});
