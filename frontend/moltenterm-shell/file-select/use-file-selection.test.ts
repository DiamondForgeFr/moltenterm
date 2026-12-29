// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The controller the listing holds (FR-FILE-006, TC-FILE-006): the keys it takes, the clicks, what happens to the
// selection when the listing changes, and the context menu of a selected row. No React and no clock: the controller is
// built as the hook builds it and driven by calls.

import { Copy } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SelectionRow } from "./selection";
import { SelectionActions, type SelectionActionDecl } from "./selection-actions";
import { FileSelection, selectionAnnouncement, type FileSelectionOptions } from "./use-file-selection";

const Names = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];

function listing(names = Names, withParent = false): SelectionRow[] {
    const rows: SelectionRow[] = names.map((name) => ({ path: `~/work/demo/${name}` }));
    return withParent ? [{ path: "/work", up: true }, ...rows] : rows;
}

function makeSelection(rows: SelectionRow[], options: Partial<FileSelectionOptions> = {}) {
    const selection = new FileSelection();
    selection.rows = rows;
    selection.opts = {
        focusIndex: 0,
        setFocusIndex: () => {},
        folderKey: "local\u0000/work/demo",
        filterKey: "",
        loading: false,
        conn: "",
        mac: true,
        ...options,
    };
    selection.setState = () => {};
    selection.setDropped = () => {};
    selection.lastFilterKey = selection.opts.filterKey;
    return selection;
}

type Press = { key: string; shift?: boolean; meta?: boolean; control?: boolean; alt?: boolean; repeat?: boolean };

function press(p: Press): WaveKeyboardEvent {
    return {
        key: p.key,
        shift: !!p.shift,
        meta: !!p.meta,
        control: !!p.control,
        alt: !!p.alt,
        repeat: !!p.repeat,
    } as WaveKeyboardEvent;
}

function shown(selection: FileSelection): string[] {
    return selection.context().paths.map((path) => path.split("/").pop());
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("the keys", () => {
    it("a plain arrow moves the cursor and selects that entry alone, as today", () => {
        const s = makeSelection(listing());
        expect(s.handleKey(press({ key: "ArrowDown" }))).toBe(true);
        expect(s.focus).toBe(1);
        expect(shown(s)).toEqual(["bravo"]);
        expect(s.count).toBe(1);
        expect(s.mark(1)).toMatchObject({ focused: true, selected: false });
    });

    it("Shift with the arrows extends the range and the cursor follows", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.focus).toBe(2);
        expect(shown(s)).toEqual(["alpha", "bravo", "charlie"]);
        expect(s.mark(1)).toMatchObject({ selected: true, joinUp: true, joinDown: true });
    });

    it("Home and End go to the ends, with Shift they select down to them", () => {
        const s = makeSelection(listing(), { focusIndex: 2 });
        s.handleKey(press({ key: "End", shift: true }));
        expect(shown(s)).toEqual(["charlie", "delta", "echo", "foxtrot"]);
        s.handleKey(press({ key: "Home" }));
        expect(s.focus).toBe(0);
        expect(shown(s)).toEqual(["alpha"]);
    });

    it("Option with an arrow moves the cursor alone on macOS, Ctrl elsewhere, and the selection stays", () => {
        const mac = makeSelection(listing());
        mac.handleKey(press({ key: "ArrowDown", shift: true }));
        mac.handleKey(press({ key: "ArrowDown", alt: true }));
        mac.handleKey(press({ key: "ArrowDown", alt: true }));
        expect(mac.focus).toBe(3);
        expect(shown(mac)).toEqual(["alpha", "bravo"]);
        expect(mac.mark(3)).toMatchObject({ cursor: true, selected: false });

        const other = makeSelection(listing(), { mac: false });
        other.handleKey(press({ key: "ArrowDown", shift: true }));
        other.handleKey(press({ key: "ArrowDown", control: true }));
        expect(other.focus).toBe(2);
        expect(shown(other)).toEqual(["alpha", "bravo"]);
    });

    it("Cmd or Ctrl with Enter adds and removes the entry under the cursor", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "ArrowDown", alt: true }));
        s.handleKey(press({ key: "Enter", meta: true }));
        expect(shown(s)).toEqual(["alpha", "bravo"]);
        s.handleKey(press({ key: "Enter", meta: true }));
        expect(shown(s)).toEqual(["alpha"]);
    });

    it("Cmd or Ctrl with A selects every entry shown, never the parent entry", () => {
        const s = makeSelection(listing(Names, true));
        expect(s.handleKey(press({ key: "a", meta: true }))).toBe(true);
        expect(s.count).toBe(Names.length);
        expect(shown(s)).toEqual(Names);
    });

    it("selects what the filter shows, not what it hides", () => {
        const s = makeSelection(listing(["alpha", "bravo", "delta"]));
        s.handleKey(press({ key: "a", meta: true }));
        expect(shown(s)).toEqual(["alpha", "bravo", "delta"]);
    });

    it("Escape drops a selection of several to the cursor's entry, and is the filter's when there is one entry", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.handleKey(press({ key: "Escape" }))).toBe(true);
        expect(shown(s)).toEqual(["charlie"]);
        expect(s.handleKey(press({ key: "Escape" }))).toBe(false);
    });

    it("leaves the other keys to the panel: Enter opens, Space previews, a letter filters", () => {
        const s = makeSelection(listing());
        for (const name of ["Enter", " ", "Backspace", "f", "Tab"]) {
            expect(s.handleKey(press({ key: name }))).toBe(false);
        }
        expect(s.count).toBe(0);
    });

    it("leaves Command with the arrows to the panel's Parent folder and history", () => {
        const s = makeSelection(listing());
        for (const name of ["ArrowUp", "ArrowLeft", "ArrowRight"]) {
            expect(s.handleKey(press({ key: name, meta: true }))).toBe(false);
        }
    });

    it("keeps the arrows in an empty listing from going anywhere", () => {
        const s = makeSelection([]);
        expect(s.handleKey(press({ key: "ArrowDown" }))).toBe(true);
        expect(s.focus).toBe(0);
        expect(s.count).toBe(0);
    });

    it("leaves a real text field its keys, Cmd+A included, and the block's own focus holder is not one", () => {
        class FakeElement {
            tagName: string;
            isContentEditable = false;
            contentEditable = "inherit";
            classList: { contains: (name: string) => boolean };
            constructor(tagName: string, classes: string[] = []) {
                this.tagName = tagName;
                this.classList = { contains: (name) => classes.includes(name) };
            }
        }
        vi.stubGlobal("HTMLElement", FakeElement);
        const s = makeSelection(listing());
        vi.stubGlobal("document", { activeElement: new FakeElement("INPUT") });
        expect(s.handleKey(press({ key: "a", meta: true }))).toBe(false);
        expect(s.handleKey(press({ key: "Enter", meta: true }))).toBe(false);
        expect(s.count).toBe(0);
        vi.stubGlobal("document", { activeElement: new FakeElement("INPUT", ["dummy-focus"]) });
        expect(s.handleKey(press({ key: "a", meta: true }))).toBe(true);
        expect(s.count).toBe(Names.length);
    });
});

