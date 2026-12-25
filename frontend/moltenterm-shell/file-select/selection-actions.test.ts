// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The bar's list of actions (FR-FILE-006): the order of the validated mockup, kept whatever order the slices that add
// an action declare it in. Nothing here waits on a clock.

import { Copy, Trash2 } from "lucide-react";
import { describe, expect, it } from "vitest";
import {
    ActionOrder,
    CopyPathsAction,
    orderedActions,
    SelectionActions,
    type SelectionActionDecl,
} from "./selection-actions";

function decl(id: string): SelectionActionDecl {
    return { id, labelKey: `fileSelect.${id}`, icon: id === "trash" ? Trash2 : Copy, run: () => true };
}

describe("the order of the actions", () => {
    it("is the mockup's: Move to trash, Copy, Copy paths, Give to an agent", () => {
        expect(ActionOrder).toEqual(["trash", "copy", "copy-paths", "give"]);
    });

    it("puts a declaration in its place whatever order it is listed in", () => {
        const ids = (list: SelectionActionDecl[]) => list.map((d) => d.id);
        expect(ids(orderedActions([decl("give"), CopyPathsAction, decl("copy"), decl("trash")]))).toEqual([
            "trash",
            "copy",
            "copy-paths",
            "give",
        ]);
        expect(ids(orderedActions([CopyPathsAction, decl("trash")]))).toEqual(["trash", "copy-paths"]);
    });

    it("keeps an action the order does not know after the others, in the order given", () => {
        const ids = orderedActions([decl("zeta"), CopyPathsAction, decl("alpha"), decl("trash")]).map((d) => d.id);
        expect(ids).toEqual(["trash", "copy-paths", "zeta", "alpha"]);
    });

    it("lists every declared action once, and the bar's list has only declared ones", () => {
        const ids = SelectionActions.map((d) => d.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.every((id) => ActionOrder.includes(id))).toBe(true);
    });
});
