// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window says of a write the engine refused (#2986): the engine sends a code with its arguments, and each code is
// worded in both languages. The codes are read from the engine's own source, so a refusal added there with no words here
// fails this test, instead of showing an English line to a French developer.

import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import { answerText, refusalReason } from "./queue-answer";
import type { Priorities, SetAnswer } from "./queue-model";

const Root = resolve(__dirname, "../../..");
const Source = readFileSync(resolve(Root, "pkg/molten/scheduler/priorities.go"), "utf8");
const Codes = [...Source.matchAll(/\bRefused\w+\s*=\s*"(\w+)"/g)].map((m) => m[1]);

const none: Priorities = { version: 1, entries: [], updatedat: 1 };
const Sample = { number: "2", max: "90", total: "95", count: "21", project: "Billing" };

const words = (lang: string) => (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);

describe("the refusals of the engine", () => {
    it("are all read from its source", () => {
        expect(Codes).toEqual(
            expect.arrayContaining(["entries", "folder", "unknown", "share", "shares", "nofile", "unreadable"])
        );
        expect(new Set(Codes).size).toBe(Codes.length);
    });

    for (const lang of ["en", "fr"]) {
        for (const code of Codes) {
            it(`${code} has its words in ${lang}`, () => {
                const answer: SetAnswer = { status: "invalid", code, args: Sample, priorities: none };
                const text = refusalReason(answer, words(lang));
                expect(text).not.toContain("queue.answer");
                expect(text).not.toMatch(/[{}]/);
                expect(text).not.toBe(translate(lang, "queue.answer.refused.other"));
            });
        }
    }

    it("are worded differently in French", () => {
        for (const code of Codes) {
            const answer: SetAnswer = { status: "invalid", code, args: Sample, priorities: none };
            expect(refusalReason(answer, words("fr")), code).not.toBe(refusalReason(answer, words("en")));
        }
    });

    it("carry their numbers into the sentence, never the engine's English", () => {
        const answer: SetAnswer = {
            status: "invalid",
            code: "share",
            args: { number: "3", max: "90" },
            priorities: none,
        };
        expect(refusalReason(answer, words("en"))).toBe("Priority 3: a share is between 0 and 90 %.");
        expect(refusalReason(answer, words("fr"))).toBe("Priorité 3 : une part est comprise entre 0 et 90 %.");
    });

    it("say only that the priorities were refused for a code this window does not know", () => {
        const answer = { status: "invalid", code: "somethingNew", priorities: none } as SetAnswer;
        expect(refusalReason(answer, words("en"))).toBe("The priorities were refused.");
        expect(refusalReason({ status: "invalid", priorities: none }, words("en"))).toBe(
            "The priorities were refused."
        );
        expect(refusalReason(null, words("en"))).toBe("The priorities were refused.");
    });
});

describe("the sentence of a write that was not saved", () => {
    it("is the status's own, and for an invalid list the reason beside it", () => {
        const t = words("en");
        expect(answerText({ status: "conflict", priorities: none }, t)).toContain("changed elsewhere");
        expect(answerText({ status: "unreadable", code: "unreadable", priorities: none }, t)).toContain(
            "could not be read"
        );
        expect(
            answerText({ status: "invalid", code: "shares", args: { total: "95", max: "90" }, priorities: none }, t)
        ).toBe(
            "These priorities cannot be applied: The shares add up to 95 %, and 90 % is the most: the rest keeps the difference."
        );
    });

    it("is the failed one when there is no answer", () => {
        expect(answerText(null, words("en"))).toBe(translate("en", "queue.answer.failed"));
    });

    it("reads in French", () => {
        const answer: SetAnswer = {
            status: "invalid",
            code: "unknown",
            args: { number: "1", project: "Billing" },
            priorities: none,
        };
        expect(answerText(answer, words("fr"))).toBe(
            "Ces priorités ne peuvent pas être appliquées : Priorité 1 : Billing n'est pas un projet que MoltenTerm connaît."
        );
    });
});
