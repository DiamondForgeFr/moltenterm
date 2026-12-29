// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The marks of a selection of several files (file-select.css, FR-FILE-006, #2899) must be what the browser paints, not only
// what the class list says. The panel's own stylesheet (directorypreview.scss) sets a row's radius with five classes and
// the colours of its date, size and type cells with seven, and a rule of the marks with fewer lost to it without a sign:
// the class list of every row was right, and every test of it, while each selected row kept its own rounded corners.
//
// This compiles both stylesheets and asks, for the rows and cells the listing draws (a plain row, the single selection,
// a selected row with or without its neighbours, with the cursor, at odd and even places, hovered or not), which
// declaration wins each property. A mark that is outranked fails, and so does one that only ties: a tie is decided by the
// order the stylesheets load in. Nothing here waits on a clock or a browser. The stylesheets are read while the file is
// collected (AGENTS.md "Whole-tree scans in vitest", #2274).

import { readFileSync } from "fs";
import { resolve } from "path";
import * as sass from "sass";
import { describe, expect, it } from "vitest";
import { Cascade, element, type El } from "./cascade-check";

const Root = resolve(__dirname, "../../..");
const PanelScss = resolve(Root, "frontend/app/view/preview/directorypreview.scss");
const MarksCss = resolve(Root, "frontend/moltenterm-shell/file-select/file-select.css");

const PanelCss = sass.compile(PanelScss, { silenceDeprecations: ["import"] }).css;
const MarksText = readFileSync(MarksCss, "utf8");

function cascadeOf(marks: string): Cascade {
    const cascade = new Cascade();
    cascade.add("panel", PanelCss);
    cascade.add("marks", marks);
    return cascade;
}

const Marks = cascadeOf(MarksText);

const CellKinds = ["dir-table-lastmod", "dir-table-modestr", "dir-table-size", "dir-table-type"];

type Place = { name: string; row: El; cells: El[]; body: El };

// The listing's markup (preview-directory.tsx): a container, its table, its body, the scroll box, the rows and their cells.
function place(name: string, rowClasses: string[], state: { odd?: boolean; hover?: boolean }, selbar = false): Place {
    const container = element("div", ["dir-table-container", ...(selbar ? ["mt-has-selbar"] : [])]);
    const table = element("div", ["dir-table"], container);
    const body = element("div", ["dir-table-body"], table);
    const box = element("div", ["dir-table-body-scroll-box"], body);
    const row = element("div", ["dir-table-body-row", ...rowClasses], box, state);
    const cell = element("div", ["dir-table-body-cell"], row);
    return { name, row, body, cells: CellKinds.map((kind) => element("div", [kind], cell)) };
}

function subsets<T>(items: T[]): T[][] {
    return items.reduce<T[][]>((all, item) => all.concat(all.map((set) => [...set, item])), [[]]);
}

// Every row the listing can draw. A row holds `focused` (the single selection) or `mt-fsel` (one of several), never both,
// and never the DOM focus.
const RowMarks: string[][] = [
    [],
    ["focused"],
    ["mt-fcursor"],
    ...subsets(["mt-fsel-up", "mt-fsel-down", "mt-fcursor"]).map((joins) => ["mt-fsel", ...joins]),
];

const Places: Place[] = RowMarks.flatMap((marks) =>
    [false, true].flatMap((odd) =>
        [false, true].map((hover) =>
            place(`${marks.join(" ") || "plain"}${odd ? ", odd" : ""}${hover ? ", hovered" : ""}`, marks, { odd, hover })
        )
    )
);

const value = (cascade: Cascade, prop: string, el: El) => cascade.winner(prop, el)?.decl.value;
const radii = (cascade: Cascade, el: El) =>
    [
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
    ].map((prop) => value(cascade, prop, el));