describe("the clicks", () => {
    const plain = { shiftKey: false, metaKey: false, ctrlKey: false };

    it("a plain click selects that entry alone and puts the cursor on it", () => {
        const s = makeSelection(listing());
        s.clickRow(plain, 3);
        expect(s.focus).toBe(3);
        expect(shown(s)).toEqual(["delta"]);
    });

    it("Command click adds on macOS, Ctrl click adds elsewhere, and the other one is a plain click", () => {
        const mac = makeSelection(listing());
        mac.clickRow(plain, 1);
        mac.clickRow({ ...plain, metaKey: true }, 3);
        expect(shown(mac)).toEqual(["bravo", "delta"]);
        mac.clickRow({ ...plain, ctrlKey: true }, 5);
        expect(shown(mac)).toEqual(["foxtrot"]);

        const other = makeSelection(listing(), { mac: false });
        other.clickRow(plain, 1);
        other.clickRow({ ...plain, ctrlKey: true }, 3);
        expect(shown(other)).toEqual(["bravo", "delta"]);
        other.clickRow({ ...plain, metaKey: true }, 5);
        expect(shown(other)).toEqual(["foxtrot"]);
    });

    it("Shift click takes the range from the last plain click, and adds it with the modifier", () => {
        const s = makeSelection(listing());
        s.clickRow(plain, 1);
        s.clickRow({ ...plain, shiftKey: true }, 3);
        expect(shown(s)).toEqual(["bravo", "charlie", "delta"]);
        s.clickRow(plain, 0);
        s.clickRow({ ...plain, metaKey: true }, 2);
        s.clickRow({ ...plain, metaKey: true, shiftKey: true }, 5);
        expect(shown(s)).toEqual(["alpha", "charlie", "delta", "echo", "foxtrot"]);
    });

    it("the parent entry takes the cursor but is never selected", () => {
        const s = makeSelection(listing(Names, true));
        s.clickRow(plain, 2);
        s.clickRow({ ...plain, metaKey: true }, 0);
        expect(s.focus).toBe(0);
        expect(shown(s)).toEqual(["bravo"]);
    });
});

