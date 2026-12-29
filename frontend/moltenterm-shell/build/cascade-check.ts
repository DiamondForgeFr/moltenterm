// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A small cascade for the rules of two stylesheets, on elements the test builds by hand: which declaration wins for a
// property, by specificity. It exists because a rule of one stylesheet can lose to a rule of another that sets the same
// property with more classes, and nothing says so: the file panel's selection marks (file-select.css, #2899) set the
// rounded corners of a block of rows with four classes while the panel (directorypreview.scss) sets them with five, so
// every selected row kept its own rounded corners. The class list of such a row was right, and so was every test of it.
//
// It models what the panel's stylesheet uses on rows and their cells: classes, tags, descendant and child combinators,
// :not(), :is(), :nth-child(odd|even) and :hover, and :focus as off (a row of the listing has no tabindex, so it never
// holds the focus). A selector whose subject matches and that uses anything else stops the check with its text, so a
// stylesheet that gains such a rule is read by whoever adds it, not skipped.

import postcss from "postcss";
import selectorParser from "postcss-selector-parser";

type Node = selectorParser.Node;
type Pseudo = selectorParser.Pseudo;
type Selector = selectorParser.Selector;

export type Specificity = [number, number, number];

export type El = {
    tag: string;
    classes: Set<string>;
    odd: boolean;
    hover: boolean;
    parent: El;
};

export type Declaration = {
    sheet: string;
    order: number;
    selector: string;
    specificity: Specificity;
    value: string;
};

type Part = { relation: string; nodes: Node[] };

type Candidate = Declaration & { parts: Part[] };

const PseudoElements = new Set([":before", ":after", ":first-line", ":first-letter"]);

const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function argumentSelectors(pseudo: Pseudo): Selector[] {
    return pseudo.nodes as Selector[];
}

export function specificityOf(selector: Selector): Specificity {
    const total: Specificity = [0, 0, 0];
    const add = (s: Specificity) => {
        total[0] += s[0];
        total[1] += s[1];
        total[2] += s[2];
    };
    for (const node of selector.nodes) {
        switch (node.type) {
            case "id":
                total[0]++;
                break;
            case "class":
            case "attribute":
                total[1]++;
                break;
            case "tag":
                total[2]++;
                break;
            case "pseudo": {
                const name = node.value.toLowerCase();
                if (name.startsWith("::") || PseudoElements.has(name)) {
                    total[2]++;
                } else if (name === ":not" || name === ":is" || name === ":has") {
                    const widest = argumentSelectors(node)
                        .map(specificityOf)
                        .sort(compare)
                        .pop();
                    if (widest) {
                        add(widest);
                    }
                } else if (name !== ":where") {
                    total[1]++;
                }
                break;
            }
            default:
                break;
        }
    }
    return total;
}

function partsOf(selector: Selector): Part[] {
    const parts: Part[] = [];
    let relation = "";
    let nodes: Node[] = [];
    for (const node of selector.nodes) {
        if (node.type === "combinator") {
            parts.push({ relation, nodes });
            relation = node.value.trim() === "" ? " " : node.value.trim();
            nodes = [];
            continue;
        }
        nodes.push(node);
    }
    parts.push({ relation, nodes });
    return parts;
}

function matchesState(pseudo: Pseudo, el: El, selector: string): boolean {
    const name = pseudo.value.toLowerCase();
    switch (name) {
        case ":hover":
            return el.hover;
        case ":focus":
            return false;
        case ":nth-child": {
            const arg = pseudo.nodes.map(String).join("").trim();
            if (arg !== "odd" && arg !== "even") {
                throw new Error(`cascade-check: ${selector} uses :nth-child(${arg}), which it does not model`);
            }
            return arg === "odd" ? el.odd : !el.odd;
        }
        case ":not":
            return !argumentSelectors(pseudo).some((arg) => matchesParts(partsOf(arg), el, selector));
        case ":is":
            return argumentSelectors(pseudo).some((arg) => matchesParts(partsOf(arg), el, selector));
        default:
            throw new Error(`cascade-check: ${selector} uses ${pseudo.value}, which it does not model`);
    }
}

function matchesCompound(nodes: Node[], el: El, selector: string): boolean {
    const states: Pseudo[] = [];
    const unmodeled: Node[] = [];
    for (const node of nodes) {
        switch (node.type) {
            case "class":
                if (!el.classes.has(node.value)) {
                    return false;
                }
                break;
            case "tag":
                if (node.value !== el.tag) {
                    return false;
                }
                break;
            case "universal":
                break;
            case "pseudo": {
                const name = node.value.toLowerCase();
                if (name.startsWith("::") || PseudoElements.has(name)) {
                    return false;
                }
                states.push(node);
                break;
            }
            default:
                unmodeled.push(node);
                break;
        }
    }
    if (unmodeled.length > 0) {
        throw new Error(`cascade-check: ${selector} uses ${unmodeled[0].toString().trim()}, which it does not model`);
    }
    return states.every((pseudo) => matchesState(pseudo, el, selector));
}

