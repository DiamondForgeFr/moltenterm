// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Who has the keyboard when a card takes the message field's place (FR-CONV-003, #3070, AC-14), and that the view wires it to the
// card's own element and to nothing else. The rule is pure; the view's wiring is read from its source, as no test of this folder
// has a window.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FocusHandoff } from "./composer-handoff";

describe("the keyboard when a card takes the field's place", () => {
    it("goes to the card when the field had it, once", () => {
        const handoff = new FocusHandoff();
        handoff.fieldShown();
        handoff.fieldLeft(true);
        expect(handoff.cardTakes(true)).toBe(true);
        expect(handoff.cardTakes(true)).toBe(false);
    });

    it("goes nowhere when the field did not have it", () => {
        const handoff = new FocusHandoff();
        handoff.fieldShown();
        handoff.fieldLeft(false);
        expect(handoff.cardTakes(true)).toBe(false);
    });

    it("goes nowhere when what takes the place is no card, and is not kept for a card that comes later", () => {
        const handoff = new FocusHandoff();
        handoff.fieldShown();
        handoff.fieldLeft(true);
        expect(handoff.cardTakes(false)).toBe(false);
        expect(handoff.cardTakes(true)).toBe(false);
    });

    it("starts again when the field is back", () => {
        const handoff = new FocusHandoff();
        handoff.fieldLeft(true);
        handoff.fieldShown();
        expect(handoff.cardTakes(true)).toBe(false);
        handoff.fieldLeft(true);
        expect(handoff.cardTakes(true)).toBe(true);
    });

    it("counts for the change it came with only", () => {
        const handoff = new FocusHandoff();
        handoff.fieldLeft(true);
        expect(handoff.cardTakes(true)).toBe(true);
        // The same card drawn again (a tick of the time left, another question) is not a new change.
        expect(handoff.cardTakes(true)).toBe(false);
        expect(handoff.cardTakes(true)).toBe(false);
    });
});

describe("the view's wiring of the hand-off", () => {
    const view = readFileSync(new URL("./composer-view.tsx", import.meta.url), "utf8");

    it("records whether the field had the keyboard when it leaves, from the field's own element", () => {
        expect(view).toContain("handoff.current.fieldLeft(el != null && el === el.ownerDocument.activeElement);");
        expect(view).toContain("handoff.current.fieldShown();");
        expect(view).toMatch(/<FieldText\s+fieldRef=\{fieldRef\}/);
        const field = readFileSync(new URL("./composer-field.tsx", import.meta.url), "utf8");
        expect(field).toMatch(/<textarea \{\.\.\.field\} ref=\{fieldRef\}/);
    });

    it("gives the keyboard to the card's own element, in a layout effect that follows the card, and nowhere else", () => {
        const from = view.indexOf('handoff.current.cardTakes(cardShown || slot === "live")');
        const effect = view.slice(
            view.lastIndexOf("useLayoutEffect(", from),
            view.indexOf("}, [cardShown, slot]);", from)
        );
        expect(from).toBeGreaterThan(-1);
        expect(effect).toMatch(/if \(takes\) \{\s*card\.current\?\.focus\(\);\s*return;/);
        expect(view.match(/card\.current\?\.focus\(\)/g)).toHaveLength(1);
        expect(view.match(/cardTakes\(/g)).toHaveLength(1);
    });

    // #3221: the keyboard waits on an element that takes no key, both ways, until it rested.
    it("gives the keyboard to the agent's live screen by its frame, and back to the field once it rested", () => {
        expect(view.match(/liveFrame\.current\?\.focus\(/g)).toHaveLength(1);
        expect(view).toMatch(
            /whenRested\(\(\) => \{\s*handing\.current = false;\s*if \(holder === document\.activeElement\) \{\s*field\.current/
        );
        const live = readFileSync(new URL("../live/live-view.tsx", import.meta.url), "utf8");
        expect(live).toMatch(
            /whenRested\(\(\) => \{\s*if \(document\.activeElement === frame\) \{\s*term\.terminal\.focus/
        );
    });

    it("hands the card's element to both cards", () => {
        expect(view).toContain(
            "<PermissionSlot model={model} request={request} name={name} now={now} cardRef={cardRef} />"
        );
        expect(view).toContain(
            "<QuestionCard model={model} request={request} name={name} now={now} cardRef={cardRef} />"
        );
        const question = readFileSync(new URL("./composer-question.tsx", import.meta.url), "utf8");
        const permission = readFileSync(new URL("./composer-permission.tsx", import.meta.url), "utf8");
        expect(question).toMatch(/<div\s+ref=\{root\}/);
        expect(permission).toMatch(/<div\s+ref=\{cardRef\}/);
    });

    it("tells the window's keyboard clock of every key", () => {
        expect(view).toContain("useKeyClock();");
    });
});
