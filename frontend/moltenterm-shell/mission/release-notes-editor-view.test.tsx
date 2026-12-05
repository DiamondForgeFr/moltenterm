// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The release panel's notes editor, as it shows with the languages of the project (#2834).

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { NotesEditorView } from "./release-run-panel";

const Draft = "---\ndate: 2026-12-05\ndraft: true\n---\n\n## What this version brings\n";

function view(props: Partial<Parameters<typeof NotesEditorView>[0]> = {}): string {
    return renderToStaticMarkup(
        <NotesEditorView
            codes={["en", "fr"]}
            language="en"
            texts={{ en: "## English notes", fr: "## Notes françaises" }}
            unreadable={{}}
            pending=""
            dirty={false}
            canRewrite={true}
            error={null}
            onLanguage={() => {}}
            onText={() => {}}
            onRewrite={() => {}}
            onSave={() => {}}
            {...props}
        />
    );
}

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("the notes editor with the languages of the project", () => {
    it("has a tab for English and for each language, the chosen one shown", () => {
        const html = view({ language: "fr" });
        expect(html).toContain('data-testid="release-run-notes-languages"');
        expect(html).toContain('data-testid="release-run-notes-language-en"');
        expect(html).toContain('data-testid="release-run-notes-language-fr"');
        expect(html).toContain("English");
        expect(html).toContain("Français");
        expect(html).toContain("## Notes françaises");
        expect(html).not.toContain("## English notes");
        expect(view({ language: "en" })).toContain("## English notes");
    });

    it("has no tab for a project of one language, and says what rewriting does to the others only when there are some", () => {
        const single = view({ codes: ["en"], texts: { en: "## English notes" } });
        expect(single).not.toContain("release-run-notes-languages");
        expect(single).not.toContain("data-tip");
        expect(view()).toContain("Writes the English notes again from the commits, then translates them");
    });

    it("says in the tab that a translation is still a draft, and only there", () => {
        const draft = view({ language: "fr", texts: { en: "## English notes", fr: Draft } });
        expect(draft).toContain('data-testid="release-run-notes-draft"');
        expect(draft).toContain("This translation is still a draft.");
        expect(view({ language: "en", texts: { en: Draft, fr: Draft } })).not.toContain("release-run-notes-draft");
        expect(view({ language: "fr" })).not.toContain("release-run-notes-draft");
    });

    it("tells why a language has no text yet in place of one, the others staying editable", () => {
        const html = view({ language: "fr", texts: { en: "## English notes" }, unreadable: { fr: "No notes in fr." } });
        expect(html).toContain('data-testid="release-run-notes-unreadable"');
        expect(html).toContain("No notes in fr.");
        expect(html).not.toContain("release-run-notes-text");
        expect(view({ language: "en", texts: { en: "## English notes" }, unreadable: { fr: "x" } })).toContain(
            "release-run-notes-text"
        );
    });

    it("saves only what was edited, and locks both buttons while a step runs", () => {
        expect(view({ dirty: false })).toMatch(/<button[^>]*disabled=""[^>]*data-testid="release-run-save-notes"/);
        expect(view({ dirty: true })).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="release-run-save-notes"/);
        const locked = view({ dirty: true, pending: "notes:rewrite" });
        expect(locked).toMatch(/<button[^>]*disabled=""[^>]*data-testid="release-run-save-notes"/);
        expect(locked).toMatch(/<button[^>]*disabled=""[^>]*data-testid="release-run-rewrite"/);
    });

    it("speaks French, and names each tab in its own language", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = view({ language: "fr", texts: { en: "## English notes", fr: Draft } });
        expect(html).toContain("Langue des notes");
        expect(html).toContain("Cette traduction est encore un brouillon.");
        expect(html).toContain("English");
        expect(html).toContain("Français");
    });
});
