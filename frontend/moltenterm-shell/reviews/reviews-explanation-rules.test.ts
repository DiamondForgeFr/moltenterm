// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a click on a pull request's row opens (FR-REV-040 AC-1, AC-4), what Escape leaves first (AC-9), and how the list
// wires them: the row, Enter and a part of a ticket open the same window, and the row's own controls keep their click.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CardState } from "./reviews-card-model";
import { escapeStep, rowOpening } from "./reviews-explanation-rules";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

const card = (id?: string, over: Record<string, unknown> = {}): CardState =>
    ({ primary: id ? { id, label: { key: "x" }, ...over } : null }) as CardState;

describe("what a row opens (AC-1, AC-4)", () => {
    it("a pull request that is ready to merge opens the Validate window, on its Explanation", () => {
        expect(rowOpening(card("validate"))).toBe("validate");
    });

    it("one whose Validate asks a question first, or is refused, opens the window, where its button asks", () => {
        expect(rowOpening(card("validate", { confirm: { key: "reviews.validate.groupRun" } }))).toBe("explanation");
        expect(rowOpening(card("validate", { disabled: { key: "reviews.validate.agentWorking" } }))).toBe(
            "explanation"
        );
    });

    it.each(["resume", "investigate", "rebase", "answer", "follow", "mark-ready", "assisted-review", "start-agent"])(
        "a pull request whose main action is %s opens the window with its explanation",
        (id) => {
            expect(rowOpening(card(id))).toBe("explanation");
        }
    );

    it("a pull request with no main action, or no card yet, opens the window with its explanation", () => {
        expect(rowOpening(card())).toBe("explanation");
        expect(rowOpening(undefined)).toBe("explanation");
    });
});

describe("the ways the window reaches Validate (#3141 review)", () => {
    it("has only its main button for it, run by the row's own code, which asks before it runs a confirmed or refused action", () => {
        const win = source("./reviews-explanation-window.tsx");
        expect(win).toMatch(/onClick=\{\(\) => run\(primary\)\}/);
        expect(win).not.toMatch(/openValidate|onValidate\(\)|row\.onValidate\(/);
        const actions = source("./reviews-row-actions.tsx");
        const validate = actions.indexOf('case "validate":');
        const guard = actions.indexOf("action.confirm != null && !confirmed");
        const refused = actions.indexOf("if (action.disabled != null)");
        expect(refused).toBeGreaterThan(0);
        expect(guard).toBeGreaterThan(refused);
        expect(validate).toBeGreaterThan(guard);
    });
});

describe("what Escape leaves first (AC-9)", () => {
    const none = { markReady: false, rerun: false, confirm: false };

    it("closes the window when nothing was asked", () => {
        expect(escapeStep(none)).toBe("close");
    });

    it("leaves a question the window asked before it closes: mark-ready, then re-run, then a confirmation", () => {
        expect(escapeStep({ markReady: true, rerun: true, confirm: true })).toBe("mark-ready");
        expect(escapeStep({ ...none, rerun: true, confirm: true })).toBe("rerun");
        expect(escapeStep({ ...none, confirm: true })).toBe("confirm");
    });
});

describe("how the list opens the window", () => {
    const view = source("./reviews-view.tsx");

    it("a click on the row, Enter on it and a part of a ticket all open it through the one rule", () => {
        expect(view).toMatch(
            /const openRow = \(pr: ReviewPr\) => \{\s*if \(rowOpening\(cards\[pr\.number\]\) === "validate"\)/
        );
        expect(view).toMatch(/model\.openExplanation\(dir, pr, answer\.repo, blockId\)/);
        expect(view).toMatch(/onOpen: \(\) => openRow\(pr\)/);
        expect(view).toMatch(/onOpen=\{\(\) => openRow\(pr\)\}/);
        expect(view).toMatch(/if \(pr != null\) \{\s*e\.preventDefault\(\);\s*openRow\(pr\);/);
    });

    it("no longer opens the review tab from a click on the row", () => {
        expect(view).not.toMatch(/onOpen: \(\) => model\.openPullRequestReview/);
        expect(view).not.toMatch(/const openReview = /);
    });

    it("the row's click runs its open, and every control inside it keeps its own click", () => {
        const row = source("./reviews-card.tsx");
        expect(row).toMatch(/onClick=\{\(\) => \{\s*onSelect\(\);\s*onOpen\(\);\s*\}\}/);
        expect(row).toMatch(/onClick=\{\(e\) => \{\s*e\.stopPropagation\(\);\s*onRun\(\);/);
        expect(row).toMatch(/const openMenu = \(e: React\.MouseEvent\) => \{\s*e\.stopPropagation\(\);/);
        expect(source("./reviews-number-link.tsx")).toMatch(/stopPropagation/);
    });

    it("gives the focus back to the row when the window closes", () => {
        expect(view).toMatch(/model\.closeExplanation\(\);\s*\/\/[^\n]*\n\s*requestAnimationFrame\(/);
        expect(view).toMatch(/querySelector<HTMLElement>\(`\[data-pr="\$\{number\}"\]`\)\?\.focus\(\)/);
    });

    it("closes the window it opened when the list goes away, so that nothing listens for nobody", () => {
        expect(view).toMatch(/model\.explainSheetAtom\)[\s\S]{0,200}model\.closeExplanation\(\)/);
    });

    it("hands the window the row the list holds now, and says what became of a pull request that left it", () => {
        expect(view).toMatch(
            /row=\{explainedPr != null \? \{ \.\.\.rowProps\(explainedPr\), family: familyOf\(explainedPr\) \} : null\}/
        );
        expect(view).toMatch(/gone=\{[\s\S]{0,200}"merged"\s*:\s*"closed"/);
    });
});