describe("when the listing changes", () => {
    it("ends the selection when the panel shows another folder", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        expect(s.count).toBe(6);
        s.reset();
        expect(s.count).toBe(0);
        expect(s.dropped).toBe(0);
    });

    it("drops what a filter hides, says how many once, and keeps the rest", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        s.opts.filterKey = "o";
        s.rows = listing(["bravo", "echo", "foxtrot"]);
        s.sync();
        expect(shown(s)).toEqual(["bravo", "echo", "foxtrot"]);
        expect(s.dropped).toBe(3);
    });

    it("adds up the entries a filter typed letter by letter takes out", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        s.opts.filterKey = "a";
        s.rows = listing(["alpha", "bravo", "charlie", "delta"]);
        s.sync();
        expect(s.dropped).toBe(2);
        s.opts.filterKey = "al";
        s.rows = listing(["alpha", "bravo", "charlie"]);
        s.sync();
        expect(s.dropped).toBe(3);
        expect(s.count).toBe(3);
    });

    it("keeps the note through a refresh that changes nothing the filter chose, and clears it at the next gesture", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        s.opts.filterKey = "o";
        s.rows = listing(["bravo", "echo", "foxtrot"]);
        s.sync();
        s.rows = listing(["bravo", "echo", "foxtrot"]);
        s.sync();
        expect(s.dropped).toBe(3);
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.dropped).toBe(0);
    });

    it("does not report a loss for entries that left without the filter changing (a refresh)", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        s.rows = listing(["alpha", "bravo", "charlie"]);
        s.sync();
        expect(s.count).toBe(3);
        expect(s.dropped).toBe(0);
    });

    it("leaves the selection alone while the listing is still being computed", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        s.opts.loading = true;
        s.rows = [];
        s.sync();
        expect(s.count).toBe(6);
        s.opts.loading = false;
        s.rows = listing();
        s.sync();
        expect(s.count).toBe(6);
    });

    it("no note under two entries: the bar is not shown, so there is nothing to say", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "a", meta: true }));
        s.opts.filterKey = "z";
        s.rows = listing(["alpha"]);
        s.sync();
        expect(s.count).toBe(1);
        expect(s.dropped).toBe(0);
    });
});

describe("the context menu of a row", () => {
    const own: ContextMenuItem[] = [{ label: "Open" }, { label: "Rename" }, { type: "separator" }, { label: "Delete" }];

    const copyLine = (menu: ContextMenuItem[]) => menu.find((item) => /^Copy \d+ paths$/.test(item.label ?? ""));

    function written() {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        return writeText;
    }

    it("is the panel's own for a row outside the selection and for a selection of one entry", () => {
        const s = makeSelection(listing());
        expect(s.menuFor("~/work/demo/alpha", "alpha", own)).toBe(own);
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.menuFor("~/work/demo/echo", "echo", own)).toBe(own);
        const one = makeSelection(listing());
        one.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 2);
        expect(one.menuFor("~/work/demo/charlie", "charlie", own)).toBe(own);
    });

    it("on a selected row of several, puts the actions of the whole selection first and the row's own lines under its name", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        const menu = s.menuFor("~/work/demo/bravo", "bravo", own);
        // no host for copy and cut in this selection: their lines are not offered
        const lines = SelectionActions.filter((action) => action.menuKey != null && action.id !== "copy").length;
        expect(menu.map((item) => item.type ?? "item")).toEqual([...Array(lines).fill("item"), "separator", "item"]);
        expect(menu.slice(0, lines).map((item) => item.label)).toEqual([
            "Move 3 items to the trash",
            "Copy 3 paths",
            "Give 3 items to an agent",
        ]);
        expect(menu[menu.length - 1].label).toBe("Only “bravo”");
        expect(menu[menu.length - 1].submenu).toBe(own);
        expect(menu.flatMap((item) => (item.submenu ? [] : [item.label])).join(" ")).not.toMatch(/Rename|Delete|Open/);
    });

    it("carries each action that has a menu line, in the order given, and none that has not", () => {
        const s = makeSelection(listing());
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        const line = (id: string, menuKey?: string): SelectionActionDecl => ({
            id,
            labelKey: "fileSelect.copyPaths",
            icon: Copy,
            menuKey,
            run: () => true,
        });
        const menu = s.menuFor("~/work/demo/alpha", "alpha", own, [
            line("trash", "fileSelect.menu.copyPaths"),
            line("copy"),
            line("copy-paths", "fileSelect.menu.copyPaths"),
        ]);
        expect(menu.map((item) => item.type ?? "item")).toEqual(["item", "item", "separator", "item"]);
        expect(menu.slice(0, 2).map((item) => item.label)).toEqual(["Copy 2 paths", "Copy 2 paths"]);
        expect(menu[3].label).toBe("Only “alpha”");
    });

    it("copies every selected path, in the listing's order, for a local and for a remote panel", async () => {
        const writeText = written();
        // The listing of this computer says "~/..." below the home folder; the clipboard gets the home folder's own path.
        vi.stubGlobal("window", { api: { getHomeDir: () => "/Users/sam" } });
        const local = makeSelection(listing());
        local.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 4);
        local.clickRow({ shiftKey: false, metaKey: true, ctrlKey: false }, 1);
        copyLine(local.menuFor("~/work/demo/bravo", "bravo", own)).click();
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1), { timeout: 30000 });
        expect(writeText).toHaveBeenLastCalledWith("/Users/sam/work/demo/bravo\n/Users/sam/work/demo/echo");

        const remote = makeSelection(listing(), { conn: "devbox" });
        remote.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 0);
        remote.clickRow({ shiftKey: true, metaKey: false, ctrlKey: false }, 1);
        copyLine(remote.menuFor("~/work/demo/alpha", "alpha", own)).click();
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2), { timeout: 30000 });
        expect(writeText).toHaveBeenLastCalledWith("wsh://devbox/~/work/demo/alpha\nwsh://devbox/~/work/demo/bravo");
    });
});

