// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A step that waits for the developer keeps its title in a narrow panel (#3070, the steps of #3069). The status words of such a
// step ("Waiting for your permission", "En attente de votre autorisation") are the long part of its line, and sat in the same
// box as the changed lines and the time: at 360 px they took the whole row and the title was squeezed to nothing, while the
// title is what the developer reads. The words are a part of the row of their own, and under a width the list cannot hold them
// beside a title (a container query on the list, as the panel is narrow, not the window) they go under the title. A unit run
// draws nothing, so this guard asserts that cause; the widths are measured in a browser on the preview server.

import { readFileSync } from "fs";
import { join, resolve } from "path";
import postcss, { type AtRule, type Rule } from "postcss";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const Shell = resolve(__dirname, "..");
const StepPath = join(Shell, "conversation/conversation-step.tsx");
const Sheet = postcss.parse(readFileSync(join(Shell, "conversation/conversation.css"), "utf8"));
const Step = ts.createSourceFile(
    StepPath,
    readFileSync(StepPath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
);

// What a line must hold beside a title of 200 px, in the longest words the app has (French, measured at 12 px): the padding
// (14), the mark (12), three gaps (30), the words (170) and the changed lines, the time and the chevron (about 100).
const NeededPx = 14 + 12 + 30 + 200 + 170 + 100;

const ContainerName = "mt-conv-steps";

function classOf(node: ts.JsxOpeningLikeElement): string {
    const attribute = node.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(Step) === "className"
    );
    const value = attribute?.initializer;
    return value != null && ts.isStringLiteral(value) ? value.text : "";
}

// The element with the class, and the classes of everything above it in the same render.
const Placed: { cls: string; above: string[] }[] = [];
const walkJsx = (node: ts.Node, above: string[]) => {
    let next = above;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const cls = classOf(opening);
        if (cls !== "") {
            Placed.push({ cls, above });
            next = [...above, cls];
        }
    }
    ts.forEachChild(node, (child) => walkJsx(child, next));
};
walkJsx(Step, []);

const Queries: AtRule[] = [];
Sheet.walkAtRules("container", (rule) => {
    Queries.push(rule);
});
const Narrow = Queries.filter((rule) => rule.params.startsWith(ContainerName));

function inside(at: AtRule, selector: string): Rule[] {
    const found: Rule[] = [];
    at.walkRules((rule) => {
        if (rule.selectors.some((s) => s.trim() === selector)) {
            found.push(rule);
        }
    });
    return found;
}

function valueIn(at: AtRule, selector: string, prop: string): string[] {
    return inside(at, selector).flatMap((rule) => {
        const values: string[] = [];
        rule.walkDecls(prop, (decl) => {
            values.push(decl.value.replace(/\s+/g, " ").trim());
        });
        return values;
    });
}

const Containers: string[] = [];
Sheet.walkRules(".mt-conv-steps", (rule) => {
    rule.walkDecls((decl) => {
        if (decl.prop === "container" || decl.prop === "container-name" || decl.prop === "container-type") {
            Containers.push(`${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}`);
        }
    });
});
const Width = Narrow.map((rule) => /max-width:\s*(\d+)px/.exec(rule.params)?.[1]).map(Number);
const WaitingLine = ".mt-conv-step[data-waiting] > .mt-conv-step-line";
const Words = ".mt-conv-step[data-waiting] .mt-conv-waiting";
const Title = ".mt-conv-step[data-waiting] .mt-conv-step-title";

describe("a step that waits for the developer keeps its title in a narrow panel (#3070)", () => {
    it("draws the words of what it waits for as a part of the row, not in the box of the lines and the time", () => {
        const words = Placed.filter((p) => p.cls === "mt-conv-waiting");
        expect(words).toHaveLength(1);
        expect(
            words[0].above,
            "inside the meta box, the words and the time share one box that cannot shrink"
        ).not.toContain("mt-conv-step-meta");
        const meta = Placed.filter((p) => p.cls === "mt-conv-step-meta");
        expect(meta).toHaveLength(1);
        expect(words[0].above, "a sibling of the meta box, in the same row").toEqual(meta[0].above);
    });

    it("measures the width of the list, as the panel is narrow and not the window", () => {
        expect(Containers.join("; ")).toMatch(new RegExp(`^container: ${ContainerName} / inline-size$`));
    });

    it("moves the words under the title below a width the row cannot hold them beside it", () => {
        expect(Narrow).toHaveLength(1);
        expect(valueIn(Narrow[0], WaitingLine, "display")).toEqual(["grid"]);
        expect(valueIn(Narrow[0], Title, "grid-area")).toEqual(["1 / 2"]);
        const [under] = valueIn(Narrow[0], Words, "grid-area");
        expect(under, "the words start on the second row of the title's column").toMatch(/^2 \/ 2 /);
    });

    it("switches no later than a row of 200 px of title and the longest words needs", () => {
        expect(Width).toHaveLength(1);
        expect(Width[0]).toBeGreaterThanOrEqual(NeededPx);
    });

    it("lets the words wrap under the title when the list is narrower still", () => {
        expect(valueIn(Narrow[0], Words, "white-space")).toEqual(["normal"]);
    });

    it("keeps the words on one line beside the title in a wide list", () => {
        const wide = Sheet.nodes.filter(
            (node): node is Rule => node.type === "rule" && node.selectors.some((s) => s.trim() === ".mt-conv-waiting")
        );
        expect(wide).toHaveLength(1);
        const values: Record<string, string> = {};
        wide[0].walkDecls((decl) => {
            values[decl.prop] = decl.value;
        });
        expect(values["white-space"]).toBe("nowrap");
        expect(values["margin-left"]).toBe("auto");
    });
});
