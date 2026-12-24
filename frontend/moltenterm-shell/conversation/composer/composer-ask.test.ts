// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the agent's text is, on screen, before the developer answers it (FR-CONV-003, #3070, AC-4, AC-14): plain text with its
// hidden characters shown as marks, and a question cut on screen is never one that can be answered there. The limits are the
// Go side's (pkg/molten/agentquestion), which wavesrv applies first: these only say what the card can show whole.

import { describe, expect, it } from "vitest";
import type { PermitQuestion, PermitRequest } from "../../companion/companion-permit-model";
import {
    MaxAnswer,
    MaxChoiceDetail,
    MaxChoiceLabel,
    MaxChoices,
    MaxQuestions,
    MaxQuestionText,
    questionsShownWhole,
    shownQuestion,
    shownRequest,
} from "./composer-ask";

const choice = (label = "Yes", description?: string) => ({ label, description });
const ask = (extra: Partial<PermitQuestion> = {}): PermitQuestion => ({
    question: "Can a promo code also give free shipping?",
    options: [choice("No"), choice("Yes")],
    ...extra,
});

describe("a question the card can show whole", () => {
    it("has a question, and between two and ten choices with a label", () => {
        expect(questionsShownWhole([ask()])).toBe(true);
        expect(questionsShownWhole([ask({ options: [choice()] })])).toBe(false);
        expect(questionsShownWhole([ask({ options: Array.from({ length: MaxChoices }, () => choice()) })])).toBe(true);
        expect(questionsShownWhole([ask({ options: Array.from({ length: MaxChoices + 1 }, () => choice()) })])).toBe(
            false
        );
        expect(questionsShownWhole([ask({ question: "  " })])).toBe(false);
        expect(questionsShownWhole([ask({ options: [choice(""), choice("No")] })])).toBe(false);
    });

    it("has up to four questions, and at least one", () => {
        expect(questionsShownWhole(Array.from({ length: MaxQuestions }, () => ask()))).toBe(true);
        expect(questionsShownWhole(Array.from({ length: MaxQuestions + 1 }, () => ask()))).toBe(false);
        expect(questionsShownWhole([])).toBe(false);
        expect(questionsShownWhole(null)).toBe(false);
        expect(questionsShownWhole(undefined)).toBe(false);
    });

    it("is cut as soon as one text is over its limit, counted in characters and not in bytes", () => {
        expect(questionsShownWhole([ask({ question: "é".repeat(MaxQuestionText) })])).toBe(true);
        expect(questionsShownWhole([ask({ question: "q".repeat(MaxQuestionText + 1) })])).toBe(false);
        expect(questionsShownWhole([ask({ question: "😀".repeat(MaxQuestionText) })])).toBe(true);
        expect(questionsShownWhole([ask({ options: [choice("l".repeat(MaxChoiceLabel + 1)), choice()] })])).toBe(false);
        expect(questionsShownWhole([ask({ options: [choice("a", "d".repeat(MaxChoiceDetail + 1)), choice()] })])).toBe(
            false
        );
        expect(questionsShownWhole([ask({ options: [choice("a", "d".repeat(MaxChoiceDetail)), choice()] })])).toBe(
            true
        );
    });

    it("is cut when the lists are not lists, whatever the agent made of them", () => {
        expect(questionsShownWhole([{ question: "q" } as unknown as PermitQuestion])).toBe(false);
        expect(questionsShownWhole([null as unknown as PermitQuestion])).toBe(false);
        expect(questionsShownWhole([ask({ options: [null, null] as never })])).toBe(false);
    });

    it("takes words of the developer up to the same limit as wavesrv", () => {
        expect(MaxAnswer).toBe(4000);
    });
});

describe("the question as it is drawn", () => {
    it("shows every text with its hidden characters as marks", () => {
        const hidden = "\u202E";
        const shown = shownQuestion(
            ask({
                header: `He${hidden}ad`,
                question: `Delete txt${hidden}fdp.exe?`,
                multiselect: true,
                options: [choice(`Yes${hidden}`, `Not${hidden} now`), choice("No")],
            })
        );
        expect(shown.header).toBe("He<U+202E>ad");
        expect(shown.question).toBe("Delete txt<U+202E>fdp.exe?");
        expect(shown.multi).toBe(true);
        expect(shown.choices[0]).toEqual({ label: "Yes<U+202E>", description: "Not<U+202E> now" });
        expect(shown.choices[1]).toEqual({ label: "No", description: "" });
    });

    it("has no header when the agent gave none", () => {
        expect(shownQuestion(ask()).header).toBe("");
        expect(shownQuestion(ask()).multi).toBe(false);
    });
});

describe("the permission request as it is drawn", () => {
    const request = (extra: Partial<PermitRequest> = {}): PermitRequest => ({
        id: "p1",
        blockid: "b1",
        tool: "Bash",
        toolinput: { command: "cat note\u202Efdp.txt", [`k\u200Bey`]: ["a\u202Eb", { deep: "c\u200Bd" }] },
        cwd: "/work/de\u200Bmo",
        at: 1,
        state: "held",
        ...extra,
    });

    it("shows the command, the other inputs, their names and the folder with their hidden characters as marks", () => {
        const shown = shownRequest(request());
        expect(shown.toolinput.command).toBe("cat note<U+202E>fdp.txt");
        expect(shown.toolinput["k<U+200B>ey"]).toEqual(["a<U+202E>b", { deep: "c<U+200B>d" }]);
        expect(shown.cwd).toBe("/work/de<U+200B>mo");
    });

    it("is a copy for the screen: the request that is answered is the one the gate holds, unchanged", () => {
        const held = request();
        const before = JSON.stringify(held);
        const shown = shownRequest(held);
        expect(shown).not.toBe(held);
        expect(shown.id).toBe("p1");
        expect(JSON.stringify(held)).toBe(before);
    });

    it("leaves a request with no input as it is", () => {
        expect(shownRequest(null)).toBeNull();
        expect(shownRequest(request({ toolinput: undefined, cwd: undefined })).toolinput).toBeUndefined();
    });
});