describe("giving the selection to an agent from the menu of a row", () => {
    const own: ContextMenuItem[] = [{ label: "Open" }];

    it("opens the dialog with the selected paths in the listing's order and the panel's connection", async () => {
        const give = vi.fn().mockResolvedValue(undefined);
        const s = makeSelection(listing(), { conn: "devbox", give });
        s.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 4);
        s.clickRow({ shiftKey: false, metaKey: true, ctrlKey: false }, 1);
        s.menuFor("~/work/demo/bravo", "bravo", own)
            .find((item) => item.label === "Give 2 items to an agent")
            .click();
        await vi.waitFor(() => expect(give).toHaveBeenCalledTimes(1), { timeout: 30000 });
        expect(give).toHaveBeenLastCalledWith(["~/work/demo/bravo", "~/work/demo/echo"], "devbox", expect.any(Function));
    });

    // The dialog says what became of a giving on the bar that asked while that bar is there, and itself when it is not:
    // it asks the selection, which is gone once its listing is (a folder change mounts the listing again).
    it("tells the dialog whether the bar that asked is still there", async () => {
        const give = vi.fn().mockResolvedValue(undefined);
        const s = makeSelection(listing(), { give });
        s.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 1);
        s.clickRow({ shiftKey: false, metaKey: true, ctrlKey: false }, 2);
        const GiveAction = SelectionActions.find((action) => action.id === "give");
        await GiveAction.run(s.context());
        const attended: () => boolean = give.mock.calls[0][2];
        expect(attended()).toBe(true);
        s.mounted = false;
        expect(attended()).toBe(false);
    });

    it("gives nothing for a selection of nothing", async () => {
        const give = vi.fn();
        const s = makeSelection(listing(), { give });
        const GiveAction = SelectionActions.find((action) => action.id === "give");
        expect(await GiveAction.run(s.context())).toBe(false);
        expect(give).not.toHaveBeenCalled();
    });
});

describe("what is read out", () => {
    it("announces the count from two entries, and nothing for one or none", () => {
        const tc = (key: string, count: number) => `${key}:${count}`;
        expect(selectionAnnouncement(0, tc)).toBe("");
        expect(selectionAnnouncement(1, tc)).toBe("");
        expect(selectionAnnouncement(4, tc)).toBe("fileSelect.announce:4");
    });
});

describe("Move to trash from the selection", () => {
    const rows = (): SelectionRow[] => [
        { path: "/work", up: true, name: "..", isDir: true },
        { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false },
        { path: "~/work/demo/bravo", name: "bravo", isDir: true },
        { path: "~/work/demo/charlie.md", name: "charlie.md", isDir: false },
        { path: "~/work/demo/delta.md", name: "delta.md", isDir: false },
    ];

    it("asks for the selected entries, with their names and kinds, in the order of the listing", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, focusIndex: 1 });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.handleKey(press({ key: "Backspace", meta: true }))).toBe(true);
        expect(remove).toHaveBeenCalledExactlyOnceWith([
            { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false },
            { path: "~/work/demo/bravo", name: "bravo", isDir: true },
            { path: "~/work/demo/charlie.md", name: "charlie.md", isDir: false },
        ]);
    });

    it("asks for the entry under the cursor when only one is selected, and never for the parent entry", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, focusIndex: 3 });
        s.handleKey(press({ key: "Backspace", meta: true }));
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/charlie.md", name: "charlie.md", isDir: false }]);
        remove.mockClear();
        const up = makeSelection(rows(), { remove, focusIndex: 0 });
        expect(up.handleKey(press({ key: "Backspace", meta: true }))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
    });

    it("takes the keys of the platform, and Delete alone is the trash key off macOS", () => {
        const remove = vi.fn();
        const win = makeSelection(rows(), { remove, focusIndex: 2, mac: false });
        expect(win.handleKey(press({ key: "Backspace", control: true }))).toBe(false);
        expect(win.handleKey(press({ key: "Backspace" }))).toBe(false);
        expect(remove).not.toHaveBeenCalled();
        expect(win.handleKey(press({ key: "Delete" }))).toBe(true);
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/bravo", name: "bravo", isDir: true }]);
        const mac = makeSelection(rows(), { remove, focusIndex: 2, mac: true });
        expect(mac.handleKey(press({ key: "Delete" }))).toBe(false);
    });

    it("leaves the key to the panel when nothing can remove", () => {
        const s = makeSelection(rows(), { focusIndex: 2 });
        expect(s.handleKey(press({ key: "Backspace", meta: true }))).toBe(false);
    });

    it("hands the action the entries as the listing shows them, and the same ones to the menu line", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, focusIndex: 1 });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        const own: ContextMenuItem[] = [{ label: "Delete" }];
        const menu = s.menuFor("~/work/demo/alpha.md", "alpha.md", own);
        expect(menu[0].label).toBe("Move 2 items to the trash");
        menu[0].click();
        expect(remove).toHaveBeenCalledExactlyOnceWith(s.context().entries);
        expect(s.context().entries.map((e) => e.name)).toEqual(["alpha.md", "bravo"]);
    });

    it("says Delete permanently on a connection, which has no trash", () => {
        const s = makeSelection(rows(), { remove: vi.fn(), focusIndex: 1, conn: "dev-box" });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        const menu = s.menuFor("~/work/demo/alpha.md", "alpha.md", [{ label: "Open" }]);
        expect(menu[0].label).toBe("Delete 2 items permanently");
    });
});