function matchesParts(parts: Part[], el: El, selector: string, at = parts.length - 1): boolean {
    if (!matchesCompound(parts[at].nodes, el, selector)) {
        return false;
    }
    if (at === 0) {
        return true;
    }
    const relation = parts[at].relation;
    if (relation === ">") {
        return el.parent != null && matchesParts(parts, el.parent, selector, at - 1);
    }
    if (relation === " ") {
        for (let up = el.parent; up != null; up = up.parent) {
            if (matchesParts(parts, up, selector, at - 1)) {
                return true;
            }
        }
        return false;
    }
    throw new Error(`cascade-check: ${selector} uses the combinator ${relation}, which it does not model`);
}

// The words of a value, a function's arguments staying whole: `0 var(--a, 1px) 5px`.
function splitValues(value: string): string[] {
    const words: string[] = [];
    let depth = 0;
    let word = "";
    for (const ch of value) {
        if (ch === "(") {
            depth++;
        } else if (ch === ")") {
            depth--;
        }
        if (ch === " " && depth === 0) {
            words.push(word);
            word = "";
            continue;
        }
        word += ch;
    }
    words.push(word);
    return words.filter((w) => w !== "");
}

// Each longhand a declaration sets, so a shorthand of one stylesheet meets the longhand of another.
export function longhands(prop: string, value: string): Record<string, string> {
    const v = value.replace(/\s+/g, " ").trim();
    // One to four values go to the four sides (or corners) in the same way: all; the first and third, the second and
    // fourth; the first, the second and fourth, the third; each its own.
    const four = (names: string[]) => {
        const [a, b = a, c = a, d = b] = splitValues(v);
        return Object.fromEntries(names.map((name, i) => [name, [a, b, c, d][i]]));
    };
    if (prop === "border-radius" && !v.includes("/")) {
        return four([
            "border-top-left-radius",
            "border-top-right-radius",
            "border-bottom-right-radius",
            "border-bottom-left-radius",
        ]);
    }
    if (prop === "padding") {
        return four(["padding-top", "padding-right", "padding-bottom", "padding-left"]);
    }
    if (prop === "background" && !v.includes(" ")) {
        return { "background-color": v };
    }
    return { [prop]: v };
}

function insideAtRule(node: postcss.Node): boolean {
    for (let parent: postcss.Node = node.parent; parent != null; parent = parent.parent) {
        if (parent.type === "atrule") {
            return true;
        }
    }
    return false;
}

export class Cascade {
    private candidates = new Map<string, Candidate[]>();
    private order = 0;

    // The rules of a stylesheet, in its order; a rule inside an at-rule (@container, @media) is left out.
    add(sheet: string, css: string) {
        postcss.parse(css).walkRules((rule) => {
            if (insideAtRule(rule)) {
                return;
            }
            const order = this.order++;
            selectorParser((root) => {
                root.each((selector) => {
                    const parts = partsOf(selector);
                    const text = selector.toString().trim();
                    const specificity = specificityOf(selector);
                    rule.walkDecls((decl) => {
                        if (decl.parent !== rule) {
                            return;
                        }
                        for (const [prop, value] of Object.entries(longhands(decl.prop, decl.value))) {
                            const list = this.candidates.get(prop) ?? [];
                            list.push({ sheet, order, selector: text, specificity, value, parts });
                            this.candidates.set(prop, list);
                        }
                    });
                });
            }).processSync(rule.selector);
        });
    }

    properties(): string[] {
        return [...this.candidates.keys()];
    }

    // The declarations of a property that reach an element, strongest first.
    reaching(prop: string, el: El): Declaration[] {
        return (this.candidates.get(prop) ?? [])
            .filter((c) => matchesParts(c.parts, el, c.selector))
            .map(({ parts: _parts, ...decl }) => decl)
            .sort((a, b) => compare(b.specificity, a.specificity) || b.order - a.order);
    }

    // What the browser paints: the strongest declaration, and whether it is the strongest by specificity alone. A tie
    // between two stylesheets is decided by the order they are loaded in, which a stylesheet cannot count on.
    winner(prop: string, el: El): { decl: Declaration; ambiguous: boolean } {
        const reaching = this.reaching(prop, el);
        if (reaching.length === 0) {
            return null;
        }
        const [first, second] = reaching;
        const tied = second != null && compare(first.specificity, second.specificity) === 0 && first.sheet !== second.sheet;
        return { decl: first, ambiguous: tied };
    }

    // The declarations of `sheet` that reach an element and are not the clear winner there.
    outranked(sheet: string, el: El): string[] {
        const lost: string[] = [];
        for (const prop of this.properties()) {
            const reaching = this.reaching(prop, el);
            const mine = reaching.filter((d) => d.sheet === sheet);
            const others = reaching.filter((d) => d.sheet !== sheet);
            if (mine.length === 0 || others.length === 0) {
                continue;
            }
            const best = mine[0];
            for (const other of others) {
                if (compare(best.specificity, other.specificity) <= 0) {
                    lost.push(`${prop}: ${best.selector} (${best.specificity.join(",")}) is not above ${other.selector} (${other.specificity.join(",")})`);
                    break;
                }
            }
        }
        return lost;
    }
}

export function element(tag: string, classes: string[], parent: El = null, state: { odd?: boolean; hover?: boolean } = {}): El {
    return { tag, classes: new Set(classes), odd: state.odd ?? false, hover: state.hover ?? false, parent };
}
