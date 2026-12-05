// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One tooltip for the whole interface (FR-SHELL-018, #2642). An element says its hover words with data-tip, and one host
// at the root of the window (suite/tips.tsx) draws them in the suite's look. The system tooltip a native `title` draws is
// another look, another delay and no description for assistive technology, so no element of the shell sets one; and no
// surface draws a tooltip of its own. This guard reads the sources and fails when one comes back.
//
// A whole-tree scan runs while the file is collected (collection has no timeout), and the tests assert on its result.

import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative, resolve } from "path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "..", "..", "..");
// The whole interface: the shell, its onboarding and the mods host, and Wave's own code the app is built on (#2661).
const OwnDirs = [
    "frontend/moltenterm-shell",
    "frontend/molten",
    "frontend/moltenterm-onboarding",
    "frontend/app",
    "frontend/builder",
    "frontend/layout",
];
const SuiteDir = "frontend/moltenterm-shell/suite/";

// Wave's own Tooltip element (frontend/app/element/tooltip.tsx) left with #2661: its tips are the suite's.
const WaveTooltipFile = "frontend/app/element/tooltip.tsx";
const WaveTooltipModule = /element\/tooltip["']$/;

// A native title that means something to the browser or to assistive technology and has no tip: a frame's name, an
// abbreviation's expansion.
const NativeTitleTags = new Set(["iframe", "abbr", "webview", "svg", "object", "embed"]);

// The suite's button (#2639) and Wave's own hand every attribute to their <button>, a title included: they are checked as
// buttons.
const ButtonComponents = new Set(["MoltenButton", "Button"]);

// The surfaces that draw a tooltip role of their own, and why each one is not a text tip (the suite's tip says words).
const TooltipRoleAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/view360/view360-radar.tsx":
        "the carpet strip's preview card: the panel's capture and several lines, validated on mockup #1395 (FR-SHELL-125 AC14)",
    "frontend/moltenterm-shell/reviews/reviews-legend.tsx":
        "the legend of the cards' colours: a card a click pins open (#2332), a popover for the shared popover (#2646)",
};

type Found = { file: string; line: number; tag?: string };

type Scan = {
    files: number;
    tips: number;
    titles: Found[];
    both: Found[];
    unnamedIconButtons: Found[];
    popoversProps: Found[];
    tooltipRoles: Found[];
    tipReaders: Found[];
    tooltipImports: Found[];
};

function sourceFiles(dir: string, into: string[]): string[] {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            if (name !== "node_modules") {
                sourceFiles(path, into);
            }
            continue;
        }
        if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/-fixture\.tsx?$/.test(name)) {
            into.push(path);
        }
    }
    return into;
}

