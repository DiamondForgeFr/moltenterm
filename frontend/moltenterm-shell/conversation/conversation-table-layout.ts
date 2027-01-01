// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a table of the agent's text is laid out (#3227): what each column holds, the links that end a cell, the marks the agent
// writes for a state. Two plugins of the Markdown's reading, pure: they say where things go and never change a word. The
// agent's brackets, commas and emoji stay in the page, for a selection (conversation-table.tsx).

import type { StatusDotState } from "../suite/labels";

type MdNode = {
    type: string;
    value?: string;
    children?: MdNode[];
    data?: { hName: string; hProperties: Record<string, string> };
};

export type TableNode = {
    type: string;
    tagName?: string;
    value?: string;
    properties?: Record<string, unknown>;
    children?: TableNode[];
    position?: { start?: { offset?: number } };
};

export const MarkProp = "data-mt-mark";
export const RefsProp = "data-mt-refs";
export const KeepProp = "data-mt-keep";

// The only marks that are read: any other emoji stays the agent's.
export const MarkStates: Record<string, StatusDotState> = {
    "✅": "ready",
    "⏳": "running",
    "👉": "waiting",
    "❌": "blocked",
    "⬜": "draft",
};

const MarkRegex = new RegExp(`(${Object.keys(MarkStates).join("|")})[\\u{1F3FB}-\\u{1F3FF}]?\\uFE0F?`, "gu");

function markNodes(text: string): MdNode[] {
    const nodes: MdNode[] = [];
    let at = 0;
    for (const found of text.matchAll(MarkRegex)) {
        if (found.index > at) {
            nodes.push({ type: "text", value: text.slice(at, found.index) });
        }
        nodes.push({
            type: "moltenMark",
            data: { hName: "span", hProperties: { [MarkProp]: found[1] } },
            children: [{ type: "text", value: found[0] }],
        });
        at = found.index + found[0].length;
    }
    if (at < text.length) {
        nodes.push({ type: "text", value: text.slice(at) });
    }
    return nodes;
}

// remark: in the cells of a table, the emoji that say a state become a place for its mark. Code and links are left as written.
export function statesAsMarks() {
    const walk = (node: MdNode, inCell: boolean) => {
        if (node.children == null || node.type === "link" || node.type === "linkReference") {
            return;
        }
        const reads = inCell || node.type === "tableCell";
        node.children = node.children.flatMap((child) => {
            if (child.type === "text" && reads) {
                return markNodes(child.value);
            }
            walk(child, reads);
            return [child];
        });
    };
    return (tree: MdNode) => walk(tree, false);
}

function textOf(node: TableNode): string {
    return node.value ?? (node.children ?? []).map(textOf).join("");
}

function isElement(node: TableNode, ...names: string[]): boolean {
    return node?.type === "element" && names.includes(node.tagName);
}

function elementsIn(node: TableNode, ...names: string[]): TableNode[] {
    return (node?.children ?? []).filter((child) => isElement(child, ...names));
}

function hasLink(node: TableNode): boolean {
    return isElement(node, "a") || (node.children ?? []).some(hasLink);
}

const Units =
    "%|‰|°C?|[€$£¥]|[kMGT]?i?[Bbo]|ms|µs|ns|s|sec|secs|min|mins|mn|h|hr|hrs|d|j|days?|hours?|jours?|heures?|weeks?|semaines?|months?|mois|years?|ans?|minutes?|seconds?|secondes?|px|k|M|x|×|pts?|tokens?";
const Figure = "\\d{1,3}(?:[ \\u00a0\\u202f,.'’]\\d{3})+(?:[.,]\\d+)?|\\d+(?::\\d{2}){1,2}|\\d+(?:[.,]\\d+)?";
const MeasureRegex = new RegExp(`[$€£]?(?:${Figure})(?!\\d)(?:\\s?(?:${Units})(?!\\p{L}))?`, "uy");
const BeforeNumberRegex = /[~≈<>≤≥]?\s?[+\-−±]?/uy;
const BetweenMeasuresRegex = /\s*(?:[-–—/→+]\s*)?/uy;
const NothingRegex = /^[-–—]?$/;

const MaxNumberLength = 40;

// A number or a time, with its unit: "21 896", "6 min 10 s", "+12 %". Read one measure after the other and never back: a
// single pattern for the whole would try every way to cut a crafted cell.
export function isNumber(text: string): boolean {
    const value = text.trim();
    if (value === "" || value.length > MaxNumberLength) {
        return false;
    }
    let at = 0;
    const read = (regex: RegExp): boolean => {
        regex.lastIndex = at;
        const found = regex.exec(value);
        at += found?.[0].length ?? 0;
        return found != null;
    };
    read(BeforeNumberRegex);
    while (read(MeasureRegex)) {
        if (at === value.length) {
            return true;
        }
        read(BetweenMeasuresRegex);
    }
    return false;
}

// A short state ("In progress") stays on one line; a longer text wraps.
const ShortChars = 24;
// What the short columns of one table may ask for together, so that they never push the text out of the view.
const ShortBudget = 60;
// A word longer than this (an address, a path) breaks where it must, instead of widening the whole table.
const LongWordChars = 30;

export type ColumnKind = "num" | "short" | "text";

