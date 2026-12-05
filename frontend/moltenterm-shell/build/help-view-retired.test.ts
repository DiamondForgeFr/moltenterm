// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Wave's "help" view put its online documentation (docs.waveterm.dev) in a block, inside MoltenTerm (#2824). It is
// retired: nothing registers it, so a block of that view (a saved layout, `wsh setmeta`) opens as the placeholder of
// any view the registry does not know, never as an error and never as Wave's site.

import { makeViewModel } from "@/app/block/blockregistry";
import { createStore } from "jotai";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");

// Read while the file is collected: collection has no timeout (AGENTS.md, "Load-proof tests").
const RegistrySource = readFileSync(resolve(Root, "frontend/app/block/blockregistry.ts"), "utf8");

function viewModelOf(view: string): ViewModel {
    return makeViewModel("block-1", view, null, null, null);
}

describe("the retired help view (#2824)", () => {
    it("opens a block of that view as the placeholder of an unknown view, with no page to load", () => {
        const help = viewModelOf("help");
        const unknown = viewModelOf("a-view-nobody-registered");
        expect(help.viewComponent).toBeNull();
        expect(Object.keys(help).sort()).toEqual(Object.keys(unknown).sort());
    });

    it("keeps a readable title for such a block", () => {
        const store = createStore();
        expect(store.get(viewModelOf("help").viewName)).toBe("Help");
    });

    it("is not registered, and its source is gone", () => {
        expect(RegistrySource).not.toMatch(/BlockRegistry\.set\(\s*"help"/);
        expect(existsSync(resolve(Root, "frontend/app/view/helpview/helpview.tsx"))).toBe(false);
    });
});