function attributeOf(node: ts.JsxOpeningLikeElement, source: ts.SourceFile, name: string): ts.JsxAttribute {
    return node.attributes.properties.find(
        (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(source) === name
    );
}

// An element that shows no text: nothing in it is text, an expression or a component that could draw some. A component
// that hides itself from assistive technology (aria-hidden) is an icon.
function holdsNoText(element: ts.JsxElement | ts.JsxSelfClosingElement, source: ts.SourceFile): boolean {
    if (ts.isJsxSelfClosingElement(element)) {
        return true;
    }
    let text = false;
    const visit = (n: ts.Node) => {
        if (ts.isJsxText(n) && n.getText(source).trim() !== "") {
            text = true;
        }
        if (ts.isJsxExpression(n) && n.expression != null && !ts.isJsxAttribute(n.parent)) {
            text = true;
        }
        if (ts.isJsxOpeningLikeElement(n) && /^[A-Z]/.test(n.tagName.getText(source))) {
            text = text || attributeOf(n, source, "aria-hidden") == null;
        }
        ts.forEachChild(n, visit);
    };
    element.children.forEach(visit);
    return !text;
}

function mentionsTooltipRole(node: ts.Node, source: ts.SourceFile): boolean {
    if (ts.isJsxAttribute(node)) {
        return node.name.getText(source) === "role" && node.initializer?.getText(source) === '"tooltip"';
    }
    if (ts.isPropertyAssignment(node)) {
        return node.name.getText(source) === "role" && node.initializer.getText(source) === '"tooltip"';
    }
    return false;
}

function scan(): Scan {
    const result: Scan = {
        files: 0,
        tips: 0,
        titles: [],
        both: [],
        unnamedIconButtons: [],
        popoversProps: [],
        tooltipRoles: [],
        tipReaders: [],
        tooltipImports: [],
    };
    for (const dir of OwnDirs) {
        for (const path of sourceFiles(join(Root, dir), [])) {
            const file = relative(Root, path);
            const text = readFileSync(path, "utf8");
            const inSuite = file.startsWith(SuiteDir);
            result.files++;
            const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
            const at = (node: ts.Node, tag?: string): Found => ({
                file,
                line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
                tag,
            });
            const visit = (node: ts.Node) => {
                if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
                    const tag = node.tagName.getText(source);
                    const title = attributeOf(node, source, "title");
                    const tip = attributeOf(node, source, "data-tip");
                    if (/^[a-z]/.test(tag) || ButtonComponents.has(tag)) {
                        if (tip != null) {
                            result.tips++;
                        }
                        if (title != null && !NativeTitleTags.has(tag)) {
                            result.titles.push(at(title, tag));
                        }
                        if (title != null && tip != null) {
                            result.both.push(at(node, tag));
                        }
                        const named = attributeOf(node, source, "aria-label") ?? attributeOf(node, source, "aria-labelledby");
                        const button = tag === "button" || tag === "a" || ButtonComponents.has(tag);
                        const element = ts.isJsxOpeningElement(node) ? (node.parent as ts.JsxElement) : node;
                        if ((tip != null || title != null) && button && named == null && holdsNoText(element, source)) {
                            result.unnamedIconButtons.push(at(node, tag));
                        }
                    }
                    if (attributeOf(node, source, "popovers") != null) {
                        result.popoversProps.push(at(node, tag));
                    }
                }
                if (!inSuite && mentionsTooltipRole(node, source)) {
                    result.tooltipRoles.push(at(node));
                }
                if (ts.isImportDeclaration(node) && WaveTooltipModule.test(node.moduleSpecifier.getText(source))) {
                    result.tooltipImports.push(at(node));
                }
                if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name)) {
                    for (const el of node.name.elements) {
                        if (el.name.getText(source) === "popovers") {
                            result.popoversProps.push(at(el));
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
            if (!inSuite) {
                for (const m of text.matchAll(/getAttribute\(\s*["']data-tip["']\s*\)|\[data-tip[\]=~^$*|]|\bTipAttr\b/g)) {
                    result.tipReaders.push({ file, line: text.slice(0, m.index).split("\n").length });
                }
            }
        }
    }
    return result;
}

const Found = scan();

const where = (found: Found[]) => found.map((f) => `${f.file}:${f.line}${f.tag ? ` <${f.tag}>` : ""}`);

describe("one tooltip for the whole interface (FR-SHELL-018, #2642)", () => {
    it("sees the elements that say their words, so a scan that found nothing cannot pass the tests below", () => {
        expect(Found.files).toBeGreaterThan(1000);
        expect(Found.tips).toBeGreaterThan(400);
    });

    it("sets no native title on an element of the shell: its words are a data-tip", () => {
        expect(where(Found.titles)).toEqual([]);
    });

    it("sets no title next to a data-tip: one way to say it, not a switch between two", () => {
        expect(where(Found.both)).toEqual([]);
        expect(where(Found.popoversProps)).toEqual([]);
    });

    it("names every button or link that shows only an icon, since a data-tip names nothing for assistive technology", () => {
        expect(where(Found.unnamedIconButtons)).toEqual([]);
    });

    it("draws no tooltip of its own: the suite's host is the only one that says a role of tooltip", () => {
        const unlisted = Found.tooltipRoles.filter((f) => TooltipRoleAllowed[f.file] == null);
        expect(where(unlisted)).toEqual([]);
        for (const reason of Object.values(TooltipRoleAllowed)) {
            expect(reason.length).toBeGreaterThan(20);
        }
    });

    it("has no Wave Tooltip element: nothing imports it and its file is gone (#2661)", () => {
        expect(existsSync(join(Root, WaveTooltipFile))).toBe(false);
        expect(where(Found.tooltipImports)).toEqual([]);
    });

    it("reads no data-tip but the suite's host: a second host would draw a second tip", () => {
        expect(where(Found.tipReaders)).toEqual([]);
    });
});
