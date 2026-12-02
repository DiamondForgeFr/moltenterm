// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The stylesheet half of the no-frame-in-frame guard (#2760, #2753): a card drawn in CSS is the same box as one drawn in a
// class list, so the rule reads it the same way. A rule draws a frame when it gives a box an outline on every side (a
// border, or an inset ring of box-shadow) and a card radius, and none of the kinds that keep their own outline: a surface
// that floats (placed, or lifted by a drop shadow), a mark of a fixed size, a control (a pointer, or a hover, focus or
// disabled state of its own), a key or a well of code, a pill or a circle, an invisible edge. The kit (`suite/`) draws the
// frames themselves, so it is not read. Pure functions over a stylesheet's text, so the test of the guard can feed them
// invented rules.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import postcss, { type Rule } from "postcss";

const Root = resolve(__dirname, "../../..");
const CssDirs = ["frontend/moltenterm-shell", "frontend/moltenterm-onboarding"];

// A radius that is no card's: a circle, a pill, a share of the box, the parent's.
const NotCard = /^(?:inherit|initial|0(?:px)?|\d+(?:\.\d+)?%|\d{3,}px)$/;
// A mark of a fixed size: an icon tile, a swatch, a key, a bar's height.
const FixedSize = /^(?:\d+(?:\.\d+)?px|var\(--[\w-]*(?:size|height|width)[\w-]*\))$/;
const Placed = /^(?:absolute|fixed|sticky)$/;
const Pointer = /^(?:pointer|grab|default|text|move|col-resize|row-resize)$/;
// The parts of a selector that are controls or wells of their own, whatever the rule says.
const OwnSelector = /(?:^|[\s>+~.])(?:kbd|pre|code|button|input|select|textarea|summary)(?![\w-])|::?(?:before|after|placeholder)/;
const StateOf = /^(?::hover|:focus|:focus-visible|:focus-within|:active|:disabled|\[disabled|\[aria-|\[data-state)/;

function declarations(rule: Rule): Record<string, string> {
    const rtn: Record<string, string> = {};
    rule.each((node) => {
        if (node.type === "decl") {
            rtn[node.prop] = node.value;
        }
    });
    return rtn;
}

function inKeyframes(rule: Rule): boolean {
    for (let p: postcss.Node = rule.parent; p != null; p = p.parent) {
        if (p.type === "atrule" && /keyframes$/i.test((p as postcss.AtRule).name)) {
            return true;
        }
    }
    return false;
}

function outlined(decls: Record<string, string>): boolean {
    const border = decls["border"]?.trim();
    if (border != null) {
        return !/^(?:none|0|0px|0 none|hidden)\b/.test(border) && !/^[\d.]+px\s+\w+\s+transparent$/.test(border);
    }
    if (decls["border-width"] != null && decls["border-style"] != null) {
        return !/^(?:none|hidden)$/.test(decls["border-style"]) && decls["border-color"] !== "transparent";
    }
    return /inset\s+0\s+0\s+0\s+[\d.]+px/.test(decls["box-shadow"] ?? "");
}

// The layers of a list of values, split at the commas that are not inside a function.
export function topLevelLayers(value: string): string[] {
    const layers: string[] = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < value.length; i++) {
        if (value[i] === "(") {
            depth++;
        } else if (value[i] === ")") {
            depth--;
        } else if (value[i] === "," && depth === 0) {
            layers.push(value.slice(from, i));
            from = i + 1;
        }
    }
    layers.push(value.slice(from));
    return layers;
}

// A drop shadow (an elevation token, or a layer with a blur) lifts a surface off the one under it: it floats. An inset ring
// is the outline, a ring with no blur is an outline too, and the selection's liseré is neither.
function lifted(decls: Record<string, string>): boolean {
    const shadow = decls["box-shadow"];
    if (shadow == null) {
        return false;
    }
    return topLevelLayers(shadow).some((layer) => {
        if (/\binset\b/.test(layer)) {
            return false;
        }
        const blur = /(?:^|\s)-?[\d.]+(?:px)?\s+-?[\d.]+(?:px)?\s+([\d.]+)px/.exec(layer);
        return /var\(--[\w-]*shadow/.test(layer) || (blur != null && Number(blur[1]) > 0);
    });
}

// The state selectors the sheet gives a base selector: a rule that has a hover, a focus or a disabled state is a control.
function hasState(selectors: string[], base: string): boolean {
    return selectors.some((s) => s.startsWith(base) && s.length > base.length && StateOf.test(s.slice(base.length)));
}

// Whether a rule's declarations (with its selector's states) draw a frame.
export function drawsCssFrame(decls: Record<string, string>, selector: string, sheetSelectors: string[] = []): boolean {
    const radius = decls["border-radius"]?.trim();
    if (radius == null || NotCard.test(radius) || !outlined(decls)) {
        return false;
    }
    if (
        Placed.test(decls["position"] ?? "") ||
        lifted(decls) ||
        Pointer.test(decls["cursor"] ?? "") ||
        /mono/i.test(decls["font-family"] ?? "") ||
        OwnSelector.test(selector) ||
        hasState(sheetSelectors, selector)
    ) {
        return false;
    }
    return !(FixedSize.test(decls["width"] ?? "") || FixedSize.test(decls["height"] ?? "") || FixedSize.test(decls["min-height"] ?? ""));
}

export type CssFrame = { path: string; selector: string };

export function framesOfCss(path: string, css: string): CssFrame[] {
    const rules: { rule: Rule; selector: string }[] = [];
    postcss.parse(css).walkRules((rule: Rule) => {
        if (!inKeyframes(rule)) {
            for (const selector of rule.selectors) {
                rules.push({ rule, selector: selector.replace(/\s+/g, " ").trim() });
            }
        }
    });
    const all = rules.map((r) => r.selector);
    return rules
        .filter(({ rule, selector }) => drawsCssFrame(declarations(rule), selector, all))
        .map(({ selector }) => ({ path, selector }));
}

export function cssSources(): string[] {
    const files: string[] = [];
    for (const dir of CssDirs) {
        for (const rel of readdirSync(join(Root, dir), { recursive: true }) as string[]) {
            const path = `${dir}/${rel.split("\\").join("/")}`;
            if (/\.css$/.test(path) && !/\/suite\//.test(path)) {
                files.push(path);
            }
        }
    }
    return files;
}

export function cssFrames(): CssFrame[] {
    return cssSources().flatMap((path) => framesOfCss(path, readFileSync(join(Root, path), "utf8")));
}
