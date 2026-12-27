// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A language's name inside a sentence ("Explain in English", "Expliquer en français") is written in the case of the
// sentence's language, which the language's own dictionary says; the name Settings lists it under does not change.

import { describe, expect, it } from "vitest";
import { flattenKeys, languageName, languageNameInSentence, registerLanguage } from "./i18n-core";
import en from "./locales/en.json";
import fr from "./locales/fr.json";

describe("the name of a language inside a sentence", () => {
    it("keeps its capital in English and takes a lower case in French", () => {
        expect(languageNameInSentence("en")).toBe("English");
        expect(languageNameInSentence("fr")).toBe("français");
    });

    it("leaves the names Settings lists the languages under as they are", () => {
        expect(languageName("en")).toBe("English");
        expect(languageName("fr")).toBe("Français");
    });

    it("is said by both shipped dictionaries", () => {
        expect(flattenKeys(en)).toContain("language.nameInSentence");
        expect(flattenKeys(fr)).toContain("language.nameInSentence");
    });

    it("keeps the listed name of a language added at run time that does not say", () => {
        const remove = registerLanguage({ code: "xx-listed", name: "Zazaki" }, { language: { name: "Zazaki" } });
        try {
            expect(languageNameInSentence("xx-listed")).toBe("Zazaki");
            expect(languageName("xx-listed")).toBe("Zazaki");
        } finally {
            remove();
        }
    });

    it("takes the name a language added at run time gives for a sentence, in its own dictionary only", () => {
        const remove = registerLanguage(
            { code: "xx-says", name: "Zazaki" },
            { language: { name: "Zazaki", nameInSentence: "zazaki" } }
        );
        try {
            expect(languageNameInSentence("xx-says")).toBe("zazaki");
            expect(languageName("xx-says")).toBe("Zazaki");
        } finally {
            remove();
        }
    });

    it("takes the override of a shipped language, and goes back to its own when the override is removed", () => {
        const remove = registerLanguage({ code: "fr", name: "Français" }, { language: { nameInSentence: "Français" } });
        expect(languageNameInSentence("fr")).toBe("Français");
        remove();
        expect(languageNameInSentence("fr")).toBe("français");
    });

    it("is the code itself for a language nobody registered", () => {
        expect(languageNameInSentence("xx-unknown")).toBe("xx-unknown");
    });
});