// #2899 review (item 2): the filter is typed straight into the listing, so a Backspace edits it. The key that trashes is
// that key on macOS (Command with Backspace, which a text field takes for "erase to the start") and Delete elsewhere (which
// a text field takes for "erase the next letter"). The rule written: while the filter holds text, Command+Backspace clears
// the filter and trashes nothing; Delete trashes nothing either, unless the developer has selected or moved the cursor
// since the filter's last edit, which makes the listing's entries the subject again.
describe("the key that trashes while a filter is typed", () => {
    const rows = (): SelectionRow[] => [
        { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false },
        { path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false },
        { path: "~/work/demo/charlie.md", name: "charlie.md", isDir: false },
    ];
    const CmdBackspace = { key: "Backspace", meta: true };
    const Delete = { key: "Delete" };

    it("on macOS, Command+Backspace clears the filter and trashes nothing, whatever the selection", () => {
        const remove = vi.fn();
        const clearFilter = vi.fn();
        const s = makeSelection(rows(), { remove, clearFilter, filterText: "br", mac: true });
        expect(s.typing).toBe(true);
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
        expect(clearFilter).toHaveBeenCalledTimes(1);
        // Even after the developer moved: the key is the text's for as long as the text is there.
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press(CmdBackspace));
        expect(remove).not.toHaveBeenCalled();
        expect(clearFilter).toHaveBeenCalledTimes(2);
    });

    it("on macOS, trashes as before when no filter is typed", () => {
        const remove = vi.fn();
        const clearFilter = vi.fn();
        for (const filterText of ["", undefined]) {
            const s = makeSelection(rows(), { remove, clearFilter, filterText, mac: true, focusIndex: 1 });
            expect(s.typing).toBe(false);
            s.handleKey(press(CmdBackspace));
        }
        expect(remove).toHaveBeenCalledTimes(2);
        expect(clearFilter).not.toHaveBeenCalled();
    });

    it("off macOS, Delete trashes nothing while a filter is typed and nothing was selected or moved since", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, filterText: "br", mac: false, focusIndex: 1 });
        expect(s.handleKey(press(Delete))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
    });

    it("off macOS, Delete trashes once the developer selected or moved the cursor since the last letter", () => {
        const remove = vi.fn();
        const moved = makeSelection(rows(), { remove, filterText: "a", mac: false, focusIndex: 0 });
        moved.handleKey(press({ key: "ArrowDown" }));
        moved.handleKey(press(Delete));
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false }]);
        remove.mockClear();

        const clicked = makeSelection(rows(), { remove, filterText: "a", mac: false });
        clicked.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 2);
        clicked.handleKey(press(Delete));
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/charlie.md", name: "charlie.md", isDir: false }]);
        remove.mockClear();

        const all = makeSelection(rows(), { remove, filterText: "a", mac: false });
        all.handleKey(press({ key: "a", control: true }));
        all.handleKey(press(Delete));
        expect(remove.mock.calls[0][0]).toHaveLength(3);
    });

    it("off macOS, another letter typed takes the listing back for the text", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, filterText: "a", mac: false, focusIndex: 0 });
        s.handleKey(press({ key: "ArrowDown" }));
        s.filterEdited();
        expect(s.handleKey(press(Delete))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
        s.handleKey(press({ key: "ArrowDown" }));
        s.handleKey(press(Delete));
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it("off macOS, Delete trashes as before when no filter is typed", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, filterText: "", mac: false, focusIndex: 1 });
        s.handleKey(press(Delete));
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false }]);
    });

    it("holds the key even when the filter shows nothing: no entry to trash, and the text's key anyway", () => {
        const remove = vi.fn();
        const clearFilter = vi.fn();
        const s = makeSelection([], { remove, clearFilter, filterText: "zzz", mac: true });
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
    });
});

