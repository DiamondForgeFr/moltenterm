// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the file panel's removal lives (FR-FILE-006, #2899 review item 4): on the panel's model, not on the view of a
// folder. The view is made again for each folder (`SpecializedViewComponent key={path}`), so a controller held by the view
// ended a run, and its report, the moment the developer went to another folder. This reads the two files that tie the
// controller to the panel, since nothing renders a whole panel here: the sources are read while the file is collected.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const Preview = path.resolve(__dirname, "../../app/view/preview");
const modelSource = readFileSync(path.join(Preview, "preview-model.tsx"), "utf8");
const directorySource = readFileSync(path.join(Preview, "preview-directory.tsx"), "utf8");
const attachSource = readFileSync(path.join(Preview, "preview-file-remove.ts"), "utf8");

describe("the removal of the file panel", () => {
    it("is made once by the model, with one line in the model's file", () => {
        const lines = modelSource.split("\n").filter((line) => line.includes("makePreviewFileRemove"));
        expect(lines).toHaveLength(2);
        expect(lines.filter((line) => /^\s*fileRemove = makePreviewFileRemove\(this\);/.test(line))).toHaveLength(1);
        expect(lines.filter((line) => /^import \{ makePreviewFileRemove \} from "\.\/preview-file-remove";/.test(line))).toHaveLength(1);
    });

    it("is attached to the model's disposal: the panel's end is the one thing that ends a run", () => {
        expect(attachSource).toMatch(/attachFileRemove\(\s*model,/);
    });

    it("is the controller of the model that the view of each folder reads, never one it makes", () => {
        expect(directorySource).toMatch(/const removal = model\.fileRemove;/);
        expect(directorySource).not.toMatch(/new FileRemove\(|attachFileRemove\(|makePreviewFileRemove\(/);
    });

    it("is left running when the view of a folder goes: the view only cancels a question", () => {
        expect(directorySource).toMatch(/useEffect\(\(\) => \(\) => removal\.viewGone\(\), \[\]\);/);
        expect(directorySource).not.toMatch(/removal\.endAll\(|removal\.stop\(\)\s*;?\s*\}\s*,\s*\[\]/);
    });

    it("is told what the listing is each time the view draws, with the rows' own connection", () => {
        expect(directorySource).toMatch(/removal\.listing = \(\) =>\s*listingFacts\(listing,/);
        expect(directorySource).toMatch(/conn: listing\.conn \?\? ""/);
    });

    it("keeps the panel's own file to what it had: the listing's rows carry their connection and the folder they were read for", () => {
        expect(directorySource).toMatch(/type DirectoryListing = \{[^}]*conn[^}]*dirPath[^}]*version[^}]*entries[^}]*\}/s);
    });
});
