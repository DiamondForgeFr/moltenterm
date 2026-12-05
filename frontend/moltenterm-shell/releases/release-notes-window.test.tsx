// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The version history shows a version's notes in the interface language (#2834), and the English ones where the language
// has none.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { ReleaseNoteEntry } from "./release-notes-catalog";
import { EntryPane } from "./release-notes-window";

const Entry: ReleaseNoteEntry = {
    version: "1.0.1",
    notes: "## What this version brings\n\nOpening a tab takes less.",
    localized: { fr: "## Ce qu'apporte cette version\n\nOuvrir un onglet prend moins." },
    prerelease: false,
    date: "",
};

async function inLanguage(language: string, entry: ReleaseNoteEntry = Entry): Promise<string> {
    I18nModel.getInstance().setLanguageSetting(language);
    await I18nModel.getInstance().whenReady();
    return renderToStaticMarkup(<EntryPane entry={entry} />);
}

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("a version of the history", () => {
    it("shows its notes in English to an English interface", async () => {
        const html = await inLanguage("en");
        expect(html).toContain("What this version brings");
        expect(html).not.toContain("Ce qu&#x27;apporte cette version");
    });

    it("shows its notes in French to a French interface", async () => {
        const html = await inLanguage("fr");
        expect(html).toContain("Ce qu&#x27;apporte cette version");
        expect(html).toContain("Ouvrir un onglet prend moins.");
        expect(html).not.toContain("What this version brings");
    });

    it("shows the English notes to a language that has none", async () => {
        const html = await inLanguage("fr", { ...Entry, localized: undefined });
        expect(html).toContain("What this version brings");
        expect(html).toContain("MoltenTerm 1.0.1");
    });
});