// #2899 round 2 (item 3): Command+Backspace that clears the filter swaps the listing under the cursor, whose index was an
// entry of the filtered rows and is another one in the full listing. The cursor stays on the entry it was on, by its
// path; when that entry is not in the listing that follows, the key waits for the developer to move the cursor or select.
describe("the cursor when the trash key clears the filter", () => {
    const row = (name: string): SelectionRow => ({ path: `~/work/demo/${name}`, name, isDir: false });
    const filtered = () => ["readme.md", "report.md", "rest.md"].map(row);
    const full = () => ["alpha.md", "bravo.md", "charlie.md", "readme.md", "report.md", "rest.md"].map(row);
    const CmdBackspace = { key: "Backspace", meta: true };

    // What the panel does when the filter is cleared: the field is empty, the listing is the full one, the rows are synced.
    function clearedTo(s: FileSelection, rows: SelectionRow[]) {
        s.opts.filterText = "";
        s.rows = rows;
        s.sync();
    }

    function filteredPanel(options: Partial<FileSelectionOptions> = {}) {
        const remove = vi.fn();
        const clearFilter = vi.fn();
        const setFocusIndex = vi.fn();
        const s = makeSelection(filtered(), { remove, clearFilter, setFocusIndex, filterText: "re", mac: true, focusIndex: 2, ...options });
        return { s, remove, clearFilter, setFocusIndex };
    }

    it("keeps the cursor on the entry it was on, so the second press trashes that entry and never the one at its old index", () => {
        const { s, remove, clearFilter, setFocusIndex } = filteredPanel();
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(clearFilter).toHaveBeenCalledTimes(1);
        expect(remove).not.toHaveBeenCalled();
        clearedTo(s, full());
        expect(s.focus).toBe(5);
        expect(setFocusIndex).toHaveBeenLastCalledWith(5);
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/rest.md", name: "rest.md", isDir: false }]);
    });

    it("trashes nothing when the entry it was on is not in the listing that follows, until the cursor moves", () => {
        const { s, remove } = filteredPanel();
        s.handleKey(press(CmdBackspace));
        clearedTo(s, full().filter((r) => r.name !== "rest.md"));
        expect(s.lost).toBe(true);
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
        s.handleKey(press({ key: "ArrowUp" }));
        expect(s.lost).toBe(false);
        s.handleKey(press(CmdBackspace));
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false }]);
    });

    it("trashes nothing either when the filter showed no entry, and waits for a selection the same way", () => {
        const { s, remove } = filteredPanel();
        s.rows = [];
        s.handleKey(press(CmdBackspace));
        clearedTo(s, full());
        expect(s.handleKey(press(CmdBackspace))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
        s.clickRow({ shiftKey: false, metaKey: false, ctrlKey: false }, 1);
        s.handleKey(press(CmdBackspace));
        expect(remove).toHaveBeenCalledExactlyOnceWith([{ path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false }]);
    });

    it("waits for a listing that is still loading before it puts the cursor back", () => {
        const { s } = filteredPanel();
        s.handleKey(press(CmdBackspace));
        s.opts.loading = true;
        clearedTo(s, full());
        expect(s.focus).toBe(2);
        s.opts.loading = false;
        s.sync();
        expect(s.focus).toBe(5);
    });

    it("lets a gesture made before the listing came take the cursor's place from the entry it was on", () => {
        const { s, remove } = filteredPanel();
        s.handleKey(press(CmdBackspace));
        s.handleKey(press({ key: "ArrowUp" }));
        const moved = s.focus;
        clearedTo(s, full());
        expect(s.focus).toBe(moved);
        s.handleKey(press(CmdBackspace));
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it("forgets a pending entry when another folder is shown", () => {
        const { s } = filteredPanel();
        s.handleKey(press(CmdBackspace));
        s.reset();
        clearedTo(s, full());
        expect(s.focus).toBe(2);
        expect(s.lost).toBe(false);
    });

    it("does not move the cursor for any other way of leaving the filter", () => {
        const { s } = filteredPanel();
        clearedTo(s, full());
        expect(s.focus).toBe(2);
        expect(s.lost).toBe(false);
    });
});

// #2899 review (item 3): a held key is one press.
describe("a key held down", () => {
    const rows = (): SelectionRow[] => [
        { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false },
        { path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false },
    ];

    it("asks once for the press and never for its auto-repeats, on macOS", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, mac: true });
        expect(s.handleKey(press({ key: "Backspace", meta: true }))).toBe(true);
        for (let i = 0; i < 5; i++) {
            expect(s.handleKey(press({ key: "Backspace", meta: true, repeat: true }))).toBe(true);
        }
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it("asks once for the press and never for its auto-repeats, elsewhere", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, mac: false });
        s.handleKey(press({ key: "Delete" }));
        for (let i = 0; i < 5; i++) {
            expect(s.handleKey(press({ key: "Delete", repeat: true }))).toBe(true);
        }
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it("swallows a repeat that comes first, so the filter does not see a trash key it never started", () => {
        const remove = vi.fn();
        const s = makeSelection(rows(), { remove, mac: true });
        expect(s.handleKey(press({ key: "Backspace", meta: true, repeat: true }))).toBe(true);
        expect(remove).not.toHaveBeenCalled();
    });

    it("still lets the cursor keys repeat: holding an arrow runs down the listing", () => {
        const s = makeSelection(rows(), { remove: vi.fn() });
        expect(s.handleKey(press({ key: "ArrowDown", repeat: true }))).toBe(true);
        expect(s.focus).toBe(1);
    });
});

