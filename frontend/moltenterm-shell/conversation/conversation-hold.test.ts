// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the reader looks at does not move when earlier turns load above it (#3070, the list of #3069). The turns read before the
// first one are drawn with an estimated height and measured once they are on screen: put back once, from the heights guessed,
// the turn still moved by the sum of the guesses' errors (850 px for turns of several sizes, measured in a browser on the preview
// server). The guard asserts the cause: the scroll is put back from the real place of the row after every draw while the turn is
// pinned, the pin is let go of by the reader's own input, and the effect that pins the turn scrolls nothing itself. A unit run
// draws no list, so the shift itself is measured in the browser (the "varied" frame of the preview).

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { followsAfterScroll, heldScrollTop, RoundingPx } from "./conversation-hold";

const ViewPath = join(resolve(__dirname), "conversation-view.tsx");
const ViewSource = readFileSync(ViewPath, "utf8");
const View = ts.createSourceFile(ViewPath, ViewSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function walkAll<T extends ts.Node>(root: ts.Node, keep: (node: ts.Node) => node is T): T[] {
    const found: T[] = [];
    const walk = (node: ts.Node) => {
        if (keep(node)) {
            found.push(node);
        }
        ts.forEachChild(node, walk);
    };
    walk(root);
    return found;
}

const isCall =
    (name: string) =>
    (node: ts.Node): node is ts.CallExpression =>
        ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;

// Read while the file is collected: collection has no timeout (#2274).
const LayoutEffects = walkAll(View, isCall("useLayoutEffect")).map((call) => ({
    body: call.arguments[0].getText(View),
    deps: call.arguments[1]?.getText(View),
}));
const Holding = LayoutEffects.filter((effect) => effect.body.includes("heldScrollTop("));
const Pinning = LayoutEffects.filter((effect) => effect.deps === "[firstTurn]");
const Released = walkAll(
    View,
    (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "byTheDeveloper"
).map((declaration) => {
    const init = declaration.initializer;
    const array = init != null && ts.isAsExpression(init) ? init.expression : init;
    return array != null && ts.isArrayLiteralExpression(array)
        ? array.elements.map((element) => (ts.isStringLiteral(element) ? element.text : element.getText(View)))
        : [];
});
const SetFollowing = walkAll(
    View,
    (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "setFollowing"
).map((declaration) => declaration.initializer?.getText(View) ?? "");

// A short list stands on the message field (#3221). Its moves are measured in the browser; the guard asserts the cause.
describe("a conversation shorter than the panel", () => {
    const css = readFileSync(join(resolve(__dirname), "conversation.css"), "utf8");
    const rule = (selector: string) => {
        const start = css.indexOf(`\n${selector} {`);
        return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
    };

    it("stands on what is under it, whatever that is: the free space is above its first turn", () => {
        expect(rule(".mt-conv-scroll")).toMatch(/display: flex;\s*flex-direction: column;/);
        expect(rule(".mt-conv-lead")).toContain("flex: 1 0 0;");
        expect(rule(".mt-conv-col")).toContain("flex: none;");
        expect(ViewSource).toMatch(/<div ref=\{leadRef\} className="mt-conv-lead" \/>\s*<div className="mt-conv-col"/);
        const live = readFileSync(join(resolve(__dirname), "live/live.css"), "utf8");
        expect(live, "the live screen moves nothing of the list").not.toContain(".mt-conv-");
    });

    it("keeps that space while the reader does not follow the end, and every place counts it", () => {
        expect(SetFollowing[0]).toContain("holdLead(next);");
        expect(ViewSource).toContain("lead.current = followed ? 0 : was;");
        expect(ViewSource).toContain("scrollMargin: lead.current,");
        expect(ViewSource).toContain("virtual.start - virtualizer.options.scrollMargin");
        expect(Holding[0].body).toContain("+ lead.current");
    });
});

// What is under the list grows in several draws (the agent's live screen), and the browser tells the scroll of the first once
// the second has taken more height (#3221).
describe("a reader at the end of a conversation longer than its panel", () => {
    it("stays there while the view changes height, and leaves by their own scroll", () => {
        expect(followsAfterScroll(true, 200, 500, false)).toBe(true);
        expect(followsAfterScroll(true, 500, 500, false)).toBe(false);
        expect(followsAfterScroll(true, 500, 500, true)).toBe(true);
    });

    it("does not start to follow because the view changed height", () => {
        expect(followsAfterScroll(false, 200, 500, false)).toBe(false);
        expect(followsAfterScroll(false, 200, 500, true)).toBe(true);
    });

    it("is put at the end for the height that is then the one seen", () => {
        expect(ViewSource).toMatch(
            /new ResizeObserver\(\(\) => \{\s*endHeight\.current = el\.clientHeight;\s*if \(following/
        );
    });
});

describe("the turn a reader looks at stays where it is when earlier turns load (#3070)", () => {
    it("puts the scroll back from where the turn's start is now", () => {
        const pin = { key: "t5", offset: 68 };
        expect(heldScrollTop(pin, 1268, 68 + 480)).toBe(1268 + 68);
        expect(heldScrollTop(pin, 480, 68 + 480)).toBeNull();
    });

    it("leaves a list that settled alone, within a rounding pixel", () => {
        const pin = { key: "t5", offset: 68 };
        expect(heldScrollTop(pin, 480.2, 548)).toBeNull();
        expect(heldScrollTop(pin, 480 + RoundingPx * 2, 548)).toBe(480 + RoundingPx * 2 + 68);
    });

    it("never scrolls above the top of the list", () => {
        expect(heldScrollTop({ key: "t1", offset: -52 }, 10, 50)).toBe(0);
    });

    it("holds the turn after every draw, from its real place on screen", () => {
        expect(Holding).toHaveLength(1);
        const [holding] = Holding;
        expect(holding.deps, "no list of dependencies: it runs after every draw").toBeUndefined();
        expect(holding.body.indexOf("getBoundingClientRect")).toBeGreaterThan(-1);
        const fallback = holding.body.indexOf("measurementsCache");
        expect(
            fallback === -1 || holding.body.indexOf("getBoundingClientRect") < fallback,
            "the heights the virtualizer holds are the fallback of a row that is not drawn, never the first read"
        ).toBe(true);
    });

    it("pins the turn when the first turn changes, and scrolls nothing itself", () => {
        expect(Pinning).toHaveLength(1);
        expect(Pinning[0].body).toContain("pinned.current = reading.current");
        expect(Pinning[0].body).not.toContain("scrollTop");
    });

    it("lets go of the turn as soon as the reader scrolls, or comes back to the end", () => {
        expect(Released).toHaveLength(1);
        expect(Released[0]).toEqual(["wheel", "touchstart", "pointerdown", "keydown"]);
        expect(SetFollowing).toHaveLength(1);
        expect(SetFollowing[0]).toMatch(/if \(next\) \{\s*pinned\.current = null;/);
    });
});
