// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the release panel's notes editor does with the notes of the cut, one text per language (#2834): the project's
// versions.notelanguages beside the reference notes, in English. Kept apart from the component so it is tested alone.

import { isDraftNotes, parseReleaseNotes } from "../releases/release-notes-catalog";

// The reference notes' language, the first tab of the editor.
export const ReferenceNotesLanguage = "en";

export type NotesTexts = Record<string, string>;

export function notesLanguages(languages: readonly string[]): string[] {
    return [ReferenceNotesLanguage, ...(languages ?? []).filter((l) => l !== ReferenceNotesLanguage)];
}

// The mission calls name no language for the reference notes.
function apiLanguage(code: string): string {
    return code === ReferenceNotesLanguage ? undefined : code;
}

// Reads every language's text; one that cannot be read (not written yet) is told apart, with why, so the others show.
export async function loadNotesTexts(
    load: (language?: string) => Promise<string>,
    codes: readonly string[],
    describe: (error: unknown) => string
): Promise<{ read: NotesTexts; failed: NotesTexts }> {
    const read: NotesTexts = {};
    const failed: NotesTexts = {};
    await Promise.all(
        codes.map(async (code) => {
            try {
                read[code] = await load(apiLanguage(code));
            } catch (e) {
                failed[code] = describe(e);
            }
        })
    );
    return { read, failed };
}

// The languages whose text was edited since it was read or saved.
export function dirtyNotes(codes: readonly string[], texts: NotesTexts, saved: NotesTexts): string[] {
    if (texts == null || saved == null) {
        return [];
    }
    return codes.filter((code) => texts[code] != null && texts[code] !== saved[code]);
}

// Saves each edited language, English first, and says after each which one is saved: a refusal of the next leaves the
// earlier ones saved and the later ones edited.
export async function saveNotesTexts(
    save: (text: string, language?: string) => Promise<void>,
    codes: readonly string[],
    texts: NotesTexts,
    onSaved: (code: string, text: string) => void
): Promise<void> {
    for (const code of codes) {
        await save(texts[code], apiLanguage(code));
        onSaved(code, texts[code]);
    }
}

// A translation that is a draft (`draft: true` in its front matter) is what the cut refuses: the editor says so.
export function isDraftTranslation(code: string, text: string): boolean {
    return code !== ReferenceNotesLanguage && text != null && isDraftNotes(parseReleaseNotes(text).front);
}