// #2899 slices 3 and 4: Cmd or Ctrl with C, X and V reach the panel's transfer only through the listing, and only as the
// selection says: the selection or the entry under the cursor, never the parent entry, never a held key twice.
describe("the keys that copy, cut and paste", () => {
    const rows = (): SelectionRow[] => [
        { path: "/work", up: true },
        { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false },
        { path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false },
        { path: "~/work/demo/drafts", name: "drafts", isDir: true },
    ];
    const alpha = { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false };
    const bravo = { path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false };

    function makeTransfer(cut = false) {
        return {
            copy: vi.fn(async () => "copied" as const),
            cut: vi.fn(async () => true),
            paste: vi.fn(async () => {}),
            cancelCut: vi.fn(() => cut),
        };
    }

    it("copy and cut act on the entry under the cursor when nothing is selected, and paste on the folder shown", () => {
        const transfer = makeTransfer();
        const s = makeSelection(rows(), { transfer, focusIndex: 1 });
        expect(s.handleKey(press({ key: "c", meta: true }))).toBe(true);
        expect(s.handleKey(press({ key: "x", meta: true }))).toBe(true);
        expect(s.handleKey(press({ key: "v", meta: true }))).toBe(true);
        expect(transfer.copy).toHaveBeenCalledExactlyOnceWith([alpha], true);
        expect(transfer.cut).toHaveBeenCalledExactlyOnceWith([alpha]);
        expect(transfer.paste).toHaveBeenCalledTimes(1);
    });

    it("copy and cut act on the whole selection, in the order of the listing", () => {
        const transfer = makeTransfer();
        const s = makeSelection(rows(), { transfer, focusIndex: 1 });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "c", meta: true }));
        s.handleKey(press({ key: "x", meta: true }));
        expect(transfer.copy).toHaveBeenCalledExactlyOnceWith([alpha, bravo], true);
        expect(transfer.cut).toHaveBeenCalledExactlyOnceWith([alpha, bravo]);
    });

    it("never acts on the parent entry, and takes the key all the same", () => {
        const transfer = makeTransfer();
        const s = makeSelection(rows(), { transfer, focusIndex: 0 });
        expect(s.handleKey(press({ key: "c", meta: true }))).toBe(true);
        expect(s.handleKey(press({ key: "x", meta: true }))).toBe(true);
        expect(transfer.copy).not.toHaveBeenCalled();
        expect(transfer.cut).not.toHaveBeenCalled();
    });

    it("asks once for a press and never for its auto-repeats, a repeat that comes first included", () => {
        const transfer = makeTransfer();
        const s = makeSelection(rows(), { transfer, focusIndex: 1 });
        expect(s.handleKey(press({ key: "v", meta: true, repeat: true }))).toBe(true);
        expect(s.handleKey(press({ key: "c", meta: true, repeat: true }))).toBe(true);
        expect(transfer.paste).not.toHaveBeenCalled();
        expect(transfer.copy).not.toHaveBeenCalled();
        s.handleKey(press({ key: "v", meta: true }));
        for (let i = 0; i < 4; i++) {
            expect(s.handleKey(press({ key: "v", meta: true, repeat: true }))).toBe(true);
        }
        expect(transfer.paste).toHaveBeenCalledTimes(1);
    });

    it("uses Ctrl off macOS, and leaves Ctrl on macOS to the terminal", () => {
        const transfer = makeTransfer();
        const other = makeSelection(rows(), { transfer, mac: false, focusIndex: 1 });
        expect(other.handleKey(press({ key: "c", control: true }))).toBe(true);
        expect(transfer.copy).toHaveBeenCalledTimes(1);
        const mac = makeSelection(rows(), { transfer, mac: true, focusIndex: 1 });
        expect(mac.handleKey(press({ key: "c", control: true }))).toBe(false);
        expect(other.handleKey(press({ key: "c", control: true, shift: true }))).toBe(false);
        expect(transfer.copy).toHaveBeenCalledTimes(1);
    });

    it("leaves the keys to the filter's text while it holds text and nothing was selected since, but not paste", () => {
        const transfer = makeTransfer();
        const s = makeSelection(rows(), { transfer, filterText: "br", focusIndex: 2 });
        expect(s.handleKey(press({ key: "c", meta: true }))).toBe(false);
        expect(s.handleKey(press({ key: "x", meta: true }))).toBe(false);
        expect(transfer.copy).not.toHaveBeenCalled();
        expect(transfer.cut).not.toHaveBeenCalled();
        expect(s.handleKey(press({ key: "v", meta: true }))).toBe(true);
        expect(transfer.paste).toHaveBeenCalledTimes(1);
        s.handleKey(press({ key: "ArrowDown" }));
        expect(s.handleKey(press({ key: "c", meta: true }))).toBe(true);
        expect(transfer.copy).toHaveBeenCalledTimes(1);
    });

    it("waits while the cursor's place is nobody's choice, and when the listing is empty", () => {
        const transfer = makeTransfer();
        const lost = makeSelection(rows(), { transfer, focusIndex: 1 });
        lost.lost = true;
        expect(lost.handleKey(press({ key: "c", meta: true }))).toBe(true);
        expect(transfer.copy).not.toHaveBeenCalled();
        const empty = makeSelection([], { transfer });
        expect(empty.handleKey(press({ key: "x", meta: true }))).toBe(true);
        expect(transfer.cut).not.toHaveBeenCalled();
    });

    it("leaves the keys alone when the panel has no transfer, so the page's own copy keeps working", () => {
        const s = makeSelection(rows(), { focusIndex: 1 });
        for (const letter of ["c", "x", "v"]) {
            expect(s.handleKey(press({ key: letter, meta: true })), letter).toBe(false);
        }
    });

    it("leaves a key typed into a real field to that field", () => {
        class FakeElement {
            tagName = "INPUT";
            isContentEditable = false;
            contentEditable = "inherit";
            classList = { contains: (_name: string) => false };
        }
        vi.stubGlobal("HTMLElement", FakeElement);
        vi.stubGlobal("document", { activeElement: new FakeElement() });
        const transfer = makeTransfer();
        const s = makeSelection(rows(), { transfer, focusIndex: 1 });
        expect(s.handleKey(press({ key: "c", meta: true }))).toBe(false);
        expect(s.handleKey(press({ key: "v", meta: true }))).toBe(false);
        expect(transfer.copy).not.toHaveBeenCalled();
        expect(transfer.paste).not.toHaveBeenCalled();
    });

    it("lets Escape go of a cut that waits before it touches the selection or the filter", () => {
        const transfer = makeTransfer(true);
        const s = makeSelection(rows(), { transfer, focusIndex: 1 });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.count).toBe(2);
        expect(s.handleKey(press({ key: "Escape" }))).toBe(true);
        expect(transfer.cancelCut).toHaveBeenCalledWith(rows().map((row) => row.path));
        expect(s.count).toBe(2);
        transfer.cancelCut.mockReturnValue(false);
        expect(s.handleKey(press({ key: "Escape" }))).toBe(true);
        expect(s.count).toBe(1);
    });
});

