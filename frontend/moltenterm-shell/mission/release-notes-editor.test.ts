// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import {
    dirtyNotes,
    isDraftTranslation,
    loadNotesTexts,
    notesLanguages,
    ReferenceNotesLanguage,
    saveNotesTexts,
} from "./release-notes-editor";

describe("the notes editor of the release panel (#2834)", () => {
    it("has English first, then each language of the project once", () => {
        expect(notesLanguages(["fr", "de"])).toEqual(["en", "fr", "de"]);
        expect(notesLanguages(["en", "fr"])).toEqual(["en", "fr"]);
        expect(notesLanguages(undefined)).toEqual(["en"]);
    });

    it("reads each language, naming no language for the English notes, and keeps the others when one cannot be read", async () => {
        const asked: string[] = [];
        const { read, failed } = await loadNotesTexts(
            async (language) => {
                asked.push(String(language));
                if (language === "de") {
                    throw new Error("no German notes");
                }
                return `notes ${language ?? "en"}`;
            },
            ["en", "fr", "de"],
            (e) => (e as Error).message
        );
        expect(asked.sort()).toEqual(["de", "fr", "undefined"]);
        expect(read).toEqual({ en: "notes en", fr: "notes fr" });
        expect(failed).toEqual({ de: "no German notes" });
    });

    it("tells which languages were edited since they were read or saved", () => {
        const saved = { en: "a", fr: "b", de: "c" };
        expect(dirtyNotes(["en", "fr", "de"], { en: "a", fr: "b", de: "c" }, saved)).toEqual([]);
        expect(dirtyNotes(["en", "fr", "de"], { en: "a2", fr: "b", de: "c2" }, saved)).toEqual(["en", "de"]);
        expect(dirtyNotes(["en", "fr"], { en: "a" }, saved)).toEqual([]);
        expect(dirtyNotes(["en"], null, saved)).toEqual([]);
    });

    it("saves the edited languages in order, each under its own language, and stops at a refusal", async () => {
        const saves: string[] = [];
        const savedAs: string[] = [];
        const texts = { en: "A", fr: "B", de: "C" };
        await saveNotesTexts(
            async (text, language) => {
                saves.push(`${language ?? "en"}=${text}`);
            },
            ["en", "de"],
            texts,
            (code) => savedAs.push(code)
        );
        expect(saves).toEqual(["en=A", "de=C"]);
        expect(savedAs).toEqual(["en", "de"]);

        const partly: string[] = [];
        await expect(
            saveNotesTexts(
                async (_text, language) => {
                    if (language === "fr") {
                        throw new Error("refused");
                    }
                },
                ["en", "fr", "de"],
                texts,
                (code) => partly.push(code)
            )
        ).rejects.toThrow("refused");
        expect(partly).toEqual(["en"]);
    });

    it("calls a translation a draft by its front matter, and never the English notes", () => {
        const draft = "---\ndate: 2026-12-05\ndraft: true\n---\n\n## À traduire\n";
        expect(isDraftTranslation("fr", draft)).toBe(true);
        expect(isDraftTranslation(ReferenceNotesLanguage, draft)).toBe(false);
        expect(isDraftTranslation("fr", "---\ndate: 2026-12-05\n---\n\n## Traduit\n")).toBe(false);
        expect(isDraftTranslation("fr", "## Sans en-tête\n")).toBe(false);
        expect(isDraftTranslation("fr", undefined)).toBe(false);
    });
});
