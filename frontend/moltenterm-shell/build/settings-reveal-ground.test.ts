// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The molten reveal of the library's Settings (#1407, #1549) runs from the selected tab down into the open section, in
// channels that lie under the page's content: their layer sits at a negative z-index inside the stage, an isolated
// stacking context. Anything in between that paints a background in the normal flow paints above that layer, and the
// molten stops at its edge: that is what #2675's ground on every block host did to the section (#2681). The guard reads
// the paint order from the sources: the stage isolates, the channels are a negative layer, and the section's ground is a
// lower one, never the page's own background. The preview `settings-reveal` (?at=<ms>) shows it.

import { generate, parse, walk } from "css-tree";
import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const LibraryCss = "frontend/moltenterm-shell/library/library.css";
const LibraryTsx = "frontend/moltenterm-shell/library/library.tsx";
const SuiteCss = "frontend/moltenterm-shell/suite/suite.css";

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

// selector → its declarations, every rule of the stylesheet (later rules of the same selector merged over earlier).
function declarationsOf(css: string): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    walk(parse(css), {
        visit: "Rule",
        enter(node) {
            if (node.prelude.type !== "SelectorList") {
                return;
            }
            const decls = new Map<string, string>();
            node.block.children.forEach((child) => {
                if (child.type === "Declaration") {
                    decls.set(child.property, generate(child.value).trim());
                }
            });
            node.prelude.children.forEach((selector) => {
                const key = generate(selector);
                out.set(key, new Map([...(out.get(key) ?? []), ...decls]));
            });
        },
    });
    return out;
}

const Library = declarationsOf(read(LibraryCss));
const Suite = declarationsOf(read(SuiteCss));
const LibrarySource = read(LibraryTsx);

function rule(selector: string): Map<string, string> {
    const found = Library.get(selector);
    expect(found, `${LibraryCss} has no rule for ${selector}`).toBeDefined();
    return found;
}

describe("the molten reveal reaches the open section (#2681)", () => {
    it("runs in channels on a negative layer of an isolated stage", () => {
        expect(rule(".mt-lib-setstage").get("isolation")).toBe("isolate");
        expect(Number(rule(".mt-ch-layer").get("z-index"))).toBeLessThan(0);
        expect(LibrarySource).toMatch(/className="mt-lib-setstage[^"]*"[\s\S]{0,600}?className="mt-ch-layer"/);
    });

    it("keeps the page between the channels and the blocks free of any background of its own", () => {
        for (const selector of [".mt-lib-setstage", ".mt-lib-setpage"]) {
            const painted = [...(Library.get(selector)?.keys() ?? [])].filter((p) => /^background/.test(p));
            expect(painted, `${selector} paints over the channels`).toEqual([]);
        }
        // The section's host is the kit's PageFill, right under the page: the rules below reach it there.
        expect(LibrarySource).toMatch(/className="mt-lib-setpage[^"]*"[\s\S]{0,600}?<PageFill\b/);
    });

    it("paints the section's ground (#2675) on a layer under the channels, from the kit's slot", () => {
        // The kit paints every host's ground as its own background: in the library that would cover the channels.
        expect(Suite.get(".df-tile-room")?.get("background")).toBe("var(--df-ground)");
        const host = rule(".mt-lib-setpage>.df-tile-room");
        expect(host.get("background"), "the section paints its ground over the channels").toBe("transparent");
        expect(host.get("position")).toBe("relative");
        expect(host.has("z-index"), "a z-index would make the section a stacking context of its own").toBe(false);
        const ground = rule(".mt-lib-setpage>.df-tile-room::before");
        expect(ground.get("background")).toBe("var(--df-ground)");
        expect(ground.get("position")).toBe("absolute");
        expect(ground.get("inset")).toBe("0");
        expect(Number(ground.get("z-index"))).toBeLessThan(Number(rule(".mt-ch-layer").get("z-index")));
    });
});