describe("what a drag carries", () => {
    const rows = (): SelectionRow[] => [
        { path: "/work", up: true },
        { path: "~/work/demo/alpha.md", name: "alpha.md", isDir: false },
        { path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false },
        { path: "~/work/demo/drafts", name: "drafts", isDir: true },
    ];

    it("is the whole selection when the grabbed row is one of several selected, in the order of the listing", () => {
        const s = makeSelection(rows(), { focusIndex: 1 });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.dragEntries(2).map((entry) => entry.name)).toEqual(["alpha.md", "bravo.md", "drafts"]);
    });

    it("is the grabbed row alone when it is not part of the selection, and when one entry only is selected", () => {
        const s = makeSelection(rows(), { focusIndex: 1 });
        s.handleKey(press({ key: "ArrowDown", shift: true }));
        expect(s.dragEntries(3)).toEqual([{ path: "~/work/demo/drafts", name: "drafts", isDir: true }]);
        const single = makeSelection(rows(), { focusIndex: 1 });
        expect(single.dragEntries(2)).toEqual([{ path: "~/work/demo/bravo.md", name: "bravo.md", isDir: false }]);
    });

    it("is nothing for the parent entry, which is not dragged, and for a row that is not there", () => {
        const s = makeSelection(rows(), { focusIndex: 1 });
        expect(s.dragEntries(0)).toEqual([]);
        expect(s.dragEntries(40)).toEqual([]);
    });
});