// What each column holds, its heading apart. The first one says what each row is about: it is words, even when it counts.
export function columnKinds(rows: TableNode[][]): ColumnKind[] {
    const count = Math.max(0, ...rows.map((row) => row.length));
    let asked = 0;
    const kinds = Array.from({ length: count }, (_, column): ColumnKind => {
        const cells = rows.flatMap((row) => (row[column] == null ? [] : [row[column]]));
        const texts = cells.map((cell) => textOf(cell).trim());
        if (column === 0 || cells.some(hasLink) || texts.every((text) => text === "")) {
            return "text";
        }
        if (texts.some(isNumber) && texts.every((text) => NothingRegex.test(text) || isNumber(text))) {
            return "num";
        }
        const longest = Math.max(...texts.map((text) => text.length));
        if (longest > ShortChars) {
            return "text";
        }
        asked += longest;
        return "short";
    });
    return asked <= ShortBudget ? kinds : kinds.map((kind) => (kind === "short" ? "text" : kind));
}

const BetweenLinks = /^[\s,;·|/]*$/;
const text = (value: string): TableNode => ({ type: "text", value });
const span = (prop: string, value: string, children: TableNode[]): TableNode => ({
    type: "element",
    tagName: "span",
    properties: { [prop]: value },
    children,
});

// The links a cell ends with, alone in brackets or several in a row, go together on a line of their own. null: the cell has
// none, and its links stay in its sentence.
function endingLinks(nodes: TableNode[]): TableNode[] {
    const bracketed = nodes.length > 1 && /^[)\]]\s*$/.test(nodes[nodes.length - 1].value ?? "");
    const end = bracketed ? nodes.length - 1 : nodes.length;
    let start = end;
    for (let i = end - 1; i >= 0; i--) {
        if (isElement(nodes[i], "a")) {
            start = i;
        } else if (start === end || !(nodes[i].type === "text" && BetweenLinks.test(nodes[i].value))) {
            break;
        }
    }
    const links = nodes.slice(start, end).filter((node) => isElement(node, "a"));
    if (links.length === 0) {
        return null;
    }
    const before = nodes.slice(0, start);
    if (bracketed) {
        const opening = before.pop();
        const found = /^([^]*?)([([])$/.exec(opening?.type === "text" ? opening.value : "");
        if (found == null) {
            return null;
        }
        if (found[1] !== "") {
            before.push(text(found[1]));
        }
        const held = [text(found[2]), ...nodes.slice(start)];
        return [...before, span(RefsProp, before.length > 0 ? "under" : "alone", held)];
    }
    if (links.length < 2) {
        return null;
    }
    return [...before, span(RefsProp, before.length > 0 ? "under" : "alone", nodes.slice(start))];
}

// A link in the cell's sentence keeps the bracket before it and the comma after it. Not a long text, which has to wrap.
function keepPunctuation(nodes: TableNode[]): TableNode[] {
    const out: TableNode[] = [];
    let rest = [...nodes];
    while (rest.length > 0) {
        const [node, next, ...others] = rest;
        rest = rest.slice(1);
        const label = isElement(node, "a") ? textOf(node).trim() : "";
        if (label === "" || (label.length > ShortChars && /\s/.test(label))) {
            out.push(node);
            continue;
        }
        const previous = out[out.length - 1];
        const before = previous?.type === "text" ? /[([«"“']+$/u.exec(previous.value)?.[0] : null;
        const after = next?.type === "text" ? /^[)\],.;:!?…"”'’]+/u.exec(next.value)?.[0] : null;
        if (before == null && after == null) {
            out.push(node);
            continue;
        }
        const held = [node];
        if (before != null) {
            previous.value = previous.value.slice(0, -before.length);
            held.unshift(text(before));
        }
        if (after != null) {
            held.push(text(after));
            rest = [text(next.value.slice(after.length)), ...others];
        }
        out.push(span(KeepProp, "", held));
    }
    return out.filter((node) => node.type !== "text" || node.value !== "");
}

function leadsWithMark(nodes: TableNode[]): boolean {
    const first = nodes?.[0];
    if (isElement(first, "strong", "em", "del")) {
        return leadsWithMark(first.children);
    }
    return first?.properties?.[MarkProp] != null;
}

function layOutCell(cell: TableNode, kind: ColumnKind, heading: string) {
    const { align, ...properties } = cell.properties ?? {};
    const words = textOf(cell).split(/\s+/);
    const nodes = cell.children ?? [];
    cell.properties = {
        ...properties,
        ...(kind === "text" ? {} : { "data-col": kind }),
        ...(align == null ? {} : { "data-align": align }),
        ...(heading === "" ? {} : { "data-h": heading }),
        ...(leadsWithMark(nodes) ? { "data-marked": "" } : {}),
        ...(words.some((word) => word.length > LongWordChars) ? { "data-long": "" } : {}),
    };
    cell.children = endingLinks(nodes) ?? keepPunctuation(nodes);
}

// rehype: each cell of a table says what its column holds and the name of its column.
export function tablesLaidOut() {
    const walk = (node: TableNode) => {
        if (!isElement(node, "table")) {
            node.children?.forEach(walk);
            return;
        }
        const head = elementsIn(node, "thead").flatMap((part) => elementsIn(part, "tr"));
        const body = elementsIn(node, "tbody").flatMap((part) => elementsIn(part, "tr"));
        const headings = elementsIn(head[0], "th").map((cell) => textOf(cell).trim());
        const rows = body.map((row) => elementsIn(row, "td"));
        const kinds = columnKinds(rows);
        for (const row of head) {
            elementsIn(row, "th").forEach((cell, i) => layOutCell(cell, kinds[i] ?? "text", ""));
        }
        for (const row of rows) {
            row.forEach((cell, i) => layOutCell(cell, kinds[i], i === 0 ? "" : (headings[i] ?? "")));
        }
    };
    return (tree: TableNode) => walk(tree);
}
