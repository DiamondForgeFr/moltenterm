// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the give dialog stands (FR-FILE-006, ticket #2899 review): on the panel's model, drawn by the panel's view
// outside the listing. The listing is mounted again by a folder change (the specialized view is keyed by the shown path),
// which took the dialog and the answer of a giving that had gone out with it. The files are read when the file is
// collected: a test's own 5 s must not pay for reading them.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const Preview = readFileSync(new URL("../../app/view/preview/preview.tsx", import.meta.url), "utf8");
const Directory = readFileSync(new URL("../../app/view/preview/preview-directory.tsx", import.meta.url), "utf8");
const Model = readFileSync(new URL("../../app/view/preview/preview-model.tsx", import.meta.url), "utf8");

describe("the give dialog outlives the listing", () => {
    it("is drawn by the panel's view, after the specialized view that a folder change mounts again", () => {
        const host = Preview.indexOf("<GiveHost");
        expect(host).toBeGreaterThan(-1);
        expect(host).toBeGreaterThan(Preview.indexOf("<PreviewContent"));
        expect(Preview).toContain("model={props.model.give}");
        expect(Preview).not.toMatch(/<SpecializedViewComponent[^>]*GiveHost/);
        const keyed = Preview.indexOf("<SpecializedViewComponent key={path}");
        expect(keyed).toBeGreaterThan(-1);
    });

    it("is not drawn by the listing, which only asks the panel's model to open it", () => {
        expect(Directory).not.toContain("give-dialog");
        expect(Directory).not.toContain("/give-host");
        expect(Directory).not.toContain("GiveDialog");
        expect(Directory).not.toContain("useGiveHost");
        expect(Directory).toContain("model.give.open(paths, conn, attended)");
    });

    it("lives on the panel's model, which disposes it with the panel", () => {
        expect(Model).toContain("this.give = new GiveHostModel(blockId");
        expect(Model).toContain("this.give.dispose()");
    });

    it("waits while the panel's removal or its copy, cut, paste or drop holds it, as their own requests do", () => {
        expect(Model).toContain(
            "new GiveHostModel(blockId, { held: () => this.fileRemove.busy || this.fileTransfer.busy })"
        );
        expect(Model).toContain("this.fileTransfer.held = () => this.fileRemove.busy || this.give.draft != null;");
    });

    it("is marked and ledgered as a patch of a Wave file", () => {
        for (const source of [Preview, Directory, Model]) {
            expect(source).toContain("MOLTENTERM-PATCH (#2899)");
        }
    });
});