describe("the marks of a selection against the panel's own rules (#2899)", () => {
    it("reads the stylesheets it depends on: the panel's radius and colours are there to be outranked", () => {
        const plain = place("plain", [], {}).row;
        expect(Marks.winner("border-top-left-radius", plain)?.decl).toMatchObject({ sheet: "panel", value: "5px" });
        const lastmod = place("plain", [], {}).cells[0];
        expect(Marks.winner("color", lastmod)?.decl).toMatchObject({ sheet: "panel", value: "var(--secondary-text-color)" });
        expect(Marks.reaching("padding-bottom", place("plain", [], {}).body)[0]).toMatchObject({ sheet: "panel", value: "5px" });
    });

    it("outranks the panel for every property a mark sets on a row or a cell, never tying with it", () => {
        const lost = Places.flatMap((p) => [p.row, ...p.cells].flatMap((el) => Marks.outranked("marks", el).map((why) => `${p.name}: ${why}`)));
        expect([...new Set(lost)]).toEqual([]);
    });

    it("rounds a block of rows at its two ends only", () => {
        const at = (joins: string[]) => place("row", ["mt-fsel", ...joins], {}).row;
        expect(radii(Marks, at([]))).toEqual(["5px", "5px", "5px", "5px"]);
        expect(radii(Marks, at(["mt-fsel-down"]))).toEqual(["5px", "5px", "0", "0"]);
        expect(radii(Marks, at(["mt-fsel-up", "mt-fsel-down"]))).toEqual(["0", "0", "0", "0"]);
        expect(radii(Marks, at(["mt-fsel-up"]))).toEqual(["0", "0", "5px", "5px"]);
        expect(radii(Marks, place("row", [], {}).row)).toEqual(["5px", "5px", "5px", "5px"]);
    });

    it("paints a selected row as the single selection: the raised fill, the neutral bar, the main text colour", () => {
        for (const odd of [false, true]) {
            for (const hover of [false, true]) {
                const { row, cells } = place("row", ["mt-fsel", "mt-fsel-down"], { odd, hover });
                expect(Marks.winner("background-color", row).decl).toMatchObject({ sheet: "marks", value: "var(--mt-surface-2)" });
                expect(Marks.winner("box-shadow", row).decl).toMatchObject({ sheet: "marks", value: "inset 2px 0 0 var(--mt-text-2)" });
                expect(Marks.winner("color", row).decl).toMatchObject({ sheet: "marks", value: "var(--main-text-color)" });
                for (const cell of cells) {
                    expect(Marks.winner("color", cell).decl).toMatchObject({ sheet: "marks", value: "var(--main-text-color)" });
                }
            }
        }
    });

    it("keeps the odd row's fill and the secondary colours on a row that is not selected", () => {
        const { row, cells } = place("row", [], { odd: true });
        expect(Marks.winner("background-color", row).decl).toMatchObject({ sheet: "panel", value: "var(--mt-line-1)" });
        expect(Marks.winner("color", cells[0]).decl).toMatchObject({ sheet: "panel", value: "var(--secondary-text-color)" });
    });

    it("draws the cursor as a fine outline, over the bar on a selected row", () => {
        const outside = place("cursor", ["mt-fcursor"], {}).row;
        expect(value(Marks, "box-shadow", outside)).toBe("inset 0 0 0 1px color-mix(in srgb, var(--mt-text-2) 55%, transparent)");
        const over = place("cursor", ["mt-fsel", "mt-fcursor"], {}).row;
        expect(value(Marks, "box-shadow", over)).toBe(
            "inset 2px 0 0 var(--mt-text-2), inset 0 0 0 1px color-mix(in srgb, var(--mt-text-2) 55%, transparent)"
        );
    });

    it("keeps room under the last row for the bar, and only while it shows", () => {
        expect(value(Marks, "padding-bottom", place("row", [], {}, true).body)).toBe("46px");
        expect(value(Marks, "padding-bottom", place("row", [], {}, false).body)).toBe("5px");
    });
});

describe("the check itself", () => {
    // The rules of the marks as they were when every selected row kept its rounded corners: the radius of a joined row
    // was set with four classes, the panel's with five.
    const Shorter = `
.dir-table-container .dir-table-body-row.mt-fsel { background-color: var(--mt-surface-2); }
.dir-table-container .dir-table-body-row.mt-fsel.mt-fsel-up { border-top-left-radius: 0; border-top-right-radius: 0; }
.dir-table-container .dir-table-body-row.mt-fsel.mt-fsel-down { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
.dir-table-container .dir-table-body-row.mt-fsel .dir-table-body-cell .dir-table-lastmod { color: var(--main-text-color); }
`;

    it("sees a mark outranked by the panel's radius and colours", () => {
        const cascade = cascadeOf(Shorter);
        const middle = place("middle", ["mt-fsel", "mt-fsel-up", "mt-fsel-down"], {});
        expect(radii(cascade, middle.row)).toEqual(["5px", "5px", "5px", "5px"]);
        const lost = cascade.outranked("marks", middle.row).concat(cascade.outranked("marks", middle.cells[0]));
        expect(lost.map((why) => why.split(":")[0])).toEqual([
            "border-top-left-radius",
            "border-top-right-radius",
            "border-bottom-right-radius",
            "border-bottom-left-radius",
            "color",
        ]);
    });

    it("sees a tie as a loss: two stylesheets' order is not for a rule to count on", () => {
        const cascade = cascadeOf(
            ".dir-table-container .dir-table .dir-table-body .dir-table-body-scroll-box .dir-table-body-row { border-top-left-radius: 0; }"
        );
        const row = place("row", ["mt-fsel"], {}).row;
        expect(cascade.outranked("marks", row).map((why) => why.split(":")[0])).toEqual(["border-top-left-radius"]);
    });

    it("reads shorthands into the longhands they set", () => {
        const cascade = cascadeOf(".dir-table-container .dir-table .dir-table-body .dir-table-body-scroll-box .dir-table-body-row.mt-fsel { border-radius: 2px 3px; }");
        expect(radii(cascade, place("row", ["mt-fsel"], {}).row)).toEqual(["2px", "3px", "2px", "3px"]);
    });

    it("stops on a selector it does not model instead of skipping it", () => {
        const cascade = cascadeOf(".dir-table-body-row:nth-child(3n) { color: red; }");
        expect(() => cascade.reaching("color", place("row", [], {}).row)).toThrow(/does not model/);
    });
});
