// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A file dragged from the file panel over the folder rows of a panel (FR-FILE-006 AC-9, FR-SHELL-060, #2899). The layer that
// takes a drag to split (the catcher, over half of the panel) lies over the rows, and a lookup of the row that asks the page
// for the topmost element under the pointer only sees that layer: a real drop on a folder row opened a split instead of moving
// the files. This test runs the real hit test of the panels (`hitTestPanels`) and the real session on a page that is honest
// about what it stacks under a point, the catcher included while the session shows it, so the feedback between what the
// session decides and what the next lookup finds is the app's own. The DOM is a model of the stack, not a browser: there is no
// DOM environment in this repository, and what the real browser does with the same layer is shown by the preview check of the
// pull request.

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Read when the file is collected, which has no timeout.
const Comments = /\/\/.*$/gm;
const HitTestCode = readFileSync(new URL("./drop-zones.ts", import.meta.url), "utf8").replace(Comments, "");
const DirectoryCode = readFileSync(
    new URL("../../app/view/preview/preview-directory.tsx", import.meta.url),
    "utf8"
).replace(Comments, "");

const fake = vi.hoisted(() => ({
    meta: { view: "preview", connection: "" } as Record<string, string>,
}));

vi.mock("@/app/store/global", async () => {
    const { atom: makeAtom } = await import("jotai");
    return {
        atoms: { staticTabId: makeAtom("tabA") },
        getApi: () => ({}),
        WOS: {
            makeORef: (type: string, id: string) => `${type}:${id}`,
            getWaveObjectAtom: () => makeAtom({ meta: fake.meta }),
        },
    };
});
vi.mock("@/app/store/services", () => ({ ObjectService: {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/layout/index", () => ({
    deleteLayoutModelForTab: vi.fn(),
    getLayoutModelForStaticTab: vi.fn(),
    LayoutTreeActionType: {},
}));
vi.mock("@/util/historyutil", () => ({ goHistory: vi.fn() }));
vi.mock("../sessions/sessions-store", () => ({ DurableSessions: { getInstance: () => ({}) } }));
vi.mock("../tab-identity-ui", () => ({ viewDisplayName: () => "" }));
vi.mock("./panel-move", () => ({ insertBlockAtZone: vi.fn() }));

import { Archive, Demo, file, folder } from "../file-select/transfer-test-kit";
import { catcherShown, DragItem, DropTarget, folderRowOf, ghostBounds, Rect } from "./drop-model";
import { DropSession } from "./drop-session";
import { hitTestPanels } from "./drop-zones";

type Box = Rect;

// An element of the page's model: a box on the page, what it carries, and what it is inside of.
class Elem {
    parent: Elem = null;
    constructor(
        public name: string,
        public box: Box,
        public attrs: Record<string, string> = {}
    ) {}
    getAttribute(name: string): string | null {
        return this.attrs[name] ?? null;
    }
    contains(other: Elem): boolean {
        for (let at = other; at != null; at = at.parent) {
            if (at === this) {
                return true;
            }
        }
        return false;
    }
    has(x: number, y: number): boolean {
        const { left, top, width, height } = this.box;
        return x >= left && x <= left + width && y >= top && y <= top + height;
    }
}

class Block extends Elem {
    table: Elem = null;
    dataset: { blockid: string };
    classList = { contains: (_name: string) => false };
    constructor(id: string, box: Box) {
        super(`block-${id}`, box);
        this.dataset = { blockid: id };
    }
    closest(_selector: string): Elem {
        return null;
    }
    querySelector(selector: string): Elem {
        return selector === ".dir-table" ? this.table : null;
    }
    getBoundingClientRect() {
        const { left, top, width, height } = this.box;
        return { left, top, width, height, right: left + width, bottom: top + height };
    }
}

const RowHeight = 30;

// A file panel: its block, its table, and a row per name, the folders carrying the mark the listing drops on.
function makePanel(id: string, left: number, rows: { name: string; dir?: string }[]) {
    const block = new Block(id, { left, top: 50, width: 500, height: 400 });
    const table = new Elem(`table-${id}`, { left, top: 80, width: 500, height: 370 });
    table.parent = block;
    block.table = table;
    const rowElems = rows.map(({ name, dir }, i) => {
        const row = new Elem(`row-${id}-${name}`, { left, top: 120 + RowHeight * i, width: 500, height: RowHeight });
        row.parent = table;
        if (dir != null) {
            row.attrs["data-dropfolder"] = dir;
        }
        return row;
    });
    return {
        block,
        table,
        rows: rowElems,
        rowAt: (name: string) => rowElems.find((row) => row.name.endsWith(`-${name}`)),
    };
}

// What a browser answers to `document.elementsFromPoint`: every element at the point, the topmost first. The catcher is laid
// over the ghost's half of the panel while the session shows a zone for a file drag (drop-zones-overlay.tsx).
function makePage(session: () => DropSession, panels: ReturnType<typeof makePanel>[]) {
    const stackAt = (x: number, y: number): Elem[] => {
        const stack: Elem[] = [];
        const state = session().state;
        if (state != null && state.target != null && catcherShown(state.item, state.zone)) {
            const box = ghostBounds(state.target.rect, state.zone);
            const catcher = new Elem("catcher", box, { class: "molten-drop-catcher" });
            if (catcher.has(x, y)) {
                stack.push(catcher);
            }
        }
        for (const panel of panels) {
            for (const elem of [...panel.rows, panel.table, panel.block]) {
                if (elem.has(x, y)) {
                    stack.push(elem);
                }
            }
        }
        return stack;
    };
    return {
        stackAt,
        document: {
            querySelectorAll: () => panels.map((panel) => panel.block),
            elementsFromPoint: stackAt,
            elementFromPoint: (x: number, y: number) => stackAt(x, y)[0] ?? null,
            body: { classList: { toggle: () => {} } },
        },
    };
}

// The lookup the listing had before: the topmost element under the pointer, and the folder row that holds it.
function topmostRowOf(stack: Elem[]): string | undefined {
    const top = stack[0];
    for (let at = top; at != null; at = at.parent) {
        if (at.attrs["data-dropfolder"] != null) {
            return at.attrs["data-dropfolder"];
        }
    }
    return undefined;
}

function carried(entries = [file("a.md"), file("b.md")], conn = ""): DragItem {
    return {
        kind: "file",
        path: entries[0].path,
        connection: "local",
        name: entries[0].name,
        isDir: false,
        carried: { entries, conn },
    };
}

const Rows = [
    { name: "..", dir: "~/work" },
    { name: "archive", dir: Archive },
    { name: "notes.md" },
    { name: "drafts", dir: `${Demo}/drafts` },
    { name: "todo.md" },
];

// The left panel's rows, the right panel's: the same names, other folders.
function makePair() {
    const left = makePanel("left", 0, Rows);
    const right = makePanel("right", 500, [
        { name: "..", dir: "~/work/other" },
        { name: "inbox", dir: "~/work/other/inbox" },
        { name: "readme.md" },
    ]);
    return { left, right };
}

// A point inside a row of a panel.
const pointOf = (row: Elem, dx = 250) => ({ x: row.box.left + dx, y: row.box.top + RowHeight / 2 });

let session: DropSession;
let performed: unknown[];
let seen: DropTarget[];

function startSession(panels: ReturnType<typeof makePanel>[]) {
    const page = makePage(() => session, panels);
    vi.stubGlobal("document", page.document);
    performed = [];
    seen = [];
    session = new DropSession({
        hitTest: hitTestPanels,
        activeTabId: () => "tabA",
        perform: async (action) => {
            performed.push(action);
        },
    });
    session.subscribe((state) => seen.push(state?.target));
    return page;
}

beforeEach(() => {
    fake.meta = { view: "preview", connection: "" };
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("a file dragged over the folder rows of a panel", () => {
    it("is dropped on the row, not split off, whatever side of the panel the row is on", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const archive = left.rowAt("archive");
        session.begin(carried(), pointOf(archive).x, pointOf(archive).y);
        // The middle, then each of the thin strips' places (the right edge is a row's own end: the row wins).
        for (const dx of [250, 4, 20, 100, 496, 480]) {
            const { x, y } = pointOf(archive, dx);
            expect(session.move(x, y), `dx ${dx}`).toBeNull();
            expect(session.state.target.folderRow, `dx ${dx}`).toBe(Archive);
            expect(session.state.target.blockId).toBe("left");
        }
        expect(session.drop(pointOf(archive).x, pointOf(archive).y)).toBeNull();
        expect(performed).toEqual([]);
    });

    it("keeps the row when the pointer comes from a zone whose catcher lies over it: the row is looked up under the catcher", () => {
        const { left, right } = makePair();
        const page = startSession([left, right]);
        const notes = left.rowAt("notes.md");
        // On a file row at the panel's right edge: the split's zone, and the catcher over the right half.
        const edge = pointOf(notes, 490);
        session.begin(carried(), edge.x, edge.y);
        expect(session.state.zone).toBe("right");
        // The catcher is topmost everywhere in that half now, over the folder rows too.
        const archive = left.rowAt("archive");
        const over = pointOf(archive, 450);
        const stack = page.stackAt(over.x, over.y);
        expect(stack[0].name).toBe("catcher");
        // The lookup the listing had saw only the catcher: a drop there was the split's.
        expect(topmostRowOf(stack)).toBeUndefined();
        expect(folderRowOf(stack)).toBe(Archive);
        // The pipeline finds the row, so the zone gives way, and so does the catcher.
        expect(session.move(over.x, over.y)).toBeNull();
        expect(session.state.target.folderRow).toBe(Archive);
        expect(page.stackAt(over.x, over.y)[0].name).toBe(archive.name);
        expect(session.drop(over.x, over.y)).toBeNull();
        expect(performed).toEqual([]);
    });

    it("does not flicker: the same point decides the same thing before and after the layer comes or goes", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const archive = left.rowAt("archive");
        const { x, y } = pointOf(archive, 450);
        session.begin(carried(), x, y);
        const before = seen.length;
        for (let i = 0; i < 5; i++) {
            expect(session.move(x, y)).toBeNull();
        }
        expect(seen.length).toBe(before);
        // Over a file row in the strip, the zone is shown and stays shown, whether the catcher is up or not.
        const todo = left.rowAt("todo.md");
        const edge = pointOf(todo, 490);
        const zones = [1, 2, 3, 4].map(() => session.move(edge.x, edge.y));
        expect(zones).toEqual(["right", "right", "right", "right"]);
    });

    it("splits where no folder row takes the drop: a file row, the header of the panel, and the strips round the listing", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const notes = left.rowAt("notes.md");
        session.begin(carried(), pointOf(notes).x, pointOf(notes).y);
        // A file row in the middle: nothing, the listing's own drop (into the folder shown).
        expect(session.move(pointOf(notes).x, pointOf(notes).y)).toBeNull();
        expect(session.state.target.folderRow).toBeUndefined();
        // The thin strips: 32 px along each edge.
        expect(session.move(pointOf(notes, 490).x, pointOf(notes, 490).y)).toBe("right");
        expect(session.move(pointOf(notes, 10).x, pointOf(notes, 10).y)).toBe("left");
        expect(session.move(300, 60)).toBe("up");
        expect(session.move(300, 445)).toBe("down");
        // A quarter of the panel in is the listing's, no longer a split's.
        expect(session.move(pointOf(notes, 400).x, pointOf(notes, 400).y)).toBeNull();
        const action = session.drop(pointOf(notes, 490).x, pointOf(notes, 490).y);
        expect(action).toMatchObject({ type: "open-file", direction: "right" });
        expect(performed).toHaveLength(1);
    });

    it("finds nothing to take it on a row that is one of the entries dragged: no zone in the middle, strips at the edges", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const drafts = left.rowAt("drafts");
        session.begin(carried([file("a.md"), folder("drafts")]), pointOf(drafts).x, pointOf(drafts).y);
        // The row is under the pointer but takes nothing: the listing's hint says why, and a drop there does nothing.
        expect(session.state.target.folderRow).toBe(`${Demo}/drafts`);
        expect(session.move(pointOf(drafts).x, pointOf(drafts).y)).toBeNull();
        expect(session.drop(pointOf(drafts).x, pointOf(drafts).y)).toBeNull();
        expect(performed).toEqual([]);
        session.begin(carried([file("a.md"), folder("drafts")]), pointOf(drafts).x, pointOf(drafts).y);
        expect(session.move(pointOf(drafts, 490).x, pointOf(drafts, 490).y)).toBe("right");
        // The row of the folder above takes the entries: they move up a level.
        const parent = left.rowAt("..");
        expect(session.move(pointOf(parent).x, pointOf(parent).y)).toBeNull();
        expect(session.state.target.folderRow).toBe("~/work");
    });

    it("goes to the other panel's row as to its own: the row of the panel under the pointer", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const todo = left.rowAt("todo.md");
        session.begin(carried(), pointOf(todo).x, pointOf(todo).y);
        const inbox = right.rowAt("inbox");
        for (const dx of [250, 4, 496]) {
            expect(session.move(pointOf(inbox, dx).x, pointOf(inbox, dx).y), `dx ${dx}`).toBeNull();
            expect(session.state.target.blockId).toBe("right");
            expect(session.state.target.folderRow).toBe("~/work/other/inbox");
        }
        expect(session.drop(pointOf(inbox).x, pointOf(inbox).y)).toBeNull();
        expect(performed).toEqual([]);
        // The other panel's file row at its edge is a split of that panel, not of the left one.
        session.begin(carried(), pointOf(todo).x, pointOf(todo).y);
        const readme = right.rowAt("readme.md");
        expect(session.move(pointOf(readme, 496).x, pointOf(readme, 496).y)).toBe("right");
        expect(session.state.target.blockId).toBe("right");
    });

    it("ends with Escape without a trace, over a folder row or a split zone", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const archive = left.rowAt("archive");
        session.begin(carried(), pointOf(archive).x, pointOf(archive).y);
        expect(session.handleKey("Escape")).toBe(true);
        expect(session.state).toBeNull();
        const notes = left.rowAt("notes.md");
        session.begin(carried(), pointOf(notes, 490).x, pointOf(notes, 490).y);
        expect(session.state.zone).toBe("right");
        expect(session.handleKey("Escape")).toBe(true);
        expect(session.drop(pointOf(notes, 490).x, pointOf(notes, 490).y)).toBeNull();
        expect(performed).toEqual([]);
    });

    it("keeps the quarter strips for a tab and a session, over a folder row as anywhere in the panel", () => {
        const { left, right } = makePair();
        startSession([left, right]);
        const archive = left.rowAt("archive");
        // 410 of 500 is inside the quarter strip of the right side, over a folder row.
        const quarter = pointOf(archive, 410);
        for (const item of [
            { kind: "tab", tabId: "tabB", name: "api" } as DragItem,
            { kind: "session", id: "job1", name: "claude" } as DragItem,
        ]) {
            session.begin(item, quarter.x, quarter.y);
            expect(session.state.zone, item.kind).toBe("right");
            session.cancel();
        }
    });

    it("reads the stack under the pointer, never the topmost element alone, in the hit test and in the listing", () => {
        for (const source of [HitTestCode, DirectoryCode]) {
            expect(source).toContain("elementsFromPoint(");
            expect(source).not.toContain("elementFromPoint(");
        }
    });

    it("keeps every other panel as it was: a terminal splits in its quarter strips, rows or no rows", () => {
        const term = new Block("term", { left: 0, top: 50, width: 500, height: 400 });
        const page = makePage(() => session, []);
        vi.stubGlobal("document", { ...page.document, querySelectorAll: () => [term] });
        fake.meta = { view: "term", connection: "" };
        performed = [];
        session = new DropSession({ hitTest: hitTestPanels, activeTabId: () => "tabA", perform: async () => {} });
        session.begin(carried(), 410, 200);
        expect(session.state.zone).toBe("right");
        expect(session.state.target.folderRow).toBeUndefined();
    });
});
