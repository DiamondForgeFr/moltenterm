// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The bar's list of actions (FR-FILE-006): the order of the validated mockup, kept whatever order the slices that add
// an action declare it in. Nothing here waits on a clock.

import { Copy, Trash2 } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import {
    actionsFor,
    ActionOrder,
    CopyAction,
    CopyPathsAction,
    GiveAction,
    orderedActions,
    SelectionActions,
    TrashAction,
    trashKeyLabel,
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

describe("Move to trash", () => {
    const entries = [
        { path: "/work/demo/a.md", name: "a.md", isDir: false },
        { path: "/work/demo/drafts", name: "drafts", isDir: true },
    ];

    it("is first in the bar, before Copy and Copy paths, and carries a menu line", () => {
        expect(SelectionActions.map((d) => d.id)).toEqual(["trash", "copy", "copy-paths", "give"]);
        expect(TrashAction.menuKey).toBe("fileRemove.menu.trash");
    });

    it("asks the panel for the entries it was given, and touches nothing itself", () => {
        const remove = vi.fn();
        const result = TrashAction.run({ paths: entries.map((e) => e.path), entries, conn: "", remove });
        expect(remove).toHaveBeenCalledExactlyOnceWith(entries);
        expect(result).toBeUndefined();
    });

    it("names its key as Command with Backspace on macOS and Delete elsewhere", () => {
        expect(trashKeyLabel(true)).toBe("⌘⌫");
        expect(trashKeyLabel(false)).toBe("Delete");
        expect(TrashAction.tipVars().k).toBe(trashKeyLabel());
    });

    it("is Move to trash on this computer and Delete permanently on a connection, with no tip there", () => {
        for (const conn of ["", "local", "local:main", undefined]) {
            expect(actionsFor(SelectionActions, conn), String(conn)).toBe(SelectionActions);
        }
        const [trash, copy, copyPaths, give] = actionsFor(SelectionActions, "dev-box");
        expect(trash).toMatchObject({ id: "trash", labelKey: "fileRemove.deletePermanently", menuKey: "fileRemove.menu.delete" });
        expect(trash.tipKey).toBeUndefined();
        expect(trash.run).toBe(TrashAction.run);
        expect(copy).toBe(CopyAction);
        expect(copyPaths).toBe(CopyPathsAction);
        expect(give).toBe(GiveAction);
        expect(TrashAction.labelKey).toBe("fileRemove.trash");
    });
});

describe("Give to an agent", () => {
    const entries = [{ path: "/work/a.md", name: "a.md", isDir: false }];
    const remove = vi.fn();

    it("is in the bar's list after Copy paths, with its words and a line in the menu of a row", () => {
        const ids = SelectionActions.map((d) => d.id);
        expect(ids.indexOf("give")).toBeGreaterThan(ids.indexOf("copy-paths"));
        expect(GiveAction).toMatchObject({
            id: "give",
            labelKey: "fileSelect.giveLabel",
            tipKey: "fileSelect.giveTip",
            menuKey: "fileSelect.menu.give",
        });
    });

    it("asks the panel for its dialog with the selected paths and connection, and answers what the dialog says", async () => {
        const give = vi.fn().mockResolvedValue({ done: "Given to Albane" });
        const attended = () => true;
        const paths = ["/work/a.md", "/work/b.md"];
        const answer = await GiveAction.run({ paths, entries, conn: "devbox", remove, give, attended });
        expect(give).toHaveBeenCalledTimes(1);
        expect(give).toHaveBeenCalledWith(["/work/a.md", "/work/b.md"], "devbox", attended);
        expect(answer).toEqual({ done: "Given to Albane" });
    });

    it("gives nothing without a dialog to ask or without a file, and says it failed", async () => {
        const give = vi.fn();
        expect(await GiveAction.run({ paths: ["/work/a.md"], entries, conn: "", remove })).toBe(false);
        expect(await GiveAction.run({ paths: [], entries: [], conn: "", remove, give })).toBe(false);
        expect(give).not.toHaveBeenCalled();
    });
});
