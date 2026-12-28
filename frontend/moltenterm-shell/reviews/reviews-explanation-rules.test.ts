// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a click on a pull request's row opens (FR-REV-040 AC-1, AC-4), what Escape leaves first (AC-9), and how the list
// wires them: the row, Enter and a part of a ticket open the same window, and the row's own controls keep their click.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CardActionId, CardState } from "./reviews-card-model";
import {
    escapeStep,
    ExplanationRole,
    leavesWindow,
    LeavingActions,
    OpeningActions,
    rowOpening,
    rowToFocus,
    StayingActions,
} from "./reviews-explanation-rules";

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

// Every id of the card's actions, read where the union is written: a new action has to say whether it takes the developer
// elsewhere, here, before the window can offer it.
const actionIds = (): string[] =>
    [
        ...(/export type CardActionId =([^;]+);/.exec(source("./reviews-card-model.ts"))?.[1] ?? "").matchAll(
            /"([^"]+)"/g
        ),
    ].map((m) => m[1]);

// What the run switch of the row's code does for each action: its case, up to the next one (labels that share a body share it).
const casesOf = (): Map<string, string> => {
    const actions = source("./reviews-row-actions.tsx");
    const from = actions.indexOf("setConfirm(null);\n        switch (action.id) {");
    const body = actions.slice(from, actions.indexOf("const primary = card.primary;"));
    const cases = new Map<string, string>();
    let labels: string[] = [];
    for (const chunk of body.split(/\n {12}case "/).slice(1)) {
        labels.push(chunk.slice(0, chunk.indexOf('"')));
        const rest = chunk.slice(chunk.indexOf(":") + 1);
        if (rest.trim() === "") {
            continue;
        }
        labels.forEach((label) => cases.set(label, rest));
        labels = [];
    }
    return cases;
};
const caseOf = (id: string): string => casesOf().get(id) ?? "";

describe("the actions that take the developer elsewhere close the window first (#3141 review)", () => {
    it("says of every action of the card whether it leaves the window, once", () => {
        const ids = actionIds();
        expect(ids.length).toBeGreaterThan(15);
        expect([...LeavingActions, ...StayingActions].sort()).toEqual([...ids].sort());
        expect(LeavingActions.filter((id) => StayingActions.includes(id))).toEqual([]);
        for (const id of ids) {
            expect(leavesWindow(id as CardActionId)).toBe(LeavingActions.includes(id as CardActionId));
        }
    });

    it("leaves for what moves the focus or shows a panel, a page or a dialog", () => {
        for (const id of [
            "answer",
            "follow",
            "open-work",
            "go-to-pr",
            "see-alert",
            "assisted-review",
            "launch",
            "github",
        ]) {
            expect(leavesWindow(id as CardActionId), id).toBe(true);
        }
    });

    it("stays for what answers in the window itself: a question, an outcome, an error", () => {
        for (const id of ["rebase", "investigate", "resume", "validate", "mark-ready", "stop", "rerun", "run-ci"]) {
            expect(leavesWindow(id as CardActionId), id).toBe(false);
        }
    });

    it("runs each leaving action through open when it only opens something, and open-work through leave", () => {
        expect(OpeningActions.filter((id) => !LeavingActions.includes(id))).toEqual([]);
        expect(LeavingActions.filter((id) => !OpeningActions.includes(id))).toEqual(["open-work"]);
        for (const id of OpeningActions) {
            expect(caseOf(id), id).toMatch(/\bopen\(/);
            expect(caseOf(id), id).not.toMatch(/\bleave\(/);
        }
        expect(caseOf("open-work")).toMatch(/\bleave\(/);
        for (const id of StayingActions) {
            expect(caseOf(id), id).not.toMatch(/\b(leave|open)\(/);
        }
    });

    it("has the window close itself, and nothing else, when the action leaves: no focus goes back to the row", () => {
        const window = source("./reviews-explanation-window.tsx");
        expect(window).toMatch(/onLeave,\n\s*\}\);/);
        expect(window).not.toMatch(/onLeave: onClose/);
        const actions = source("./reviews-row-actions.tsx");
        expect(actions).toMatch(/model\.leaveRow\(dir, pr, id, \(\) => onLeave\?\.\(\), fn\)/);
        expect(actions).toMatch(/model\.openRow\(dir, pr, id, \(\) => onLeave\?\.\(\), fn\)/);
        expect(source("./reviews-view.tsx")).toMatch(/onLeave=\{\(\) => model\.closeExplanation\(\)\}/);
        expect(source("./reviews-card.tsx")).not.toMatch(/onLeave/);
    });
});

describe("the row the keyboard goes back to once the window closes (#3141 review)", () => {
    const row = { id: "row" } as unknown as HTMLElement;
    const list = (found: Record<string, HTMLElement>) => ({
        querySelector: <T>(selector: string) => (found[selector] ?? null) as T,
    });
    const rows = list({ '[data-pr="12"]': row });
    const modalIn = (role: string | null) => ({
        closest: (selector: string) => (role != null && selector === `[data-role="${role}"]` ? {} : null),
    });

    it("is the row of the pull request, found by its number in the list as it is now", () => {
        expect(rowToFocus(rows, 12, null)).toBe(row);
        expect(rowToFocus(rows, 13, null)).toBeNull();
    });

    it("is none while another modal is on top: a dialog an action opened keeps the keyboard", () => {
        expect(rowToFocus(rows, 12, modalIn("launch-dialog"))).toBeNull();
        expect(rowToFocus(rows, 12, modalIn(null))).toBeNull();
    });

    it("is still the row when the only modal left is the window's own frame, which closes as it is read", () => {
        expect(rowToFocus(rows, 12, modalIn(ExplanationRole))).toBe(row);
    });

    it("is none without a list", () => {
        expect(rowToFocus(null, 12, null)).toBeNull();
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

    it("gives the focus back to the row when the window closes, whatever the keyboard holds by then", () => {
        expect(view).toMatch(/model\.closeExplanation\(\);\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*requestAnimationFrame\(/);
        expect(view).toMatch(/rowToFocus\(listRef\.current, number, topModal\(\)\)\?\.focus\(\)/);
        const close = view.slice(view.indexOf("const closeExplanation = () =>"), view.indexOf("const explainedPr ="));
        expect(close).not.toMatch(/activeElement/);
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
